package app

import (
	"archive/tar"
	"archive/zip"
	"compress/flate"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine"
	"github.com/soulfactorx/boxforge/internal/version"
	"gopkg.in/yaml.v3"
)

// A bundle is containers put in one file to take to another PC: for each,
// its description, its image, and the data of its volumes. The file is a
// zip (so that parts of unknown size can be written as they come):
//
//	manifest.json                what is inside
//	containers/<n>.json          the engine's description of a container
//	images/<n>.tar               an image, as `docker save` writes it
//	volumes/<name>.tar           a volume's data
//	folders/<n>.tar              a folder (or file) of the engine's machine
//	                             a container mounts, and a Compose project's
//	                             files, to be put back at the same place
//
// Taking one in makes the images, volumes and containers on the engine in
// use; the containers are made, not started.

// BundleExt is the bundle file's ending.
const BundleExt = ".boxforge"

// BundleInfo is a bundle's manifest.
type BundleInfo struct {
	Format     int               `json:"format"`
	App        string            `json:"app"`     // the BoxForge version that wrote it
	Created    int64             `json:"created"` // when
	Runtime    string            `json:"runtime"` // the kind of engine it came from
	Containers []BundleContainer `json:"containers"`
	Volumes    []string          `json:"volumes"`
	Folders    []BundleFolder    `json:"folders,omitempty"`
	// Missing are the folders and files that should have been kept but
	// couldn't be read where the bundle was made.
	Missing []string `json:"missing,omitempty"`
}

// BundleFolder is a folder or file of the machine the engine ran on, kept
// to be put back at the same path: what a container mounts from there
// (a Compose project's ./config), and the project's Compose files.
type BundleFolder struct {
	Path    string `json:"path"`
	Archive string `json:"archive"`
	Compose bool   `json:"compose,omitempty"` // a Compose file of the project
}

// BundleContainer is one container in a bundle.
type BundleContainer struct {
	Name    string   `json:"name"`
	Image   string   `json:"image"`   // the name its image has in the bundle
	File    string   `json:"file"`    // its description
	Archive string   `json:"archive"` // its image
	Volumes []string `json:"volumes"`
}

// Pickers for the bundle file; the desktop shell sets them.
var (
	saveBundle func(name string) (string, error)
	openBundle func() (string, error)
)

// SetBundlePickers gives the app the shell's dialogs for saving and
// opening a bundle.
func SetBundlePickers(save func(name string) (string, error), open func() (string, error)) {
	saveBundle, openBundle = save, open
}

// PickExportFile asks where to save a bundle. In a browser there is no
// dialog: the Downloads folder is proposed.
func (a *App) PickExportFile(name string) (string, error) {
	name = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`/\:*?"<>|`, r) {
			return '-'
		}
		return r
	}, name)
	if saveBundle != nil {
		return saveBundle(name + BundleExt)
	}
	dir, err := downloads()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, name+BundleExt), nil
}

// PickExportFileDefault proposes a place for a bundle without asking.
func (a *App) PickExportFileDefault(name string) (string, error) {
	save := saveBundle
	saveBundle = nil
	defer func() { saveBundle = save }()
	return a.PickExportFile(name)
}

// PickImportFile asks which bundle to open; "" when there is no dialog.
func (a *App) PickImportFile() (string, error) {
	if openBundle == nil {
		return "", nil
	}
	return openBundle()
}

// ExportBundle writes the containers to a bundle file. What it is doing
// arrives as "transfer" events.
func (a *App) ExportBundle(key string, ids []string, file string, o CopyOptions) (err error) {
	if len(ids) == 0 {
		return errors.New("choose at least one container")
	}
	file = strings.TrimSpace(file)
	if file == "" {
		return errors.New("the file to write is not named")
	}
	if !strings.HasSuffix(strings.ToLower(file), BundleExt) {
		file += BundleExt
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*pullTimeout)
	defer cancel()
	say := func(text string) { a.emit("transfer", Transfer{Key: key, Text: text}) }
	rt := a.eng()

	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	// Written beside its place and moved there when whole: a bundle that
	// exists is a bundle that is complete.
	part := file + ".part"
	f, err := os.Create(part)
	if err != nil {
		return err
	}
	defer func() {
		f.Close()
		if err != nil {
			os.Remove(part)
		}
	}()
	zw := zip.NewWriter(f)
	zw.RegisterCompressor(zip.Deflate, func(w io.Writer) (io.WriteCloser, error) { return flate.NewWriter(w, flate.BestSpeed) })
	put := func(name string, from io.Reader, told func(int64)) error {
		w, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = io.Copy(w, &counting{r: from, tell: told})
		return err
	}

	info := BundleInfo{Format: 1, App: version.Version, Created: time.Now().Unix(), Volumes: []string{}}
	if ei, err := rt.Info(ctx); err == nil {
		info.Runtime = ei.Runtime
	}
	sent := map[string]string{} // image name → its file in the bundle
	many, _ := rt.Images().(engine.ManySaver)
	var together []string
	folders := &hostPaths{}
	vols := map[string]bool{}
	for n, id := range ids {
		raw, err := rt.Containers().Inspect(ctx, id)
		if err != nil {
			return err
		}
		var c struct {
			Name   string
			Config struct {
				Image  string
				Labels map[string]string
			}
			Mounts []struct{ Type, Name, Source, Destination string }
		}
		if err := json.Unmarshal(raw, &c); err != nil {
			return err
		}
		name := strings.TrimPrefix(c.Name, "/")
		entry := BundleContainer{Name: name, Image: c.Config.Image, File: fmt.Sprintf("containers/%d.json", n), Volumes: []string{}}
		if entry.Image == "" {
			// containerd's description names the image at the top.
			var top struct{ Image string }
			_ = json.Unmarshal(raw, &top)
			entry.Image = top.Image
		}
		if o.Changes {
			// The container as it is now, made into an image for the journey.
			entry.Image = "boxforge-export/" + strings.ToLower(name) + ":" + time.Now().Format("20060102-150405")
			say(name + ": 지금 상태를 이미지로 만드는 중")
			if err := rt.Containers().Commit(ctx, id, entry.Image); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			defer func(ref string) {
				ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
				defer cancel()
				_ = rt.Images().Remove(ctx, ref, false)
			}(entry.Image)
		}
		if have := sent[entry.Image]; have != "" {
			entry.Archive = have
		} else if many != nil {
			// All in one archive at the end: a layer the images share
			// (a JDK, a base system) goes in once.
			entry.Archive = "images/all.tar"
			sent[entry.Image] = entry.Archive
			together = append(together, entry.Image)
		} else {
			entry.Archive = fmt.Sprintf("images/%d.tar", n)
			sent[entry.Image] = entry.Archive
			say(name + ": 이미지를 담는 중")
			rc, err := rt.Images().Save(ctx, entry.Image)
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			var last time.Time
			err = put(entry.Archive, rc, func(done int64) {
				if time.Since(last) > 500*time.Millisecond {
					last = time.Now()
					say(fmt.Sprintf("%s: 이미지를 담는 중 · %.1f MB", name, float64(done)/(1<<20)))
				}
			})
			rc.Close()
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
		}
		if err := put(entry.File, strings.NewReader(string(raw)), func(int64) {}); err != nil {
			return err
		}
		for _, m := range c.Mounts {
			if m.Type != "volume" || m.Name == "" || !o.Volumes {
				continue
			}
			entry.Volumes = append(entry.Volumes, m.Name)
			if vols[m.Name] {
				continue
			}
			vols[m.Name] = true
			info.Volumes = append(info.Volumes, m.Name)
			say("볼륨 " + m.Name + "의 데이터를 담는 중")
			rc, err := rt.Volumes().Archive(ctx, m.Name, "/")
			if err != nil {
				return fmt.Errorf("volume %s: %w", m.Name, err)
			}
			err = put("volumes/"+m.Name+".tar", rc, func(int64) {})
			rc.Close()
			if err != nil {
				return fmt.Errorf("volume %s: %w", m.Name, err)
			}
		}
		if o.Folders {
			for _, m := range c.Mounts {
				if m.Type == "bind" && !engine.OwnMount(m.Source, m.Destination) {
					folders.add(m.Source, false)
				}
			}
			// The project's Compose files, so that it can be managed
			// (up, down, edited) where it is taken.
			for _, key := range []string{"com.docker.compose.project.config_files", "com.docker.compose.project.environment_file"} {
				for _, f := range strings.Split(c.Config.Labels[key], ",") {
					folders.add(strings.TrimSpace(f), true)
				}
			}
		}
		info.Containers = append(info.Containers, entry)
	}
	if len(together) > 0 {
		say(fmt.Sprintf("이미지 %d개를 담는 중 (같은 레이어는 한 번만)", len(together)))
		rc, err := many.SaveMany(ctx, together)
		if err != nil {
			return err
		}
		var last time.Time
		err = put("images/all.tar", rc, func(done int64) {
			if time.Since(last) > 500*time.Millisecond {
				last = time.Now()
				say(fmt.Sprintf("이미지 %d개를 담는 중 · %.1f MB", len(together), float64(done)/(1<<20)))
			}
		})
		rc.Close()
		if err != nil {
			return err
		}
	}
	for i, f := range folders.list() {
		say(fmt.Sprintf("폴더 %s를 담는 중", f.path))
		dir, base := path.Split(f.path)
		// A Windows path is read on this PC itself when it is here (the
		// engine may not see the drives), else through the engine.
		rc, err := localArchive(f.path)
		if rc == nil {
			rc, err = rt.Volumes().Archive(ctx, path.Clean(dir), base)
		}
		if err != nil {
			// Gone from the machine (or not readable): listed, and said in
			// the notes of the import.
			info.Missing = append(info.Missing, f.path)
			continue
		}
		bf := BundleFolder{Path: f.path, Archive: fmt.Sprintf("folders/%d.tar", i), Compose: f.compose}
		err = put(bf.Archive, rc, func(int64) {})
		rc.Close()
		if err != nil {
			return fmt.Errorf("folder %s: %w", f.path, err)
		}
		info.Folders = append(info.Folders, bf)
	}
	manifest, _ := json.MarshalIndent(info, "", "  ")
	if err := put("manifest.json", strings.NewReader(string(manifest)), func(int64) {}); err != nil {
		return err
	}
	if err := zw.Close(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	say("파일을 마무리하는 중")
	return os.Rename(part, file)
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// readBundle opens a bundle and reads its manifest.
func readBundle(file string) (*zip.ReadCloser, BundleInfo, error) {
	var info BundleInfo
	zr, err := zip.OpenReader(file)
	if err != nil {
		return nil, info, fmt.Errorf("this is not a BoxForge bundle, or it is damaged: %w", err)
	}
	m, err := zr.Open("manifest.json")
	if err != nil {
		zr.Close()
		return nil, info, errors.New("this is not a BoxForge bundle: it has no manifest")
	}
	defer m.Close()
	if err := json.NewDecoder(io.LimitReader(m, 4<<20)).Decode(&info); err != nil || info.Format != 1 {
		zr.Close()
		return nil, info, errors.New("this bundle was written by a newer BoxForge; update and try again")
	}
	return zr, info, nil
}

// InspectBundle says what a bundle holds.
func (a *App) InspectBundle(file string) (BundleInfo, error) {
	zr, info, err := readBundle(strings.TrimSpace(file))
	if err != nil {
		return info, err
	}
	zr.Close()
	return info, nil
}

// ImportBundle makes a bundle's images, volumes and containers on the
// engine in use. Nothing that is there is replaced: a volume or container
// whose name is taken is left as it is and said so in the notes
// ("volume-kept:<name>", "container-kept:<name>"), beside the engine's own
// notes on what a container could not carry over.
func (a *App) ImportBundle(key, file string, start bool) ([]string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*pullTimeout)
	defer cancel()
	say := func(text string) { a.emit("transfer", Transfer{Key: key, Text: text}) }
	zr, info, err := readBundle(strings.TrimSpace(file))
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	rt := a.eng()
	notes := []string{}

	loaded := map[string]bool{}
	for _, c := range info.Containers {
		if loaded[c.Archive] {
			continue
		}
		loaded[c.Archive] = true
		say(c.Name + ": 이미지를 넣는 중")
		in, err := zr.Open(c.Archive)
		if err != nil {
			return notes, fmt.Errorf("the bundle lacks %s", c.Archive)
		}
		var last time.Time
		err = rt.Images().Load(ctx, &counting{r: in, tell: func(done int64) {
			if time.Since(last) > 500*time.Millisecond {
				last = time.Now()
				say(fmt.Sprintf("%s: 이미지를 넣는 중 · %.1f MB", c.Name, float64(done)/(1<<20)))
			}
		}})
		in.Close()
		if err != nil {
			return notes, fmt.Errorf("%s: %w", c.Name, err)
		}
	}
	have := map[string]bool{}
	if list, err := rt.Volumes().List(ctx); err == nil {
		for _, v := range list {
			have[v.Name] = true
		}
	}
	for _, name := range info.Volumes {
		if have[name] {
			notes = append(notes, "volume-kept:"+name)
			continue
		}
		say("볼륨 " + name + "의 데이터를 넣는 중")
		in, err := zr.Open("volumes/" + name + ".tar")
		if err != nil {
			return notes, fmt.Errorf("the bundle lacks the data of volume %s", name)
		}
		err = rt.Volumes().Restore(ctx, name, in)
		in.Close()
		if err != nil {
			return notes, fmt.Errorf("volume %s: %w", name, err)
		}
	}
	// Windows' folders brought to a Mac or Linux PC go to this PC's own
	// folders (the user's home for the user's), where its Compose and the
	// user can see them.
	move := a.windowsMover()
	// The folders, back at their paths on this engine's machine: where one
	// has content already (the same PC's drive, or taken before), it is kept.
	for _, f := range info.Folders {
		to, moved := move(f.Path)
		dir, base := path.Split(to)
		dir = path.Clean(dir)
		fresh := firstMissing(to)
		if moved {
			// On this PC: looked at here, and the folders above it made
			// as the user (asking the engine would have it make them as
			// root). The archive's entries are named by the folder's last
			// name, which a move keeps.
			if _, err := os.Lstat(to); err == nil {
				notes = append(notes, "folder-kept:"+to)
				continue
			}
			_ = os.MkdirAll(dir, 0o755)
			// What the engine makes as root is below what was made here.
			fresh = firstMissing(to)
		} else if rc, err := rt.Volumes().Archive(ctx, dir, base); err == nil {
			rc.Close()
			notes = append(notes, "folder-kept:"+to)
			continue
		}
		say(fmt.Sprintf("폴더 %s를 되살리는 중", to))
		in, err := zr.Open(f.Archive)
		if err != nil {
			return notes, fmt.Errorf("the bundle lacks %s", f.Archive)
		}
		err = rt.Volumes().Put(ctx, dir, "/", in)
		if err == nil {
			giveToUser(ctx, rt, fresh)
		}
		in.Close()
		if err != nil {
			return notes, fmt.Errorf("folder %s: %w", f.Path, err)
		}
		if moved {
			notes = append(notes, "folder-moved:"+windowsName(f.Path)+"="+to)
		} else {
			notes = append(notes, "folder-made:"+f.Path)
		}
	}

	names := map[string]bool{}
	if list, err := rt.Containers().List(ctx); err == nil {
		for _, c := range list {
			names[c.Name] = true
		}
	}
	_, composeImages, manual := composeFiles(zr, info)
	said := map[string]bool{}
	for _, m := range info.Missing {
		to, _ := move(m)
		if _, err := os.Stat(to); err != nil && !said[to] {
			said[to] = true
			notes = append(notes, "folder-missing:"+windowsName(m))
		}
	}
	var made []madeContainer
	for _, c := range info.Containers {
		in, err := zr.Open(c.File)
		if err != nil {
			return notes, fmt.Errorf("the bundle lacks %s", c.File)
		}
		raw, err := io.ReadAll(io.LimitReader(in, 16<<20))
		in.Close()
		if err != nil {
			return notes, err
		}
		var desc struct {
			Config struct {
				Image  string
				Labels map[string]string
			}
		}
		_ = json.Unmarshal(raw, &desc)
		// A project's Compose file that should be on this PC and isn't
		// (not in the bundle: the PC it was made on couldn't read it).
		for _, f := range strings.Split(desc.Config.Labels["com.docker.compose.project.config_files"], ",") {
			if to, moved := move(strings.TrimSpace(f)); moved && !said[to] {
				if _, err := os.Stat(to); err != nil {
					said[to] = true
					notes = append(notes, "compose-missing:"+windowsName(f)+"="+to)
				}
			}
		}
		original := desc.Config.Image
		if journeyName(original) {
			// Made from an image carried before (a bundle of a bundle):
			// its own name is in the project's Compose file.
			l := desc.Config.Labels
			if name := composeImages[l["com.docker.compose.project"]+"/"+l["com.docker.compose.service"]]; name != "" {
				original = name
			}
		}
		if names[c.Name] {
			// Left as it is; its image still gets its own name, for
			// Compose (an import done before the name was given).
			asOriginal(ctx, rt, c.Image, original)
			notes = append(notes, "container-kept:"+c.Name)
			continue
		}
		raw = movePaths(raw, move)
		say(c.Name + ": 컨테이너를 만드는 중")
		id, more, err := rt.Containers().CreateFrom(ctx, raw, asOriginal(ctx, rt, c.Image, original))
		if err != nil {
			return notes, fmt.Errorf("%s: %w", c.Name, portTaken(err))
		}
		made = append(made, madeContainer{id: id, name: c.Name, raw: raw})
		for _, n := range more {
			if !contains(notes, n) {
				notes = append(notes, n)
			}
		}
	}
	if start {
		// Starting can be given up from the screen (StopImportStart): the
		// rest isn't started, and what was started is stopped again; what
		// was imported stays.
		stop := make(chan struct{})
		importStops.Store(key, stop)
		defer importStops.Delete(key)
		stopped := func() bool {
			select {
			case <-stop:
				return true
			default:
				return false
			}
		}
		var started []madeContainer
		order, waits := startOrder(made, composeDeps(zr, info))
	starting:
		for _, m := range order {
			// Left off when Compose brings the project up: here too.
			if manual[m.service()] {
				notes = append(notes, "start-manual:"+m.name)
				continue
			}
			// What it waits for, as Compose would: those it depends on
			// being healthy (or done) first.
			for _, w := range waits[m.name] {
				if msg := a.waitFor(ctx, w, say, stop); msg != "" {
					notes = append(notes, msg)
				}
				if stopped() {
					break starting
				}
			}
			if stopped() {
				break
			}
			say(fmt.Sprintf("%s: 시작하는 중", m.name))
			if err := rt.Containers().Start(ctx, m.id); err != nil {
				notes = append(notes, "start-failed:"+m.name+"="+portTaken(err).Error())
			} else {
				started = append(started, m)
			}
		}
		if stopped() {
			say("시작을 그만두는 중: 시작한 컨테이너를 멈춥니다")
			for i := len(started) - 1; i >= 0; i-- {
				_ = rt.Containers().Stop(context.Background(), started[i].id)
			}
			notes = append(notes, "start-stopped")
		}
	}
	return notes, nil
}

// hostPaths gathers the folders and files of the engine's machine to put in
// a bundle: each once, none inside another already there, and none of the
// system's own (the engine's socket, /proc, …).
type hostPaths struct {
	all []struct {
		path    string
		compose bool
	}
}

func (h *hostPaths) add(p string, compose bool) {
	p = enginePath(p)
	if !path.IsAbs(p) || p == "/" || systemPath(p) {
		return
	}
	for i, have := range h.all {
		if have.path == p || strings.HasPrefix(p, have.path+"/") {
			return
		}
		if strings.HasPrefix(have.path, p+"/") {
			h.all[i].path = p // a folder that holds one already there
			return
		}
	}
	h.all = append(h.all, struct {
		path    string
		compose bool
	}{p, compose})
}

func (h *hostPaths) list() []struct {
	path    string
	compose bool
} {
	return h.all
}

// enginePath is a path as the engine's machine names it. Compose run on
// Windows (as Kiri's is) writes its files' Windows paths into its labels;
// an engine in WSL sees the drive C: as /mnt/c.
func enginePath(p string) string {
	p = strings.ReplaceAll(strings.TrimSpace(p), "\\", "/")
	if len(p) >= 3 && p[1] == ':' && p[2] == '/' && ((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= 'a' && p[0] <= 'z')) {
		p = "/mnt/" + strings.ToLower(p[:1]) + p[2:]
	}
	if p == "" {
		return ""
	}
	return path.Clean(p)
}

// systemPath is a path of the machine itself, mounted for what it is there
// (the engine's socket, devices, the clock), not for its content.
func systemPath(p string) bool {
	for _, root := range []string{"/proc", "/sys", "/dev", "/run", "/var/run", "/var/lib/docker", "/etc/localtime", "/etc/timezone", "/tmp/.X11-unix", "/lib/modules", "/boot"} {
		if p == root || strings.HasPrefix(p, root+"/") {
			return true
		}
	}
	return false
}

type madeContainer struct {
	id, name string
	raw      []byte
}

// service is the Compose service it is of, as project/service.
func (m madeContainer) service() string {
	var c struct {
		Config struct{ Labels map[string]string }
	}
	_ = json.Unmarshal(m.raw, &c)
	return c.Config.Labels["com.docker.compose.project"] + "/" + c.Config.Labels["com.docker.compose.service"]
}

// dependency is one container waiting for another: the name of the one
// waited for, and for what (service_started, service_healthy,
// service_completed_successfully), as in Compose.
type dependency struct {
	name, condition string
}

// composeDeps reads the depends_on of the Compose files in a bundle, by
// project/service. Compose writes them into a label too, but not every
// engine keeps it whole (Kiri's left some out).
func composeDeps(zr *zip.ReadCloser, info BundleInfo) map[string][]dependency {
	deps, _, _ := composeFiles(zr, info)
	return deps
}

// composeFiles reads the Compose files in a bundle: each service's
// depends_on and image name, by project/service, and those that are
// started by hand only.
func composeFiles(zr *zip.ReadCloser, info BundleInfo) (map[string][]dependency, map[string]string, map[string]bool) {
	deps, images, manual := map[string][]dependency{}, map[string]string{}, map[string]bool{}
	// The project each Compose file belongs to, from the containers' labels.
	project := map[string]string{}
	for _, c := range info.Containers {
		in, err := zr.Open(c.File)
		if err != nil {
			continue
		}
		var d struct {
			Config struct{ Labels map[string]string }
		}
		_ = json.NewDecoder(io.LimitReader(in, 16<<20)).Decode(&d)
		in.Close()
		for _, f := range strings.Split(d.Config.Labels["com.docker.compose.project.config_files"], ",") {
			if f = enginePath(f); f != "" {
				project[f] = d.Config.Labels["com.docker.compose.project"]
			}
		}
	}
	for _, f := range info.Folders {
		p, ok := project[f.Path]
		if !f.Compose || !ok {
			continue
		}
		in, err := zr.Open(f.Archive)
		if err != nil {
			continue
		}
		tr := tar.NewReader(in)
		for {
			h, err := tr.Next()
			if err != nil {
				break
			}
			if h.Typeflag != tar.TypeReg || h.Size > 4<<20 {
				continue
			}
			b, _ := io.ReadAll(tr)
			d, im := parseCompose(b)
			for svc, list := range d {
				deps[p+"/"+svc] = append(deps[p+"/"+svc], list...)
			}
			for svc, name := range im {
				images[p+"/"+svc] = name
			}
			names, _ := manualIn(b)
			for _, svc := range names {
				manual[p+"/"+svc] = true
			}
		}
		in.Close()
	}
	return deps, images, manual
}

// parseCompose reads one Compose file's services: what each depends on,
// and the image each runs (as written; one built here is named by Compose
// after the project, so none is given for it).
func parseCompose(b []byte) (map[string][]dependency, map[string]string) {
	deps, images := map[string][]dependency{}, map[string]string{}
	var doc struct {
		Services map[string]struct {
			Image     string    `yaml:"image"`
			DependsOn yaml.Node `yaml:"depends_on"`
		} `yaml:"services"`
	}
	if yaml.Unmarshal(b, &doc) != nil {
		return deps, images
	}
	for svc, def := range doc.Services {
		if def.Image != "" && !strings.Contains(def.Image, "${") {
			images[svc] = def.Image
		}
		n := def.DependsOn
		switch n.Kind {
		case yaml.SequenceNode: // [db, cache]
			for _, e := range n.Content {
				deps[svc] = append(deps[svc], dependency{e.Value, "service_started"})
			}
		case yaml.MappingNode: // db: {condition: service_healthy}
			for i := 0; i+1 < len(n.Content); i += 2 {
				cond := "service_started"
				var opts struct {
					Condition string `yaml:"condition"`
				}
				if n.Content[i+1].Decode(&opts) == nil && opts.Condition != "" {
					cond = opts.Condition
				}
				deps[svc] = append(deps[svc], dependency{n.Content[i].Value, cond})
			}
		}
	}
	return deps, images
}

// startOrder puts the containers after those they depend on (Compose's
// depends_on, from its label and its files), the others as they came. It
// also says, by container name, what each must wait for before it starts:
// containers (by name) to be healthy or done.
func startOrder(made []madeContainer, fromFiles map[string][]dependency) ([]madeContainer, map[string][]dependency) {
	service := map[string]int{} // project/service → index
	deps := make([][]dependency, len(made))
	project := make([]string, len(made))
	for i, m := range made {
		var c struct {
			Config struct{ Labels map[string]string }
		}
		_ = json.Unmarshal(m.raw, &c)
		l := c.Config.Labels
		p := l["com.docker.compose.project"]
		project[i] = p
		svc := l["com.docker.compose.service"]
		if svc != "" {
			service[p+"/"+svc] = i
		}
		for _, d := range strings.Split(l["com.docker.compose.depends_on"], ",") {
			parts := strings.Split(strings.TrimSpace(d), ":")
			if parts[0] == "" {
				continue
			}
			cond := "service_started"
			if len(parts) > 1 {
				cond = parts[1]
			}
			deps[i] = append(deps[i], dependency{parts[0], cond})
		}
		for _, d := range fromFiles[p+"/"+svc] {
			have := false
			for _, x := range deps[i] {
				have = have || x.name == d.name
			}
			if !have {
				deps[i] = append(deps[i], d)
			}
		}
	}
	waits := map[string][]dependency{}
	var out []madeContainer
	done := make([]bool, len(made))
	var visit func(i, depth int)
	visit = func(i, depth int) {
		if done[i] || depth > len(made) {
			return
		}
		for _, d := range deps[i] {
			j, ok := service[project[i]+"/"+d.name]
			if !ok {
				continue
			}
			visit(j, depth+1)
			if d.condition == "service_healthy" || d.condition == "service_completed_successfully" {
				waits[made[i].name] = append(waits[made[i].name], dependency{made[j].name, d.condition})
			}
		}
		if !done[i] {
			done[i] = true
			out = append(out, made[i])
		}
	}
	for i := range made {
		visit(i, 0)
	}
	return out, waits
}

// waitFor waits, up to 15 minutes, for a started container to be healthy
// (or to have ended well, for service_completed_successfully). It returns
// a note when it gave up: "wait-failed:<name>=<why>".
func (a *App) waitFor(ctx context.Context, d dependency, say func(string), stop <-chan struct{}) string {
	began := time.Now()
	deadline := began.Add(15 * time.Minute)
	restarts := -1
	var told time.Time
	for time.Now().Before(deadline) {
		raw, err := a.eng().Containers().Inspect(ctx, d.name)
		if err != nil {
			return ""
		}
		var st struct {
			RestartCount int
			State        struct {
				Status   string
				ExitCode int
				Health   *struct{ Status string }
			}
		}
		_ = json.Unmarshal(raw, &st)
		// One that keeps falling over and being started again won't get
		// ready by waiting: given up after a few rounds.
		if restarts < 0 {
			restarts = st.RestartCount
		} else if st.RestartCount-restarts >= 3 {
			return fmt.Sprintf("wait-failed:%s=restarted %d times while waiting", d.name, st.RestartCount-restarts)
		}
		switch {
		case d.condition == "service_completed_successfully":
			if st.State.Status == "exited" {
				if st.State.ExitCode == 0 {
					return ""
				}
				return fmt.Sprintf("wait-failed:%s=exit %d", d.name, st.State.ExitCode)
			}
		case st.State.Health == nil:
			return "" // no health check: started is all there is to wait for
		case st.State.Health.Status == "healthy":
			return ""
		case st.State.Status == "exited" || st.State.Status == "dead":
			return fmt.Sprintf("wait-failed:%s=%s", d.name, st.State.Status)
		}
		// Where it stands, now and then: how long, and its state.
		if time.Since(told) > 15*time.Second {
			told = time.Now()
			state := st.State.Status
			if st.State.Health != nil {
				state += ", " + st.State.Health.Status
			}
			say(fmt.Sprintf("%s가 준비(healthy)되기를 기다리는 중 · %d초 · 지금 %s", d.name, int(time.Since(began).Seconds()), state))
		}
		select {
		case <-ctx.Done():
			return "wait-failed:" + d.name + "=" + ctx.Err().Error()
		case <-stop:
			return ""
		case <-time.After(3 * time.Second):
		}
	}
	return "wait-failed:" + d.name + "=not healthy within 15 minutes"
}

// asOriginal gives an image carried under a name of the journey (the
// container's state made into an image, "boxforge-export/…") the name its
// container's image had, unless the engine has that name already, and
// returns the name to make the container from. Compose looks its images up
// by those names: without them, "up" went to fetch nexadmin:v1 from the
// internet.
func asOriginal(ctx context.Context, rt engine.Runtime, carried, original string) string {
	if original == "" || journeyName(original) || original == carried || strings.HasPrefix(original, "sha256:") || rt.Images().Exists(ctx, original) {
		return carried
	}
	if err := rt.Images().Tag(ctx, carried, original); err != nil {
		return carried
	}
	// The journey's name, no longer needed: only the name comes off.
	_ = rt.Images().Remove(ctx, carried, false)
	return original
}

// journeyName reports whether an image name is one BoxForge gave a
// container's state for a journey, not the image's own.
func journeyName(name string) bool {
	return strings.HasPrefix(name, "boxforge-export/") || strings.HasPrefix(name, "boxforge-copy/")
}

// firstMissing is the highest folder of a path that this PC doesn't have
// ("" when the whole path is there): what putting the path back makes.
func firstMissing(p string) string {
	missing := ""
	for q := path.Clean(p); q != "/" && q != "."; q = path.Dir(q) {
		if _, err := os.Lstat(q); err == nil {
			break
		}
		missing = q
	}
	return missing
}

// giveToUser gives what putting a folder back made to the user running
// BoxForge, when the engine is on this PC (the folder is now here) and the
// engine made it as root: otherwise the user couldn't change its files
// (the project's Compose file, say). Not on Windows, where the engine's
// machine is WSL's, nor for an engine elsewhere.
func giveToUser(ctx context.Context, rt engine.Runtime, made string) {
	if made == "" || runtime.GOOS == "windows" || os.Getuid() <= 0 {
		return
	}
	st, err := os.Stat(made)
	if err != nil {
		return // not on this PC: the engine is elsewhere
	}
	if uid, ok := fileOwner(st); ok && uid == os.Getuid() {
		return
	}
	if o, ok := rt.Volumes().(engine.HostOwner); ok {
		_ = o.Chown(ctx, made, os.Getuid(), os.Getgid())
	}
}

// importStops are the imports starting what they made, by key: closing one
// gives that starting up.
var importStops sync.Map

// StopImportStart gives up starting what an import made (it was chosen by
// mistake, or a container never gets ready): the rest isn't started, and
// what was started is stopped. What was imported stays.
func (a *App) StopImportStart(key string) {
	if v, ok := importStops.LoadAndDelete(key); ok {
		close(v.(chan struct{}))
	}
}

// windowsMover is where a bundle's Windows paths go on this PC: on a Mac or
// Linux PC whose engine is here (colima shares the home folder with its
// machine), C:\Users\<name>\x goes to ~/x and the rest of a drive to
// ~/BoxForge-imported/<drive>/…, so that Compose (which runs here) finds
// the project's files and the user can open them. Elsewhere, and for any
// other path, a path stays as it is.
func (a *App) windowsMover() func(string) (string, bool) {
	keep := func(p string) (string, bool) { return p, false }
	if runtime.GOOS == "windows" {
		return keep
	}
	a.emu.RLock()
	t := a.target
	a.emu.RUnlock()
	if t.Kind == "wsl" || t.Kind == "ssh" || strings.HasPrefix(t.Host, "tcp://") || strings.HasPrefix(t.Host, "ssh://") {
		return keep
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return keep
	}
	return func(p string) (string, bool) { return homeFor(p, home) }
}

// homeFor is a Windows path (C:\…, C:/…, or WSL's /mnt/c/…) as a path in
// home; anything else stays. A /mnt/<letter> that is a real folder here is
// this PC's own.
func homeFor(p, home string) (string, bool) {
	q := enginePath(p)
	if !strings.HasPrefix(q, "/mnt/") {
		return p, false
	}
	parts := strings.Split(strings.TrimPrefix(q, "/mnt/"), "/")
	if len(parts) < 2 || len(parts[0]) != 1 {
		return p, false
	}
	if _, err := os.Stat("/mnt/" + parts[0]); err == nil {
		return p, false
	}
	if len(parts) >= 3 && strings.EqualFold(parts[1], "users") {
		return filepath.Join(append([]string{home}, parts[3:]...)...), true
	}
	return filepath.Join(append([]string{home, "BoxForge-imported", parts[0]}, parts[1:]...)...), true
}

// windowsName is a /mnt/c/… path as Windows writes it (C:\…), to say
// where a folder came from.
func windowsName(p string) string {
	q := enginePath(p)
	parts := strings.SplitN(strings.TrimPrefix(q, "/mnt/"), "/", 2)
	if !strings.HasPrefix(q, "/mnt/") || len(parts) != 2 || len(parts[0]) != 1 {
		return p
	}
	return strings.ToUpper(parts[0]) + ":\\" + strings.ReplaceAll(parts[1], "/", "\\")
}

// movePaths changes the paths of this PC in a container's description as
// move says: what it mounts, and the Compose labels naming its project's
// files and folder.
func movePaths(raw []byte, move func(string) (string, bool)) []byte {
	var d map[string]any
	if json.Unmarshal(raw, &d) != nil {
		return raw
	}
	changed := false
	one := func(p string) string {
		if to, ok := move(p); ok {
			changed = true
			return to
		}
		return p
	}
	if hc, ok := d["HostConfig"].(map[string]any); ok {
		if binds, ok := hc["Binds"].([]any); ok {
			for i, b := range binds {
				if s, ok := b.(string); ok {
					src, rest := bindSource(s)
					binds[i] = one(src) + rest
				}
			}
		}
		if ms, ok := hc["Mounts"].([]any); ok {
			for _, m := range ms {
				if mm, ok := m.(map[string]any); ok && mm["Type"] == "bind" {
					if s, ok := mm["Source"].(string); ok {
						mm["Source"] = one(s)
					}
				}
			}
		}
	}
	if ms, ok := d["Mounts"].([]any); ok {
		for _, m := range ms {
			if mm, ok := m.(map[string]any); ok && mm["Type"] == "bind" {
				if s, ok := mm["Source"].(string); ok {
					mm["Source"] = one(s)
				}
			}
		}
	}
	if cfg, ok := d["Config"].(map[string]any); ok {
		if labels, ok := cfg["Labels"].(map[string]any); ok {
			for _, key := range []string{"com.docker.compose.project.config_files", "com.docker.compose.project.environment_file", "com.docker.compose.project.working_dir"} {
				s, ok := labels[key].(string)
				if !ok || s == "" {
					continue
				}
				list := strings.Split(s, ",")
				for i, f := range list {
					list[i] = one(strings.TrimSpace(f))
				}
				labels[key] = strings.Join(list, ",")
			}
		}
	}
	if !changed {
		return raw
	}
	out, err := json.Marshal(d)
	if err != nil {
		return raw
	}
	return out
}

// bindSource splits a bind ("src:dst[:mode]") into its source and the
// rest (":dst[:mode]"); a Windows source keeps its drive's colon.
func bindSource(b string) (string, string) {
	from := 0
	if len(b) >= 3 && b[1] == ':' && (b[2] == '\\' || b[2] == '/') {
		from = 2
	}
	i := strings.Index(b[from:], ":")
	if i < 0 {
		return b, ""
	}
	return b[:from+i], b[from+i:]
}

// localPath is where a path of the engine's machine (/mnt/c/…) is on this
// PC, when BoxForge runs on the Windows whose drives those are; "" when it
// is not here. A variable for tests.
var localPath = func(p string) string {
	if runtime.GOOS != "windows" || !strings.HasPrefix(p, "/mnt/") {
		return ""
	}
	return windowsName(p)
}

// localArchive is a folder or file of this PC as a tar whose entries are
// named from its last name, as the engine's archive names them; nil when
// it isn't on this PC.
func localArchive(p string) (io.ReadCloser, error) {
	local := localPath(p)
	if local == "" {
		return nil, nil
	}
	root, err := os.Lstat(local)
	if err != nil {
		return nil, nil
	}
	base := filepath.Base(local)
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		one := func(file, name string, st os.FileInfo) error {
			link := ""
			if st.Mode()&os.ModeSymlink != 0 {
				link, _ = os.Readlink(file)
			} else if !st.Mode().IsRegular() && !st.IsDir() {
				return nil // a pipe or device: not content
			}
			h, err := tar.FileInfoHeader(st, link)
			if err != nil {
				return err
			}
			h.Name = name
			if st.IsDir() {
				h.Name += "/"
			}
			if err := tw.WriteHeader(h); err != nil {
				return err
			}
			if !st.Mode().IsRegular() {
				return nil
			}
			f, err := os.Open(file)
			if err != nil {
				return err
			}
			defer f.Close()
			_, err = io.Copy(tw, f)
			return err
		}
		err := one(local, base, root)
		if err == nil && root.IsDir() {
			err = filepath.Walk(local, func(file string, st os.FileInfo, err error) error {
				if err != nil || file == local {
					return err
				}
				rel, err := filepath.Rel(local, file)
				if err != nil {
					return err
				}
				return one(file, base+"/"+filepath.ToSlash(rel), st)
			})
		}
		if err == nil {
			err = tw.Close()
		}
		pw.CloseWithError(err)
	}()
	return pr, nil
}
