package docker

import (
	"context"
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
