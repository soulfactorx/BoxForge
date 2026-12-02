package dockercli

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// A file of the docker command BoxForge puts on a PC that has none: the
// Docker CLI for Windows and its Compose and Buildx plugins, all free
// (Apache-2.0). Versions and checksums are fixed here, and what is
// downloaded is checked against them.
type file struct {
	URL    string
	SHA256 string
	// Inside, for a zip: the one file taken out of it.
	Inside string
	// To is where it goes, under the bin folder.
	To string
}

var files = []file{
	{URL: "https://download.docker.com/win/static/stable/x86_64/docker-29.10.1.zip", SHA256: "cda7ca0c5d7f7373ffbeec50d811de64c22efc43d2cbd10a2e4c95fdea3f4a09", Inside: "docker/docker.exe", To: "docker.exe"},
	{URL: "https://github.com/docker/compose/releases/download/v5.8.1/docker-compose-windows-x86_64.exe", SHA256: "7a0e8c884521adfb5dbf7c6250f89172cd7f5cb68ce284c401cc3fe1a116f988", To: filepath.Join("cli-plugins", "docker-compose.exe")},
	{URL: "https://github.com/docker/buildx/releases/download/v0.39.1/buildx-v0.39.1.windows-amd64.exe", SHA256: "4a665d2c71f6f87a42313cb8847b8e834e2dfb1626a1b57fcdbaacf41a6c8387", To: filepath.Join("cli-plugins", "docker-buildx.exe")},
}

// Versions says what Install puts in, for the screen.
const Versions = "Docker CLI 29.10.1 · Compose 5.8.1 · Buildx 0.39.1"

// BinDir is where BoxForge keeps the docker command it installs:
// %LOCALAPPDATA%\BoxForge\bin. BOXFORGE_DOCKER_BIN names another (tests).
func BinDir() string {
	if d := os.Getenv("BOXFORGE_DOCKER_BIN"); d != "" {
		return d
	}
	if runtime.GOOS != "windows" {
		return ""
	}
	base, err := os.UserCacheDir() // %LOCALAPPDATA% on Windows
	if err != nil {
		return ""
	}
	return filepath.Join(base, "BoxForge", "bin")
}

func exeName() string {
	if runtime.GOOS == "windows" {
		return "docker.exe"
	}
	return "docker"
}

// Ours is the docker command BoxForge installed, when it did.
func Ours() string {
	dir := BinDir()
	if dir == "" {
		return ""
	}
	p := filepath.Join(dir, "docker.exe")
	if _, err := os.Stat(p); err != nil {
		return ""
	}
	return p
}

// FindCLI finds the docker command a terminal would run: on the PATH (the
// user's and the system's as now set, not only as BoxForge started with),
// else the one BoxForge installed.
func FindCLI() string {
	for _, dir := range searchPath() {
		p := filepath.Join(dir, exeName())
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	if p, err := exec.LookPath("docker"); err == nil {
		return p
	}
	return Ours()
}

// Install puts the docker command into the bin folder, puts that folder on
// the user's PATH and has the docker command find its plugins there.
// say tells how far it got.
func Install(ctx context.Context, say func(string)) error {
	dir := BinDir()
	if dir == "" {
		return errors.New("only on Windows")
	}
	if err := os.MkdirAll(filepath.Join(dir, "cli-plugins"), 0o755); err != nil {
		return err
	}
	for _, f := range files {
		if err := fetchFile(ctx, f, dir, say); err != nil {
			return err
		}
	}
	if err := AddPluginDir(filepath.Join(dir, "cli-plugins"), true); err != nil {
		return err
	}
	return SetUserPath(dir, true)
}

// Uninstall takes away what Install put in: the bin folder, its place on
// the PATH and in config.json.
func Uninstall() error {
	dir := BinDir()
	if dir == "" {
		return errors.New("only on Windows")
	}
	if err := SetUserPath(dir, false); err != nil {
		return err
	}
	if err := AddPluginDir(filepath.Join(dir, "cli-plugins"), false); err != nil {
		return err
	}
	return os.RemoveAll(dir)
}

// fetchFile downloads one file, checks it, and puts it in place (out of
// its zip, for the Docker CLI).
func fetchFile(ctx context.Context, f file, dir string, say func(string)) error {
	name := f.URL[strings.LastIndex(f.URL, "/")+1:]
	say(name + " 받는 중")
	req, err := http.NewRequestWithContext(ctx, "GET", f.URL, nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("%s을(를) 받지 못했습니다: %w", name, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s을(를) 받지 못했습니다: 서버가 %s 로 답했습니다", name, res.Status)
	}
	tmp, err := os.CreateTemp(dir, ".download-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	hash := sha256.New()
	var done int64
	buf := make([]byte, 256<<10)
	for {
		n, rerr := res.Body.Read(buf)
		if n > 0 {
			if _, err := tmp.Write(buf[:n]); err != nil {
				tmp.Close()
				return err
			}
			hash.Write(buf[:n])
			done += int64(n)
			if res.ContentLength > 0 && done%(4<<20) < int64(n) {
				say(fmt.Sprintf("%s 받는 중 · %d%%", name, done*100/res.ContentLength))
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			tmp.Close()
			return fmt.Errorf("%s을(를) 받다가 끊겼습니다: %w", name, rerr)
		}
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if got := hex.EncodeToString(hash.Sum(nil)); got != f.SHA256 {
		return fmt.Errorf("받은 %s이(가) 원본과 다릅니다(체크섬 불일치). 네트워크가 내용을 바꿨을 수 있습니다", name)
	}
	to := filepath.Join(dir, f.To)
	if f.Inside == "" {
		return replace(tmp.Name(), to)
	}
	z, err := zip.OpenReader(tmp.Name())
	if err != nil {
		return err
	}
	defer z.Close()
	for _, zf := range z.File {
		if zf.Name != f.Inside {
			continue
		}
		in, err := zf.Open()
		if err != nil {
			return err
		}
		out, err := os.CreateTemp(dir, ".unzip-*")
		if err != nil {
			in.Close()
			return err
		}
		_, err = io.Copy(out, io.LimitReader(in, 512<<20))
		in.Close()
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			os.Remove(out.Name())
			return err
		}
		return replace(out.Name(), to)
	}
	return fmt.Errorf("%s 안에 %s이(가) 없습니다", name, f.Inside)
}

// replace puts a file in place of another, which may be in use (a
// docker command running): that one is moved aside first, as Windows
// lets a running program be renamed but not overwritten.
func replace(from, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	if _, err := os.Stat(to); err == nil {
		old := to + ".old"
		_ = os.Remove(old)
		if err := os.Rename(to, old); err != nil {
			return err
		}
		defer os.Remove(old)
	}
	if err := os.Rename(from, to); err != nil {
		return err
	}
	return os.Chmod(to, 0o755)
}

// EditPath puts dir at the end of a Windows PATH value (folders split by
// ";"), or takes every entry of it out; the rest is kept as it was.
func EditPath(cur, dir string, on bool) string {
	var keep []string
	for _, d := range strings.Split(cur, ";") {
		if d == "" {
			continue
		}
		if strings.EqualFold(strings.TrimRight(strings.TrimSpace(d), `\/`), strings.TrimRight(dir, `\/`)) {
			continue
		}
		keep = append(keep, d)
	}
	if on {
		keep = append(keep, dir)
	}
	return strings.Join(keep, ";")
}
