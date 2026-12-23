package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sample = `# my stack
services:
  web:
    image: nginx:1.27 # the front
    ports:
      - "8080:80"
    depends_on:
      db:
        condition: service_healthy
    labels:
      team: a
  db:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: secret
    volumes:
      - type: volume
        source: pgdata
        target: /var/lib/postgresql/data
volumes:
  pgdata: {}
`

func TestComposeEditKeepsItemComments(t *testing.T) {
	a := &App{}
	in := "services:\n  web:\n    image: nginx\n    ports:\n      - \"8081:80\"          # this PC's 8081\n    restart: unless-stopped\n"
	e, err := a.ComposeService(in, "web")
	if err != nil {
		t.Fatal(err)
	}
	e.Environment = []string{"MODE=prod"}
	out, err := a.ComposeEdit(in, e)
	if err != nil || !strings.Contains(out, "# this PC's 8081") || !strings.Contains(out, "MODE=prod") {
		t.Errorf("a list left as it was lost its comment: %v\n%s", err, out)
	}
}

func TestComposeEdit(t *testing.T) {
	a := &App{}
	web, err := a.ComposeService(sample, "web")
	if err != nil || web.Image != "nginx:1.27" || len(web.Ports) != 1 || web.Ports[0] != "8080:80" || len(web.DependsOn) != 1 || web.DependsOn[0] != "db" {
		t.Fatalf("web: %+v %v", web, err)
	}
	db, err := a.ComposeService(sample, "db")
	if err != nil || len(db.Environment) != 1 || db.Environment[0] != "POSTGRES_PASSWORD=secret" || len(db.Locked) != 1 || db.Locked[0] != "volumes" {
		t.Fatalf("db: %+v %v", db, err)
	}

	web.Ports = []string{"8080:80", "8443:443"}
	web.Environment = []string{"MODE=prod"}
	web.Restart = "unless-stopped"
	out, err := a.ComposeEdit(sample, web)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"# my stack", "# the front", `- "8443:443"`, "MODE=prod", "restart: unless-stopped", "condition: service_healthy", "team: a", "pgdata: {}"} {
		if !strings.Contains(out, want) {
			t.Errorf("after editing web, the file lacks %q:\n%s", want, out)
		}
	}

	// the long-form volumes are left alone; the mapping of variables stays one
	db.Environment = append(db.Environment, "POSTGRES_DB=app")
	out, err = a.ComposeEdit(out, db)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"source: pgdata", `POSTGRES_DB: "app"`, "POSTGRES_PASSWORD:"} {
		if !strings.Contains(out, want) {
			t.Errorf("after editing db, the file lacks %q:\n%s", want, out)
		}
	}

	out, err = a.ComposeEdit(out, ServiceEdit{Op: "add", Name: "cache", Image: "redis:7", Ports: []string{"6379:6379"}})
	if err != nil || !strings.Contains(out, "cache:") || !strings.Contains(out, "image: redis:7") {
		t.Fatalf("add: %v\n%s", err, out)
	}
	if _, err := a.ComposeEdit(out, ServiceEdit{Op: "add", Name: "cache", Image: "redis:7"}); err == nil {
		t.Error("a second service of the same name was added")
	}
	out, err = a.ComposeEdit(out, ServiceEdit{Op: "remove", Name: "db"})
	if err != nil || strings.Contains(out, "postgres:17") || strings.Contains(out, "depends_on") {
		t.Fatalf("remove: %v\n%s", err, out)
	}
	if _, err := a.ComposeEdit(out, ServiceEdit{Op: "set", Name: "bad name"}); err == nil {
		t.Error("a name with a space was taken")
	}
	if out, err := a.ComposeEdit("", ServiceEdit{Op: "add", Name: "one", Image: "nginx"}); err != nil || !strings.Contains(out, "services:") {
		t.Errorf("adding to an empty file: %v %q", err, out)
	}
}

func TestComposeOutlineAndNewFields(t *testing.T) {
	a := &App{}
	text := `# the shop
services:
  web:
    build: ./web
    command: ["npm", "run", "start dev"]
    ports:
      - "8080:80"
    healthcheck:
      test: ["CMD", "true"]
  db:
    image: postgres:16
    networks:
      back:
        aliases: [database]
networks:
  back: {}
`
	o, err := a.ComposeOutlineOf(text)
	if err != nil {
		t.Fatal(err)
	}
	if len(o.Services) != 2 || o.Services[0].Name != "web" || o.Services[1].Name != "db" {
		t.Fatalf("services in the file's order: %+v", o.Services)
	}
	web := o.Services[0]
	if *web.BuildContext != "./web" || *web.Command != `npm run "start dev"` || len(web.Extra) != 1 || web.Extra[0] != "healthcheck" {
		t.Fatalf("web: %+v %q %q", web, *web.BuildContext, *web.Command)
	}
	db := o.Services[1]
	if len(db.Networks) != 1 || db.Networks[0] != "back" || !contains(db.Locked, "networks") {
		t.Fatalf("db networks: %+v", db)
	}
	if len(o.Networks) != 1 || o.Networks[0] != "back" {
		t.Fatalf("top networks: %+v", o.Networks)
	}

	// The command keeps its list form; the build folder changes.
	cmd, ctx, name := "npm start", "./site", "shop-web"
	web.Command, web.BuildContext, web.ContainerName = &cmd, &ctx, &name
	web.Volumes = []string{"cache:/cache", "./data:/data"}
	web.Networks = []string{"front"}
	out, err := a.ComposeEdit(text, web)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"build: ./site", `command: ["npm", "start"]`, "container_name: shop-web", "healthcheck:", "# the shop", "- front"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in:\n%s", want, out)
		}
	}
	// What the service now uses is declared at the top; folders are not.
	o2, err := a.ComposeOutlineOf(out)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(o2.Volumes, ",") != "cache" || strings.Join(o2.Networks, ",") != "back,front" {
		t.Fatalf("declared: %v %v\n%s", o2.Volumes, o2.Networks, out)
	}

	// An edit that knows nothing of the new fields leaves them alone.
	old := ServiceEdit{Op: "set", Name: "web", Ports: []string{"8080:80"}, Locked: []string{}}
	kept, err := a.ComposeEdit(out, old)
	if err != nil || !strings.Contains(kept, "build: ./site") || !strings.Contains(kept, "container_name: shop-web") || !strings.Contains(kept, "- front") {
		t.Fatalf("old-style edit dropped fields: %v\n%s", err, kept)
	}

	// A new service may be built rather than pulled.
	b := "./api"
	added, err := a.ComposeEdit(out, ServiceEdit{Op: "add", Name: "api", BuildContext: &b})
	if err != nil || !strings.Contains(added, "api:\n        build: ./api") && !strings.Contains(added, "build: ./api") {
		t.Fatalf("add with build: %v\n%s", err, added)
	}
	if _, err := a.ComposeEdit(out, ServiceEdit{Op: "add", Name: "none"}); err == nil {
		t.Fatal("a service with neither image nor build should be refused")
	}
}

func TestSplitWords(t *testing.T) {
	w := splitWords(`sh -c "echo 'a b'; ls" x\ y`)
	if strings.Join(w, "|") != `sh|-c|echo 'a b'; ls|x y` {
		t.Fatal(w)
	}
	if joinWords(w) != `sh -c "echo 'a b'; ls" "x y"` {
		t.Fatal(joinWords(w))
	}
}

func TestComposeManualService(t *testing.T) {
	a := &App{}
	text := `services:
  web:
    image: web
    depends_on: [tcp, db]
  tcp:
    image: tcp
  db:
    image: db
  other:
    image: other
    profiles: [debug]
`
	tcp, err := a.ComposeService(text, "tcp")
	if err != nil || tcp.Manual == nil || *tcp.Manual {
		t.Fatalf("not manual yet: %v %+v", err, tcp)
	}
	yes, no := true, false
	tcp.Manual = &yes
	out, err := a.ComposeEdit(text, tcp)
	if err != nil || !strings.Contains(out, `profiles: ["manual"]`) {
		t.Fatalf("%v\n%s", err, out)
	}
	// web comes up by itself: it can't wait for one that doesn't.
	if web, _ := a.ComposeService(out, "web"); strings.Join(web.DependsOn, ",") != "db" {
		t.Fatalf("web waits for %v", web.DependsOn)
	}
	file := filepath.Join(t.TempDir(), "compose.yaml")
	if err := os.WriteFile(file, []byte(out), 0o600); err != nil {
		t.Fatal(err)
	}
	if names, profiles := manualServices([]string{file}); strings.Join(profiles, ",") != "manual,debug" || strings.Join(names, ",") != "tcp" {
		t.Fatalf("manual: %v %v", names, profiles)
	}
	tcp.Manual = &no
	if back, err := a.ComposeEdit(out, tcp); err != nil || strings.Contains(back, "manual") {
		t.Fatalf("%v\n%s", err, back)
	}
	// A profile of another name is the text's to change.
	other, _ := a.ComposeService(out, "other")
	if !*other.Manual || !contains(other.Locked, "profiles") {
		t.Fatalf("other: %+v", other)
	}
	other.Manual = &no
	if kept, err := a.ComposeEdit(out, other); err != nil || !strings.Contains(kept, "debug") {
		t.Fatalf("%v\n%s", err, kept)
	}
}
