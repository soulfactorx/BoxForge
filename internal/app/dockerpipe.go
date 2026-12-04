package app

import (
	"context"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/soulfactorx/boxforge/internal/dockercli"
	"github.com/soulfactorx/boxforge/internal/engines"
	"github.com/soulfactorx/boxforge/internal/provision"
)

// The docker command of Windows on BoxForge's engine (internal/dockercli):
// a named pipe only this user can open, a Docker context "boxforge" that
// points at it, and the docker command itself where the PC has none.

// DockerCLI is what the settings screen shows of it.
type DockerCLI struct {
	// Supported: the desktop app on Windows (a server or another system
	// has the engine's own socket to use).
	Supported bool `json:"supported"`
	// Engine: BoxForge's engine (its WSL distribution) is installed.
	Engine bool `json:"engine"`
	On     bool `json:"on"`
	// Serving: the pipe is open; Problem says why it isn't, when on.
	Serving bool   `json:"serving"`
	Problem string `json:"problem"`
	// LastError: why the last docker command that came through the pipe
	// couldn't reach the engine ("" when none did since it opened).
	LastError string `json:"lastError"`
	Pipe      string `json:"pipe"`
	Host      string `json:"host"`
	// Context: the context "boxforge" is there; Current is the one the
	// docker command uses.
	Context  bool                `json:"context"`
	Current  string              `json:"current"`
	Contexts []dockercli.Context `json:"contexts"`
	// CLI is the docker command a terminal would run ("" when none); Ours
	// when it is the one BoxForge installed (BinDir).
	CLI      string `json:"cli"`
	Ours     bool   `json:"ours"`
	BinDir   string `json:"binDir"`
	Versions string `json:"versions"`
	// Files: what "remove" takes away (the ones BoxForge installed).
	Files []string `json:"files"`
}

var dockerPipe struct {
	mu      sync.Mutex
	relay   *dockercli.Relay
	problem string
	lastErr string
}

// pipeSupported: only the desktop app (not the web server, whose users
// are on other machines), on Windows or with a stand-in socket (tests).
func pipeSupported() bool {
	if outbox != "" {
		return false
	}
	return runtime.GOOS == "windows" || os.Getenv("BOXFORGE_DOCKER_PIPE") != ""
}

func ownEngineInstalled() bool {
	if os.Getenv("BOXFORGE_DOCKER_PIPE") != "" {
		return true
	}
	return slices.Contains(engines.Distros(), provision.Distro)
}

// engineDial reaches BoxForge's engine for the pipe: inside its WSL
// distribution, started first if need be. BOXFORGE_DOCKER_PIPE_UPSTREAM
// names an engine socket to use instead (tests).
func engineDial() func(ctx context.Context) (net.Conn, error) {
	if s := os.Getenv("BOXFORGE_DOCKER_PIPE_UPSTREAM"); s != "" {
		return func(ctx context.Context) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", s)
		}
	}
	return engines.EngineDialer(provision.Distro, func(ctx context.Context) error {
		return provision.StartEngine(ctx, provision.Distro)
	})
}

// openPipe opens the pipe when it is on and not open yet.
func openPipe() error {
	dockerPipe.mu.Lock()
	defer dockerPipe.mu.Unlock()
	if dockerPipe.relay != nil {
		return nil
	}
	l, err := dockercli.Listen()
	if err != nil {
		dockerPipe.problem = err.Error()
		return fmt.Errorf("파이프를 열지 못했습니다: %w", err)
	}
	r := &dockercli.Relay{Dial: engineDial(), Failed: func(err error) {
		dockerPipe.mu.Lock()
		dockerPipe.lastErr = time.Now().Format("15:04:05") + " " + err.Error()
		dockerPipe.mu.Unlock()
	}}
	dockerPipe.relay, dockerPipe.problem, dockerPipe.lastErr = r, "", ""
	go func() {
		if err := r.Serve(l); err != nil {
			log.Printf("docker pipe: %v", err)
		}
	}()
	return nil
}

func closePipe() {
	dockerPipe.mu.Lock()
	defer dockerPipe.mu.Unlock()
	if dockerPipe.relay != nil {
		_ = dockerPipe.relay.Close()
		dockerPipe.relay = nil
	}
	if p := os.Getenv("BOXFORGE_DOCKER_PIPE"); p != "" {
		_ = os.Remove(p)
	}
}

// startDockerPipe opens the pipe at start when it was left on. An engine
// removed meanwhile (wsl --unregister) takes its context with it.
func startDockerPipe() {
	if !pipeSupported() || engines.Setting("dockercli.on") != "1" {
		return
	}
	if !ownEngineInstalled() {
		dockerCLIEngineGone()
		return
	}
	if err := openPipe(); err != nil {
		log.Printf("docker pipe: %v", err)
	}
}

// dockerCLIEngineMade connects the docker command to BoxForge's engine
// just installed (the pipe opened, the context "boxforge" written), as
// the switch in Settings does: the engine and its context come together.
func dockerCLIEngineMade() {
	if !pipeSupported() || !ownEngineInstalled() {
		return
	}
	if err := openPipe(); err != nil {
		log.Printf("docker pipe: %v", err)
		return
	}
	if err := dockercli.AddContext(); err != nil {
		log.Printf("docker context: %v", err)
		return
	}
	_ = engines.SetSetting("dockercli.on", "1")
}

// dockerCLIEngineGone takes the docker command's way to BoxForge's engine
// away with the engine (the pipe closed, the context removed; the docker
// command goes back to its default if it used it): a context left
// pointing at nothing only fails.
func dockerCLIEngineGone() {
	if !pipeSupported() {
		return
	}
	closePipe()
	if dockercli.HasContext() {
		if err := dockercli.RemoveContext(dockercli.ContextName); err != nil {
			log.Printf("docker context: %v", err)
		}
	}
	_ = engines.SetSetting("dockercli.on", "")
}

// DockerCLIStatus returns the state of the docker command on BoxForge's engine.
func (a *App) DockerCLIStatus() DockerCLI {
	if !pipeSupported() {
		return DockerCLI{Contexts: []dockercli.Context{}, Files: []string{}}
	}
	dockerPipe.mu.Lock()
	serving, problem, lastErr := dockerPipe.relay != nil, dockerPipe.problem, dockerPipe.lastErr
	dockerPipe.mu.Unlock()
	cli := dockercli.FindCLI()
	ours := dockercli.Ours()
	s := DockerCLI{
		Supported: true,
		Engine:    ownEngineInstalled(),
		On:        engines.Setting("dockercli.on") == "1",
		Serving:   serving,
		Problem:   problem,
		LastError: lastErr,
		Pipe:      dockercli.PipeName,
		Host:      engines.OwnPipeHost(),
		Context:   dockercli.HasContext(),
		Current:   dockercli.Current(),
		Contexts:  dockercli.Contexts(),
		CLI:       cli,
		Ours:      cli != "" && ours != "" && sameFile(cli, ours),
		BinDir:    dockercli.BinDir(),
		Versions:  dockercli.Versions,
		Files:     dockerCLIFiles(),
	}
	if s.Contexts == nil {
		s.Contexts = []dockercli.Context{}
	}
	return s
}

func sameFile(a, b string) bool {
	sa, err1 := os.Stat(a)
	sb, err2 := os.Stat(b)
	return err1 == nil && err2 == nil && os.SameFile(sa, sb)
}

// SetDockerCLI turns the docker command on BoxForge's engine on (the pipe
// opened, the context "boxforge" written) or off (the pipe closed, the
// context removed; the docker command goes back to its default if it was
// the one in use).
func (a *App) SetDockerCLI(on bool) error {
	if !pipeSupported() {
		return fmt.Errorf("Windows의 데스크톱 앱에서만 쓸 수 있습니다")
	}
	if on {
		if !ownEngineInstalled() {
			return fmt.Errorf("BoxForge 엔진이 아직 설치되지 않았습니다. 먼저 엔진을 설치하세요")
		}
		if err := openPipe(); err != nil {
			return err
		}
		if err := dockercli.AddContext(); err != nil {
			return fmt.Errorf("context를 만들지 못했습니다: %w", err)
		}
		return engines.SetSetting("dockercli.on", "1")
	}
	closePipe()
	if dockercli.HasContext() {
		if err := dockercli.RemoveContext(dockercli.ContextName); err != nil {
			return fmt.Errorf("context를 지우지 못했습니다: %w", err)
		}
	}
	return engines.SetSetting("dockercli.on", "")
}

// UseDockerContext makes a context the one the docker command uses
// (`docker context use`).
func (a *App) UseDockerContext(name string) error {
	if !pipeSupported() {
		return fmt.Errorf("Windows의 데스크톱 앱에서만 쓸 수 있습니다")
	}
	found := name == "default"
	for _, c := range dockercli.Contexts() {
		found = found || c.Name == name
	}
	if !found {
		return fmt.Errorf("context %s이(가) 없습니다", name)
	}
	return dockercli.Use(name)
}

// RemoveDockerContext removes a context the docker command has
// (`docker context rm`): one left by an engine that was removed.
func (a *App) RemoveDockerContext(name string) error {
	if !pipeSupported() {
		return fmt.Errorf("Windows의 데스크톱 앱에서만 쓸 수 있습니다")
	}
	if name == dockercli.ContextName {
		return a.SetDockerCLI(false)
	}
	return dockercli.RemoveContext(name)
}

// InstallDockerCLI puts the docker command (Docker CLI, Compose, Buildx)
// into BoxForge's bin folder and on the user's PATH. Each step is sent as
// a "docker-cli" event.
func (a *App) InstallDockerCLI() error {
	if !pipeSupported() || dockercli.BinDir() == "" {
		return fmt.Errorf("Windows의 데스크톱 앱에서만 쓸 수 있습니다")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	say := func(s string) {
		if a.emit != nil {
			a.emit("docker-cli", s)
		}
	}
	if err := dockercli.Install(ctx, say); err != nil {
		say("")
		return err
	}
	say("")
	return nil
}

// UninstallDockerCLI takes away the docker command BoxForge installed.
func (a *App) UninstallDockerCLI() error {
	if !pipeSupported() || dockercli.BinDir() == "" {
		return fmt.Errorf("Windows의 데스크톱 앱에서만 쓸 수 있습니다")
	}
	if dockercli.Ours() == "" {
		return fmt.Errorf("BoxForge가 설치한 docker 명령이 없습니다")
	}
	return dockercli.Uninstall()
}

// dockerCLIFiles is what UninstallDockerCLI removes, for the screen to show.
func dockerCLIFiles() []string {
	dir := dockercli.BinDir()
	if dir == "" {
		return []string{}
	}
	return []string{filepath.Join(dir, "docker.exe"), filepath.Join(dir, "cli-plugins", "docker-compose.exe"), filepath.Join(dir, "cli-plugins", "docker-buildx.exe")}
}
