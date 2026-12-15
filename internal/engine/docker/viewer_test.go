package docker

import (
	"context"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"

	"github.com/soulfactorx/boxforge/internal/engine"
)

// TestStoppedFilesLive: a stopped container's folders are listed from a
// copy of it (its own files and its volume's), not from archives of all
// below them; the copy is not shown and goes with the container.
func TestStoppedFilesLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	clean := func() {
		_ = exec.Command("docker", "rm", "-f", "bfk-stopped").Run()
		_ = exec.Command("docker", "volume", "rm", "-f", "bfk-stopped-v").Run()
	}
	clean()
	t.Cleanup(clean)
	if out, err := exec.Command("docker", "run", "--name", "bfk-stopped", "-v", "bfk-stopped-v:/data", img, "sh", "-c", "echo x > /made-here.txt; echo y > /data/in-volume.txt; exit 3").CombinedOutput(); err == nil || !strings.Contains(err.Error(), "3") {
		t.Fatalf("%v %s", err, out)
	}
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	names := func(dir string) []string {
		list, err := rt.Containers().Files(ctx, "bfk-stopped", dir)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, e := range list {
			out = append(out, e.Name)
		}
		return out
	}
	if root := names("/"); !slices.Contains(root, "made-here.txt") || !slices.Contains(root, "etc") {
		t.Fatalf("/: %v", root)
	}
	if data := names("/data"); !slices.Contains(data, "in-volume.txt") {
		t.Fatalf("/data: %v", data)
	}
	// listed from the copy, which is BoxForge's: hidden, its image too
	v, _ := exec.Command("docker", "ps", "-q", "--filter", "label="+viewerLabel).Output()
	if strings.TrimSpace(string(v)) == "" {
		t.Fatal("no copy was made")
	}
	cs, _ := rt.Containers().List(ctx)
	for _, c := range cs {
		if strings.HasPrefix(c.Name, engine.HelperPrefix+"view-") && !c.System {
			t.Fatalf("copy shown: %+v", c)
		}
	}
	ims, _ := rt.Images().List(ctx)
	for _, im := range ims {
		if out, _ := exec.Command("docker", "image", "inspect", "-f", "{{index .Config.Labels \""+viewerLabel+"\"}}", im.ID).Output(); strings.TrimSpace(string(out)) != "" {
			t.Fatalf("copy's image shown: %s", im.ID)
		}
	}
	// removed with its volumes, the copy goes first
	if err := rt.Containers().Remove(ctx, "bfk-stopped", true, false); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("docker", "volume", "rm", "bfk-stopped-v").CombinedOutput(); err != nil {
		t.Fatalf("volume still held: %s", out)
	}
	if v, _ := exec.Command("docker", "ps", "-aq", "--filter", "label="+viewerLabel).Output(); strings.TrimSpace(string(v)) != "" {
		t.Fatalf("copy left: %s", v)
	}
}
