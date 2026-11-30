package webserver

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

type terms struct {
	mu     sync.Mutex
	n      int
	closed []string
}

func (t *terms) TermOpen(id string) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.n++
	return id + "-session"
}

func (t *terms) TermClose(session string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.closed = append(t.closed, session)
}

func (t *terms) ended() []string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]string(nil), t.closed...)
}

// A page's event stream, open until stop is called.
func stream(t *testing.T, ts *httptest.Server, page string) (stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", ts.URL+"/api/events?page="+page, nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return func() {
		cancel()
		res.Body.Close()
	}
}

// What a page opened is ended when the page is gone and doesn't come back
// within its grace; not when it comes back, nor what it ended itself.
func TestPageGoneEndsWhatItOpened(t *testing.T) {
	tm := &terms{}
	ts := httptest.NewServer(New(tm, Options{Open: true, UI: fstest.MapFS{}, Owned: map[string]string{"TermOpen": "TermClose"}, PageGrace: 300 * time.Millisecond}).Handler())
	defer ts.Close()
	c := http.DefaultClient

	gone := stream(t, ts, "page-gone-0001")
	post(t, c, ts.URL+"/api/call/TermOpen", `["a"]`, "X-BoxForge-Page", "page-gone-0001")
	post(t, c, ts.URL+"/api/call/TermOpen", `["b"]`, "X-BoxForge-Page", "page-gone-0001")
	// One it closed itself is not closed again.
	post(t, c, ts.URL+"/api/call/TermClose", `["b-session"]`, "X-BoxForge-Page", "page-gone-0001")

	back := stream(t, ts, "page-back-0002")
	post(t, c, ts.URL+"/api/call/TermOpen", `["c"]`, "X-BoxForge-Page", "page-back-0002")

	gone()
	back()
	time.Sleep(100 * time.Millisecond)
	again := stream(t, ts, "page-back-0002") // back within its grace (a connection cut)
	defer again()

	time.Sleep(600 * time.Millisecond)
	if e := tm.ended(); len(e) != 2 || e[0] != "b-session" || e[1] != "a-session" {
		t.Fatalf("ended %v", e)
	}
}
