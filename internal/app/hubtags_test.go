package app

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestHubRepo(t *testing.T) {
	for in, want := range map[string]string{"nginx": "library/nginx", "bitnami/redis": "bitnami/redis", "docker.io/library/alpine": "library/alpine"} {
		if got, err := hubRepo(in); err != nil || got != want {
			t.Errorf("hubRepo(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "ghcr.io/a/b", "a/../b", "nginx:1.27", "a/b?x=1"} {
		if _, err := hubRepo(bad); err == nil {
			t.Errorf("hubRepo(%q) took a name that isn't Docker Hub's", bad)
		}
	}
}

func TestImageTags(t *testing.T) {
	var asked string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.Path + "?" + r.URL.RawQuery
		w.Write([]byte(`{"next":"x","results":[
			{"name":"1.27","full_size":900,"last_updated":"2026-12-01T10:00:00.123Z","images":[
				{"architecture":"amd64","os":"linux","size":500},{"architecture":"arm","variant":"v7","os":"linux","size":400},
				{"architecture":"unknown","os":"unknown","size":1}]},
			{"name":"win","full_size":7,"images":[{"architecture":"amd64","os":"windows","size":7}]}]}`))
	}))
	defer srv.Close()
	t.Setenv("BOXFORGE_HUB_TAGS", srv.URL)
	a := &App{}
	got, err := a.ImageTags("nginx", " 1.2 ", 2)
	if err != nil {
		t.Fatal(err)
	}
	if asked != "/library/nginx/tags?name=1.2&ordering=last_updated&page=2&page_size=50" {
		t.Errorf("asked %s", asked)
	}
	// The engine's machine unknown here: every tag fits, sizes are the largest.
	want := HubTags{More: true, Tags: []HubTag{
		{Name: "1.27", Size: 900, Updated: 1796119200, Archs: []string{"amd64", "arm/v7"}, Fits: true},
		{Name: "win", Size: 7, Archs: []string{}, Fits: true},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
}

func TestHubArch(t *testing.T) {
	for in, want := range map[string]string{"x86_64": "amd64", "aarch64": "arm64", "arm64": "arm64", "riscv64": ""} {
		if got := hubArch(in); got != want {
			t.Errorf("hubArch(%q) = %q, want %q", in, got, want)
		}
	}
}
