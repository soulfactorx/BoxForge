package main

import (
	"bytes"
	_ "embed"
	"io/fs"
	"net/http"
	"strconv"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/soulfactorx/boxforge/frontend"
)

//go:embed desktop.js
var desktopJS []byte

// assets serves the page to the app's windows: frontend/dist as the web
// server has it, with desktop.js put before the page's own code. (Module
// scripts run in the order they are written.)
func assets() (http.Handler, error) {
	page, err := fs.ReadFile(frontend.Dist, "dist/index.html")
	if err != nil {
		return nil, err
	}
	page = bytes.Replace(page, []byte("<head>"), []byte(`<head><script type="module" src="/desktop.js"></script>`), 1)
	files := application.BundledAssetFileServer(frontend.Dist)
	give := func(w http.ResponseWriter, kind string, body []byte) {
		w.Header().Set("Content-Type", kind)
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write(body)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/", "/index.html":
			give(w, "text/html; charset=utf-8", page)
		case "/desktop.js":
			give(w, "text/javascript; charset=utf-8", desktopJS)
		default:
			files.ServeHTTP(w, r)
		}
	}), nil
}
