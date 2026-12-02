package dockercli

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBind(t *testing.T) {
	for in, want := range map[string]string{
		`C:\Users\me\data:/data`:                    "/mnt/c/Users/me/data:/data",
		`c:/work/logs:/logs:ro`:                     "/mnt/c/work/logs:/logs:ro",
		`D:\x y\z:/z:rw,z`:                          "/mnt/d/x y/z:/z:rw,z",
		`\\wsl$\Ubuntu\home\me\app:/app`:            "/home/me/app:/app",
		`\\wsl.localhost\Ubuntu\srv:/srv`:           "/srv:/srv",
		"/home/me/app:/app":                         "/home/me/app:/app",
		"named-volume:/data":                        "named-volume:/data",
		"/var/run/docker.sock:/var/run/docker.sock": "/var/run/docker.sock:/var/run/docker.sock",
	} {
		if got := Bind(in); got != want {
			t.Errorf("Bind(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRewriteCreate(t *testing.T) {
	body := `{"Image":"alpine","Env":["A=C:\\keep"],"HostConfig":{"Binds":["C:\\data:/data","v:/v"],"Mounts":[{"Type":"bind","Source":"C:\\Users\\me\\logs","Target":"/logs"},{"Type":"volume","Source":"C:\\not-a-path","Target":"/x"}],"Memory":0},"Unknown":{"kept":true}}`
	var got struct {
		Env        []string
		HostConfig struct {
			Binds  []string
			Mounts []struct{ Type, Source, Target string }
			Memory *int
		}
		Unknown map[string]bool
	}
	if err := json.Unmarshal(RewriteCreate([]byte(body)), &got); err != nil {
		t.Fatal(err)
	}
	if got.HostConfig.Binds[0] != "/mnt/c/data:/data" || got.HostConfig.Binds[1] != "v:/v" {
		t.Fatalf("binds %q", got.HostConfig.Binds)
	}
	if got.HostConfig.Mounts[0].Source != "/mnt/c/Users/me/logs" || got.HostConfig.Mounts[1].Source != `C:\not-a-path` {
		t.Fatalf("mounts %+v", got.HostConfig.Mounts)
	}
	// What isn't a folder is left alone, and what it doesn't know is kept.
	if got.Env[0] != `A=C:\keep` || !got.Unknown["kept"] || got.HostConfig.Memory == nil {
		t.Fatalf("%+v", got)
	}
	// Nothing to change, or nothing it can read: sent as it came.
	for _, b := range []string{`{"Image":"alpine","HostConfig":{"Binds":["/a:/b"]}}`, `not json`} {
		if string(RewriteCreate([]byte(b))) != b {
			t.Fatalf("changed %s", b)
		}
	}
}

// serve starts a relay on a Unix socket, to an engine dial gives.
func serve(t *testing.T, dial func(ctx context.Context) (net.Conn, error)) string {
	t.Helper()
	sock := filepath.Join(t.TempDir(), "pipe.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	r := &Relay{Dial: dial}
	go r.Serve(l)
	t.Cleanup(func() { r.Close() })
	return sock
}

func TestRelayRewritesCreate(t *testing.T) {
	// An engine that answers each request with the body it got.
	engine := filepath.Join(t.TempDir(), "engine.sock")
	el, err := net.Listen("unix", engine)
	if err != nil {
		t.Fatal(err)
	}
	defer el.Close()
	go http.Serve(el, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("X-Path", r.URL.Path)
		w.Write(b)
	}))
	sock := serve(t, func(ctx context.Context) (net.Conn, error) { return net.Dial("unix", engine) })
	c := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return net.Dial("unix", sock) }}}
	for _, path := range []string{"/v1.47/containers/create?name=x", "/containers/create", "/v1.47/images/create"} {
		res, err := c.Post("http://docker"+path, "application/json", strings.NewReader(`{"HostConfig":{"Binds":["C:\\data:/data"]}}`))
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		want := `/mnt/c/data:/data`
		if strings.Contains(path, "images") {
			want = `C:\\data:/data` // only a container's folders are changed
		}
		if !strings.Contains(string(b), want) {
			t.Fatalf("%s: %s", path, b)
		}
	}
	// A body sent in chunks (length unknown) is read whole.
	req, _ := http.NewRequest("POST", "http://docker/containers/create", io.MultiReader(strings.NewReader(`{"HostConfig":`), strings.NewReader(`{"Binds":["D:\\x:/x"]}}`)))
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if !strings.Contains(string(b), "/mnt/d/x:/x") {
		t.Fatalf("chunked: %s", b)
	}
}

func TestRelayEngineDown(t *testing.T) {
	sock := serve(t, func(ctx context.Context) (net.Conn, error) { return nil, io.ErrUnexpectedEOF })
	c, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	io.WriteString(c, "GET /_ping HTTP/1.1\r\nHost: docker\r\n\r\n")
	res, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 503 {
		t.Fatalf("%d", res.StatusCode)
	}
}

// An engine that ends the connection without a word (dial-stdio with no
// engine behind it): the client is told why, not left with EOF; and one
// that only opens and closes the pipe doesn't reach the engine at all.
func TestRelayEngineSilent(t *testing.T) {
	dials := 0
	var failed error
	sock := filepath.Join(t.TempDir(), "pipe.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	r := &Relay{Dial: func(ctx context.Context) (net.Conn, error) {
		dials++
		a, b := net.Pipe()
		go func() { io.Copy(io.Discard, b) }()
		go func() { time.Sleep(50 * time.Millisecond); a.Close(); b.Close() }()
		return &silent{a}, nil
	}, Failed: func(err error) { failed = err }}
	go r.Serve(l)
	defer r.Close()
	probe, _ := net.Dial("unix", sock)
	probe.Close()
	time.Sleep(100 * time.Millisecond)
	if dials != 0 {
		t.Fatal("a probe reached the engine")
	}
	c, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	io.WriteString(c, "GET /_ping HTTP/1.1\r\nHost: docker\r\n\r\n")
	res, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	if res.StatusCode != 503 || !strings.Contains(string(b), "Cannot connect to the Docker daemon") || failed == nil {
		t.Fatalf("%d %s %v", res.StatusCode, b, failed)
	}
}

// silent is a connection whose end comes with the reason dial-stdio gives.
type silent struct{ net.Conn }

func (s *silent) Read(p []byte) (int, error) {
	n, err := s.Conn.Read(p)
	if err != nil && n == 0 {
		return 0, errors.New("Cannot connect to the Docker daemon at unix:///var/run/docker.sock")
	}
	return n, err
}

// The docker command through the relay to a real engine: lists, a
// container run with its output streamed back (attach takes the
// connection over), input piped in, logs.
func TestRelayRealDocker(t *testing.T) {
	if _, err := exec.LookPath("docker"); err != nil {
		t.Skip("no docker command")
	}
	engine := "/var/run/docker.sock"
	if _, err := os.Stat(engine); err != nil {
		t.Skip("no engine socket")
	}
	image := os.Getenv("E2E_ALPINE")
	if image == "" {
		image = "alpine:3"
	}
	if exec.Command("docker", "image", "inspect", image).Run() != nil {
		t.Skip(image + " is not here")
	}
	sock := serve(t, func(ctx context.Context) (net.Conn, error) { return net.Dial("unix", engine) })
	docker := func(stdin string, args ...string) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "docker", append([]string{"-H", "unix://" + sock}, args...)...)
		cmd.Stdin = strings.NewReader(stdin)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("docker %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	if v := docker("", "version", "--format", "{{.Server.Version}}"); v == "" {
		t.Fatal("no version")
	}
	docker("", "ps", "-a")
	if out := docker("", "run", "--rm", image, "echo", "through the pipe"); out != "through the pipe" {
		t.Fatalf("run: %q", out)
	}
	if out := docker("from stdin\n", "run", "--rm", "-i", image, "cat"); out != "from stdin" {
		t.Fatalf("stdin: %q", out)
	}
	name := "bfe2e-pipe-" + strings.ReplaceAll(t.Name(), "/", "-")
	exec.Command("docker", "rm", "-f", name).Run()
	defer exec.Command("docker", "rm", "-f", name).Run()
	docker("", "run", "-d", "--name", strings.ToLower(name), image, "sh", "-c", "echo logged; sleep 30")
	time.Sleep(time.Second)
	if out := docker("", "logs", strings.ToLower(name)); out != "logged" {
		t.Fatalf("logs: %q", out)
	}
	if out := docker("", "exec", strings.ToLower(name), "echo", "exec ok"); out != "exec ok" {
		t.Fatalf("exec: %q", out)
	}
	docker("", "rm", "-f", strings.ToLower(name))
}

func TestEditPath(t *testing.T) {
	dir := `C:\Users\me\AppData\Local\BoxForge\bin`
	if got := EditPath(`C:\a;%USERPROFILE%\b`, dir, true); got != `C:\a;%USERPROFILE%\b;`+dir {
		t.Fatal(got)
	}
	if got := EditPath(`C:\a;`+strings.ToLower(dir)+`\;C:\b`, dir, false); got != `C:\a;C:\b` {
		t.Fatal(got)
	}
	if got := EditPath(`C:\a;`+dir, dir, true); got != `C:\a;`+dir {
		t.Fatal(got)
	}
}
