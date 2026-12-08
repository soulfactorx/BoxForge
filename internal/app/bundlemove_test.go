package app

import (
	"encoding/json"
	"testing"
)

func TestHomeFor(t *testing.T) {
	home := "/Users/kim"
	for in, want := range map[string]string{
		`C:\Users\07912\Documents\GitHub\apps`: "/Users/kim/Documents/GitHub/apps",
		"C:/Users/07912/apps":                  "/Users/kim/apps",
		"/mnt/c/Users/07912/openliberty/x.yml": "/Users/kim/openliberty/x.yml",
		`D:\data\db`:                           "/Users/kim/BoxForge-imported/d/data/db",
		"/home/kim/apps":                       "",
		"/var/lib/x":                           "",
	} {
		got, ok := homeFor(in, home)
		if want == "" {
			if ok || got != in {
				t.Errorf("%s: moved to %s", in, got)
			}
			continue
		}
		if !ok || got != want {
			t.Errorf("%s: %s, want %s", in, got, want)
		}
	}
	if w := windowsName("/mnt/c/Users/07912/apps"); w != `C:\Users\07912\apps` {
		t.Error(w)
	}
}

func TestMovePaths(t *testing.T) {
	raw := []byte(`{"Config":{"Image":"x","Labels":{"com.docker.compose.project.config_files":"C:\\Users\\07912\\ol\\docker-compose.yml","com.docker.compose.project.working_dir":"C:\\Users\\07912\\ol","com.docker.compose.project":"ol"}},
"HostConfig":{"Binds":["C:/Users/07912/ol/apps:/app/apps:rw","/var/run/docker.sock:/var/run/docker.sock"],"Mounts":[{"Type":"bind","Source":"C:\\Users\\07912\\ol\\cfg","Target":"/cfg"}]},
"Mounts":[{"Type":"bind","Source":"C:\\Users\\07912\\ol\\apps","Destination":"/app/apps"},{"Type":"volume","Name":"v","Source":"/var/lib/docker/volumes/v/_data"}]}`)
	out := movePaths(raw, func(p string) (string, bool) { return homeFor(p, "/Users/kim") })
	var d struct {
		Config     struct{ Labels map[string]string }
		HostConfig struct {
			Binds  []string
			Mounts []struct{ Source string }
		}
		Mounts []struct{ Source string }
	}
	if err := json.Unmarshal(out, &d); err != nil {
		t.Fatal(err)
	}
	l := d.Config.Labels
	if l["com.docker.compose.project.config_files"] != "/Users/kim/ol/docker-compose.yml" || l["com.docker.compose.project.working_dir"] != "/Users/kim/ol" || l["com.docker.compose.project"] != "ol" {
		t.Error(l)
	}
	if d.HostConfig.Binds[0] != "/Users/kim/ol/apps:/app/apps:rw" || d.HostConfig.Binds[1] != "/var/run/docker.sock:/var/run/docker.sock" {
		t.Error(d.HostConfig.Binds)
	}
	if d.HostConfig.Mounts[0].Source != "/Users/kim/ol/cfg" || d.Mounts[0].Source != "/Users/kim/ol/apps" || d.Mounts[1].Source != "/var/lib/docker/volumes/v/_data" {
		t.Error(d.HostConfig.Mounts, d.Mounts)
	}
	same := []byte(`{"HostConfig":{"Binds":["/home/a:/a"]}}`)
	if string(movePaths(same, func(p string) (string, bool) { return homeFor(p, "/Users/kim") })) != string(same) {
		t.Error("changed what has no Windows path")
	}
}
