// Package provision installs a Docker Engine for BoxForge on a PC that has
// none: on Windows, WSL 2, a Linux distribution of BoxForge's own beside
// whatever the user already has, and Docker's official packages inside it.
// Everything it installs is free to use; Docker Desktop is not involved.
//
// Each step first looks whether its work is already done, so a run that
// was interrupted (by a failure, a cancel, the restart WSL asks for) is
// simply started again.
package provision

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/soulfactorx/boxforge/internal/clirunner"
	"github.com/soulfactorx/boxforge/internal/engines"
)

// Distro is the name of the WSL distribution BoxForge makes for its engine.
const Distro = "BoxForge"

// EngineID is the engine target that distribution becomes.
const EngineID = "wsl:" + Distro

// Step is one stage of the installation.
type Step struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	State  string `json:"state"` // todo, active, done, error
	Detail string `json:"detail"`
}

// Status is the whole installation as the UI shows it.
type Status struct {
	Supported    bool     `json:"supported"`
	Reason       string   `json:"reason"` // why not, when unsupported
	Installed    bool     `json:"installed"`
	Running      bool     `json:"running"`
	NeedsRestart bool     `json:"needsRestart"` // Windows must restart before the next step
	NeedsRelogin bool     `json:"needsRelogin"` // Linux: the user must sign in again to use the engine
	Kind         string   `json:"kind"`         // wsl, linux, macos: which installation this is
	Engine       string   `json:"engine"`       // the engine target to use once installed
	Error        string   `json:"error"`
	Steps        []Step   `json:"steps"`
	Flavors      []Flavor `json:"flavors"`
	Done         int64    `json:"done"`  // bytes downloaded so far
	Total        int64    `json:"total"` // bytes to download; 0 while unknown
	Log          []string `json:"log"`
}

// Flavor is a Linux the engine's distribution can be made from.
type Flavor struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Note  string `json:"note"`
}

// The choices that are always there. "custom" takes a root filesystem the
// user names: a file on this PC or a URL.
var (
	alpineFlavor = Flavor{ID: "alpine", Label: "Alpine Linux (최신 안정판)", Note: "아주 작고 빨리 설치됩니다. 약 4MB를 내려받습니다."}
	customFlavor = Flavor{ID: "custom", Label: "직접 지정", Note: "WSL용 루트 파일시스템(.tar, .tar.gz, .wsl)의 경로나 주소를 적습니다. Ubuntu · Debian · Alpine 계열이어야 Docker를 설치할 수 있습니다."}
	// What is offered when Microsoft's list can't be read.
	fallbackUbuntu = Flavor{ID: "ubuntu", Label: "Ubuntu 24.04 LTS", Note: "가장 널리 쓰여 문제가 적습니다. 약 340MB를 내려받습니다."}
)

// The list `wsl --list --online` shows: every distribution made for WSL,
// with where to download each and its checksum.
func distroListURL() string {
	if u := os.Getenv("BOXFORGE_DISTROS_URL"); u != "" {
		return u
	}
	return "https://raw.githubusercontent.com/microsoft/WSL/master/distributions/DistributionInfo.json"
}

// listed is one distribution of that list.
type listed struct {
	Name         string
	FriendlyName string
	Default      bool
	Amd64Url     *struct{ Url, Sha256 string }
	Arm64Url     *struct{ Url, Sha256 string }
}

func (l listed) download() (url, sum string) {
	d := l.Amd64Url
	if runtime.GOARCH == "arm64" {
		d = l.Arm64Url
	}
	if d == nil {
		return "", ""
	}
	return d.Url, strings.ToLower(strings.TrimPrefix(d.Sha256, "0x"))
}

// The families of that list BoxForge knows how to put Docker into: the
// ones Docker publishes packages for and whose install has been written
// here. The others can run Docker too, but would need steps of their own.
var installable = map[string]string{
	"Ubuntu": "Docker 공식 패키지를 설치합니다.",
	"Debian": "Docker 공식 패키지를 설치합니다.",
}

// parseDistros picks the installable distributions out of Microsoft's list.
func parseDistros(raw string) (map[string]listed, []Flavor) {
	var doc struct {
		ModernDistributions map[string][]listed
	}
	if json.Unmarshal([]byte(raw), &doc) != nil {
		return nil, nil
	}
	byID := map[string]listed{}
	var flavors []Flavor
	for _, family := range []string{"Ubuntu", "Debian"} {
		seen := map[string]bool{}
		first := true
		for _, d := range doc.ModernDistributions[family] {
			url, sum := d.download()
			// The same download under two names ("Ubuntu" and its
			// version) is offered once; one with no checksum, not at all.
			if url == "" || len(sum) != 64 || seen[url] || strings.Contains(d.FriendlyName, "20.04") {
				continue
			}
			seen[url] = true
			label := d.FriendlyName
			if label == family { // "Ubuntu": say which one it is
				label = strings.TrimSuffix(url[strings.LastIndex(url, "/")+1:], ".wsl")
			}
			note := installable[family]
			if first && family == "Ubuntu" {
				note = "최신 버전입니다. " + note
			}
			first = false
			id := "ms:" + d.Name
			byID[id] = d
			flavors = append(flavors, Flavor{ID: id, Label: label, Note: note})
		}
	}
	return byID, flavors
}

// flavors returns the choices, reading Microsoft's list the first time.
func (in *Installer) flavors() []Flavor {
	in.listOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if raw, err := fetch(ctx, distroListURL()); err == nil {
			in.listed, in.choices = parseDistros(raw)
		}
		if len(in.choices) == 0 {
			in.choices = []Flavor{fallbackUbuntu}
		}
		in.choices = append(in.choices, alpineFlavor, customFlavor)
	})
	return in.choices
}

// Options says which Linux to install into.
type Options struct {
	Flavor string `json:"flavor"`
	Source string `json:"source"` // for "custom": a file path or an http(s) URL
	Proxy  string `json:"proxy"`  // downloads inside the distribution go through it; "" for none
	// CAs is the company's certificates (PEM; Settings → company network),
	// trusted inside the distribution before anything is downloaded there.
	CAs string `json:"-"`
}

var plan = []Step{
	{ID: "wsl", Title: "WSL 2 준비"},
	{ID: "download", Title: "Linux 내려받기"},
	{ID: "distro", Title: "BoxForge 전용 Linux 만들기"},
	{ID: "docker", Title: "Docker Engine 설치"},
	{ID: "start", Title: "엔진 시작과 확인"},
}

// source is a root filesystem to import.
type source struct {
	url    string // "" when file is already on this PC
	file   string // where it is, or is to be saved
	sha256 string // "" when its publisher gives none to check against
	keep   bool   // the user's own file: not ours to delete
}

// Where Ubuntu's root filesystem comes from: Ubuntu's own image server,
// which publishes the checksums beside it. BOXFORGE_ROOTFS_URL names
// another base for tests.
func ubuntuBase() string {
	if u := os.Getenv("BOXFORGE_ROOTFS_URL"); u != "" {
		return strings.TrimRight(u, "/")
	}
	return "https://cloud-images.ubuntu.com/wsl/releases/24.04/current"
}

// Alpine's release folder for this PC's kind of processor.
func alpineBase() string {
	if u := os.Getenv("BOXFORGE_ALPINE_URL"); u != "" {
		return strings.TrimRight(u, "/")
	}
	arch := "x86_64"
	if runtime.GOARCH == "arm64" {
		arch = "aarch64"
	}
	return "https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/" + arch
}

// resolve finds what to download for the chosen flavor.
func (in *Installer) resolve(ctx context.Context, o Options, dir string) (source, error) {
	if d, ok := in.listed[o.Flavor]; ok {
		url, sum := d.download()
		name := url[strings.LastIndex(url, "/")+1:]
		return source{url: url, file: filepath.Join(dir, name), sha256: sum}, nil
	}
	switch o.Flavor {
	case "", "ubuntu":
		arch := "amd64"
		if runtime.GOARCH == "arm64" {
			arch = "arm64"
		}
		name := "ubuntu-noble-wsl-" + arch + "-24.04lts.rootfs.tar.gz"
		list, err := fetch(ctx, ubuntuBase()+"/SHA256SUMS")
		if err != nil {
			return source{}, fmt.Errorf("체크섬 목록을 받지 못했습니다: %w", err)
		}
		sum, err := findSum(strings.NewReader(list), name)
		if err != nil {
			return source{}, err
		}
		return source{url: ubuntuBase() + "/" + name, file: filepath.Join(dir, name), sha256: sum}, nil
	case "alpine":
		index, err := fetch(ctx, alpineBase()+"/latest-releases.yaml")
		if err != nil {
			return source{}, fmt.Errorf("Alpine의 배포 목록을 받지 못했습니다: %w", err)
		}
		name, sum, err := alpineRootfs(index)
		if err != nil {
			return source{}, err
		}
		return source{url: alpineBase() + "/" + name, file: filepath.Join(dir, name), sha256: sum}, nil
	case "custom":
		src := strings.TrimSpace(o.Source)
		if src == "" {
			return source{}, errors.New("루트 파일시스템의 경로나 주소를 적어 주세요.")
		}
		if strings.HasPrefix(src, "https://") || strings.HasPrefix(src, "http://") {
			name := src[strings.LastIndex(src, "/")+1:]
			if i := strings.IndexAny(name, "?#"); i >= 0 {
				name = name[:i]
			}
			if name == "" {
				name = "rootfs.tar.gz"
			}
			return source{url: src, file: filepath.Join(dir, name)}, nil
		}
		if st, err := os.Stat(src); err != nil || st.IsDir() {
			return source{}, fmt.Errorf("%s 파일을 찾을 수 없습니다.", src)
		}
		return source{file: src, keep: true}, nil
	}
	return source{}, fmt.Errorf("unknown flavor %q", o.Flavor)
}

// alpineRootfs reads Alpine's latest-releases.yaml and returns the mini
// root filesystem's file name and SHA-256.
func alpineRootfs(index string) (name, sum string, err error) {
	// The file is a list of blocks, one per download, each starting "-".
	for _, block := range strings.Split("\n"+index, "\n-") {
		if !strings.Contains(block, "flavor: alpine-minirootfs") {
			continue
		}
		for _, line := range strings.Split(block, "\n") {
			k, v, ok := strings.Cut(strings.TrimSpace(line), ":")
			v = strings.Trim(strings.TrimSpace(v), `"'`)
			switch {
			case ok && k == "file":
				name = v
			case ok && k == "sha256":
				sum = strings.ToLower(v)
			}
		}
	}
	if name == "" || len(sum) != 64 {
		return "", "", errors.New("Alpine의 배포 목록에서 루트 파일시스템을 찾지 못했습니다.")
	}
	return name, sum, nil
}

// CertificateProblem begins the error of an installation that failed
// because HTTPS answers came signed by a certificate the Linux doesn't
// trust: on a company network that looks into HTTPS with its own.
const CertificateProblem = "HTTPS 인증서를 믿지 못했습니다"

// The script that installs Docker's packages, run as root inside the
// distribution. It looks at which Linux it is in: Docker's own package
// repository for Ubuntu and Debian (the steps of Docker's instructions),
// Alpine's packages for Alpine.
const installScript = `set -e
# $1: a proxy to download through, when BoxForge was given one.
if [ -n "$1" ]; then export http_proxy="$1" https_proxy="$1" HTTP_PROXY="$1" HTTPS_PROXY="$1"; fi
# $2: the company's certificates (a network that looks into HTTPS with its
# own), trusted before the first download: added to the bundle every
# program here reads, and kept where update-ca-certificates finds them
# when the ca-certificates package makes the bundle again.
if [ -n "$2" ] && [ -s "$2" ]; then
  mkdir -p /usr/local/share/ca-certificates /etc/ssl/certs
  cp "$2" /usr/local/share/ca-certificates/boxforge-company.crt
  cat "$2" >> /etc/ssl/certs/ca-certificates.crt
  echo "회사 인증서를 넣었습니다"
fi
. /etc/os-release
case "$ID" in
ubuntu|debian)
  export DEBIAN_FRONTEND=noninteractive
  echo "[1/5] 패키지 목록 갱신"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  echo "[2/5] Docker 저장소 등록"
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  echo "[3/5] Docker Engine 내려받아 설치"
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  echo "[4/5] 자동 시작 설정"
  if ! grep -q '^systemd *= *true' /etc/wsl.conf 2>/dev/null; then printf '\n[boot]\nsystemd=true\n' >> /etc/wsl.conf; fi
  systemctl enable docker >/dev/null 2>&1 || true
  ;;
alpine)
  echo "[1/5] 패키지 목록 갱신"
  # Docker is in Alpine's community repository, beside main.
  if ! grep -q '/community' /etc/apk/repositories; then sed -n 's#/main$#/community#p' /etc/apk/repositories >> /etc/apk/repositories; fi
  apk update -q
  echo "[2/5] Alpine 저장소 사용"
  echo "[3/5] Docker Engine 내려받아 설치"
  apk add --no-cache docker docker-cli-compose docker-cli-buildx
  # The company's certificates kept when the bundle is made again.
  if [ -s /usr/local/share/ca-certificates/boxforge-company.crt ]; then apk add --no-cache ca-certificates >/dev/null && update-ca-certificates >/dev/null 2>&1 || true; fi
  echo "[4/5] 자동 시작 설정"
  ;;
*)
  echo "이 배포판($ID)에는 Docker를 자동으로 설치하지 못합니다. Ubuntu, Debian, Alpine 계열을 지원합니다." >&2
  exit 4
  ;;
esac
echo "[5/5] 설치 완료"
`

// The script that starts the engine, run as root inside the distribution
// each time the installer reaches its last step (so a fix to it reaches
// an installation made by an earlier version). With systemd it asks
// systemd. Without (Alpine) it puts a starter where WSL's boot command
// finds it, runs it, and waits for the engine's socket; when the engine
// does not come up it prints the end of the engine's own log, which says why.
// starterFiles writes, inside the distribution, the two small programs
// BoxForge keeps there: the one that starts the engine where there is no
// systemd, and the one that keeps the distribution alive. Every script
// that depends on them begins with this, so that a fix to them reaches a
// distribution set up by an earlier version.
const starterFiles = `mkdir -p /usr/local/bin /var/log
cat > /usr/local/bin/boxforge-start.new <<'EOS'
#!/bin/sh
# Starts the Docker engine where there is no systemd to do it: when WSL
# boots the distribution (wsl.conf) and when BoxForge asks.
# Exit 0: it runs and answers; 1: it runs but its socket did not come in
# time; 2: it exited as it started; 3: another start held it up for 90
# seconds while starting an engine. /var/log/dockerd.log says why.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
sock=/var/run/docker.sock
# Whether an engine runs: one that ended and wasn't reaped yet (a zombie,
# after it was made to stop) doesn't, though pgrep finds it.
# Only this distribution's: where processes of other distributions are
# seen too (they share one Linux), another app's engine (another
# distribution's dockerd) would count, and this one would wait for it.
ours() { [ /proc/$1/root -ef / ]; }
running() {
  for p in $(pgrep -x dockerd 2>/dev/null); do
    ours "$p" || continue
    [ "$(awk '{print $3}' "/proc/$p/stat" 2>/dev/null)" = Z ] || return 0
  done
  return 1
}
# Whether it answers, in a few seconds: an engine that takes the
# connection and says nothing would hold up everything after it.
answers() {
  if command -v timeout >/dev/null 2>&1; then timeout 10 docker info >/dev/null 2>&1; else docker info >/dev/null 2>&1; fi
}
# It answers: nothing to start, and nothing to wait for. Asked of the
# engine itself, not of the processes seen here: on a user's PC the
# engine (and the start holding the lock) ran where this one could not
# see them, and the start waited for the lock while the engine answered.
[ -S "$sock" ] && answers && exit 0
# One at a time: WSL's boot command and BoxForge (the app, the docker
# command's pipe) may start the engine at the same moment, and a second
# engine started beside the first takes its containerd away. The engine
# itself doesn't keep the lock (9>&- below).
# A start that holds it ends in about 75 seconds. One that holds it longer
# and has started no engine meanwhile is stuck: on a user's PC, after the
# PC was turned on, a start no one here could see held it for good and
# no engine was started at all. Then this one starts the engine itself.
starts() { grep -c 'starting dockerd' /var/log/dockerd.log 2>/dev/null || echo 0; }
if command -v flock >/dev/null 2>&1; then
  exec 9>/run/boxforge-start.lock
  before=$(starts)
  if ! flock -w "${BOXFORGE_START_WAIT:-90}" 9; then
    # What it waits for may be up by now.
    [ -S "$sock" ] && answers && exit 0
    if running || [ "$(starts)" != "$before" ]; then exit 3; fi
    echo "--- $(date) the start holding /run/boxforge-start.lock started no engine in 90 seconds; starting without it" >>/var/log/dockerd.log
  fi
fi
running && [ -S "$sock" ] && exit 0
[ -S "$sock" ] && answers && exit 0
# The proxy the engine pulls images through, when one was set in BoxForge.
if [ -f /etc/boxforge/proxy.env ]; then set -a; . /etc/boxforge/proxy.env; set +a; fi
# dockerd wants the cgroup controllers mounted; systemd or OpenRC would have.
if ! mountpoint -q /sys/fs/cgroup; then mount -t cgroup2 none /sys/fs/cgroup 2>/dev/null || mount -t tmpfs -o mode=0755 cgroup /sys/fs/cgroup; fi
if [ ! -e /sys/fs/cgroup/cgroup.controllers ]; then
  for sys in $(awk '!/^#/ { if ($4 == 1) print $1 }' /proc/cgroups); do
    mkdir -p "/sys/fs/cgroup/$sys"
    mountpoint -q "/sys/fs/cgroup/$sys" || mount -n -t cgroup -o "$sys" cgroup "/sys/fs/cgroup/$sys" 2>/dev/null || true
  done
fi
# A process that is there and not a zombie.
live() { [ -e "/proc/$1" ] && [ "$(awk '{print $3}' "/proc/$1/stat" 2>/dev/null)" != Z ]; }
start() {
  # What an engine that ended left behind: its containerd, and that
  # containerd's pid file. A new engine that finds the file waits for the
  # containerd it names, 15 seconds, then gives up ("containerd is still
  # running ... timeout waiting for containerd to start"), even when that
  # one is a zombie. No engine runs here, so none of them is in use.
  cpid=/var/run/docker/containerd/containerd.pid
  left=
  for p in $(pgrep -f /var/run/docker/containerd/containerd.toml 2>/dev/null) $(cat "$cpid" 2>/dev/null); do
    ours "$p" && [ "$(cat "/proc/$p/comm" 2>/dev/null)" = containerd ] && left="$left $p"
  done
  if [ -n "$left" ]; then
    kill $left 2>/dev/null
    i=0
    while [ "$i" -lt 50 ]; do
      up=
      for p in $left; do live "$p" && up=1; done
      [ -z "$up" ] && break
      sleep 0.1
      i=$((i + 1))
    done
    [ -n "$up" ] && kill -9 $left 2>/dev/null
  fi
  rm -f "$cpid" /var/run/docker.pid "$sock"
  echo "--- $(date) starting dockerd" >>/var/log/dockerd.log
  nohup /usr/bin/dockerd >>/var/log/dockerd.log 2>&1 </dev/null 9>&- &
  pid=$!
}
pid=
running || start
# A minute by the clock (an answer that takes long counts too).
end=$(($(date +%s) + 60))
while [ "$(date +%s)" -lt "$end" ]; do
  [ -S "$sock" ] && answers && exit 0
  if [ -n "$pid" ]; then
    # Its own process is asked, not a search by name: a moment after the
    # start the name is not there to find yet.
    kill -0 "$pid" 2>/dev/null || exit 2
  elif ! running; then
    # The one that was running was on its way out: start a new one.
    start
  fi
  sleep 0.1
done
exit 1
EOS
# Put in place whole: a copy running now (WSL's boot command) reads on
# from the file it started with.
chmod 755 /usr/local/bin/boxforge-start.new && mv -f /usr/local/bin/boxforge-start.new /usr/local/bin/boxforge-start
cat > /usr/local/bin/boxforge-keepalive.new <<'EOS'
#!/bin/sh
# Does nothing, for as long as it is left to: a process WSL sees running
# keeps the distribution, and so the engine and its containers, alive
# after BoxForge's window has closed. "stop" ends the one that runs.
pidfile=/run/boxforge-keepalive.pid
if [ "$1" = stop ]; then
  [ -f "$pidfile" ] && kill "$(cat "$pidfile")" 2>/dev/null
  rm -f "$pidfile"
  exit 0
fi
[ -f "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2>/dev/null && exit 0
echo $$ > "$pidfile"
while :; do sleep 3600; done
EOS
chmod 755 /usr/local/bin/boxforge-keepalive.new && mv -f /usr/local/bin/boxforge-keepalive.new /usr/local/bin/boxforge-keepalive
`

// The script that starts the engine, run as root inside the distribution
// each time the installer reaches its last step. With systemd it asks
// systemd. Without (Alpine) it runs the starter and waits for the
// engine's socket; when the engine does not come up it prints the end of
// the engine's own log, which says why.
const startScript = starterFiles + `if [ -d /run/systemd/system ]; then
  systemctl start docker && exit 0
  journalctl -u docker -n 25 --no-pager 2>/dev/null >&2
  exit 1
fi
# No systemd: WSL runs this each time it starts the distribution.
if ! grep -q 'boxforge-start' /etc/wsl.conf 2>/dev/null; then printf '\n[boot]\ncommand = /usr/local/bin/boxforge-start >/dev/null 2>&1 &\n' >> /etc/wsl.conf; fi
/usr/local/bin/boxforge-start
code=$?
[ "$code" = 0 ] && exit 0
case "$code" in
2) echo "--- 엔진이 시작하자마자 끝났습니다. 엔진의 로그:" >&2 ;;
3) echo "--- 엔진을 켜는 다른 작업이 90초 넘게 끝나지 않았습니다. 엔진의 로그:" >&2 ;;
*) echo "--- 엔진이 60초 안에 준비되지 않았습니다. 엔진의 로그:" >&2 ;;
esac
if [ -s /var/log/dockerd.log ]; then tail -n 25 /var/log/dockerd.log >&2; else echo "(엔진이 로그를 한 줄도 남기지 않았습니다)" >&2; fi
exit 1
`

// engineScript starts the engine of a distribution when it isn't running,
// with the starter as this version of BoxForge writes it (an install made
// by an older one has its own). When the engine doesn't come up, its last
// line says why.
const engineScript = `if [ -d /run/systemd/system ]; then
  systemctl start docker && exit 0
  echo "systemctl start docker: $(journalctl -u docker -n 3 --no-pager 2>/dev/null | tr '\n' ' ')"
  exit 1
fi
` + starterFiles + `/usr/local/bin/boxforge-start
code=$?
[ "$code" = 0 ] && exit 0
case "$code" in
2) why="엔진이 켜지다가 끝났습니다" ;;
3)
  # Who holds the lock: the processes that have it open, as seen here.
  held=$(for f in /proc/[0-9]*/fd/*; do [ "$(readlink "$f" 2>/dev/null)" = /run/boxforge-start.lock ] && { p=${f#/proc/}; p=${p%%/*}; echo "$p:$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | cut -c1-60)"; }; done 2>/dev/null | sort -u | tr '\n' ',')
  why="엔진을 켜는 다른 작업이 90초 넘게 끝나지 않았습니다(잠금을 쥔 것: ${held:-여기서 보이지 않음}; dockerd: $(pgrep -x dockerd 2>/dev/null | tr '\n' ' '))" ;;
*) why="엔진이 켜졌지만 1분 안에 답하지 않았습니다" ;;
esac
# What the engine says when asked, and whether its socket is there.
if [ -S /var/run/docker.sock ]; then ask=$( (timeout 10 docker info >/dev/null) 2>&1 | tail -n 1); why="$why; docker info: ${ask:-응답 없음(10초)}"; else why="$why; 소켓(/var/run/docker.sock) 없음"; fi
echo "$why; /var/log/dockerd.log: $(tail -n 4 /var/log/dockerd.log 2>/dev/null | tr '\n' ' ')"
exit 1
`

// StartEngine starts the engine in a distribution when it isn't running
// (at once when it is): for the docker command's pipe, which reaches the
// engine on its own.
func StartEngine(ctx context.Context, distro string) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	if err := runScript(ctx, distro, engineScript, nil); err != nil {
		return fmt.Errorf("WSL의 엔진(%s)을 켜지 못했습니다: %w", distro, err)
	}
	return nil
}

// restartEngine stops the engine and starts it again, so that settings
// written for it take effect.
const restartEngine = `if [ -d /run/systemd/system ]; then
  systemctl daemon-reload
  systemctl restart docker
else
  # The engine stops its containers first: with many running (an AI
  # agent's box stops in seconds) that is well past 15 seconds, and a new
  # engine started beside the old one ends at once. Up to a minute, then
  # it is made to stop.
  running() {
    for p in $(pgrep -x dockerd 2>/dev/null); do
      [ "$(awk '{print $3}' "/proc/$p/stat" 2>/dev/null)" = Z ] || return 0
    done
    return 1
  }
  pkill -x dockerd 2>/dev/null
  i=0
  while running && [ "$i" -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
  if running; then
    pkill -9 -x dockerd 2>/dev/null
    sleep 2
  fi
  if ! /usr/local/bin/boxforge-start; then
    sleep 3
    if ! /usr/local/bin/boxforge-start; then
      echo "the engine did not start again; the end of /var/log/dockerd.log:" >&2
      tail -n 5 /var/log/dockerd.log >&2
      exit 2
    fi
  fi
fi
`

// proxyScript makes the engine pull through a proxy ($1; "" for none)
// except for the hosts in $2. dockerd reads the proxy from its
// environment: systemd gives it from a drop-in, the starter from the same file.
const proxyScript = starterFiles + `mkdir -p /etc/boxforge
if [ -n "$1" ]; then
  printf 'HTTP_PROXY=%s\nHTTPS_PROXY=%s\nNO_PROXY=%s\nhttp_proxy=%s\nhttps_proxy=%s\nno_proxy=%s\n' "$1" "$1" "$2" "$1" "$1" "$2" > /etc/boxforge/proxy.env
else
  rm -f /etc/boxforge/proxy.env
fi
if [ -d /run/systemd/system ]; then
  mkdir -p /etc/systemd/system/docker.service.d
  printf '[Service]\nEnvironmentFile=-/etc/boxforge/proxy.env\n' > /etc/systemd/system/docker.service.d/boxforge-proxy.conf
fi
` + restartEngine

// caScript adds the certificate file $1 to the ones the distribution, and
// so the engine, trusts: what a company's network needs when it inspects
// HTTPS traffic.
const caScript = starterFiles + `[ -f "$1" ] || { echo "the certificate file can't be read from inside WSL: $1" >&2; exit 1; }
grep -q 'BEGIN CERTIFICATE' "$1" || { echo "that file is not a PEM certificate (it should begin with -----BEGIN CERTIFICATE-----)" >&2; exit 1; }
mkdir -p /usr/local/share/ca-certificates
cp "$1" "/usr/local/share/ca-certificates/boxforge-$2.crt"
update-ca-certificates >/dev/null 2>&1 || { echo "update-ca-certificates failed" >&2; exit 1; }
` + restartEngine

// runScript runs one of these scripts as root inside a distribution,
// telling line each line it prints.
func runScript(ctx context.Context, distro, script string, line func(string), args ...string) error {
	dir, err := dataDir()
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "run-*.sh")
	if err != nil {
		return err
	}
	file := f.Name()
	defer os.Remove(file)
	if _, err := f.WriteString(script); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	name, full := engines.InWSL(distro, append([]string{"sh", engines.WSLPath(file)}, args...)...)
	return clirunner.Run(ctx, "", []string{"WSL_UTF8=1"}, name, full, line)
}

// SetProxy makes the engine in a distribution use a proxy ("" for none),
// and restarts it.
func SetProxy(ctx context.Context, distro, proxy, noProxy string) error {
	return runScript(ctx, distro, proxyScript, nil, proxy, noProxy)
}

// TrustCA adds a certificate file on this PC to those the engine in a
// distribution trusts, and restarts it.
func TrustCA(ctx context.Context, distro, file string) error {
	name := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' {
			return r
		}
		return '-'
	}, strings.TrimSuffix(filepath.Base(file), filepath.Ext(file)))
	return runScript(ctx, distro, caScript, nil, engines.WSLPath(file), name)
}

// Keep starts (or, with on false, ends) the process that keeps a
// distribution alive while BoxForge is closed.
func Keep(distro string, on bool) error {
	if !on {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_, err := wsl(ctx, "-d", distro, "-u", "root", "--", "/usr/local/bin/boxforge-keepalive", "stop")
		return err
	}
	// Started and left: it is meant to outlive this program. A second one
	// finds the first running and ends at once.
	cmd := exec.Command(wslExe(), "-d", distro, "-u", "root", "--", "/usr/local/bin/boxforge-keepalive")
	clirunner.HideWindow(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// Installer runs the installation, one at a time.
type Installer struct {
	// Notify is called with the new status whenever it changes.
	Notify func(Status)

	mu     sync.Mutex
	st     Status
	cancel context.CancelFunc

	listOnce sync.Once
	listed   map[string]listed // Microsoft's distributions, by flavor ID
	choices  []Flavor
}

func wslExe() string {
	if p := os.Getenv("BOXFORGE_WSL"); p != "" {
		return p
	}
	return "wsl.exe"
}

// supported says whether this PC is one the installer knows.
func supported() (bool, string) {
	if os.Getenv("BOXFORGE_WSL") != "" {
		return true, ""
	}
	if runtime.GOOS == "windows" {
		return true, ""
	}
	return nativeSupported()
}

// dataDir is where the distribution's disk and the download are kept.
func dataDir() (string, error) {
	base, err := os.UserCacheDir() // %LOCALAPPDATA% on Windows
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "BoxForge", "wsl")
	return dir, os.MkdirAll(dir, 0o755)
}

// decode turns what wsl.exe printed into text: its own messages are UTF-16.
func decode(raw []byte) string {
	if bytes.IndexByte(raw, 0) < 0 {
		return string(raw)
	}
	u := make([]uint16, 0, len(raw)/2)
	for i := 0; i+1 < len(raw); i += 2 {
		u = append(u, uint16(raw[i])|uint16(raw[i+1])<<8)
	}
	return string(utf16.Decode(u))
}

// wsl runs wsl.exe and returns what it printed.
func wsl(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, wslExe(), args...)
	cmd.Env = append(os.Environ(), "WSL_UTF8=1")
	clirunner.HideWindow(cmd)
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(strings.ReplaceAll(decode(out), "\r", ""))
	if err != nil && text != "" {
		lines := strings.Split(text, "\n")
		return text, errors.New(strings.TrimSpace(lines[len(lines)-1]))
	}
	return text, err
}

// inDistro runs a command as root inside BoxForge's distribution.
func inDistro(ctx context.Context, args ...string) (string, error) {
	return wsl(ctx, append([]string{"-d", Distro, "-u", "root", "--"}, args...)...)
}

func hasWSL(ctx context.Context) bool {
	_, err := wsl(ctx, "--status")
	return err == nil
}

func hasDistro() bool {
	for _, d := range engines.Distros() {
		if d == Distro {
			return true
		}
	}
	return false
}

func hasDocker(ctx context.Context) bool {
	_, err := inDistro(ctx, "test", "-x", "/usr/bin/dockerd")
	return err == nil
}

func engineAnswers(ctx context.Context) bool {
	_, err := inDistro(ctx, "docker", "info")
	return err == nil
}

// Status returns where the installation stands, looking at the PC afresh
// when no run is under way.
func (in *Installer) Status() Status {
	flavors := in.flavors()
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.st.Running {
		return in.snapshot()
	}
	ok, why := supported()
	st := Status{Supported: ok, Reason: why, Steps: append([]Step{}, planFor()...), NeedsRestart: in.st.NeedsRestart, NeedsRelogin: in.st.NeedsRelogin, Error: in.st.Error, Log: in.st.Log, Flavors: flavors}
	st.Kind, st.Engine = "wsl", EngineID
	if n := native(); n != "" {
		st.Kind, st.Engine, st.Flavors = n, NativeEngine(), nil
		st.Installed = in.st.Installed
	}
	for i := range st.Steps {
		st.Steps[i].State = "todo"
	}
	if ok && native() == "" {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		// Only what can be seen without starting a stopped distribution.
		if hasWSL(ctx) {
			st.Steps[0].State = "done"
			if hasDistro() {
				st.Steps[1].State, st.Steps[2].State = "done", "done"
				st.Installed = in.st.Installed
			}
		}
	}
	in.st = st
	return in.snapshot()
}

// snapshot copies the status. Callers hold mu.
func (in *Installer) snapshot() Status {
	st := in.st
	st.Steps = append([]Step{}, in.st.Steps...)
	st.Log = append([]string{}, in.st.Log...)
	return st
}

func (in *Installer) update(f func(*Status)) {
	in.mu.Lock()
	f(&in.st)
	st := in.snapshot()
	in.mu.Unlock()
	if in.Notify != nil {
		in.Notify(st)
	}
}

func (in *Installer) step(id, state, detail string) {
	in.update(func(st *Status) {
		for i := range st.Steps {
			if st.Steps[i].ID == id {
				st.Steps[i].State, st.Steps[i].Detail = state, detail
			}
		}
	})
}

func (in *Installer) logf(format string, args ...any) {
	line := fmt.Sprintf(format, args...)
	in.update(func(st *Status) {
		st.Log = append(st.Log, line)
		if len(st.Log) > 300 {
			st.Log = st.Log[len(st.Log)-300:]
		}
	})
}

// Cancel stops a run that is under way.
func (in *Installer) Cancel() {
	in.mu.Lock()
	cancel := in.cancel
	in.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// Start begins the installation in the background. It returns false when
// one is already running or this PC is not supported.
func (in *Installer) Start(o Options) bool {
	flavors := in.flavors()
	in.mu.Lock()
	if ok, _ := supported(); !ok || in.st.Running {
		in.mu.Unlock()
		return false
	}
	ctx, cancel := context.WithCancel(context.Background())
	in.cancel = cancel
	in.st = Status{Supported: true, Running: true, Steps: append([]Step{}, planFor()...), Flavors: flavors, Kind: "wsl", Engine: EngineID}
	if n := native(); n != "" {
		in.st.Kind, in.st.Engine, in.st.Flavors = n, NativeEngine(), nil
	}
	for i := range in.st.Steps {
		in.st.Steps[i].State = "todo"
	}
	in.mu.Unlock()

	go func() {
		defer cancel()
		var active string
		var err error
		if native() != "" {
			active, err = in.runNative(ctx, o)
		} else {
			active, err = in.run(ctx, o)
		}
		in.update(func(st *Status) {
			st.Running = false
			st.Done, st.Total = 0, 0
			switch {
			case err == nil:
				st.Installed = !st.NeedsRestart && !st.NeedsRelogin
			case ctx.Err() != nil:
				st.Error = "설치를 취소했습니다. 다시 시작하면 끝난 단계는 건너뜁니다."
			default:
				st.Error = err.Error()
			}
			if err != nil {
				for i := range st.Steps {
					if st.Steps[i].ID == active {
						st.Steps[i].State = "error"
					}
				}
			}
		})
	}()
	return true
}

// run does the steps in order and returns the one it stopped in.
func (in *Installer) run(ctx context.Context, o Options) (string, error) {
	// 1. WSL itself.
	in.step("wsl", "active", "확인하는 중")
	if !hasWSL(ctx) {
		in.step("wsl", "active", "Windows에 WSL을 설치합니다. 관리자 권한을 묻는 창이 뜨면 허용해 주세요.")
		in.logf("wsl --install --no-distribution (관리자 권한)")
		if err := elevated(ctx, "wsl.exe", "--install", "--no-distribution"); err != nil {
			return "wsl", fmt.Errorf("WSL을 설치하지 못했습니다: %w", err)
		}
		if !hasWSL(ctx) {
			// Windows enables the feature at its next start.
			in.step("wsl", "done", "설치했습니다. Windows를 다시 시작해야 합니다.")
			in.update(func(st *Status) { st.NeedsRestart = true })
			return "", nil
		}
	}
	in.step("wsl", "done", "")

	dir, err := dataDir()
	if err != nil {
		return "download", err
	}
	if hasDistro() {
		in.step("download", "done", "이미 있습니다")
		in.step("distro", "done", "이미 있습니다")
	} else {
		// 2. The root filesystem, checked against the publisher's checksum.
		in.step("download", "active", "무엇을 받을지 확인하는 중")
		src, err := in.resolve(ctx, o, dir)
		if err != nil {
			return "download", err
		}
		file := src.file
		switch {
		case src.url == "":
			in.step("download", "done", "이 PC의 파일을 씁니다: "+file)
		default:
			in.step("download", "active", filepath.Base(file))
			if err := in.download(ctx, src); err != nil {
				return "download", err
			}
			if src.sha256 != "" {
				in.step("download", "done", "받은 파일이 원본과 같은지 확인했습니다")
			} else {
				in.step("download", "done", "받았습니다. 이 주소는 대조할 체크섬이 없어 확인하지 못했습니다")
			}
		}

		// 3. The distribution, beside and apart from the user's own.
		in.step("distro", "active", "가상 디스크를 만드는 중")
		in.logf("wsl --import %s …", Distro)
		if _, err := wsl(ctx, "--import", Distro, filepath.Join(dir, "disk"), file, "--version", "2"); err != nil {
			return "distro", fmt.Errorf("Linux를 만들지 못했습니다: %w", err)
		}
		if !src.keep {
			_ = os.Remove(file)
		}
		in.step("distro", "done", "")
	}

	// 4. Docker's packages.
	in.step("docker", "active", "")
	if hasDocker(ctx) {
		in.step("docker", "done", "이미 설치되어 있습니다")
	} else {
		script := filepath.Join(dir, "install-docker.sh")
		if err := os.WriteFile(script, []byte(installScript), 0o644); err != nil {
			return "docker", err
		}
		defer os.Remove(script)
		cas := ""
		if strings.TrimSpace(o.CAs) != "" {
			file := filepath.Join(dir, "company-ca.pem")
			if err := os.WriteFile(file, []byte(o.CAs), 0o644); err != nil {
				return "docker", err
			}
			defer os.Remove(file)
			cas = engines.WSLPath(file)
		}
		name, args := engines.InWSL(Distro, "sh", engines.WSLPath(script), o.Proxy, cas)
		certs := false
		err := clirunner.Run(ctx, "", []string{"WSL_UTF8=1"}, name, args, func(line string) {
			if strings.HasPrefix(line, "[") {
				in.step("docker", "active", line)
			}
			l := strings.ToLower(line)
			certs = certs || strings.Contains(l, "certificate") || strings.Contains(l, "x509")
			in.logf("%s", line)
		})
		if err != nil {
			if certs {
				// The screen offers the company's certificate (CertificateProblem).
				return "docker", fmt.Errorf("Docker Engine을 설치하지 못했습니다: %s. 회사 네트워크가 자체 인증서로 HTTPS를 들여다보는 경우입니다. 회사 인증서를 넣고 \"설치 계속\"을 누르세요 (%w)", CertificateProblem, err)
			}
			return "docker", fmt.Errorf("Docker Engine을 설치하지 못했습니다: %w", err)
		}
		in.step("docker", "done", "")
	}

	// 5. Start it. The distribution is restarted first so that its
	// settings (systemd) are the ones in effect.
	in.step("start", "active", "엔진을 시작하는 중")
	_, _ = wsl(ctx, "--terminate", Distro)
	starter := filepath.Join(dir, "start-docker.sh")
	if err := os.WriteFile(starter, []byte(startScript), 0o644); err != nil {
		return "start", err
	}
	defer os.Remove(starter)
	name, args := engines.InWSL(Distro, "sh", engines.WSLPath(starter))
	var said []string
	err = clirunner.Run(ctx, "", []string{"WSL_UTF8=1"}, name, args, func(line string) {
		said = append(said, line)
		in.logf("%s", line)
	})
	if err != nil {
		if ctx.Err() != nil {
			return "start", ctx.Err()
		}
		why := "엔진을 설치했지만 시작되지 않았습니다."
		// The engine's own last words are the reason: the last line that
		// is not one of this script's own headings.
		for n := len(said) - 1; n >= 0; n-- {
			if !strings.HasPrefix(said[n], "---") && !strings.HasPrefix(said[n], "(") {
				why += " 엔진이 남긴 말: " + said[n]
				break
			}
		}
		return "start", errors.New(why + " 아래 \"자세한 진행 내용\"에 엔진의 로그가 있습니다.")
	}
	deadline := time.Now().Add(60 * time.Second)
	for !engineAnswers(ctx) {
		if ctx.Err() != nil {
			return "start", ctx.Err()
		}
		if time.Now().After(deadline) {
			return "start", errors.New("엔진이 시작됐지만 응답하지 않습니다. 다시 시도해 주세요.")
		}
		time.Sleep(2 * time.Second)
	}
	in.step("start", "done", "엔진이 응답합니다")
	return "", nil
}

// download fetches the root filesystem and, when its publisher gives a
// SHA-256, checks it.
func (in *Installer) download(ctx context.Context, src source) error {
	file, want := src.file, src.sha256
	// One already here and intact (a run interrupted after it) is kept.
	if want != "" {
		if sum, err := sha256File(file); err == nil && sum == want {
			in.logf("이미 받아 둔 파일을 씁니다")
			return nil
		}
	}
	req, err := http.NewRequestWithContext(ctx, "GET", src.url, nil)
	if err != nil {
		return err
	}
	in.logf("GET %s", req.URL)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("내려받지 못했습니다: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("내려받지 못했습니다: 서버가 %s 로 답했습니다", res.Status)
	}
	in.update(func(st *Status) { st.Done, st.Total = 0, max(res.ContentLength, 0) })
	tmp := file + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	hash := sha256.New()
	var done int64
	var last time.Time
	buf := make([]byte, 256<<10)
	for {
		n, rerr := res.Body.Read(buf)
		if n > 0 {
			if _, err := f.Write(buf[:n]); err != nil {
				f.Close()
				os.Remove(tmp)
				return err
			}
			hash.Write(buf[:n])
			done += int64(n)
			if time.Since(last) > 200*time.Millisecond {
				last = time.Now()
				in.update(func(st *Status) { st.Done = done })
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			os.Remove(tmp)
			return fmt.Errorf("내려받다가 끊겼습니다: %w", rerr)
		}
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	in.update(func(st *Status) { st.Done = done })
	if got := hex.EncodeToString(hash.Sum(nil)); want != "" && got != want {
		os.Remove(tmp)
		return errors.New("받은 파일이 원본과 다릅니다(체크섬 불일치). 네트워크가 내용을 바꿨을 수 있습니다. 다시 시도해 주세요.")
	}
	return os.Rename(tmp, file)
}

// fetch returns a small text file from the web.
func fetch(ctx context.Context, url string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return "", err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", fmt.Errorf("the server answered %s", res.Status)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return string(b), err
}

// findSum finds name's line in a SHA256SUMS list: "<hex>  name" or "<hex> *name".
func findSum(r io.Reader, name string) (string, error) {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == name && len(f[0]) == 64 {
			return strings.ToLower(f[0]), nil
		}
	}
	return "", fmt.Errorf("%s is not in the checksum list", name)
}

func sha256File(file string) (string, error) {
	f, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Remove deletes BoxForge's distribution, and with it every image,
// container and volume of the engine inside.
func Remove(ctx context.Context) error {
	if !hasDistro() {
		return nil
	}
	_, err := wsl(ctx, "--unregister", Distro)
	return err
}
