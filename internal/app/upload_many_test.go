package app

import (
	"archive/tar"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTarOfMany(t *testing.T) {
	root := t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(root, "site", "css", "empty"), 0o755))
	must(os.WriteFile(filepath.Join(root, "site", "index.html"), []byte("<p>hi</p>"), 0o644))
	must(os.WriteFile(filepath.Join(root, "site", "css", "a.css"), []byte("p{}"), 0o600))
	must(os.WriteFile(filepath.Join(root, "one.txt"), []byte("1"), 0o644))
	inbox := filepath.Join(root, "upload-123")
	must(os.WriteFile(inbox, []byte("deep"), 0o644))

	rc, n, err := tarOfMany([]UploadItem{
		{File: filepath.Join(root, "site")},
		{File: filepath.Join(root, "one.txt"), As: ""},
		{File: inbox, As: "pics/2024/deep.txt"},
	})
	must(err)
	defer rc.Close()
	if n != 4 {
		t.Errorf("files = %d, want 4", n)
	}
	got := map[string]string{}
	tr := tar.NewReader(rc)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		must(err)
		b, _ := io.ReadAll(tr)
		got[h.Name] = string(b)
	}
	for name, want := range map[string]string{
		"site/": "", "site/css/": "", "site/css/empty/": "", "site/index.html": "<p>hi</p>", "site/css/a.css": "p{}",
		"one.txt": "1", "pics/": "", "pics/2024/": "", "pics/2024/deep.txt": "deep",
	} {
		if g, ok := got[name]; !ok || g != want {
			t.Errorf("%s = %q (there: %v), want %q", name, g, ok, want)
		}
	}
	if len(got) != 9 {
		t.Errorf("entries: %v", got)
	}

	for _, bad := range []string{"../x", "a/../../x"} {
		if _, _, err := tarOfMany([]UploadItem{{File: inbox, As: bad}}); err == nil {
			t.Errorf("%q: no error", bad)
		}
	}
	if as, _ := cleanAs(`/a\b.txt`, "x"); as != "a/b.txt" {
		t.Errorf("cleanAs = %q", as)
	}
}

func TestOnVolume(t *testing.T) {
	raw := `{"HostConfig":{"Binds":["olddata:/data:ro","olddata2:/x","/home/me:/h"],"Mounts":[{"Type":"volume","Source":"olddata","Target":"/m"}]},
	"Mounts":[{"Type":"volume","Name":"olddata","Source":"/var/lib/docker/volumes/olddata/_data","Destination":"/data"},{"Type":"volume","Name":"olddata2","Destination":"/x"}]}`
	out, err := onVolume([]byte(raw), "olddata", "newdata")
	if err != nil {
		t.Fatal(err)
	}
	var in struct {
		HostConfig struct {
			Binds  []string
			Mounts []struct{ Source string }
		}
		Mounts []struct{ Name, Source string }
	}
	if err := json.Unmarshal(out, &in); err != nil {
		t.Fatal(err)
	}
	if strings.Join(in.HostConfig.Binds, ",") != "newdata:/data:ro,olddata2:/x,/home/me:/h" {
		t.Errorf("binds: %v", in.HostConfig.Binds)
	}
	if in.HostConfig.Mounts[0].Source != "newdata" || in.Mounts[0].Name != "newdata" || in.Mounts[0].Source != "" || in.Mounts[1].Name != "olddata2" {
		t.Errorf("mounts: %+v %+v", in.HostConfig.Mounts, in.Mounts)
	}
}
