package app

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// Made from what docker inspect says of two containers (Docker 29).
func TestComposeFrom(t *testing.T) {
	read := func(f string, v any) {
		b, err := os.ReadFile("testdata/composefrom/" + f)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, v); err != nil {
			t.Fatal(err)
		}
	}
	var web, db []fromContainer
	var img []fromImage
	read("web.json", &web)
	read("db.json", &db)
	read("img.json", &img)
	text, notes, err := composeFrom([]fromContainer{web[0], db[0]}, []fromImage{img[0], img[0]}, time.Date(2026, 12, 17, 5, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"# 컨테이너 cf-web, cf-db의 지금 설정으로 BoxForge가 만든 파일 (2026-12-17 05:00)",
		"  cf-web:\n    image: mirror.gcr.io/library/alpine:3\n    container_name: cf-web\n",
		"      - echo $$HOME; sleep 1d\n", // not a variable for Compose
		"    working_dir: /srv\n    hostname: webhost\n",
		"      - \"18080:80\"\n      - \"127.0.0.1:18443:443/udp\"\n",
		"      - /tmp:/host-tmp:ro\n",
		"    cap_add:\n      - NET_ADMIN\n",
		"    extra_hosts:\n      - \"x.local:1.2.3.4\"\n",
		"      interval: 5s\n",
		"    labels:\n      - app=demo\n",
		"      - PASS=a$$b\n",
		"      - cf-data:/data\n",
		"      cf-net:\n        aliases:\n          - database\n        ipv4_address: 172.31.88.9\n",
		"    restart: unless-stopped\n    mem_limit: 256m\n",
		"volumes:\n  cf-data:\n    external: true\n",
		"networks:\n  cf-net:\n    external: true\n",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in\n%s", want, text)
		}
	}
	// what the image says already is not written again
	for _, not := range []string{"PATH=", "maintainer", "cf-db\n          -", "bridge"} {
		if strings.Contains(text, not) {
			t.Errorf("has %q:\n%s", not, text)
		}
	}
	if len(notes) != 0 {
		t.Errorf("notes %v", notes)
	}
}

func TestServiceKey(t *testing.T) {
	taken := map[string]bool{}
	if got := serviceKey("/My.App", taken); got != "my-app" {
		t.Fatal(got)
	}
	if got := serviceKey("my-app", taken); got != "my-app-2" {
		t.Fatal(got)
	}
	if got := serviceKey("__", taken); got != "app" {
		t.Fatal(got)
	}
}
