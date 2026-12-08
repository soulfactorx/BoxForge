package desktop

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// FixPath gives BoxForge the command folders a terminal has. An app opened
// from the Dock (macOS), or from a desktop's menu, gets only the system's
// folders: docker, docker compose, colima (and the limactl it calls) are in
// Homebrew's, which a terminal adds in the login shell's profile. Taken
// from the login shell, else the usual folders that are there.
func FixPath() {
	if runtime.GOOS == "windows" {
		return
	}
	have := filepath.SplitList(os.Getenv("PATH"))
	seen := map[string]bool{}
	for _, d := range have {
		seen[d] = true
	}
	var more []string
	add := func(d string) {
		if d == "" || seen[d] || !filepath.IsAbs(d) {
			return
		}
		if st, err := os.Stat(d); err != nil || !st.IsDir() {
			return
		}
		seen[d] = true
		more = append(more, d)
	}
	for _, d := range filepath.SplitList(loginPath()) {
		add(d)
	}
	home, _ := os.UserHomeDir()
	for _, d := range []string{"/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin", "/opt/local/bin", filepath.Join(home, ".docker", "bin"), filepath.Join(home, ".local", "bin"), filepath.Join(home, ".rd", "bin")} {
		if home == "" && !strings.HasPrefix(d, "/opt") && !strings.HasPrefix(d, "/usr") {
			continue
		}
		add(d)
	}
	if len(more) > 0 {
		_ = os.Setenv("PATH", strings.Join(append(have, more...), string(os.PathListSeparator)))
	}
}

// loginPath is the PATH the user's login shell sets up, or "" when it
// doesn't answer in a moment.
func loginPath() string {
	shell := os.Getenv("SHELL")
	if shell == "" || !filepath.IsAbs(shell) {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	const mark = "__BOXFORGE_PATH__"
	out, err := exec.CommandContext(ctx, shell, "-l", "-c", "printf '"+mark+"%s' \"$PATH\"").Output()
	if err != nil {
		return ""
	}
	s := string(out)
	if i := strings.LastIndex(s, mark); i >= 0 {
		return strings.TrimSpace(s[i+len(mark):])
	}
	return ""
}
