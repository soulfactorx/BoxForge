package app

import (
	"crypto/x509"
	"encoding/pem"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A company root whose basic constraints are not critical, as many are:
// openssl makes it, and a server certificate signed by it.
func companyRoot(t *testing.T, dir string) {
	t.Helper()
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("openssl", args...).CombinedOutput(); err != nil {
			t.Fatalf("openssl %v: %v\n%s", args, err, out)
		}
	}
	os.WriteFile(filepath.Join(dir, "ca.cnf"), []byte("[v3]\nbasicConstraints=CA:TRUE\nkeyUsage=keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "srv.cnf"), []byte("[v3]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nauthorityKeyIdentifier=keyid\n"), 0o644)
	run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", filepath.Join(dir, "ca.key"), "-out", filepath.Join(dir, "ca.crt"), "-days", "30", "-subj", "/CN=Company Root CA", "-config", filepath.Join(dir, "ca.cnf"), "-extensions", "v3")
	run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", filepath.Join(dir, "srv.key"), "-out", filepath.Join(dir, "srv.csr"), "-subj", "/CN=localhost")
	run("x509", "-req", "-in", filepath.Join(dir, "srv.csr"), "-CA", filepath.Join(dir, "ca.crt"), "-CAkey", filepath.Join(dir, "ca.key"), "-CAcreateserial", "-out", filepath.Join(dir, "srv.crt"), "-days", "30", "-extfile", filepath.Join(dir, "srv.cnf"), "-extensions", "v3")
}

func TestStrictRootShape(t *testing.T) {
	if _, err := exec.LookPath("openssl"); err != nil {
		t.Skip("no openssl")
	}
	dir := t.TempDir()
	companyRoot(t, dir)
	orig, _ := os.ReadFile(filepath.Join(dir, "ca.crt"))
	fixed := strictRoot(string(orig))
	if fixed == "" {
		t.Fatal("nothing made")
	}
	parse := func(s string) *x509.Certificate {
		b, _ := pem.Decode([]byte(s))
		c, err := x509.ParseCertificate(b.Bytes)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	o, f := parse(string(orig)), parse(fixed)
	if string(o.RawSubject) != string(f.RawSubject) || string(o.RawSubjectPublicKeyInfo) != string(f.RawSubjectPublicKeyInfo) || string(o.SubjectKeyId) != string(f.SubjectKeyId) || o.KeyUsage != f.KeyUsage || !o.NotAfter.Equal(f.NotAfter) {
		t.Fatal("not the same certificate")
	}
	critical := false
	for _, e := range f.Extensions {
		if e.Id.Equal(oidBasicConstraints) {
			critical = e.Critical
		}
	}
	if !critical || !f.IsCA {
		t.Fatal("basic constraints not critical")
	}
	// Already strict, or not a root: left alone.
	if strictRoot(fixed) != "" {
		t.Fatal("changed a strict root")
	}
	srv, _ := os.ReadFile(filepath.Join(dir, "srv.crt"))
	if strictRoot(string(srv)) != "" || strictRoot("junk") != "" {
		t.Fatal("changed what isn't a root")
	}
}

// The real check: Python 3.13 started as Hermes's installer starts it
// (-I -S: nothing of the environment's Python settings), its default
// context (strict) against a server of the company root.
func TestStrictRootPython(t *testing.T) {
	py := ""
	for _, n := range []string{"python3.14", "python3.13", "python3"} {
		if p, err := exec.LookPath(n); err == nil {
			out, _ := exec.Command(p, "-c", "import sys; print(sys.version_info >= (3, 13))").Output()
			if strings.TrimSpace(string(out)) == "True" {
				py = p
				break
			}
		}
	}
	if py == "" {
		t.Skip("no Python 3.13 or later")
	}
	if _, err := exec.LookPath("openssl"); err != nil {
		t.Skip("no openssl")
	}
	dir := t.TempDir()
	companyRoot(t, dir)
	srv := exec.Command("openssl", "s_server", "-quiet", "-accept", "127.0.0.1:0", "-cert", filepath.Join(dir, "srv.crt"), "-key", filepath.Join(dir, "srv.key"), "-www")
	// s_server can't say which port it took: pick one.
	port := "47613"
	srv.Args[4] = "127.0.0.1:" + port
	if err := srv.Start(); err != nil {
		t.Fatal(err)
	}
	defer srv.Process.Kill()
	time.Sleep(500 * time.Millisecond)
	fetch := func(bundle string) string {
		cmd := exec.Command(py, "-I", "-S", "-c", "import ssl,urllib.request\ntry:\n urllib.request.urlopen('https://localhost:"+port+"/', context=ssl.create_default_context(), timeout=10); print('ok')\nexcept Exception as e: print(e)")
		cmd.Env = []string{"SSL_CERT_FILE=" + bundle}
		out, _ := cmd.CombinedOutput()
		return strings.TrimSpace(string(out))
	}
	orig, _ := os.ReadFile(filepath.Join(dir, "ca.crt"))
	os.WriteFile(filepath.Join(dir, "orig.pem"), orig, 0o644)
	if got := fetch(filepath.Join(dir, "orig.pem")); !strings.Contains(got, "not marked critical") {
		t.Fatalf("the company root as it is: %s", got)
	}
	os.WriteFile(filepath.Join(dir, "fixed.pem"), []byte(strictRoot(string(orig))), 0o644)
	if got := fetch(filepath.Join(dir, "fixed.pem")); got != "ok" {
		t.Fatalf("the strict copy: %s", got)
	}
	// Both in one bundle, the original is found first and fails: the
	// box has the copy in its place.
	os.WriteFile(filepath.Join(dir, "both.pem"), append(append([]byte{}, orig...), []byte(strictRoot(string(orig)))...), 0o644)
	if got := fetch(filepath.Join(dir, "both.pem")); got == "ok" {
		t.Log("both in one bundle passed too")
	}
	// The other programs of the box trust the copy as they did the original.
	if _, err := exec.LookPath("curl"); err == nil {
		if out, err := exec.Command("curl", "-sS", "--cacert", filepath.Join(dir, "fixed.pem"), "https://localhost:"+port+"/").CombinedOutput(); err != nil {
			t.Fatalf("curl: %v %s", err, out)
		}
	}
	// git (Debian's: GnuTLS): a TLS failure is told apart from the
	// server not being a git server.
	if _, err := exec.LookPath("git"); err == nil {
		cmd := exec.Command("git", "ls-remote", "https://localhost:"+port+"/x")
		cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + dir, "GIT_SSL_CAINFO=" + filepath.Join(dir, "fixed.pem")}
		out, _ := cmd.CombinedOutput()
		if strings.Contains(strings.ToLower(string(out)), "certificate") || strings.Contains(string(out), "SSL") || strings.Contains(string(out), "TLS") {
			t.Fatalf("git: %s", out)
		}
	}
	if _, err := exec.LookPath("node"); err == nil {
		cmd := exec.Command("node", "-e", "require('https').get('https://localhost:"+port+"/', r => { console.log(r.statusCode); process.exit(0) }).on('error', e => { console.log(e.message); process.exit(1) })")
		cmd.Env = append(os.Environ(), "NODE_EXTRA_CA_CERTS="+filepath.Join(dir, "fixed.pem"))
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("node: %v %s", err, out)
		}
	}
}
