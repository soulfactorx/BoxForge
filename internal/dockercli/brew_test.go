package dockercli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFindBrewPlugins(t *testing.T) {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "docker")
	plugins := filepath.Join(dir, "brew", "cli-plugins")
	if err := os.MkdirAll(cfg, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfg, "config.json"), []byte(`{"auths":{"x":{}},"currentContext":"colima"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_CONFIG", cfg)
	old := brewPluginDirs
	brewPluginDirs = []string{plugins}
	defer func() { brewPluginDirs = old }()

	if got, err := FindBrewPlugins(); got != "" || err != nil {
		t.Fatal("added a folder without compose:", got, err)
	}
	if err := os.MkdirAll(plugins, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(plugins, "docker-compose"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got, err := FindBrewPlugins(); got != plugins || err != nil {
		t.Fatal(got, err)
	}
	b, _ := os.ReadFile(filepath.Join(cfg, "config.json"))
	if !strings.Contains(string(b), "cliPluginsExtraDirs") || !strings.Contains(string(b), `"currentContext": "colima"`) || !strings.Contains(string(b), "auths") {
		t.Fatal(string(b))
	}
	if got, _ := FindBrewPlugins(); got != "" {
		t.Fatal("added twice")
	}
}
