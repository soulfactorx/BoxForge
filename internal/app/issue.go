package app

import (
	"runtime"

	"github.com/soulfactorx/boxforge/internal/provision"
	"github.com/soulfactorx/boxforge/internal/version"
)

// IssueInfo is what an issue report says of where BoxForge runs (the
// screen's "issue" window adds what it saw: the place clicked, the recent
// commands, the last error). Nothing in it is private: no paths, names or
// addresses, only kinds and versions.
type IssueInfo struct {
	Version string `json:"version"`
	OS      string `json:"os"`
	Arch    string `json:"arch"`
	// Mode: "desktop" (the app), "server" (boxforge-server, the page seen
	// in a browser elsewhere).
	Mode string `json:"mode"`
	// Engine: the kind of engine chosen ("wsl", "context", "default", …).
	Engine string `json:"engine"`
	// Repo is where the issue goes.
	Repo string `json:"repo"`
}

// IssueRepo is the GitHub repository BoxForge's issues are filed in.
const IssueRepo = "soulfactorx/BoxForge"

// IssueInfo returns what an issue report says of where BoxForge runs.
func (a *App) IssueInfo() IssueInfo {
	mode := "desktop"
	if outbox != "" {
		mode = "server"
	}
	a.emu.RLock()
	t := a.target
	a.emu.RUnlock()
	kind := t.Kind
	switch {
	case kind == "":
		kind = "default"
	case kind == "wsl" && t.Distro == provision.Distro:
		kind = "wsl (BoxForge 엔진)"
	case kind == "wsl":
		kind = "wsl (다른 배포판)"
	}
	return IssueInfo{Version: version.Version, OS: runtime.GOOS, Arch: runtime.GOARCH, Mode: mode, Engine: kind, Repo: IssueRepo}
}
