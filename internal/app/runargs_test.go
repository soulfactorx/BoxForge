package app

import (
	"strings"
	"testing"

	"github.com/soulfactorx/boxforge/internal/engine"
)

func TestRunArgs(t *testing.T) {
	spec := engine.RunSpec{
		Image: "nginx:1.27", Name: "web", Interactive: true, Network: "back",
		Ports:   []engine.PortSpec{{Host: 8080, Container: 80}, {Host: 53, Container: 53, Proto: "udp", IP: "127.0.0.1"}},
		Mounts:  []engine.MountSpec{{Source: `C:\data`, Target: "/data"}},
		Env:     []string{"A=1"},
		Restart: "always",
		Labels:  map[string]string{"b": "2", "a": "1"},
		Options: []string{"--memory", "2g", "--cap-add", "NET_ADMIN"},
		Command: []string{"nginx", "-g", "daemon off;"},
	}
	got, err := runArgs(spec, func(p string) string { return "/mnt/c/data" })
	if err != nil {
		t.Fatal(err)
	}
	want := "run -d -it --name web --network back -p 8080:80 -p 127.0.0.1:53:53/udp -v /mnt/c/data:/data -e A=1 --restart always --label a=1 --label b=2 --memory 2g --cap-add NET_ADMIN nginx:1.27 nginx -g daemon off;"
	if strings.Join(got, " ") != want {
		t.Fatalf("%s\nwant %s", strings.Join(got, " "), want)
	}
	// A network among the options (kept of a remade one) stands for the form's.
	spec.Options = []string{"--network", "name=back,alias=api"}
	got, _ = runArgs(spec, func(p string) string { return p })
	if j := strings.Join(got, " "); strings.Contains(j, "--network back") || !strings.Contains(j, "--network name=back,alias=api") {
		t.Fatalf("networks: %s", j)
	}
	// An env file's path is this PC's, as a folder's is.
	spec.Options = []string{"--env-file", `C:\a.env`, `--env-file=C:\b.env`}
	got, _ = runArgs(spec, func(p string) string { return strings.ReplaceAll(p, `C:\`, "/mnt/c/") })
	if j := strings.Join(got, " "); !strings.Contains(j, "--env-file /mnt/c/a.env --env-file=/mnt/c/b.env nginx") {
		t.Fatalf("env files: %s", j)
	}
	spec.Options = []string{"ubuntu"}
	if _, err := runArgs(spec, func(p string) string { return p }); err == nil {
		t.Fatal("an image among the options was taken")
	}
}
