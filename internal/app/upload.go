package app

import (
	"archive/tar"
	"context"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// Putting a file of this machine into a container or a volume. In the
// desktop app the file is one the user chose with the system's window; in
// a browser it is one the browser sent to the web server's inbox first.

// fromInbox removes a file the browser sent, once it has been put where
// it was going: the server keeps no copy.
func fromInbox(file string) {
	if inbox := os.Getenv("BOXFORGE_INBOX"); inbox != "" && strings.HasPrefix(filepath.Clean(file), filepath.Clean(inbox)+string(filepath.Separator)) {
		os.Remove(file)
	}
}

// Limits is how much a container may use: memory in bytes and CPU in
// cores, 0 for no limit.
type Limits struct {
	Memory int64   `json:"memory"`
	CPUs   float64 `json:"cpus"`
}

// LimitContainer changes a running container's limits without remaking it.
func (a *App) LimitContainer(id string, l Limits) error {
	if l.Memory < 0 || l.CPUs < 0 {
		return fmt.Errorf("a limit can't be below zero")
	}
	if l.Memory > 0 && l.Memory < 6<<20 {
		return fmt.Errorf("the memory limit must be at least 6 MB")
	}
	ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
	defer cancel()
	return a.eng().Containers().Limit(ctx, id, l.Memory, l.CPUs)
}

// Leftovers are the images BoxForge made for its own work (copying,
// exporting, keeping a container to undo a remake) that are still there:
// normally removed as the work ends, they stay when it was cut short.
func (a *App) Leftovers() []string {
	out := []string{}
	for _, im := range a.mirror().Images() {
		if im.InUse > 0 {
			continue
		}
		for _, t := range im.Tags {
			if strings.HasPrefix(t, "boxforge-copy/") || strings.HasPrefix(t, "boxforge-export/") || strings.HasPrefix(t, "boxforge-undo/") {
				out = append(out, t)
			}
		}
	}
	return out
}

// RemoveLeftovers removes those images and returns how many went.
func (a *App) RemoveLeftovers() (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	n := 0
	var first error
	for _, t := range a.Leftovers() {
		if err := a.eng().Images().Remove(ctx, t, false); err != nil {
			if first == nil {
				first = err
			}
			continue
		}
		n++
	}
	return n, first
}

// Several files and folders at once.

// UploadItem is one file or folder of this machine to put somewhere: As is
// where it goes under the target folder ("" for its own name; the browser
// gives a folder's files as "folder/sub/file").
type UploadItem struct {
	File string `json:"file"`
	As   string `json:"as"`
}

// manyPickers ask for several files, or for a folder; the desktop shell
// sets them.
var (
	filesPicker  func() ([]string, error)
	folderUpload func() (string, error)
)

// SetUploadPickers gives the app the shell's windows for choosing several
// files and a folder to put into a container or a volume.
func SetUploadPickers(files func() ([]string, error), folder func() (string, error)) {
	filesPicker, folderUpload = files, folder
}

// PickUploadFiles asks for files to put somewhere; none when cancelled.
func (a *App) PickUploadFiles() ([]string, error) {
	if filesPicker == nil {
		return nil, fmt.Errorf("no file window here")
	}
	l, err := filesPicker()
	if l == nil {
		l = []string{}
	}
	return l, err
}

// PickUploadFolder asks for a folder to put somewhere, with all in it; ""
// when cancelled.
func (a *App) PickUploadFolder() (string, error) {
	if folderUpload == nil {
		return "", fmt.Errorf("no folder window here")
	}
	return folderUpload()
}

// cleanAs is the place under the target folder an item goes, refused when
// it would climb out of it.
func cleanAs(as, file string) (string, error) {
	if as == "" {
		as = filepath.Base(file)
	}
	as = strings.ReplaceAll(as, "\\", "/")
	clean := path.Clean("/" + as)[1:]
	if clean == "" || clean == "." {
		return "", fmt.Errorf("%s: no name to put it under", file)
	}
	for _, part := range strings.Split(as, "/") {
		if part == ".." {
			return "", fmt.Errorf("%s: a name can't go up a folder (..)", as)
		}
	}
	return clean, nil
}

// tarOfMany is the items as one tar stream: folders with all in them, the
// folders above each entry written first. It returns how many files.
func tarOfMany(items []UploadItem) (io.ReadCloser, int, error) {
	type entry struct{ src, name string }
	var files []entry
	var dirs []string
	for _, it := range items {
		at, err := cleanAs(it.As, it.File)
		if err != nil {
			return nil, 0, err
		}
		st, err := os.Lstat(it.File)
		if err != nil {
			return nil, 0, err
		}
		if !st.IsDir() {
			files = append(files, entry{it.File, at})
			continue
		}
		dirs = append(dirs, at)
		err = filepath.WalkDir(it.File, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return err
			}
			rel, _ := filepath.Rel(it.File, p)
			if rel == "." {
				return nil
			}
			name := path.Join(at, filepath.ToSlash(rel))
			if d.IsDir() {
				dirs = append(dirs, name)
			} else {
				files = append(files, entry{p, name})
			}
			return nil
		})
		if err != nil {
			return nil, 0, err
		}
	}
	if len(files) == 0 && len(dirs) == 0 {
		return nil, 0, fmt.Errorf("nothing to put")
	}
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		made := map[string]bool{}
		mkdir := func(d string) error {
			var chain []string
			for ; d != "." && d != "/" && d != "" && !made[d]; d = path.Dir(d) {
				chain = append(chain, d)
			}
			for i := len(chain) - 1; i >= 0; i-- {
				made[chain[i]] = true
				if err := tw.WriteHeader(&tar.Header{Name: chain[i] + "/", Mode: 0o755, ModTime: time.Now(), Typeflag: tar.TypeDir}); err != nil {
					return err
				}
			}
			return nil
		}
		put := func(e entry) error {
			if err := mkdir(path.Dir(e.name)); err != nil {
				return err
			}
			st, err := os.Lstat(e.src)
			if err != nil {
				return err
			}
			if st.Mode()&os.ModeSymlink != 0 {
				to, err := os.Readlink(e.src)
				if err != nil {
					return err
				}
				return tw.WriteHeader(&tar.Header{Name: e.name, Linkname: to, Mode: 0o777, ModTime: st.ModTime(), Typeflag: tar.TypeSymlink})
			}
			if !st.Mode().IsRegular() {
				return nil // a device, a pipe: not something to copy
			}
			f, err := os.Open(e.src)
			if err != nil {
				return err
			}
			defer f.Close()
			mode := int64(st.Mode().Perm())
			if mode&0o400 == 0 {
				mode = 0o644
			}
			if err := tw.WriteHeader(&tar.Header{Name: e.name, Mode: mode, Size: st.Size(), ModTime: st.ModTime(), Typeflag: tar.TypeReg}); err != nil {
				return err
			}
			_, err = io.Copy(tw, f)
			return err
		}
		var err error
		for _, d := range dirs {
			if err = mkdir(d); err != nil {
				break
			}
		}
		for _, e := range files {
			if err != nil {
				break
			}
			err = put(e)
		}
		if err == nil {
			err = tw.Close()
		}
		pw.CloseWithError(err)
	}()
	return pr, len(files), nil
}

// ContainerUploadMany puts files and folders of this machine, with all in
// them, into a folder of the container; it returns how many files went.
func (a *App) ContainerUploadMany(id, dir string, items []UploadItem) (int, error) {
	return a.uploadMany(items, func(ctx context.Context, t io.Reader) error {
		return a.eng().Containers().Put(ctx, id, path.Clean("/"+dir), t)
	})
}

// VolumeUploadMany does the same into a folder of the volume.
func (a *App) VolumeUploadMany(volume, dir string, items []UploadItem) (int, error) {
	return a.uploadMany(items, func(ctx context.Context, t io.Reader) error {
		return a.eng().Volumes().Put(ctx, volume, path.Clean("/"+dir), t)
	})
}

func (a *App) uploadMany(items []UploadItem, put func(context.Context, io.Reader) error) (int, error) {
	defer func() {
		for _, it := range items {
			fromInbox(it.File)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	t, n, err := tarOfMany(items)
	if err != nil {
		return 0, err
	}
	defer t.Close()
	if err := put(ctx, t); err != nil {
		return 0, err
	}
	return n, nil
}
