//go:build !windows

package provision

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A stand-in colima: two profiles, the default running; fstrim shrinks
// the data disk as the Mac would.
func TestColimaDisks(t *testing.T) {
	if _, err := exec.LookPath("fallocate"); err != nil {
		t.Skip("no fallocate")
	}
	dir := t.TempDir()
	home := filepath.Join(dir, "colima")
	data := filepath.Join(home, "_lima", "_disks", "colima", "datadisk")
	for _, p := range []string{filepath.Dir(data), filepath.Join(home, "_lima", "colima"), filepath.Join(home, "_lima", "colima-work")} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	run := func(args ...string) {
		if out, err := exec.Command(args[0], args[1:]...).CombinedOutput(); err != nil {
			t.Fatal(string(out), err)
		}
	}
	run("fallocate", "-l", "40M", data)
	run("fallocate", "-l", "10M", filepath.Join(home, "_lima", "colima", "diffdisk"))
	run("fallocate", "-l", "5M", filepath.Join(home, "_lima", "colima-work", "diffdisk"))
	if err := os.WriteFile(filepath.Join(home, "_lima", "colima", "serial.log"), make([]byte, 1<<20), 0o644); err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(dir, "calls")
	fake := filepath.Join(dir, "colima-bin")
	script := `#!/bin/sh
echo "$*" >> ` + calls + `
case "$1" in
  list) echo '{"name":"default","status":"Running","arch":"aarch64","cpus":2,"memory":2147483648,"disk":107374182400,"runtime":"docker"}'
        echo '{"name":"work","status":"Stopped","arch":"aarch64","cpus":2,"memory":2147483648,"disk":64424509440,"runtime":"docker"}' ;;
  stop|start) ;;
  ssh) rm -f ` + data + `; fallocate -l 15M ` + data + `; echo "/mnt/lima-colima: 25 MiB (26214400 bytes) trimmed on /dev/vdb" ;;
esac
`
	if err := os.WriteFile(fake, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BOXFORGE_COLIMA", fake)
	t.Setenv("COLIMA_HOME", home)

	disks := ColimaDisks(context.Background())
	if len(disks) != 2 || disks[0].Profile != "default" || !disks[0].Running || disks[1].Running {
		t.Fatalf("%+v", disks)
	}
	if mb := disks[0].Bytes >> 20; mb != 50 || len(disks[0].Files) != 2 || disks[0].Max != 100<<30 {
		t.Fatalf("%d MB, %v, %d", mb, disks[0].Files, disks[0].Max)
	}
	if _, err := CompactColima(context.Background(), "work", func(string) {}); err == nil || !strings.Contains(err.Error(), "꺼져") {
		t.Fatal(err)
	}
	res, err := CompactColima(context.Background(), "default", func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	if res.Before>>20 != 50 || res.After>>20 != 25 || !strings.Contains(res.Trim, "25 MiB") {
		t.Fatalf("%+v", res)
	}
	said, _ := os.ReadFile(calls)
	if !strings.Contains(string(said), "ssh -p default -- sudo fstrim -av") {
		t.Fatal(string(said))
	}

	if err := ResizeColima(context.Background(), "default", 50, func(string) {}); err == nil || !strings.Contains(err.Error(), "늘릴 수만") {
		t.Fatal(err)
	}
	if err := ResizeColima(context.Background(), "default", 150, func(string) {}); err != nil {
		t.Fatal(err)
	}
	said, _ = os.ReadFile(calls)
	if !strings.Contains(string(said), "stop -p default\nstart -p default --disk 150") {
		t.Fatal(string(said))
	}
}
