package clirunner

import (
	"context"
	"reflect"
	"runtime"
	"testing"
)

func TestRunStreamsLinesAndReportsTheLastOnFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sh")
	}
	var got []string
	err := Run(context.Background(), "", nil, "sh", []string{"-c", `printf 'one\ntwo\rthree\n'; echo oops >&2; exit 3`}, func(l string) { got = append(got, l) })
	if want := []string{"one", "two", "three", "oops"}; !reflect.DeepEqual(got, want) {
		t.Errorf("lines = %q, want %q", got, want)
	}
	if err == nil || err.Error() != "oops" {
		t.Errorf("err = %v, want the tool's last line", err)
	}
	if err := Run(context.Background(), "", nil, "sh", []string{"-c", "true"}, nil); err != nil {
		t.Errorf("a clean exit gave %v", err)
	}
}

func TestLastWords(t *testing.T) {
	in := "Unable to find image 'x' locally\ndocker: Error response from daemon: failed to bind host port 0.0.0.0:8091/tcp: address already in use\n\nRun 'docker run --help' for more information\n"
	if got := lastWords(in); got != "docker: Error response from daemon: failed to bind host port 0.0.0.0:8091/tcp: address already in use" {
		t.Fatal(got)
	}
	if got := lastWords("unknown flag: --nope\nSee 'docker run --help'.\n"); got != "unknown flag: --nope" {
		t.Fatal(got)
	}
	if got := lastWords("Run 'docker run --help' for more information"); got != "" {
		t.Fatal(got)
	}
}
