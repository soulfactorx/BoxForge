package app

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestHideSecrets(t *testing.T) {
	in := `{"apiVersion":"v1","items":[{"kind":"Secret","metadata":{"name":"db","namespace":"default",
"annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{\"stringData\":{\"password\":\"hunter2\"}}"}},
"data":{"password":"aHVudGVyMg=="},"type":"Opaque"}]}`
	out, err := hideSecrets(in)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out, "aHVudGVyMg") || strings.Contains(out, "hunter2") {
		t.Fatalf("a value is left: %s", out)
	}
	if !strings.Contains(out, `"sizes":{"password":7}`) || !strings.Contains(out, `"name":"db"`) {
		t.Fatalf("keys or names lost: %s", out)
	}
}

func TestKubeCreateDataChecks(t *testing.T) {
	a := &App{}
	for _, c := range []struct {
		kind, name string
		data       map[string]string
	}{
		{"pod", "x", map[string]string{"a": "b"}},
		{"secret", "Bad_Name", map[string]string{"a": "b"}},
		{"secret", "ok", nil},
		{"configmap", "ok", map[string]string{"no spaces": "b"}},
	} {
		if err := a.KubeCreateData(c.kind, "default", c.name, c.data); err == nil {
			t.Errorf("%v accepted", c)
		}
	}
}

func TestShortLog(t *testing.T) {
	for in, want := range map[string]string{
		`time="2026-11-21T12:00:00Z" level=info msg="Starting k3s v1.33.5+k3s1 (\"abc\")"`: `info: Starting k3s v1.33.5+k3s1 ("abc")`,
		`I1121 12:00:00.123456      42 server.go:12] Started kubelet`:                      `info: Started kubelet`,
		`E1121 12:00:01.000000 7 pod.go:1] "Error syncing pod"`:                            `error: "Error syncing pod"`,
		"  \r":       "",
		"plain text": "plain text",
	} {
		if got := shortLog(in); got != want {
			t.Errorf("shortLog(%q) = %q, want %q", in, got, want)
		}
	}
	b := &lineBatch{}
	b.Write([]byte("level=info msg=\"one\"\nlevel=warning msg=\"tw"))
	b.Write([]byte("o\"\n"))
	if got := b.take(); len(got) != 2 || got[1] != "warning: two" {
		t.Fatalf("lines: %q", got)
	}
}

func TestWaitedText(t *testing.T) {
	for d, want := range map[time.Duration]string{45 * time.Second: "45초", 200 * time.Second: "3분 20초"} {
		if got := waitedText(d); got != want {
			t.Errorf("%v: %q, want %q", d, got, want)
		}
	}
}

func TestEditableYAML(t *testing.T) {
	in := `{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"web","namespace":"default","uid":"u","resourceVersion":"9","generation":2,"creationTimestamp":"2026-01-01T00:00:00Z","managedFields":[{}],
"annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{}","deployment.kubernetes.io/revision":"2"}},
"spec":{"replicas":2,"template":{"metadata":{"creationTimestamp":null,"labels":{"app":"web"}},"spec":{"containers":[{"name":"web","image":"nginx"}]}}},"status":{"readyReplicas":2}}`
	out, err := editableYAML(in)
	if err != nil {
		t.Fatal(err)
	}
	for _, gone := range []string{"uid", "resourceVersion", "generation", "creationTimestamp", "managedFields", "annotations", "status", "readyReplicas"} {
		if strings.Contains(out, gone) {
			t.Errorf("%s is left:\n%s", gone, out)
		}
	}
	for _, kept := range []string{"apiVersion: apps/v1", "kind: Deployment", "name: web", "replicas: 2", "image: nginx", "app: web"} {
		if !strings.Contains(out, kept) {
			t.Errorf("%s is lost:\n%s", kept, out)
		}
	}
}

func TestKubectlError(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"error: something broke", "something broke"},
		{"Warning: a warning\nError from server (Forbidden): no", "Error from server (Forbidden): no"},
		{"error: resource mapping not found for name: \"x\" namespace: \"\" from \"STDIN\": no matches for kind \"NoSuchKind\" in version \"v1\"\nensure CRDs are installed first",
			"resource mapping not found for name: \"x\" namespace: \"\" from \"STDIN\": no matches for kind \"NoSuchKind\" in version \"v1\" (ensure CRDs are installed first)"},
		{"just one line", "just one line"},
		{"first\nlast", "last"},
	} {
		if got := kubectlError(c.in); got != c.want {
			t.Errorf("kubectlError(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestRestarting(t *testing.T) {
	for _, c := range []struct {
		err    error
		stderr string
		want   bool
	}{
		{errors.New("OCI runtime exec failed: exec failed: cannot exec in a stopped state: unknown"), "", true},
		{nil, "cannot exec in a stopped state", true},
		{errors.New("Container abc is restarting, wait until the container is running"), "", true},
		// The command made, the container stopped before it began (the engine's 409, said by the docker engine).
		{errors.New("Container boxforge-k3s is restarting, wait until the container is running (unable to upgrade to tcp, received 409)"), "", true},
		{errors.New("container abc is not running"), "", false},
		{errors.New("container abc is not running (unable to upgrade to tcp, received 409)"), "", false},
		// The command running when k3s restarted went with it (said by the docker engine).
		{errors.New("Container boxforge-k3s is restarting, wait until the container is running (Error response from daemon: No such exec instance: 0c7e)"), "", true},
		{errors.New("Container boxforge-k3s is restarting, wait until the container is running (the command was ended with code 137 as its container stopped)"), "", true},
		{nil, `error validating "STDIN": error validating data: failed to download openapi: the server is currently unable to handle the request; if you choose to ignore these errors, turn validation off with --validate=false`, true},
		{nil, "error: the server doesn't have a resource type", false},
	} {
		if got := restarting(c.err, c.stderr); got != c.want {
			t.Errorf("%v %q: %v", c.err, c.stderr, got)
		}
	}
}
