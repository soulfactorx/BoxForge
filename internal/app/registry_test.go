package app

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSplitRef(t *testing.T) {
	for in, want := range map[string]string{
		"nginx":                         "docker.io library/nginx",
		"nginx:1.27":                    "docker.io library/nginx",
		"bitnami/redis:7":               "docker.io bitnami/redis",
		"ghcr.io/org/app:v1":            "ghcr.io org/app",
		"localhost:5000/team/api":       "localhost:5000 team/api",
		"reg.local:5000/a/b:1@sha256:x": "reg.local:5000 a/b",
	} {
		s, r := splitRef(in)
		if got := s + " " + r; got != want {
			t.Errorf("%s: %s, want %s", in, got, want)
		}
	}
}

func TestTagOrder(t *testing.T) {
	tags := []string{"1.9", "sha256-abc.sig", "1.10", "latest", "1.10-alpine", "2"}
	sorted := append([]string{}, tags...)
	for i := range sorted {
		for j := i + 1; j < len(sorted); j++ {
			if tagBefore(sorted[j], sorted[i]) {
				sorted[i], sorted[j] = sorted[j], sorted[i]
			}
		}
	}
	if got := strings.Join(sorted, " "); got != "latest 2 1.10 1.10-alpine 1.9 sha256-abc.sig" {
		t.Fatal(got)
	}
}

// A registry that wants a token, which it gives for the password kept by
// "docker login".
func TestRegistryWithToken(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/token":
			u, p, ok := r.BasicAuth()
			if !ok || u != "me" || p != "pw" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			fmt.Fprintf(w, `{"token":"t-%s"}`, r.URL.Query().Get("scope"))
		case r.Header.Get("Authorization") == "":
			w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer realm="%s/token",service="test"`, srv.URL))
			w.WriteHeader(http.StatusUnauthorized)
		case r.URL.Path == "/v2/_catalog" && r.Header.Get("Authorization") == "Bearer t-registry:catalog:*":
			fmt.Fprint(w, `{"repositories":["team/web","team/api","base/alpine"]}`)
		case r.URL.Path == "/v2/team/api/tags/list" && r.Header.Get("Authorization") == "Bearer t-repository:team/api:pull":
			fmt.Fprint(w, `{"name":"team/api","tags":["1.0","latest","1.2"]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	host := strings.TrimPrefix(srv.URL, "http://")
	a := &App{}

	// Not signed in: it says so.
	t.Setenv("DOCKER_CONFIG", t.TempDir())
	if _, err := a.RegistryRepos(host, ""); err == nil || !strings.Contains(err.Error(), "sign in") {
		t.Fatalf("without a sign-in: %v", err)
	}

	dir := t.TempDir()
	auth := base64.StdEncoding.EncodeToString([]byte("me:pw"))
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(fmt.Sprintf(`{"auths":{%q:{"auth":%q}}}`, host, auth)), 0o600)
	t.Setenv("DOCKER_CONFIG", dir)
	repos, err := a.RegistryRepos(host, "team")
	if err != nil || strings.Join(repos, ",") != "team/api,team/web" {
		t.Fatalf("repos: %v %v", repos, err)
	}
	tags, err := a.RegistryTags(host + "/team/api:1.0")
	if err != nil || strings.Join(tags, ",") != "latest,1.2,1.0" {
		t.Fatalf("tags: %v %v", tags, err)
	}
	if _, err := a.RegistryTags(host + "/team/none"); err == nil {
		t.Fatal("a missing image should be an error")
	}
}

// Passwords never go in the clear to another machine.
func TestRegistryKeepsPasswordsOffPlainHTTP(t *testing.T) {
	if loopback("reg.example.com:5000") || !loopback("127.0.0.1:5000") || !loopback("localhost") {
		t.Fatal("loopback")
	}
}
