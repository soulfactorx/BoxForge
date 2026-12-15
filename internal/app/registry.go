package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Looking into registries other than Docker Hub: the images a registry
// holds and an image's tags, through the registry API (v2) that every
// registry speaks. The docker command has no way to list either.
//
// Sign-ins are the ones "docker login" keeps: its config.json, or the
// credential helper it names. They are sent only over HTTPS, or to this
// PC's own registry (localhost), never in the clear across a network.

// registryClient is the HTTP client for registries. Tests swap it.
var registryClient = &http.Client{Timeout: 20 * time.Second}

// splitRef splits an image name into its registry and its path in it:
// "ghcr.io/org/app" is ("ghcr.io", "org/app"); a name with no registry is
// Docker Hub's ("docker.io", "library/nginx").
func splitRef(ref string) (server, repo string) {
	ref = strings.TrimSpace(ref)
	if at := strings.Index(ref, "@"); at >= 0 {
		ref = ref[:at]
	}
	first, rest, has := strings.Cut(ref, "/")
	if has && (strings.ContainsAny(first, ".:") || first == "localhost") {
		server, repo = first, rest
	} else {
		server, repo = "docker.io", ref
	}
	// A tag is after the last ":" that is past the last "/".
	if c := strings.LastIndex(repo, ":"); c > strings.LastIndex(repo, "/") {
		repo = repo[:c]
	}
	if server == "docker.io" && !strings.Contains(repo, "/") {
		repo = "library/" + repo
	}
	return server, repo
}

// loopback says whether a registry is on this PC.
func loopback(server string) bool {
	host := server
	if h, _, err := net.SplitHostPort(server); err == nil {
		host = h
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// registryLogin is what "docker login" kept for a registry: "" when none.
func registryLogin(server string) (user, secret string) {
	dir := os.Getenv("DOCKER_CONFIG")
	if dir == "" {
		home, _ := os.UserHomeDir()
		dir = filepath.Join(home, ".docker")
	}
	b, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		return "", ""
	}
	var cfg struct {
		Auths map[string]struct {
			Auth string `json:"auth"`
		} `json:"auths"`
		CredsStore  string            `json:"credsStore"`
		CredHelpers map[string]string `json:"credHelpers"`
	}
	if json.Unmarshal(b, &cfg) != nil {
		return "", ""
	}
	keys := []string{server, "https://" + server, "http://" + server}
	if server == "docker.io" {
		keys = append(keys, "https://index.docker.io/v1/", "index.docker.io")
	}
	for _, k := range keys {
		if a, ok := cfg.Auths[k]; ok && a.Auth != "" {
			if raw, err := base64.StdEncoding.DecodeString(a.Auth); err == nil {
				u, p, _ := strings.Cut(string(raw), ":")
				return u, p
			}
		}
	}
	helper := cfg.CredHelpers[server]
	if helper == "" {
		helper = cfg.CredsStore
	}
	if helper == "" || !regexp.MustCompile(`^[A-Za-z0-9_.-]+$`).MatchString(helper) {
		return "", ""
	}
	for _, k := range keys {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		cmd := exec.CommandContext(ctx, "docker-credential-"+helper, "get")
		cmd.Stdin = strings.NewReader(k)
		out, err := cmd.Output()
		cancel()
		if err != nil {
			continue
		}
		var c struct{ Username, Secret string }
		if json.Unmarshal(out, &c) == nil && c.Secret != "" {
			return c.Username, c.Secret
		}
	}
	return "", ""
}

// challenge reads a WWW-Authenticate header: its scheme and parameters.
func challenge(h string) (scheme string, params map[string]string) {
	params = map[string]string{}
	scheme, rest, _ := strings.Cut(strings.TrimSpace(h), " ")
	for _, m := range regexp.MustCompile(`(\w+)="([^"]*)"`).FindAllStringSubmatch(rest, -1) {
		params[strings.ToLower(m[1])] = m[2]
	}
	return strings.ToLower(scheme), params
}

// registryGet asks a registry for path (under /v2/), signing in the way
// it asks to: a token for the scope, or a password.
func registryGet(server, path, scope string, out any) error {
	server = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(server), "https://"), "http://"), "/")
	if server == "" {
		return fmt.Errorf("type the registry's address")
	}
	api := server
	if server == "docker.io" {
		api = "registry-1.docker.io"
	}
	schemes := []string{"https"}
	if loopback(server) {
		schemes = append(schemes, "http")
	}
	var last error
	for _, scheme := range schemes {
		err := registryTry(scheme, server, api, path, scope, out)
		if _, answered := err.(*registryAnswer); err == nil || answered {
			// It answered: asking it in the clear would change nothing.
			return err
		}
		last = err
	}
	return fmt.Errorf("%s could not be reached: %w", server, last)
}

// registryAnswer is an answer from a registry that is not what was asked.
type registryAnswer struct {
	status int
	server string
}

func (e *registryAnswer) Error() string {
	switch e.status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Sprintf("%s did not let BoxForge in: sign in to it first (Settings → registries, or docker login %s)", e.server, e.server)
	case http.StatusNotFound:
		return fmt.Sprintf("%s has no such image, or it does not list its images", e.server)
	}
	return fmt.Sprintf("%s answered %d", e.server, e.status)
}

func registryTry(scheme, server, api, path, scope string, out any) error {
	target := scheme + "://" + api + "/v2/" + path
	secure := scheme == "https" || loopback(server)
	do := func(auth string) (*http.Response, error) {
		req, err := http.NewRequest("GET", target, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", "application/json")
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		return registryClient.Do(req)
	}
	res, err := do("")
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusUnauthorized {
		how, params := challenge(res.Header.Get("WWW-Authenticate"))
		res.Body.Close()
		user, secret := "", ""
		if secure {
			user, secret = registryLogin(server)
		}
		auth := ""
		switch how {
		case "bearer":
			tok, err := registryToken(params, scope, user, secret)
			if err != nil {
				return err
			}
			auth = "Bearer " + tok
		case "basic":
			if secret == "" {
				return &registryAnswer{status: http.StatusUnauthorized, server: server}
			}
			auth = "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+secret))
		default:
			return &registryAnswer{status: http.StatusUnauthorized, server: server}
		}
		if res, err = do(auth); err != nil {
			return err
		}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return &registryAnswer{status: res.StatusCode, server: server}
	}
	return json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(out)
}

// registryToken gets a token from the place a registry's challenge names.
func registryToken(params map[string]string, scope, user, secret string) (string, error) {
	realm := params["realm"]
	u, err := url.Parse(realm)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", fmt.Errorf("the registry asked to sign in at %q, which BoxForge can't use", realm)
	}
	q := u.Query()
	if s := params["service"]; s != "" {
		q.Set("service", s)
	}
	if scope == "" {
		scope = params["scope"]
	}
	if scope != "" {
		q.Set("scope", scope)
	}
	u.RawQuery = q.Encode()
	req, err := http.NewRequest("GET", u.String(), nil)
	if err != nil {
		return "", err
	}
	if secret != "" && (u.Scheme == "https" || loopback(u.Host)) {
		req.SetBasicAuth(user, secret)
	}
	res, err := registryClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", &registryAnswer{status: res.StatusCode, server: u.Host}
	}
	var t struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&t); err != nil {
		return "", err
	}
	if t.Token == "" {
		t.Token = t.AccessToken
	}
	return t.Token, nil
}

// RegistryRepos lists the images a registry holds, those whose name has
// filter. Registries on the internet mostly don't list theirs (Docker Hub,
// ghcr.io): this is for one's own, a company's or this PC's.
func (a *App) RegistryRepos(server, filter string) ([]string, error) {
	var body struct {
		Repositories []string `json:"repositories"`
	}
	if err := registryGet(server, "_catalog?n=1000", "registry:catalog:*", &body); err != nil {
		return nil, err
	}
	out := []string{}
	f := strings.ToLower(strings.TrimSpace(filter))
	for _, r := range body.Repositories {
		if f == "" || strings.Contains(strings.ToLower(r), f) {
			out = append(out, r)
		}
	}
	sort.Strings(out)
	return out, nil
}

// RegistryTags lists an image's tags in any registry, newest-looking
// first (versions sorted high to low, "latest" on top).
func (a *App) RegistryTags(image string) ([]string, error) {
	server, repo := splitRef(image)
	if repo == "" {
		return nil, fmt.Errorf("type the image's name")
	}
	var body struct {
		Tags []string `json:"tags"`
	}
	if err := registryGet(server, repo+"/tags/list?n=1000", "repository:"+repo+":pull", &body); err != nil {
		return nil, err
	}
	tags := append([]string{}, body.Tags...)
	sort.SliceStable(tags, func(i, j int) bool { return tagBefore(tags[i], tags[j]) })
	return tags, nil
}

var tagNum = regexp.MustCompile(`\d+`)

// tagBefore orders tags: latest first, then higher versions before lower,
// signatures and attestations (sha256-…) last.
func tagBefore(x, y string) bool {
	rank := func(t string) int {
		switch {
		case t == "latest":
			return 0
		case strings.HasPrefix(t, "sha256-"):
			return 2
		}
		return 1
	}
	if rx, ry := rank(x), rank(y); rx != ry {
		return rx < ry
	}
	nx, ny := tagNum.FindAllString(x, -1), tagNum.FindAllString(y, -1)
	for i := 0; i < len(nx) && i < len(ny); i++ {
		if len(nx[i]) != len(ny[i]) {
			return len(nx[i]) > len(ny[i])
		}
		if nx[i] != ny[i] {
			return nx[i] > ny[i]
		}
	}
	if len(nx) != len(ny) {
		return len(nx) < len(ny)
	}
	return x < y
}
