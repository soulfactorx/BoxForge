package docker

import (
	"context"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"os"
	"os/exec"
	"testing"
	"time"
)

// TestOutputEndsWithTheCommandLive: a command that closes its output and
// goes on (as when the engine cuts the output short) is not taken to have
// ended, with code 0, when the output does: its own code is read when it ends.
// Set BOXFORGE_DOCKER_IMAGE (any image with sh and sleep) to run it.
func TestOutputEndsWithTheCommandLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	_ = exec.Command("docker", "rm", "-f", "bfk-out").Run()
	if out, err := exec.Command("docker", "run", "-d", "--name", "bfk-out", img, "sleep", "600").CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	t.Cleanup(func() { _ = exec.Command("docker", "rm", "-f", "bfk-out").Run() })
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, stdin := range [][]byte{nil, []byte("x")} {
		out, _, code, err := rt.Containers().Output(ctx, "bfk-out", []string{"sh", "-c", "echo said; exec >&- 2>&- <&-; sleep 2; exit 3"}, stdin)
		if err != nil || code != 3 || out != "said\n" {
			t.Fatalf("stdin %q: %q, code %d, %v", stdin, out, code, err)
		}
	}
}

func TestWindowsBinds(t *testing.T) {
	host := &container.HostConfig{
		Binds:  []string{"C:/Users/me/apps:/app/apps:rw", `d:\data\x:/x`, "vol:/v", "/srv:/srv:ro"},
		Mounts: []mount.Mount{{Type: mount.TypeBind, Source: `E:\logs`, Target: "/logs"}, {Type: mount.TypeVolume, Source: "C"}},
	}
	if !windowsSources(host) {
		t.Fatal("no Windows source seen")
	}
	moved := toEnginePaths(host)
	want := []string{"/mnt/c/Users/me/apps:/app/apps:rw", "/mnt/d/data/x:/x", "vol:/v", "/srv:/srv:ro"}
	for i, b := range host.Binds {
		if b != want[i] {
			t.Errorf("bind %d: %q, want %q", i, b, want[i])
		}
	}
	if host.Mounts[0].Source != "/mnt/e/logs" || host.Mounts[1].Source != "C" {
		t.Errorf("mounts %+v", host.Mounts)
	}
	if moved["C:/Users/me/apps"] != "/mnt/c/Users/me/apps" || len(moved) != 3 {
		t.Errorf("moved %v", moved)
	}
	if windowsSources(&container.HostConfig{Binds: []string{"/a:/b", "v:/c"}}) {
		t.Error("a Linux bind taken for Windows'")
	}
}
