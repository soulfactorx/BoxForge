package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"slices"
	"strings"
	"syscall"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"

	"github.com/soulfactorx/boxforge/internal/engine"
)

// TestKeepLive makes a container as an image bound to its place would need
// (fixed address, alias, MAC address, hostname, a capability, a second
// network), then makes it again from its description on an engine without
// its networks, and again with its settings changed: everything stays.
// Set BOXFORGE_DOCKER_IMAGE (any image with sh and sleep) to run it.
func TestKeepLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	sh := func(args ...string) string {
		out, err := exec.Command("docker", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("docker %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	clean := func() {
		_ = exec.Command("docker", "rm", "-f", "bfk-a").Run()
		_ = exec.Command("docker", "network", "rm", "bfk_net", "bfk_two").Run()
	}
	clean()
	t.Cleanup(clean)
	sh("network", "create", "--subnet", "172.31.77.0/24", "--label", "com.docker.compose.project=bfk", "--label", "com.docker.compose.network=net", "bfk_net")
	sh("network", "create", "bfk_two")
	sh("create", "--name", "bfk-a", "--network", "bfk_net", "--ip", "172.31.77.50", "--network-alias", "lic",
		"--mac-address", "02:11:22:33:44:55", "--hostname", "lichost", "--cap-add", "NET_ADMIN",
		"--label", "com.docker.compose.project=bfk", img, "sleep", "600")
	sh("network", "connect", "--alias", "two", "bfk_two", "bfk-a")

	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	raw, err := rt.Containers().Inspect(ctx, "bfk-a")
	if err != nil {
		t.Fatal(err)
	}
	check := func(when string) {
		t.Helper()
		var in container.InspectResponse
		b, _ := rt.Containers().Inspect(ctx, "bfk-a")
		if err := json.Unmarshal(b, &in); err != nil {
			t.Fatal(err)
		}
		ep := in.NetworkSettings.Networks["bfk_net"]
		if ep == nil || ep.IPAMConfig == nil || ep.IPAMConfig.IPv4Address != "172.31.77.50" || ep.MacAddress != "02:11:22:33:44:55" || !contains(ep.Aliases, "lic") {
			t.Fatalf("%s: bfk_net endpoint %+v", when, ep)
		}
		if two := in.NetworkSettings.Networks["bfk_two"]; two == nil || !contains(two.Aliases, "two") {
			t.Fatalf("%s: bfk_two endpoint %+v", when, two)
		}
		if in.Config.Hostname != "lichost" || !(contains(in.HostConfig.CapAdd, "NET_ADMIN") || contains(in.HostConfig.CapAdd, "CAP_NET_ADMIN")) {
			t.Fatalf("%s: hostname %q caps %v", when, in.Config.Hostname, in.HostConfig.CapAdd)
		}
		// The interface on bfk_net (the order of eth0, eth1 isn't fixed).
		if got := sh("exec", "bfk-a", "sh", "-c", `cat /sys/class/net/$(ip -o -4 addr | awk '/172\.31\.77\.50/{print $2}')/address`); got != "02:11:22:33:44:55" {
			t.Fatalf("%s: MAC inside is %s", when, got)
		}
	}

	// Another engine: the networks aren't there.
	sh("rm", "-f", "bfk-a")
	sh("network", "rm", "bfk_net", "bfk_two")
	_, notes, err := rt.Containers().CreateFrom(ctx, raw, img)
	if err != nil {
		t.Fatal(err)
	}
	if !contains(notes, "network-made:bfk_net") {
		t.Fatalf("notes %v", notes)
	}
	var n network.Inspect
	b, _ := exec.Command("docker", "network", "inspect", "bfk_net", "--format", "{{json .}}").Output()
	_ = json.Unmarshal(b, &n)
	if len(n.IPAM.Config) == 0 || n.IPAM.Config[0].Subnet != "172.31.77.0/24" || n.Labels["com.docker.compose.network"] != "net" {
		t.Fatalf("remade network %+v %v", n.IPAM, n.Labels)
	}
	sh("start", "bfk-a")
	check("copied")

	// Its settings changed: made again from the form, the rest kept.
	raw, _ = rt.Containers().Inspect(ctx, "bfk-a")
	sh("rm", "-f", "bfk-a")
	if _, err := rt.Containers().Run(ctx, engine.RunSpec{Image: img, Name: "bfk-a", Network: "bfk_net", Command: []string{"sleep", "601"}, From: raw}); err != nil {
		t.Fatal(err)
	}
	check("remade")
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// TestKiriShapeLive makes a container from a description the way Kiri's
// engine writes one (seen in the field): folders only among Mounts, no
// Binds; the MAC address the user gave only as the top-level MacAddress;
// a network of the project with nothing filled in. Its folder, volume,
// MAC address, hostname, alias and host.docker.internal must all be there.
func TestKiriShapeLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	dir := t.TempDir()
	if err := os.WriteFile(dir+"/license.xml", []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	clean := func() {
		_ = exec.Command("docker", "rm", "-f", "bfk-ide").Run()
		_ = exec.Command("docker", "network", "rm", "bfkiri_default").Run()
		_ = exec.Command("docker", "volume", "rm", "bfk_oracle_vol").Run()
	}
	clean()
	t.Cleanup(clean)
	raw := `{
  "Id": "d4d66088e1a7657365cb1a1945c3c2a87930689193380af7be09ab046b5d3b37",
  "Name": "/bfk-ide", "Path": "sleep", "Args": ["600"],
  "Config": {"Hostname": "SKAX26N00713", "Image": "x", "Entrypoint": ["sleep", "600"], "Cmd": [],
    "Env": ["SPRING_DATASOURCE_URL=jdbc:oracle:thin:@host.docker.internal:1521/XE"],
    "Labels": {"com.docker.compose.project": "bfkiri", "com.docker.compose.service": "ide-server"}},
  "HostConfig": {"NetworkMode": "bfkiri_default", "RestartPolicy": {"Name": "unless-stopped"}, "CapAdd": [], "Devices": []},
  "Mounts": [
    {"Type": "bind", "Source": "` + dir + `", "Destination": "/app/license", "RW": true},
    {"Type": "volume", "Name": "bfk_oracle_vol", "Source": "/var/lib/kiri/volumes/bfk_oracle_vol/_data", "Destination": "/data", "RW": true}
  ],
  "NetworkSettings": {"MacAddress": "80:13:16:f7:54:fe", "Networks": {"bfkiri_default": {"Aliases": ["ide-server", "ide-server"], "IPAddress": "", "MacAddress": ""}}},
  "State": {"Status": "exited"}
}`
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, _, err := rt.Containers().CreateFrom(ctx, []byte(raw), img); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("docker", "start", "bfk-ide").CombinedOutput()
	if err != nil {
		t.Fatalf("start: %v %s", err, out)
	}
	got, _ := exec.Command("docker", "exec", "bfk-ide", "sh", "-c",
		`cat /app/license/license.xml; echo; hostname; cat /sys/class/net/eth0/address; grep -c host.docker.internal /etc/hosts; ls -d /data`).CombinedOutput()
	if want := "ok\nSKAX26N00713\n80:13:16:f7:54:fe\n1\n/data\n"; string(got) != want {
		t.Fatalf("inside the container:\n%s\nwant:\n%s", got, want)
	}
	aliases, _ := exec.Command("docker", "inspect", "bfk-ide", "--format", `{{(index .NetworkSettings.Networks "bfkiri_default").Aliases}}`).Output()
	if !strings.Contains(string(aliases), "ide-server") {
		t.Fatalf("aliases %s", aliases)
	}
}

// TestVolumeOwnersLive takes a volume's data out and puts it into another
// volume: owners and modes stay (an Oracle database's files are its own
// user's, mode 0640, and it can't open them as root's).
func TestVolumeOwnersLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	run := func(args ...string) string {
		out, err := exec.Command("docker", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("docker %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	clean := func() { _ = exec.Command("docker", "volume", "rm", "-f", "bfk-own-a", "bfk-own-b").Run() }
	clean()
	t.Cleanup(clean)
	run("run", "--rm", "-v", "bfk-own-a:/v", img, "sh", "-c", "mkdir -p /v/dbs && echo x > /v/dbs/spfile.ora && chown -R 54321:54322 /v/dbs && chmod 0640 /v/dbs/spfile.ora")
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	rc, err := rt.Volumes().Archive(ctx, "bfk-own-a", "/")
	if err != nil {
		t.Fatal(err)
	}
	defer rc.Close()
	if err := rt.Volumes().Restore(ctx, "bfk-own-b", rc); err != nil {
		t.Fatal(err)
	}
	if got := run("run", "--rm", "-v", "bfk-own-b:/v", img, "stat", "-c", "%u:%g %a", "/v/dbs/spfile.ora", "/v/dbs"); got != "54321:54322 640\n54321:54322 755" {
		t.Fatalf("owners after restore:\n%s", got)
	}
}

// TestChownLive gives a folder the engine made (as root) to a user.
func TestChownLive(t *testing.T) {
	if os.Getenv("BOXFORGE_DOCKER_IMAGE") == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	dir := t.TempDir() + "/made"
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	// Made by the engine, as a bundle's folder is.
	var one bytes.Buffer
	tw := tar.NewWriter(&one)
	_ = tw.WriteHeader(&tar.Header{Name: "compose.yaml", Mode: 0o644, Size: 3})
	_, _ = tw.Write([]byte("x:\n"))
	_ = tw.Close()
	if err := rt.Volumes().Put(ctx, dir, "/", &one); err != nil {
		t.Fatal(err)
	}
	// To the user running the test, as BoxForge does for its user (who can
	// then remove it); one made up when that is root.
	uid, gid := os.Getuid(), os.Getgid()
	if uid == 0 {
		uid, gid = 4321, 4322
	}
	if err := rt.Volumes().(engine.HostOwner).Chown(ctx, dir, uid, gid); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if sys := st.Sys().(*syscall.Stat_t); int(sys.Uid) != uid || int(sys.Gid) != gid {
		t.Fatalf("owner %d:%d", sys.Uid, sys.Gid)
	}
	inner, _ := os.Stat(dir + "/compose.yaml")
	if sys := inner.Sys().(*syscall.Stat_t); int(sys.Uid) != uid {
		t.Fatalf("the file in it: owner %d", sys.Uid)
	}
}

// TestVolumeFilesAsImageUserLive: a volume whose top folder only root may
// open (a database's) is listed with a helper whose image runs as another
// user, and the list comes from the quick way, not the archive of it all.
func TestVolumeFilesAsImageUserLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	run := func(stdin string, args ...string) {
		cmd := exec.Command("docker", args...)
		cmd.Stdin = strings.NewReader(stdin)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("docker %v: %v\n%s", args, err, out)
		}
	}
	clean := func() {
		_ = exec.Command("docker", "volume", "rm", "-f", "bfk-files-own").Run()
		_ = exec.Command("docker", "rmi", "-f", "bfk-nobody").Run()
	}
	clean()
	t.Cleanup(clean)
	run("", "run", "--rm", "-v", "bfk-files-own:/v", img, "sh", "-c", "mkdir -p /v/dbs && echo x > /v/dbs/spfile.ora && chmod 700 /v")
	run("FROM "+img+"\nUSER nobody\n", "build", "-q", "-t", "bfk-nobody", "-")
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	v := rt.Volumes().(volumes)
	list, err := v.filesWith(context.Background(), "bfk-nobody", "bfk-files-own", "/")
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Name != "dbs" || list[0].Kind != "dir" {
		t.Fatalf("listed %+v", list)
	}
	// The quick way: the archive gives a folder no size of its own.
	id, remove, err := v.helperFrom(context.Background(), "bfk-nobody", "bfk-files-own", []string{"/bin/sh", "-c", listScript, "sh", inVolume("/dbs")}, ":ro")
	if err != nil {
		t.Fatal(err)
	}
	defer remove()
	if _, ok := v.listByScript(context.Background(), id); !ok {
		t.Fatal("the listing script did not run as root")
	}
}

// TestCreateFromWindowsLive: a container made on Windows with a folder
// C:/… is made on an engine on Linux (a Mac's colima) with that folder at
// /mnt/c/…, where the import put it back.
func TestCreateFromWindowsLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	clean := func() { _ = exec.Command("docker", "rm", "-f", "bfk-win-a", "bfk-win-b").Run() }
	clean()
	t.Cleanup(clean)
	if out, err := exec.Command("docker", "create", "--name", "bfk-win-a", "-v", "/tmp:/app/apps:rw", img, "true").CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	raw, err := exec.Command("docker", "inspect", "--type", "container", "bfk-win-a").Output()
	if err != nil {
		t.Fatal(err)
	}
	// As Windows' engine described it.
	// Its mounts name the folder the Windows way (C:\\…), its binds as given.
	text := strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(string(raw)), `"/tmp:/app/apps:rw"`, `"C:/Users/07912/apps:/app/apps:rw"`), `"Source": "/tmp"`, `"Source": "C:\\\\Users\\\\07912\\\\apps"`)
	text = strings.ReplaceAll(strings.TrimSuffix(strings.TrimPrefix(text, "["), "]"), `"/bfk-win-a"`, `"/bfk-win-b"`)
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	_, notes, err := rt.Containers().CreateFrom(context.Background(), []byte(text), img)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(notes, "bind-moved:C:/Users/07912/apps=/mnt/c/Users/07912/apps") || slices.ContainsFunc(notes, func(n string) bool { return strings.HasPrefix(n, "bind:") }) {
		t.Fatalf("notes %v", notes)
	}
	got, _ := exec.Command("docker", "inspect", "-f", "{{json .HostConfig.Binds}}", "bfk-win-b").Output()
	if strings.TrimSpace(string(got)) != `["/mnt/c/Users/07912/apps:/app/apps:rw"]` {
		t.Fatalf("binds %s", got)
	}
}

// TestRunWithWindowsFolderLive: a folder typed the Windows way
// (C:\Users\…) for a new container on an engine on Linux (one in WSL) is
// mounted from /mnt/c/…, not split at the drive's colon ("invalid mode").
func TestRunWithWindowsFolderLive(t *testing.T) {
	img := os.Getenv("BOXFORGE_DOCKER_IMAGE")
	if img == "" {
		t.Skip("BOXFORGE_DOCKER_IMAGE is not set")
	}
	// Starting it makes the folder on the engine's machine (as root):
	// removed again. Drive Q:, which the tests of /mnt/c don't look at.
	clean := func() {
		_ = exec.Command("docker", "rm", "-f", "bfk-win-run").Run()
		_ = exec.Command("docker", "run", "--rm", "-v", "/mnt:/host-mnt", img, "rm", "-rf", "/host-mnt/q").Run()
	}
	clean()
	t.Cleanup(clean)
	rt, err := Connect("")
	if err != nil {
		t.Fatal(err)
	}
	_, err = rt.Containers().Run(context.Background(), engine.RunSpec{
		Image: img, Name: "bfk-win-run", Command: []string{"true"},
		Mounts: []engine.MountSpec{{Source: `Q:\Users\07912\bfk-run\license`, Target: "/license"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := exec.Command("docker", "inspect", "-f", "{{json .HostConfig.Binds}}", "bfk-win-run").Output()
	if strings.TrimSpace(string(got)) != `["/mnt/q/Users/07912/bfk-run/license:/license"]` {
		t.Fatalf("binds %s", got)
	}
}
