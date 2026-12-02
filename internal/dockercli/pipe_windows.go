//go:build windows

package dockercli

import (
	"errors"
	"net"
	"os"
	"time"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

// PipeName is the named pipe the docker command reaches BoxForge's engine by.
const PipeName = `\\.\pipe\boxforge`

// Listen opens the pipe. Only the user BoxForge runs as may open it (and
// no one over the network): it gives the whole engine, as the engine's own
// socket does.
func Listen() (net.Listener, error) {
	if p := os.Getenv("BOXFORGE_DOCKER_PIPE"); p != "" {
		return net.Listen("unix", p)
	}
	tok := windows.GetCurrentProcessToken()
	u, err := tok.GetTokenUser()
	if err != nil {
		return nil, err
	}
	sid := u.User.Sid.String()
	return winio.ListenPipe(PipeName, &winio.PipeConfig{
		// Protected (no inherited entries): full access for this user only.
		SecurityDescriptor: "D:P(A;;GA;;;" + sid + ")",
		InputBufferSize:    64 << 10,
		OutputBufferSize:   64 << 10,
	})
}

// PipeAnswers tells whether something serves a named pipe: an engine
// that a Docker context names is there (or was removed with its program).
func PipeAnswers(name string) bool {
	timeout := 500 * time.Millisecond
	c, err := winio.DialPipe(name, &timeout)
	if err == nil {
		c.Close()
		return true
	}
	// Busy (every instance in use) is there all the same.
	return errors.Is(err, winio.ErrTimeout) || errors.Is(err, windows.ERROR_PIPE_BUSY)
}
