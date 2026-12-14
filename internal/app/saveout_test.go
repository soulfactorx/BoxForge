package app

import (
	"archive/tar"
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// A tar as the engine sends it: one file, or a folder with one in it.
func engineTar(t *testing.T, dir bool) archiver {
	t.Helper()
	var b bytes.Buffer
	w := tar.NewWriter(&b)
	name := "a.txt"
	if dir {
		_ = w.WriteHeader(&tar.Header{Name: "d/", Typeflag: tar.TypeDir, Mode: 0o755})
		name = "d/a.txt"
	}
	_ = w.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Mode: 0o644, Size: 5})
	_, _ = w.Write([]byte("hello"))
	_ = w.Close()
	data := b.Bytes()
	return func(context.Context, string) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(data)), nil }
}

// In the desktop app the user picks where a file goes: the Downloads
// folder first, then the folder last used; nothing is written when they
// cancel.
func TestSaveOutAsks(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	other := t.TempDir()
	var asked [][2]string
	answer := ""
	saveAs, lastSaveDir = func(dir, name string) (string, error) {
		asked = append(asked, [2]string{dir, name})
		return answer, nil
	}, ""
	defer func() { saveAs, lastSaveDir = nil, "" }()

	// Cancelled: nothing.
	if got, err := saveOut(engineTar(t, false), "/x/a.txt", "vol"); err != nil || got != "" {
		t.Fatalf("cancelled: %q %v", got, err)
	}
	if asked[0] != [2]string{filepath.Join(home, "Downloads"), "a.txt"} {
		t.Fatalf("proposed %v", asked[0])
	}

	// Picked elsewhere, over a file that is there: replaced.
	answer = filepath.Join(other, "mine.txt")
	_ = os.WriteFile(answer, []byte("old"), 0o644)
	got, err := saveOut(engineTar(t, false), "/x/a.txt", "vol")
	if err != nil || got != answer {
		t.Fatalf("saved %q %v", got, err)
	}
	if b, _ := os.ReadFile(answer); string(b) != "hello" {
		t.Fatalf("content %q", b)
	}

	// A folder is a .tar; the folder last used is proposed.
	answer = filepath.Join(other, "d.tar")
	if _, err := saveOut(engineTar(t, true), "/x/d", "vol"); err != nil {
		t.Fatal(err)
	}
	if asked[2] != [2]string{other, "d.tar"} {
		t.Fatalf("proposed %v", asked[2])
	}
	if st, err := os.Stat(answer); err != nil || st.Size() == 0 {
		t.Fatalf("tar not written: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(other, "*.boxforge-part")); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
}
