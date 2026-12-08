// Package update keeps the app current from the project's GitHub releases:
// it finds the newest release, downloads this platform's program, checks it
// against the release's checksum list, and puts it in place of the one
// running. The new one starts at the next launch.
package update

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Where releases are published. BOXFORGE_UPDATE_API names a stand-in for tests.
func api() string {
	if u := os.Getenv("BOXFORGE_UPDATE_API"); u != "" {
		return u
	}
	return "https://api.github.com/repos/soulfactorx/BoxForge/releases/latest"
}

// Release is one published version.
type Release struct {
	Version string `json:"version"` // without the tag's "v"
	Notes   string `json:"notes"`
	Page    string `json:"page"`

	asset string // download address of this platform's program
	sums  string // download address of the checksum list
}

// Server is set by the web server: its program has a name of its own in
// a release, and updates itself with that one, not the desktop app.
var Server bool

// AssetName is what this platform's program is called in a release.
func AssetName() string {
	if Server {
		name := "BoxForge-server-" + runtime.GOOS + "-" + runtime.GOARCH
		if runtime.GOOS == "windows" {
			name += ".exe"
		}
		return name
	}
	switch runtime.GOOS {
	case "windows":
		return "BoxForge-windows-" + runtime.GOARCH + ".exe"
	case "darwin":
		// One program for both Intel and Apple chips: the one inside the app.
		return "BoxForge-darwin-universal"
	}
	return "BoxForge-" + runtime.GOOS + "-" + runtime.GOARCH
}

// The project's own pages, and its files as they are at a version: asked
// when the API isn't (BOXFORGE_UPDATE_WEB and BOXFORGE_UPDATE_RAW for tests).
func web() string {
	if u := os.Getenv("BOXFORGE_UPDATE_WEB"); u != "" {
		return u
	}
	return "https://github.com/soulfactorx/BoxForge"
}

func raw() string {
	if u := os.Getenv("BOXFORGE_UPDATE_RAW"); u != "" {
		return u
	}
	return "https://raw.githubusercontent.com/soulfactorx/BoxForge"
}

var errNoRelease = errors.New("no release has been published yet")

// Latest finds the newest release: asked of GitHub's API, and when that
// refuses (it answers each address 60 times an hour without signing in,
// and on a company's network many people share one address: 403), of the
// project's own release pages, which have no such limit.
func Latest(ctx context.Context) (Release, error) {
	rel, err := latestAPI(ctx)
	if err == nil || errors.Is(err, errNoRelease) || ctx.Err() != nil {
		return rel, err
	}
	// A stand-in API (the tests) is not followed to the real pages.
	if os.Getenv("BOXFORGE_UPDATE_API") != "" && os.Getenv("BOXFORGE_UPDATE_WEB") == "" {
		return rel, err
	}
	if rel, werr := latestWeb(ctx); werr == nil {
		return rel, nil
	} else {
		return Release{}, fmt.Errorf("%v; the release page didn't answer either: %v", err, werr)
	}
}

// latestWeb reads the newest release off the project's pages: where
// releases/latest leads (…/releases/tag/v1.2.3), its files at their fixed
// addresses, and what changed from the changelog at that version.
func latestWeb(ctx context.Context) (Release, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", web()+"/releases/latest", nil)
	if err != nil {
		return Release{}, err
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return Release{}, err
	}
	res.Body.Close()
	tag := ""
	if loc := res.Header.Get("Location"); loc != "" {
		if i := strings.LastIndex(loc, "/releases/tag/"); i >= 0 {
			tag = loc[i+len("/releases/tag/"):]
		}
	}
	if _, ok := parts(tag); !ok {
		return Release{}, fmt.Errorf("the release page answered %s", res.Status)
	}
	rel := Release{
		Version: strings.TrimPrefix(tag, "v"),
		Page:    web() + "/releases/tag/" + tag,
		asset:   web() + "/releases/download/" + tag + "/" + AssetName(),
		sums:    web() + "/releases/download/" + tag + "/checksums.txt",
	}
	if res, err := get(ctx, raw()+"/"+tag+"/CHANGELOG.md"); err == nil {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
		res.Body.Close()
		rel.Notes = changelogSection(string(b), rel.Version)
	}
	return rel, nil
}

// changelogSection is what CHANGELOG.md says under "## version" (what a
// release's notes are made of).
func changelogSection(log, version string) string {
	head := "## " + version + "\n"
	i := strings.Index(log, head)
	if i < 0 {
		return ""
	}
	rest := log[i+len(head):]
	if j := strings.Index(rest, "\n## "); j >= 0 {
		rest = rest[:j]
	}
	return strings.TrimSpace(rest)
}

func latestAPI(ctx context.Context) (Release, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", api(), nil)
	if err != nil {
		return Release{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return Release{}, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return Release{}, errNoRelease
	}
	if res.StatusCode != http.StatusOK {
		// GitHub says why (its limit for the address, say).
		var why struct {
			Message string `json:"message"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&why)
		if why.Message != "" {
			return Release{}, fmt.Errorf("the release server answered %s (%s)", res.Status, why.Message)
		}
		return Release{}, fmt.Errorf("the release server answered %s", res.Status)
	}
	var body struct {
		TagName string `json:"tag_name"`
		Body    string `json:"body"`
		HTMLURL string `json:"html_url"`
		Assets  []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&body); err != nil {
		return Release{}, err
	}
	rel := Release{Version: strings.TrimPrefix(body.TagName, "v"), Notes: body.Body, Page: body.HTMLURL}
	for _, a := range body.Assets {
		switch a.Name {
		case AssetName():
			rel.asset = a.URL
		case "checksums.txt":
			rel.sums = a.URL
		}
	}
	return rel, nil
}

// HasProgram reports whether the release carries a program for this
// platform, with a checksum to check it by.
func (r Release) HasProgram() bool { return r.asset != "" && r.sums != "" }

// parts splits "1.12.3" into numbers; ok is false for anything else.
func parts(v string) ([3]int, bool) {
	var out [3]int
	f := strings.Split(strings.TrimPrefix(v, "v"), ".")
	if len(f) != 3 {
		return out, false
	}
	for i, s := range f {
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// Newer reports whether latest is a later version than current. A build
// that carries no proper version ("dev") is never updated.
func Newer(current, latest string) bool {
	c, ok1 := parts(current)
	l, ok2 := parts(latest)
	if !ok1 || !ok2 {
		return false
	}
	for i := range c {
		if l[i] != c[i] {
			return l[i] > c[i]
		}
	}
	return false
}

func get(ctx context.Context, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("the download server answered %s", res.Status)
	}
	return res, nil
}

// wanted reads the checksum list for name's SHA-256.
func wanted(ctx context.Context, url, name string) (string, error) {
	res, err := get(ctx, url)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	sc := bufio.NewScanner(io.LimitReader(res.Body, 1<<20))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == name && len(f[0]) == 64 {
			return strings.ToLower(f[0]), nil
		}
	}
	return "", fmt.Errorf("%s is not in the release's checksum list", name)
}

// program is where this program's file was when it started. It is asked
// once, then: after an update has moved the running file aside, Linux
// answers with the moved file's name (….old), which is the old version.
var program, programErr = func() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}()

// Program returns the path this program is started by: the place an
// update puts the new version.
func Program() (string, error) { return program, programErr }

// Apply downloads the release's program and puts it in place of the one
// running, which goes on running until it is closed. progress is told the
// bytes fetched so far and the total (0 while unknown).
func Apply(ctx context.Context, r Release, progress func(done, total int64)) error {
	if !r.HasProgram() {
		return errors.New("this release has no program for this kind of PC")
	}
	exe, err := Program()
	if err != nil {
		return err
	}
	want, err := wanted(ctx, r.sums, AssetName())
	if err != nil {
		return err
	}
	res, err := get(ctx, r.asset)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	// Beside the program, so that moving it into place is one step on the
	// same disk.
	fresh := exe + ".new"
	f, err := os.OpenFile(fresh, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return fmt.Errorf("the folder the app is in can't be written to (%w); move the app to a folder of your own", err)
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
				os.Remove(fresh)
				return err
			}
			hash.Write(buf[:n])
			done += int64(n)
			if progress != nil && time.Since(last) > 200*time.Millisecond {
				last = time.Now()
				progress(done, max(res.ContentLength, 0))
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			os.Remove(fresh)
			return rerr
		}
	}
	if err := f.Close(); err != nil {
		os.Remove(fresh)
		return err
	}
	if got := hex.EncodeToString(hash.Sum(nil)); got != want {
		os.Remove(fresh)
		return errors.New("the download does not match the release's checksum; it was not installed")
	}
	// A running program can't be written over, but it can be moved aside:
	// the old one keeps running from its new name and is removed at the
	// next start.
	old, err := moveAside(exe)
	if err != nil {
		os.Remove(fresh)
		return err
	}
	if err := os.Rename(fresh, exe); err != nil {
		_ = os.Rename(old, exe) // put it back
		os.Remove(fresh)
		return err
	}
	return nil
}

// moveAside moves the program to a free name beside it: ….old, or, when
// that can't be cleared, ….old1, ….old2, … On Windows ….old can be the very
// file this program is running from (updated twice without a restart):
// that one can be neither removed nor replaced while it runs.
func moveAside(exe string) (string, error) {
	var first error
	for i := 0; i < 20; i++ {
		old := exe + ".old"
		if i > 0 {
			old += strconv.Itoa(i)
		}
		if err := removeAll(old); err != nil && !os.IsNotExist(err) {
			if first == nil {
				first = err
			}
			continue
		}
		if _, err := os.Lstat(old); err == nil {
			continue // still there (in use)
		}
		err := os.Rename(exe, old)
		if err == nil {
			return old, nil
		}
		if first == nil {
			first = err
		}
		if !os.IsPermission(err) && !errors.Is(err, os.ErrExist) {
			return "", err
		}
	}
	return "", first
}

// removeAll is os.RemoveAll; tests stand in a file that is in use.
var removeAll = os.RemoveAll

// Cleanup removes what an earlier update left beside the program.
func Cleanup() {
	exe, err := Program()
	if err != nil {
		return
	}
	os.Remove(exe + ".new")
	// Also the .old.old… files a version that lost track of its own name left.
	if left, err := filepath.Glob(exe + ".old*"); err == nil {
		for _, f := range left {
			if strings.Trim(strings.TrimPrefix(f, exe), ".old0123456789") == "" {
				os.Remove(f)
			}
		}
	}
}
