package app

import (
	"archive/tar"
	"io"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

func TestLocalArchive(t *testing.T) {
	dir := t.TempDir()
	proj := filepath.Join(dir, "proj")
	os.MkdirAll(filepath.Join(proj, "config"), 0o755)
	os.WriteFile(filepath.Join(proj, "compose.yaml"), []byte("services: {}\n"), 0o644)
	os.WriteFile(filepath.Join(proj, "config", "app.conf"), []byte("x=1\n"), 0o644)
	was := localPath
	defer func() { localPath = was }()
	localPath = func(p string) string {
		if p == "/mnt/c/Users/me/proj" {
			return proj
		}
		if p == "/mnt/c/Users/me/proj/compose.yaml" {
			return filepath.Join(proj, "compose.yaml")
		}
		return ""
	}
	read := func(p string) map[string]string {
		rc, err := localArchive(p)
		if err != nil || rc == nil {
			t.Fatalf("localArchive(%s) = %v, %v", p, rc, err)
		}
		defer rc.Close()
		got := map[string]string{}
		tr := tar.NewReader(rc)
		for {
			h, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatal(err)
			}
			b, _ := io.ReadAll(tr)
			got[h.Name] = string(b)
		}
		return got
	}
	// Named from its last name, as the engine names them.
	got := read("/mnt/c/Users/me/proj")
	names := []string{}
	for n := range got {
		names = append(names, n)
	}
	sort.Strings(names)
	want := []string{"proj/", "proj/compose.yaml", "proj/config/", "proj/config/app.conf"}
	if len(names) != len(want) {
		t.Fatalf("entries %v, want %v", names, want)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("entries %v, want %v", names, want)
		}
	}
	if got["proj/config/app.conf"] != "x=1\n" {
		t.Errorf("content %q", got["proj/config/app.conf"])
	}
	if f := read("/mnt/c/Users/me/proj/compose.yaml"); f["compose.yaml"] != "services: {}\n" || len(f) != 1 {
		t.Errorf("one file: %v", f)
	}
	// Not on this PC: the engine is asked instead.
	if rc, err := localArchive("/mnt/c/elsewhere"); rc != nil || err != nil {
		t.Errorf("a path not here gave %v, %v", rc, err)
	}
}
