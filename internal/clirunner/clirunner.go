// Package clirunner runs command-line tools for the parts of Docker that
// live in the client and have no engine API: Compose first of all.
package clirunner

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
)

// Run runs name with args in dir ("" for the app's own), calling line with
// each line the tool prints on stdout or stderr, in the order it came. The
// arguments go to the tool as they are: no shell reads them. env adds to
// the app's own environment ("KEY=value").
func Run(ctx context.Context, dir string, env []string, name string, args []string, line func(string)) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	HideWindow(cmd)
	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan struct{})
	var last string
	go func() {
		defer close(done)
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		sc.Split(scanLines)
		for sc.Scan() {
			if text := strings.TrimRight(sc.Text(), " \t"); text != "" {
				last = text
				if line != nil {
					line(text)
				}
			}
		}
		// A line too long to hold ends the scan; keep draining so the
		// tool is not left blocked on a full pipe.
		_, _ = io.Copy(io.Discard, pr)
	}()
	err := cmd.Wait()
	pw.Close()
	<-done
	if err != nil {
		if last != "" {
			// The tool's last words say why better than "exit status 1".
			return fmt.Errorf("%s", last)
		}
		return err
	}
	return nil
}

// Output runs name with args and returns what it printed on stdout, trimmed.
func Output(ctx context.Context, env []string, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	HideWindow(cmd)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		// The tool's last words say why better than "exit status 1".
		if why := lastWords(stderr.String()); why != "" {
			err = fmt.Errorf("%s", why)
		}
	}
	return strings.TrimSpace(string(out)), err
}

// OutputIn is Output with stdin given to the tool: for a secret, which
// must not be on a command line where other programs can read it.
func OutputIn(ctx context.Context, env []string, stdin []byte, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	HideWindow(cmd)
	cmd.Stdin = strings.NewReader(string(stdin))
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if why := lastWords(stderr.String()); why != "" {
			err = fmt.Errorf("%s", why)
		}
	}
	return strings.TrimSpace(string(out)), err
}

// lastWords is the last line of what a tool wrote on failing that says
// why: docker ends with a pointer to its help ("Run 'docker run --help'
// for more information"), which says nothing of what went wrong.
func lastWords(stderr string) string {
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if l == "" || helpHint.MatchString(l) {
			continue
		}
		return l
	}
	return ""
}

var helpHint = regexp.MustCompile(`^(Run|See) '[^']*--help'( for more information)?\.?$`)

// scanLines splits at \n and at \r: progress output redraws a line with \r.
func scanLines(data []byte, atEOF bool) (advance int, token []byte, err error) {
	for i, b := range data {
		if b == '\n' || b == '\r' {
			return i + 1, data[:i], nil
		}
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}
