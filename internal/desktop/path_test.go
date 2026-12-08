//go:build !windows

package desktop

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFixPath(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "brew", "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	shell := filepath.Join(dir, "sh")
	// A login shell whose profile talks before the PATH comes.
	if err := os.WriteFile(shell, []byte("#!/bin/sh\necho 'welcome'\nPATH=/usr/bin:"+bin+" exec /bin/sh \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SHELL", shell)
	t.Setenv("PATH", "/usr/bin:/bin")
	FixPath()
	p := os.Getenv("PATH")
	if !strings.HasPrefix(p, "/usr/bin:/bin:") || !strings.Contains(p, bin) || strings.Count(p, "/usr/bin:") != 1 {
		t.Fatal(p)
	}
}
