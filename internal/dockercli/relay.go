// Package dockercli lets the docker command of Windows use BoxForge's
// engine, which runs inside WSL: a named pipe (\\.\pipe\boxforge) that
// only the signed-in user can open, a Docker context that points at it,
// and the docker command itself where the PC has none.
//
// Each connection to the pipe is joined to the engine by
// `docker system dial-stdio` run inside WSL, the way BoxForge itself
// reaches it: no network port is opened. One thing is changed on the way:
// a container's folders named as Windows paths (C:\data), which the engine
// in WSL knows as /mnt/c/data.
package dockercli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/soulfactorx/boxforge/internal/engines"
)

// Relay joins the connections a listener takes to the engine.
type Relay struct {
	// Dial opens a connection to the engine.
	Dial func(ctx context.Context) (net.Conn, error)
	// Failed, when set, hears why a client couldn't be served.
	Failed func(error)

	mu    sync.Mutex
	l     net.Listener
	conns map[net.Conn]bool
}

// Serve takes connections until the listener is closed (Close).
func (r *Relay) Serve(l net.Listener) error {
	r.mu.Lock()
	r.l = l
	if r.conns == nil {
		r.conns = map[net.Conn]bool{}
	}
	r.mu.Unlock()
	for {
		c, err := l.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			return err
		}
		go r.handle(c)
	}
}

// Close stops taking connections and ends the open ones.
func (r *Relay) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	var err error
	if r.l != nil {
		err = r.l.Close()
	}
	for c := range r.conns {
		c.Close()
	}
	return err
}

func (r *Relay) track(c net.Conn, on bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.conns == nil {
		r.conns = map[net.Conn]bool{}
	}
	if on {
		r.conns[c] = true
	} else {
		delete(r.conns, c)
	}
}

// handle relays one connection. What the engine answers goes back as it
// is; what the client asks is read request by request, to change the
// folders of a container being made, until the connection is taken over
// (attach, exec: a stream of their own follows the request).
//
// The engine is reached once the first request is in: a program that only
// looks whether the pipe is there (opens and closes it) costs nothing. When
// the engine can't be reached, or ends the connection before answering
// anything, the client gets a 503 that says why (the docker command shows
// it) rather than a connection closed without a word.
func (r *Relay) handle(client net.Conn) {
	defer client.Close()
	r.track(client, true)
	defer r.track(client, false)
	in := bufio.NewReader(client)
	req, err := http.ReadRequest(in)
	if err != nil {
		return
	}
	up, err := r.Dial(context.Background())
	if err != nil {
		r.refuse(client, err)
		return
	}
	r.track(up, true)
	defer func() {
		r.track(up, false)
		up.Close()
	}()
	done := make(chan struct{})
	go func() {
		n, err := io.Copy(client, up)
		if n == 0 {
			// Not a word from the engine: dial-stdio ended (it says why
			// on its stderr, which the connection's error carries).
			if err == nil {
				err = errors.New("the engine ended the connection without answering")
			}
			r.refuse(client, err)
		}
		close(done)
		client.Close()
	}()
	for {
		if req.Method == http.MethodPost && createPath.MatchString(req.URL.Path) && req.Body != nil {
			body, err := io.ReadAll(io.LimitReader(req.Body, 16<<20))
			req.Body.Close()
			if err != nil {
				break
			}
			body = RewriteCreate(body)
			req.Body = io.NopCloser(bytes.NewReader(body))
			req.ContentLength = int64(len(body))
			req.TransferEncoding = nil
			req.Header.Del("Transfer-Encoding")
			req.Header.Set("Content-Length", strconv.Itoa(len(body)))
		}
		taken := strings.EqualFold(req.Header.Get("Connection"), "upgrade") || req.Header.Get("Upgrade") != ""
		if err := req.Write(up); err != nil {
			break
		}
		if taken {
			// From here the two sides talk in their own stream.
			_, _ = io.Copy(up, in)
			break
		}
		if req, err = http.ReadRequest(in); err != nil {
			break
		}
	}
	// The client has said all it will: the engine finishes its answer.
	if cw, ok := up.(interface{ CloseWrite() error }); ok {
		_ = cw.CloseWrite()
	} else {
		up.Close()
	}
	<-done
}

// refuse answers a client as an engine would that can't serve it, and
// tells Failed.
func (r *Relay) refuse(client net.Conn, err error) {
	log.Printf("docker pipe: the engine can't be reached: %v", err)
	if r.Failed != nil {
		r.Failed(err)
	}
	body := "BoxForge가 엔진에 연결하지 못했습니다: " + err.Error() + "\n"
	_, _ = io.WriteString(client, "HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nContent-Length: "+strconv.Itoa(len(body))+"\r\nConnection: close\r\n\r\n"+body)
}

var createPath = regexp.MustCompile(`^(/v[0-9.]+)?/containers/create$`)

// RewriteCreate changes, in a container's settings as the docker command
// sends them, the folders named as Windows paths to where the engine in
// WSL finds them. Anything it can't read is sent as it was.
func RewriteCreate(body []byte) []byte {
	var c map[string]json.RawMessage
	if json.Unmarshal(body, &c) != nil {
		return body
	}
	var host map[string]json.RawMessage
	if json.Unmarshal(c["HostConfig"], &host) != nil || host == nil {
		return body
	}
	changed := false
	var binds []string
	if json.Unmarshal(host["Binds"], &binds) == nil && len(binds) > 0 {
		for i, b := range binds {
			if nb := Bind(b); nb != b {
				binds[i], changed = nb, true
			}
		}
		host["Binds"], _ = json.Marshal(binds)
	}
	var mounts []map[string]json.RawMessage
	if json.Unmarshal(host["Mounts"], &mounts) == nil && len(mounts) > 0 {
		for _, m := range mounts {
			var typ, src string
			_ = json.Unmarshal(m["Type"], &typ)
			if json.Unmarshal(m["Source"], &src) != nil || (typ != "" && typ != "bind") {
				continue
			}
			if ns := engines.WSLPath(src); ns != src {
				m["Source"], _ = json.Marshal(ns)
				changed = true
			}
		}
		host["Mounts"], _ = json.Marshal(mounts)
	}
	if !changed {
		return body
	}
	c["HostConfig"], _ = json.Marshal(host)
	out, err := json.Marshal(c)
	if err != nil {
		return body
	}
	return out
}

var windowsBind = regexp.MustCompile(`^([A-Za-z]:[\\/][^:]*|\\\\[^:]*)(:.*)$`)

// Bind changes one "source:target[:options]" whose source is a Windows
// path (C:\data, \\wsl$\Ubuntu\home) to the engine's path for it.
func Bind(b string) string {
	m := windowsBind.FindStringSubmatch(b)
	if m == nil {
		return b
	}
	return engines.WSLPath(m[1]) + m[2]
}
