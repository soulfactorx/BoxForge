//go:build !windows

package dockercli

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// SetUserPath stands in for Windows' user PATH: BOXFORGE_USER_PATH_FILE
// names a file that holds it (tests). Elsewhere there is nothing to do.
func SetUserPath(dir string, on bool) error {
	f := os.Getenv("BOXFORGE_USER_PATH_FILE")
	if f == "" {
		return errors.New("only on Windows")
	}
	b, _ := os.ReadFile(f)
	return os.WriteFile(f, []byte(EditPath(strings.TrimSpace(string(b)), dir, on)), 0o644)
}

func searchPath() []string {
	var out []string
	if f := os.Getenv("BOXFORGE_USER_PATH_FILE"); f != "" {
		b, _ := os.ReadFile(f)
		for _, d := range strings.Split(strings.TrimSpace(string(b)), ";") {
			if d != "" {
				out = append(out, d)
			}
		}
	}
	return append(out, filepath.SplitList(os.Getenv("PATH"))...)
}
