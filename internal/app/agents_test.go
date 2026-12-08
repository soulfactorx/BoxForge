package app

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestAgentFiles(t *testing.T) {
	ws := t.TempDir()
	s := AgentSpec{Name: "pi-work", Agents: []string{"pi", "openclaw", "pi"}, Workspace: ws, Network: "ai",
		Allow: []string{"API.anthropic.com", "# note", "*.example.com", "host.docker.internal:11434"}, Ports: []int{18789},
		Memory: 4, CPUs: 2, Pids: 512, Service: "openclaw gateway --port 18789 --bind loopback", Browser: true}
	if err := s.check(); err != nil {
		t.Fatal(err)
	}
	if len(s.Agents) != 2 || strings.Join(s.Allow, ",") != "api.anthropic.com,*.example.com,host.docker.internal:11434" {
		t.Fatalf("spec = %+v", s)
	}
	f := agentFiles(s, func(p string) string { return p })
	c := f["compose.yaml"]
	for _, want := range []string{"name: bfa-pi-work", "container_name: bfa-pi-work-agent", "container_name: bfa-pi-work-service", "container_name: bfa-pi-work-egress",
		"cap_drop: [ALL]", "no-new-privileges:true", "pids_limit: 512", "mem_limit: 4096m", "cpus: 2", "internal: true", "HTTPS_PROXY: http://egress:8888",
		"file: ./secrets.env", "container_name: bfa-pi-work-browser", `network_mode: "service:agent"`, `pid: "service:agent"`, "cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID, KILL, NET_BIND_SERVICE]", "browser: {}", `"` + ws + `:/workspace"`, "home:/home/agent"} {
		if !strings.Contains(c, want) {
			t.Fatalf("compose.yaml lacks %q:\n%s", want, c)
		}
	}
	// The gateway waits for its setup, then starts: in a script of its own.
	sv := f["service.sh"]
	if !strings.Contains(c, "./service.sh:"+agentServicePath+":ro") || !strings.Contains(c, "exec sh "+agentServicePath) ||
		!strings.Contains(sv, "until ready") || !strings.Contains(sv, "exec openclaw gateway --port 18789 --bind loopback") ||
		!strings.Contains(sv, "connect(18789,'127.0.0.1')") || strings.Index(sv, "while busy") > strings.Index(sv, "exec openclaw") {
		t.Fatalf("service:\n%s\n%s", c, sv)
	}
	if cmd, err := agentCommand(s, "setup:openclaw", true); err != nil || strings.Join(cmd, " ") != "sh "+agentRunPath+" openclaw onboard --mode local --no-install-daemon" {
		t.Fatalf("setup = %v, %v", cmd, err)
	}
	if _, err := agentCommand(s, "setup:pi", true); err == nil {
		t.Fatal("pi has no setup")
	}
	// Ports are opened by BoxForge, never published by the engine.
	if strings.Contains(c, "ports:") || strings.Contains(c, "FORWARD") {
		t.Fatalf("compose.yaml publishes ports:\n%s", c)
	}
	// Pi as root, like any program; OpenClaw as the user, into its home.
	df := f["Dockerfile"]
	pi, user, oc := strings.Index(df, "@earendil-works/pi-coding-agent"), strings.Index(df, "USER agent"), strings.Index(df, "openclaw@latest")
	if pi < 0 || user < pi || oc < user || !strings.Contains(df, "libatomic1") {
		t.Fatalf("Dockerfile:\n%s", df)
	}
	if !strings.Contains(f["egress/allow.txt"], "*.example.com\n") || f["egress/proxy.js"] == "" {
		t.Fatal("egress files")
	}
	for _, bad := range []AgentSpec{
		{Name: "Bad Name", Agents: []string{"pi"}, Workspace: ws, Network: "ai"},
		{Name: "x", Workspace: ws, Network: "ai"},
		{Name: "x", Agents: []string{"nope"}, Workspace: ws, Network: "ai"},
		{Name: "x", Agents: []string{"pi"}, Workspace: "relative", Network: "ai"},
		{Name: "x", Agents: []string{"pi"}, Workspace: ws, Network: "ai", Allow: []string{"http://x.com/a"}},
		{Name: "x", Image: "alpine", Workspace: ws, Network: "full"},
	} {
		if err := bad.check(); err == nil {
			t.Fatalf("no error for %+v", bad)
		}
	}
}

func TestParseConnections(t *testing.T) {
	log := `{"t":1,"host":"api.anthropic.com","port":443,"ok":true,"how":"connect"}
noise
2026-11-24T00:00:00Z {"t":5,"host":"evil.example","port":443,"ok":false,"how":"connect"}
{"t":3,"host":"api.anthropic.com","port":443,"ok":true,"how":"connect"}`
	c := parseConnections(log)
	if len(c) != 2 || c[0].Host != "evil.example" || c[0].OK || c[1].Count != 2 || c[1].Last != 3 {
		t.Fatalf("%+v", c)
	}
}

// A terminal outside the app gets its command line read again by cmd.exe
// and by WSL's shell: only plain words survive both.
func TestAgentCommandPlainWords(t *testing.T) {
	plain := regexp.MustCompile(`^[A-Za-z0-9_./:=@-]+$`) // @: a package's version, as cmd.exe and sh leave it
	kinds, problems := loadRecipes()
	if len(problems) > 0 || len(kinds) < 9 {
		t.Fatalf("recipes: %d, %v", len(kinds), problems)
	}
	for _, k := range kinds {
		s := AgentSpec{Name: "x", Agents: []string{k.ID}}
		whiches := []string{k.ID, "main", "shell"}
		for _, a := range []struct{ name, cmd string }{{"setup", k.Setup}, {"doctor", k.Doctor}, {"update", k.Update}} {
			if a.cmd != "" {
				whiches = append(whiches, a.name+":"+k.ID)
			}
		}
		for _, which := range whiches {
			cmd, err := agentCommand(s, which, true)
			if err != nil {
				t.Fatal(err)
			}
			if cmd[0] != "sh" || cmd[1] != agentRunPath {
				t.Fatalf("%s/%s: %q", k.ID, which, cmd)
			}
			for _, w := range cmd {
				if !plain.MatchString(w) {
					t.Fatalf("%s/%s: %q is not a plain word", k.ID, which, w)
				}
			}
		}
	}
	own := AgentSpec{Name: "x", Image: "me/agent", Command: "my-agent --fast"}
	if cmd, _ := agentCommand(own, "main", true); strings.Join(cmd, " ") != "sh "+agentRunPath+" my-agent --fast" {
		t.Fatalf("%q", cmd)
	}
	if _, err := agentCommand(AgentSpec{Agents: []string{"pi"}}, "claude", true); err == nil {
		t.Fatal("an agent the box doesn't have")
	}
	f := agentFiles(AgentSpec{Name: "x", Agents: []string{"pi"}, Workspace: "/w", Network: "none"}, func(p string) string { return p })
	if !strings.Contains(f["compose.yaml"], "./run.sh:/opt/boxforge/run:ro") || !strings.Contains(f["run.sh"], `exec "$@"`) {
		t.Fatal("run.sh isn't put in the box")
	}
}

// Hermes keeps two programs running, and doesn't wait for its setup (its
// page is where it is set up too); each started, the service ends when one does.
func TestAgentServiceScript(t *testing.T) {
	k, _ := agentKind("hermes")
	s := AgentSpec{Name: "h", Agents: []string{"hermes"}, Service: k.Service}
	sv := serviceScript(s)
	if strings.Contains(sv, "until ready") || !strings.Contains(sv, "keep 'hermes dashboard --host 127.0.0.1 --port 9119 --no-open' &") ||
		!strings.Contains(sv, "keep 'hermes gateway' &") || strings.Contains(sv, "exit 1") {
		t.Fatalf("%s", sv)
	}
	files := agentFiles(s, func(p string) string { return p })
	// Built once, for the box; the service takes that image.
	if c := files["compose.yaml"]; strings.Count(c, "build:") != 1 || !strings.Contains(c, "pull_policy: never") {
		t.Fatalf("%s", c)
	}
	df := files["Dockerfile"]
	if !strings.Contains(df, "WORKDIR /home/agent") || !strings.Contains(df, "hermes-agent/main/scripts/install.sh") || !strings.Contains(df, "ffmpeg") {
		t.Fatalf("%s", df)
	}
	// A guide's agent isn't put in.
	g := agentFiles(AgentSpec{Name: "g", Agents: []string{"codex"}}, func(p string) string { return p })["Dockerfile"]
	if strings.Contains(g, "@openai/codex") {
		t.Fatalf("%s", g)
	}
	if cmd, err := agentCommand(AgentSpec{Agents: []string{"cursor"}}, "guide:cursor:0", true); err != nil || cmd[2] != "sh" || cmd[3] != "-c" || !strings.Contains(cmd[4], "| bash") {
		t.Fatalf("%q %v", cmd, err)
	}
}

// The user's recipes: a new one, one in place of a built-in one, a bad one said.
func TestUserRecipes(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BOXFORGE_AGENT_RECIPES", dir)
	os.WriteFile(filepath.Join(dir, "newbot.yaml"), []byte("id: newbot\nname: New Bot\ngroup: hot\ncommand: newbot\nhosts: [\"@anthropic\", x.example]\nhomeInstall: RUN npm install -g newbot\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "pi.yaml"), []byte("id: pi\nname: My Pi\ncommand: pi\ninstall: RUN true\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "bad.yaml"), []byte("id: Bad Id\nname: x\ncommand: x\n"), 0o644)
	kinds, problems := loadRecipes()
	byID := map[string]AgentKind{}
	for _, k := range kinds {
		byID[k.ID] = k
	}
	if byID["newbot"].Group != "hot" || !slices.Contains(byID["newbot"].Hosts, "api.anthropic.com") || byID["pi"].Name != "My Pi" || len(problems) != 1 {
		t.Fatalf("%+v %v", byID["newbot"], problems)
	}
	if g := byID["gemini"].Ready; !strings.HasSuffix(g, "|| exit 1") {
		t.Fatalf("a guide's agent not there is 1, not dash's 127: %q", g)
	}
	if kinds[len(kinds)-1].ID != "newbot" {
		t.Fatal("the user's own come last")
	}
}

// What /proc/net/tcp says, read: established connections out, by program;
// the box itself, its proxy and listening sockets left out.
func TestParseSockets(t *testing.T) {
	text := `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:4965 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1
   1: 0200A8C0:D2F0 D8D83AC1:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 222 1
   2: 0200A8C0:D2F2 D8D83AC1:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 333 1
   3: 0200A8C0:D2F4 0300A8C0:22B8 01 00000000:00000000 00:00000000 00000000  1000        0 444 1
   4: 0100007F:D2F6 0100007F:4965 01 00000000:00000000 00:00000000 00000000  1000        0 555 1
  sl  local_address                         remote_address                        st
   0: 00000000000000000000000001000000:4965 B80D0120000000000000000001000000:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 666 1
---
node socket:[222]
node socket:[333]
python3 socket:[666]
node pipe:[999]`
	s := parseSockets(text)
	if len(s) != 2 || s[0] != (AgentSocket{IP: "193.58.216.216", Port: 443, Program: "node", Count: 2}) || s[1].IP != "2001:db8::1" || s[1].Program != "python3" {
		t.Fatalf("%+v", s)
	}
}

// "The whole internet, recorded": out by any road, the proxy given and
// letting anything through (its list is *), so the tries are written down.
func TestAgentWatchNetwork(t *testing.T) {
	s := AgentSpec{Name: "w", Agents: []string{"openclaw"}, Workspace: t.TempDir(), Network: "watch"}
	if err := s.check(); err != nil {
		t.Fatal(err)
	}
	f := agentFiles(s, func(p string) string { return p })
	c := f["compose.yaml"]
	if !strings.Contains(c, "HTTPS_PROXY: http://egress:8888") || !strings.Contains(c, "container_name: bfa-w-egress") || strings.Contains(c, "internal: true") || strings.Contains(c, "networks:") {
		t.Fatalf("%s", c)
	}
	if !strings.HasSuffix(f["egress/allow.txt"], "\n*\n") || !strings.Contains(f["egress/proxy.js"], `r.host === "*"`) {
		t.Fatalf("%q", f["egress/allow.txt"])
	}
	if k, _ := agentKind("hermes"); k.Network != "watch" {
		t.Fatal("hermes starts recorded")
	}
}

// A box's lists are saved as lists (null broke the settings dialog of a box
// not on "AI services only").
func TestAgentSpecListsNotNull(t *testing.T) {
	s := AgentSpec{Name: "n", Image: "me/x", Command: "x", Workspace: t.TempDir(), Network: "full"}
	if err := s.check(); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(s)
	if strings.Contains(string(b), "null") {
		t.Fatalf("%s", b)
	}
}

// The company's certificates go into the agent's image before anything is
// installed (a company network looking into HTTPS), one a file, trusted by
// node, Python and uv too.
func TestAgentImageTrustsCompanyCertificates(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Company CA"}, NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true}
	der, _ := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	one := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	cas := splitCertificates(append(append(append([]byte{}, one...), '\n'), one...))
	if len(cas) != 2 {
		t.Fatalf("%d", len(cas))
	}
	was := boxCertificates
	boxCertificates = func() []string { return cas }
	defer func() { boxCertificates = was }()
	f := agentFiles(AgentSpec{Name: "c", Agents: []string{"hermes"}, Workspace: t.TempDir()}, func(p string) string { return p })
	df := f["Dockerfile"]
	copyAt, home := strings.Index(df, "COPY ca/ /usr/local/share/ca-certificates/boxforge/"), strings.Index(df, "install.sh")
	if copyAt < 0 || home < copyAt || !strings.Contains(df, "UV_NATIVE_TLS=1") || !strings.Contains(df, "NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt") {
		t.Fatalf("%s", df)
	}
	// Python 3.13+'s strict check is left out (company certificates fail it).
	if !strings.Contains(df, "COPY ca-python/ /opt/boxforge/python/") || !strings.Contains(df, "PYTHONPATH=/opt/boxforge/python") || !strings.Contains(f["ca-python/sitecustomize.py"], "VERIFY_X509_STRICT") {
		t.Fatalf("%s", df)
	}
	if f["ca/boxforge-2.crt"] == "" || f[".dockerignore"] != "*\n!ca\n!ca-python\n" {
		t.Fatalf("%q", f[".dockerignore"])
	}
	// Written into a box's folder: its ca/ folder is made (it wasn't, on Windows).
	dir := t.TempDir()
	if err := writeBoxFiles(dir, f); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "ca", "boxforge-1.crt")); err != nil || !strings.Contains(string(b), "BEGIN CERTIFICATE") {
		t.Fatal(err)
	}
	// None added: nothing of it.
	boxCertificates = func() []string { return nil }
	if df := agentFiles(AgentSpec{Name: "c", Agents: []string{"pi"}, Workspace: t.TempDir()}, func(p string) string { return p })["Dockerfile"]; strings.Contains(df, "ca-certificates/boxforge") {
		t.Fatalf("%s", df)
	}
}

// The way out of a box gives up an address that doesn't answer, and closes
// a way whose other side is gone, instead of waiting on it for ever.
func TestEgressProxyTimeouts(t *testing.T) {
	for _, w := range []string{"up.setTimeout(DIAL", "setKeepAlive(true, ALIVE)", `sock.on("close", () => up.destroy())`, `res.on("close", () => up.destroy())`, "504 Gateway Timeout"} {
		if !strings.Contains(egressProxy, w) {
			t.Fatalf("no %q", w)
		}
	}
	// A box brought up again gets a new script at once: its proxy is made anew.
	c := agentFiles(AgentSpec{Name: "w", Network: "watch"}, func(p string) string { return p })["compose.yaml"]
	if !strings.Contains(c, "io.boxforge.agent.proxy: \"") {
		t.Fatalf("%s", c)
	}
}

// OpenClaw is told, in each part of its box, that BoxForge keeps its
// gateway running; its update stops that gateway first. Hermes's isn't.
func TestAgentRecipeEnv(t *testing.T) {
	k, _ := agentKind("openclaw")
	if !k.UpdateStops || k.Env["OPENCLAW_SUPERVISOR_MODE"] != "external" {
		t.Fatalf("%+v", k)
	}
	// Its update, stopping the gateway, has a time limit (the page says
	// when it ran out) and npm gives up stalled downloads.
	if !strings.HasPrefix(k.Update, "timeout -k 30 600 npm ") || !strings.Contains(k.Update, "--fetch-timeout=") {
		t.Fatalf("%q", k.Update)
	}
	if h, _ := agentKind("hermes"); !strings.HasPrefix(h.Update, "timeout -k 30 900 hermes update") {
		t.Fatalf("%q", h.Update)
	}
	c := agentFiles(AgentSpec{Name: "o", Agents: []string{"openclaw"}, Service: k.Service}, func(p string) string { return p })["compose.yaml"]
	if strings.Count(c, `OPENCLAW_SUPERVISOR_MODE: "external"`) != 2 {
		t.Fatalf("%s", c)
	}
	h, _ := agentKind("hermes")
	if h.UpdateStops || strings.Contains(agentFiles(AgentSpec{Name: "h", Agents: []string{"hermes"}, Service: h.Service}, func(p string) string { return p })["compose.yaml"], "OPENCLAW_") {
		t.Fatal("hermes")
	}
	if _, err := parseRecipe([]byte("id: x\nname: X\ngroup: hot\ncommand: x\nenv:\n  \"A B\": c\n"), ""); err == nil {
		t.Fatal("a bad env name was taken")
	}
}

func TestAgentBrowserImage(t *testing.T) {
	// The browser box: built with a font for Korean, the company's
	// certificates trusted by Firefox, and the box's way out.
	was := boxCertificates
	boxCertificates = func() []string { return []string{"-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n"} }
	defer func() { boxCertificates = was }()
	f := agentFiles(AgentSpec{Name: "w", Agents: []string{"pi"}, Workspace: "/w", Network: "watch", Browser: true}, func(p string) string { return p })
	for _, want := range []string{"context: ./browser", "image: boxforge-agent/w-browser:latest", `intl.accept_languages=\"ko-KR`, `VNC_LISTENING_PORT: "-1"`, "BOXFORGE_BROWSER_KEY:"} {
		if !strings.Contains(f["compose.yaml"], want) {
			t.Fatalf("compose has no %q:\n%s", want, f["compose.yaml"])
		}
	}
	df := f["browser/Dockerfile"]
	for _, want := range []string{"FROM ${BASE}", "add-pkg font-noto-cjk", "COPY ca/", ">> /etc/ssl/certs/ca-certificates.crt", "/usr/lib/firefox/distribution/policies.json"} {
		if !strings.Contains(df, want) {
			t.Fatalf("Dockerfile has no %q:\n%s", want, df)
		}
	}
	if f["browser/ca/boxforge-1.crt"] == "" {
		t.Fatal("no certificate for the browser")
	}
	var p struct {
		Policies struct {
			Certificates struct{ Install []string }
			Proxy        struct{ HTTPProxy string }
		}
	}
	if err := json.Unmarshal([]byte(f["browser/policies.json"]), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Policies.Certificates.Install) != 1 || p.Policies.Proxy.HTTPProxy != "egress:8888" {
		t.Fatal(f["browser/policies.json"])
	}
	// No certificates, the whole internet unrecorded: neither.
	boxCertificates = func() []string { return nil }
	f = agentFiles(AgentSpec{Name: "w", Agents: []string{"pi"}, Workspace: "/w", Browser: true}, func(p string) string { return p })
	if strings.Contains(f["browser/Dockerfile"], "COPY ca/") || strings.TrimSpace(f["browser/policies.json"]) != "{\n  \"policies\": {}\n}" {
		t.Fatal(f["browser/Dockerfile"], f["browser/policies.json"])
	}
}

func TestBrowserScreenKey(t *testing.T) {
	// The browser box's screen gets the box's key with each request,
	// websocket included; the key stays the same for the box.
	dir := t.TempDir()
	k, err := browserKey(dir)
	if err != nil || !browserKeyForm.MatchString(k) {
		t.Fatal(k, err)
	}
	if again, _ := browserKey(dir); again != k {
		t.Fatal("a new key each time")
	}
	far := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-BoxForge-Key") != k {
			w.WriteHeader(403)
			return
		}
		_, _ = w.Write([]byte("screen " + r.URL.Path))
	}))
	far.Start()
	defer far.Close()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go serveBrowser(ctx, ln, k, func(c net.Conn) {
		defer c.Close()
		up, err := net.Dial("tcp", far.Listener.Addr().String())
		if err != nil {
			return
		}
		defer up.Close()
		go func() { _, _ = io.Copy(up, c) }()
		_, _ = io.Copy(c, up)
	})
	res, err := http.Get("http://" + ln.Addr().String() + "/vnc.html")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || string(b) != "screen /vnc.html" {
		t.Fatal(res.StatusCode, string(b))
	}
	// Straight to the screen, without BoxForge: refused.
	if res, err := http.Get(far.URL + "/"); err != nil || res.StatusCode != 403 {
		t.Fatal(res, err)
	}
}
