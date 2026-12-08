package dockercli

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/soulfactorx/boxforge/internal/engines"
)

// ContextName is the Docker context that points at BoxForge's pipe.
const ContextName = "boxforge"

// Context is one Docker context of the docker command.
type Context struct {
	Name    string `json:"name"`
	Host    string `json:"host"`
	Current bool   `json:"current"`
	// Gone: the program that served it is not there (its pipe or socket
	// answers no one), a context left behind by an engine removed.
	Gone bool `json:"gone"`
}

// metaDir is where the docker command keeps a context: a folder named by
// the SHA-256 of the context's name.
func metaDir(name string) string {
	return filepath.Join(engines.DockerDir(), "contexts", "meta", nameHash(name))
}

func nameHash(name string) string {
	sum := sha256.Sum256([]byte(name))
	return hex.EncodeToString(sum[:])
}

// AddContext writes the context "boxforge", as
// `docker context create boxforge --docker host=npipe:////./pipe/boxforge`
// would: the same file, so there need be no docker command yet.
func AddContext() error {
	dir := metaDir(ContextName)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	meta := map[string]any{
		"Name":      ContextName,
		"Metadata":  map[string]any{"Description": "BoxForge (WSL2)"},
		"Endpoints": map[string]any{"docker": map[string]any{"Host": engines.OwnPipeHost(), "SkipTLSVerify": false}},
	}
	b, _ := json.Marshal(meta)
	return os.WriteFile(filepath.Join(dir, "meta.json"), b, 0o644)
}

// RemoveContext removes a context (`docker context rm`), and when it was
// the one in use, the docker command goes back to its default.
func RemoveContext(name string) error {
	if name == "" || name == "default" {
		return errors.New("the default context can't be removed")
	}
	if Current() == name {
		if err := Use("default"); err != nil {
			return err
		}
	}
	if err := os.RemoveAll(metaDir(name)); err != nil {
		return err
	}
	return os.RemoveAll(filepath.Join(engines.DockerDir(), "contexts", "tls", nameHash(name)))
}

// Contexts lists the docker command's contexts, its own "default" first.
func Contexts() []Context {
	cur := Current()
	out := []Context{{Name: "default", Current: cur == "default"}}
	metas, _ := filepath.Glob(filepath.Join(engines.DockerDir(), "contexts", "meta", "*", "meta.json"))
	var more []Context
	for _, f := range metas {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var m struct {
			Name      string
			Endpoints map[string]struct{ Host string }
		}
		if json.Unmarshal(b, &m) != nil || m.Name == "" {
			continue
		}
		c := Context{Name: m.Name, Host: m.Endpoints["docker"].Host, Current: m.Name == cur}
		c.Gone = gone(c.Host)
		more = append(more, c)
	}
	sort.Slice(more, func(i, j int) bool { return more[i].Name < more[j].Name })
	return append(out, more...)
}

// gone tells whether a context's engine is known not to be there: only a
// pipe or a socket on this PC can be asked so (another machine's can't).
func gone(host string) bool {
	switch {
	case strings.HasPrefix(host, "npipe://"):
		// npipe:////./pipe/kiri is \\.\pipe\kiri.
		return !PipeAnswers(strings.ReplaceAll(strings.TrimPrefix(host, "npipe://"), "/", `\`))
	case strings.HasPrefix(host, "unix://"):
		p := strings.TrimPrefix(host, "unix://")
		if _, err := os.Stat(p); err != nil {
			return true
		}
		return !PipeAnswers(p)
	}
	return false
}

// HasContext tells whether the context "boxforge" is there and points at
// BoxForge's pipe.
func HasContext() bool {
	b, err := os.ReadFile(filepath.Join(metaDir(ContextName), "meta.json"))
	if err != nil {
		return false
	}
	var m struct {
		Endpoints map[string]struct{ Host string }
	}
	return json.Unmarshal(b, &m) == nil && m.Endpoints["docker"].Host == engines.OwnPipeHost()
}

// Current is the context the docker command uses: DOCKER_CONTEXT, else
// the one in config.json, else "default".
func Current() string {
	if c := os.Getenv("DOCKER_CONTEXT"); c != "" {
		return c
	}
	cfg, _ := readConfig()
	if c, _ := cfg["currentContext"].(string); c != "" {
		return c
	}
	return "default"
}

// Use makes a context the one the docker command uses (`docker context
// use`): written into config.json, the rest of which is kept.
func Use(name string) error {
	cfg, err := readConfig()
	if err != nil {
		return err
	}
	if name == "" || name == "default" {
		delete(cfg, "currentContext")
	} else {
		cfg["currentContext"] = name
	}
	return writeConfig(cfg)
}

// AddPluginDir has the docker command look for its plugins (compose,
// buildx) in dir too, or no more when on is false.
func AddPluginDir(dir string, on bool) error {
	cfg, err := readConfig()
	if err != nil {
		return err
	}
	var dirs []string
	if list, ok := cfg["cliPluginsExtraDirs"].([]any); ok {
		for _, d := range list {
			if s, ok := d.(string); ok && !strings.EqualFold(s, dir) {
				dirs = append(dirs, s)
			}
		}
	}
	if on {
		dirs = append(dirs, dir)
	}
	if len(dirs) == 0 {
		delete(cfg, "cliPluginsExtraDirs")
	} else {
		cfg["cliPluginsExtraDirs"] = dirs
	}
	return writeConfig(cfg)
}

func configPath() string { return filepath.Join(engines.DockerDir(), "config.json") }

// readConfig reads config.json as it is, whatever it holds besides what
// is changed here (credentials helpers, proxies, …).
func readConfig() (map[string]any, error) {
	cfg := map[string]any{}
	b, err := os.ReadFile(configPath())
	if errors.Is(err, os.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return nil, err
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		return cfg, nil
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return nil, errors.New("the docker command's config.json can't be read: " + err.Error())
	}
	return cfg, nil
}

func writeConfig(cfg map[string]any) error {
	if err := os.MkdirAll(engines.DockerDir(), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(cfg, "", "\t")
	if err != nil {
		return err
	}
	tmp := configPath() + ".boxforge-tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, configPath())
}

// brewPluginDirs are where Homebrew puts the docker command's plugins
// (compose, buildx) on a Mac with Apple silicon: the docker command doesn't
// look there unless told to (Homebrew says to add it by hand).
var brewPluginDirs = []string{"/opt/homebrew/lib/docker/cli-plugins"}

// FindBrewPlugins has the docker command look in Homebrew's plugin folder
// when compose is there and the folder isn't known yet. It returns the
// folder it added, or "".
func FindBrewPlugins() (string, error) {
	cfg, err := readConfig()
	if err != nil {
		return "", err
	}
	known := map[string]bool{}
	if list, ok := cfg["cliPluginsExtraDirs"].([]any); ok {
		for _, d := range list {
			if s, ok := d.(string); ok {
				known[s] = true
			}
		}
	}
	for _, dir := range brewPluginDirs {
		if known[dir] {
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, "docker-compose")); err != nil {
			continue
		}
		return dir, AddPluginDir(dir, true)
	}
	return "", nil
}
