//go:build !windows

package dockercli

import (
	"errors"
	"net"
	"os"
	"strings"
	"time"
)

// PipeName is the named pipe the docker command reaches BoxForge's engine
// by on Windows. Elsewhere the engine's own socket is there to use, and
// BOXFORGE_DOCKER_PIPE names a Unix socket to stand in for the pipe (tests).
const PipeName = `\\.\pipe\boxforge`

// Listen opens the stand-in socket; on these systems there is no pipe.
func Listen() (net.Listener, error) {
	p := os.Getenv("BOXFORGE_DOCKER_PIPE")
	if p == "" {
		return nil, errors.New("only on Windows")
	}
	_ = os.Remove(p)
	return net.Listen("unix", p)
}

// PipeAnswers tells whether something serves an address: here, a Unix
// socket standing in for a named pipe.
func PipeAnswers(name string) bool {
	if !strings.HasPrefix(name, "/") {
		return false
	}
	c, err := net.DialTimeout("unix", name, 500*time.Millisecond)
	if err != nil {
		return false
	}
	c.Close()
	return true
}
