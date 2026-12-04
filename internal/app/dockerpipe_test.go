package app

import (
	"path/filepath"
	"testing"

	"github.com/soulfactorx/boxforge/internal/dockercli"
	"github.com/soulfactorx/boxforge/internal/engines"
)

func TestDockerCLIFollowsTheEngine(t *testing.T) {
	// The docker command's context "boxforge" comes with BoxForge's engine
	// when it is installed and goes with it when it is removed.
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, "config"))
	t.Setenv("DOCKER_CONFIG", filepath.Join(dir, "docker"))
	t.Setenv("BOXFORGE_DOCKER_PIPE", filepath.Join(dir, "pipe.sock"))
	defer closePipe()

	dockerCLIEngineMade()
	if !dockercli.HasContext() || engines.Setting("dockercli.on") != "1" {
		t.Fatal("no context after the engine was made")
	}
	if err := dockercli.Use(dockercli.ContextName); err != nil {
		t.Fatal(err)
	}
	dockerCLIEngineGone()
	if dockercli.HasContext() || engines.Setting("dockercli.on") != "" {
		t.Fatal("the context outlived the engine")
	}
	if dockercli.Current() != "default" {
		t.Fatal("the docker command still uses the removed context:", dockercli.Current())
	}
}
