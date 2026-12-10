package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBuildFolder(t *testing.T) {
	a := &App{}
	if got := a.BuildFolder(filepath.Join(t.TempDir(), "none"), ""); got.Folder {
		t.Fatalf("a missing folder read as one: %+v", got)
	}
	write := func(dir, name, text string) {
		t.Helper()
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		files map[string]string
		kind  string
		jar   string
		main  string
	}{
		{map[string]string{"pom.xml": "<project/>"}, "maven", "", ""},
		{map[string]string{"build.gradle.kts": ""}, "gradle", "", ""},
		{map[string]string{"package.json": "{}"}, "node", "", ""},
		{map[string]string{"requirements.txt": "", "main.py": ""}, "python", "", "main.py"},
		{map[string]string{"go.mod": "module x"}, "go", "", ""},
		{map[string]string{"h2.jar": "x", "run.sh": ""}, "jar", "h2.jar", ""},
		{map[string]string{"target/app-1.0.jar": "x", "target/app-1.0-sources.jar": "x", "README": ""}, "jar", "target/app-1.0.jar", ""},
		{map[string]string{"index.html": ""}, "static", "", ""},
		{map[string]string{"notes.txt": ""}, "", "", ""},
	}
	for _, c := range cases {
		dir := t.TempDir()
		for n, text := range c.files {
			write(dir, n, text)
		}
		got := a.BuildFolder(dir, "")
		if !got.Folder || got.HasDockerfile || got.Kind != c.kind || got.Jar != c.jar || got.Main != c.main {
			t.Errorf("%v: got %+v", c.files, got)
		}
	}
	dir := t.TempDir()
	write(dir, "Dockerfile", "FROM alpine")
	write(dir, "docker/Prod.Dockerfile", "FROM alpine")
	write(dir, ".dockerignore", "")
	if got := a.BuildFolder(dir, ""); !got.HasDockerfile || !got.Ignore {
		t.Errorf("the Dockerfile went unseen: %+v", got)
	}
	if got := a.BuildFolder(dir, "docker/Prod.Dockerfile"); !got.HasDockerfile {
		t.Errorf("a Dockerfile named in the form went unseen: %+v", got)
	}
	if got := a.BuildFolder(dir, "nothing"); got.HasDockerfile {
		t.Errorf("a missing Dockerfile read as there: %+v", got)
	}
}
