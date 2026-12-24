package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

// The window's page has desktop.js before its own code, and Wails' runtime
// under the names desktop.js takes from it.
func TestAssets(t *testing.T) {
	h, err := assets()
	if err != nil {
		t.Skip("the UI is not built:", err)
	}
	get := func(path string) string {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 {
			t.Fatalf("%s: %d", path, w.Code)
		}
		return w.Body.String()
	}
	page := get("/")
	shim, own := strings.Index(page, `src="/desktop.js"`), strings.Index(page, "/assets/")
	if shim < 0 || own < 0 || shim > own {
		t.Fatalf("desktop.js at %d, the page's own code at %d", shim, own)
	}
	if !strings.Contains(get("/desktop.js"), "/wails/runtime.js") {
		t.Fatal("desktop.js is not the file it should be")
	}
	rt := get("/wails/runtime.js")
	for _, name := range []string{"Browser", "Call", "Clipboard", "Events"} {
		if !strings.Contains(rt, " as "+name) {
			t.Errorf("Wails' runtime has no %s", name)
		}
	}
}
