package docker

import (
	"context"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"os"
	"os/exec"
	"strings"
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

// TestOutputInAStoppedContainerLive: a command made while the container ran,
// started after it stopped, gets a 409 from the engine and nothing else. It
// says whether the container is coming back (a cluster's k3s restarting
// itself: the caller waits and tries again) or stopped.
// Set BOXFORGE_DOCKER_IMAGE (any image with sh and sleep) to run it.
func TestOutputInAStoppedContainerLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	c := rt.Containers().(containers)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for _, k := range []struct {
		restart string
		then    []string
		want    string
	}{
		{"no", []string{"stop", "-t", "0"}, "is not running"},
		{"always", []string{"restart", "-t", "0"}, "is restarting, wait until"},
		{"no", []string{"pause"}, "is paused"},
	} {
		_ = exec.Command("docker", "rm", "-f", "bfk-409").Run()
		if out, err := exec.Command("docker", "run", "-d", "--restart", k.restart, "--name", "bfk-409", img, "sleep", "600").CombinedOutput(); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
		created, err := c.cli.ContainerExecCreate(ctx, "bfk-409", container.ExecOptions{Cmd: []string{"true"}, AttachStdout: true})
		if err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("docker", append(k.then, "bfk-409")...).CombinedOutput(); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
		_, err = c.cli.ContainerExecAttach(ctx, created.ID, container.ExecAttachOptions{})
		if err == nil {
			t.Fatalf("%s: the command started", k.then)
		}
		if got := c.notRunning(ctx, "bfk-409", err).Error(); !strings.Contains(got, k.want) {
			t.Errorf("%s: %q, want %q", k.then, got, k.want)
		}
	}
	_ = exec.Command("docker", "rm", "-f", "bfk-409").Run()
}

// TestOutputCutByARestartLive: a command running when its container
// restarts goes with it; the engine then knows no such command. That is the
// container coming back (the caller waits and tries again), or stopped, not
// an error of its own. Set BOXFORGE_DOCKER_IMAGE (any image with sh and
// sleep) to run it.
func TestOutputCutByARestartLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	c := rt.Containers().(containers)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	for _, k := range []struct {
		restart string
		then    []string
		want    string
	}{
		{"always", []string{"restart", "-t", "0"}, "is restarting, wait until"},
		{"no", []string{"stop", "-t", "0"}, "is not running"},
	} {
		_ = exec.Command("docker", "rm", "-f", "bfk-cut").Run()
		if out, err := exec.Command("docker", "run", "-d", "--restart", k.restart, "--name", "bfk-cut", img, "sleep", "600").CombinedOutput(); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
		go func(then []string) {
			time.Sleep(2 * time.Second)
			_ = exec.Command("docker", append(then, "bfk-cut")...).Run()
		}(k.then)
		_, _, code, err := c.Output(ctx, "bfk-cut", []string{"sleep", "30"}, nil)
		if err == nil {
			t.Fatalf("%s: ended with code %d, no error", k.then, code)
		}
		if !strings.Contains(err.Error(), k.want) {
			t.Errorf("%s: %q, want %q", k.then, err, k.want)
		}
	}
	// A command killed on its own, its container running on: its code.
	_ = exec.Command("docker", "rm", "-f", "bfk-cut").Run()
	if out, err := exec.Command("docker", "run", "-d", "--name", "bfk-cut", img, "sleep", "600").CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	if _, _, code, err := c.Output(ctx, "bfk-cut", []string{"sh", "-c", "kill -9 $$"}, nil); err != nil || code != 137 {
		t.Errorf("killed on its own: code %d, %v", code, err)
	}
	_ = exec.Command("docker", "rm", "-f", "bfk-cut").Run()
}
