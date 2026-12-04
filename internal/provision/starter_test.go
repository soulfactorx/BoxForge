package provision

import (
	"os/exec"
	"strings"
	"testing"
)

// The engine's starter (boxforge-start) run for real, in a container, with
// a dockerd and containerd that stand in for the real ones the way that
// matters here: dockerd finds the containerd an earlier one left by its pid
// file, and when that process is still there (running, or a zombie) waits
// for it and gives up, as the real one did on a user's PC ("containerd is
// still running ... timeout waiting for containerd to start").
const starterImage = "mirror.gcr.io/library/python:3.11-bookworm"

const standIns = `set -e
mkdir -p /usr/bin /usr/local/bin /var/run/docker/containerd
cat > /usr/bin/containerd <<'EOS'
#!/bin/sh
while :; do sleep 1; done
EOS
cat > /usr/bin/dockerd <<'EOS'
#!/bin/sh
p=/var/run/docker/containerd/containerd.pid
if [ -f "$p" ] && kill -0 "$(cat "$p")" 2>/dev/null; then
  echo "containerd is still running"; sleep 1
  echo "failed to start containerd: timeout waiting for containerd to start"; exit 1
fi
/usr/bin/containerd --config /var/run/docker/containerd/containerd.toml &
echo $! > "$p"
python3 -c "import socket,time; s=socket.socket(socket.AF_UNIX); s.bind('/var/run/docker.sock'); s.listen(); time.sleep(99999)" &
wait
EOS
cat > /usr/local/bin/docker <<'EOS'
#!/bin/sh
[ -S /var/run/docker.sock ]
EOS
chmod 755 /usr/bin/containerd /usr/bin/dockerd /usr/local/bin/docker
set +e
`

func runStarter(t *testing.T, scenario string) string {
	t.Helper()
	if _, err := exec.LookPath("docker"); err != nil {
		t.Skip("no docker")
	}
	if exec.Command("docker", "image", "inspect", starterImage).Run() != nil {
		t.Skip(starterImage + " is not here")
	}
	cmd := exec.Command("docker", "run", "--rm", "-i", starterImage, "sh", "-s")
	cmd.Stdin = strings.NewReader(standIns + starterFiles + scenario)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	return string(out)
}

const report = `
echo "dockerd: $(pgrep -cx dockerd)"
echo "containerd: $(for p in $(pgrep -x containerd); do [ "$(awk '{print $3}' /proc/$p/stat)" = Z ] || echo $p; done | wc -l)"
`

func TestStarterLeftContainerd(t *testing.T) {
	// An engine ended and left its containerd running, and its pid file.
	out := runStarter(t, `/usr/bin/containerd --config /var/run/docker/containerd/containerd.toml &
echo $! > /var/run/docker/containerd/containerd.pid
/usr/local/bin/boxforge-start; echo "exit $?"
`+report)
	if !strings.Contains(out, "exit 0") || !strings.Contains(out, "dockerd: 1") || !strings.Contains(out, "containerd: 1") {
		t.Fatal(out)
	}
}

func TestStarterZombieContainerd(t *testing.T) {
	// The pid file names a containerd that ended but wasn't reaped: a
	// zombie, which kill -0 still finds.
	out := runStarter(t, `sh -c '/usr/bin/containerd & echo $! > /var/run/docker/containerd/containerd.pid; exec sleep 600' &
sleep 0.5
kill "$(cat /var/run/docker/containerd/containerd.pid)"
sleep 0.5
echo "state $(awk '{print $3}' /proc/$(cat /var/run/docker/containerd/containerd.pid)/stat)"
/usr/local/bin/boxforge-start; echo "exit $?"
`+report)
	if !strings.Contains(out, "state Z") || !strings.Contains(out, "exit 0") || !strings.Contains(out, "dockerd: 1") {
		t.Fatal(out)
	}
}

func TestStarterTwoAtOnce(t *testing.T) {
	// WSL's boot command and BoxForge start it at the same moment: one
	// engine, and it keeps its containerd.
	out := runStarter(t, `/usr/local/bin/boxforge-start & a=$!
/usr/local/bin/boxforge-start & b=$!
wait $a; echo "a $?"
wait $b; echo "b $?"
sleep 0.5
`+report)
	if !strings.Contains(out, "a 0") || !strings.Contains(out, "b 0") || !strings.Contains(out, "dockerd: 1") || !strings.Contains(out, "containerd: 1") {
		t.Fatal(out)
	}
}

func TestStarterRunningSkipsTheLock(t *testing.T) {
	// The engine runs; another start holds the lock and never ends (its
	// docker info had no answer): the docker command's start returns at once.
	out := runStarter(t, `/usr/local/bin/boxforge-start; echo "first $?"
sh -c 'exec 9>/run/boxforge-start.lock; flock 9; exec sleep 600' &
sleep 0.5
s=$(date +%s); /usr/local/bin/boxforge-start; echo "second $? in $(($(date +%s) - s))s"
`)
	if !strings.Contains(out, "first 0") || !strings.Contains(out, "second 0 in 0s") {
		t.Fatal(out)
	}
}

func TestStarterEngineNotSeen(t *testing.T) {
	// As on a user's PC: the engine answers on its socket, but neither it
	// nor the start holding the lock is a process seen here. Nothing is
	// started, and nothing waited for.
	out := runStarter(t, `python3 -c "import socket,time; s=socket.socket(socket.AF_UNIX); s.bind('/var/run/docker.sock'); s.listen(); time.sleep(99999)" &
sh -c 'exec 9>/run/boxforge-start.lock; flock 9; exec sleep 600' &
sleep 0.5
s=$(date +%s); /usr/local/bin/boxforge-start; echo "exit $? in $(($(date +%s) - s))s"
`+report)
	if !strings.Contains(out, "exit 0 in 0s") || !strings.Contains(out, "dockerd: 0") {
		t.Fatal(out)
	}
}

func TestStarterSilentEngine(t *testing.T) {
	// An engine that takes the connection and never answers: the start
	// gives up in about a minute instead of waiting for ever.
	out := runStarter(t, `cat > /usr/local/bin/docker <<'EOS'
#!/bin/sh
sleep 600
EOS
s=$(date +%s); timeout 150 /usr/local/bin/boxforge-start; c=$?; t=$(($(date +%s) - s)); echo "exit $c"; [ "$t" -lt 90 ] && echo "in time"
`)
	if !strings.Contains(out, "exit 1") || !strings.Contains(out, "in time") {
		t.Fatal(out)
	}
}

func TestStarterStuckHolder(t *testing.T) {
	// As on a user's PC after it was turned on: a start holds the lock and
	// never ends, and starts no engine. This one starts it after the wait.
	out := runStarter(t, `sh -c 'exec 9>/run/boxforge-start.lock; flock 9; exec sleep 600' &
sleep 0.5
BOXFORGE_START_WAIT=2 /usr/local/bin/boxforge-start; echo "exit $?"
`+report)
	if !strings.Contains(out, "exit 0") || !strings.Contains(out, "dockerd: 1") {
		t.Fatal(out)
	}
}

func TestStarterOtherDistributionsEngine(t *testing.T) {
	// Another distribution's engine (another app's, under another root) is
	// a dockerd seen here: it isn't this one's, and this one is started.
	out := runStarter(t, `mkdir -p /other
for f in /bin/sleep $(ldd /bin/sleep | grep -o '/[^ ]*'); do mkdir -p "/other$(dirname "$f")"; cp "$f" "/other$f"; done
cp /bin/sleep /other/dockerd
chroot /other /dockerd 600 &
sleep 0.5
/usr/local/bin/boxforge-start; echo "exit $?"
`+report)
	if !strings.Contains(out, "exit 0") || !strings.Contains(out, "dockerd: 2") {
		t.Fatal(out)
	}
}

func TestInstallTrustsCompanyCertificates(t *testing.T) {
	// On a company network that looks into HTTPS, the company's
	// certificates are trusted before the first download: in the bundle
	// every program reads, and kept for update-ca-certificates.
	if _, err := exec.LookPath("docker"); err != nil {
		t.Skip("no docker")
	}
	const image = "mirror.gcr.io/library/alpine:3"
	if exec.Command("docker", "image", "inspect", image).Run() != nil {
		t.Skip(image + " is not here")
	}
	scenario := `cat > /tmp/install.sh <<'EOS'
` + installScript + `EOS
printf -- '-----BEGIN CERTIFICATE-----\nCOMPANY\n-----END CERTIFICATE-----\n' > /tmp/ca.pem
# A Linux the script doesn't install into: it stops after the certificates.
echo 'ID=other' > /etc/os-release
sh /tmp/install.sh "" /tmp/ca.pem; echo "exit $?"
tail -n 2 /etc/ssl/certs/ca-certificates.crt
cat /usr/local/share/ca-certificates/boxforge-company.crt
`
	cmd := exec.Command("docker", "run", "--rm", "-i", image, "sh", "-s")
	cmd.Stdin = strings.NewReader(scenario)
	out, _ := cmd.CombinedOutput()
	s := string(out)
	if !strings.Contains(s, "회사 인증서를 넣었습니다") || !strings.Contains(s, "exit 4") || strings.Count(s, "COMPANY") != 2 {
		t.Fatal(s)
	}
}
