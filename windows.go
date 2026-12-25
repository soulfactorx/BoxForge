package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"github.com/soulfactorx/boxforge/internal/app"
)

// The size a container's window opens at.
const (
	detailWidth  = 860
	detailHeight = 680
)

// windows are the containers' own windows ("새 창으로 열기"), beside the main
// one. The page calls its exported methods (desktop.js).
//
// What a window opens (a terminal, a stream of logs) is opened through
// here, so that it ends with the window: a page being closed can't be
// counted on to say so.
type windows struct {
	app   *app.App
	shell *application.App
	main  *application.WebviewWindow
	show  func() // brings the main window back
	quit  func()

	mu   sync.Mutex
	open map[uint]*detailWindow // by the window's ID
	held map[uint][]func()      // ends what each window opened
	gone map[uint]bool          // the closed ones
	made int
	// The main window was closed for good while others were open: BoxForge
	// quits with the last of them.
	leaving bool
}

type detailWindow struct {
	win       *application.WebviewWindow
	container string
}

func newWindows(a *app.App) *windows {
	return &windows{app: a, open: map[uint]*detailWindow{}, held: map[uint][]func(){}, gone: map[uint]bool{}}
}

// Open shows the container in a window of its own: the one it already has,
// or a new one, with the files tab at dir (and file open) when given.
func (w *windows) Open(id, name, tab, dir, file string) {
	w.mu.Lock()
	for _, d := range w.open {
		if d.container == id {
			w.mu.Unlock()
			d.win.UnMinimise()
			d.win.Show()
			d.win.Focus()
			return
		}
	}
	w.made++
	n := w.made
	w.mu.Unlock()

	q := url.Values{"container": {id}, "name": {name}, "tab": {tab}, "dir": {dir}, "file": {file}}
	o := application.WebviewWindowOptions{
		Name:           fmt.Sprintf("container-%d", n),
		Title:          name + " — BoxForge",
		URL:            "/?" + q.Encode(),
		Width:          detailWidth,
		Height:         detailHeight,
		MinWidth:       460,
		MinHeight:      360,
		EnableFileDrop: true,
		Linux:          application.LinuxWindow{Icon: icon},
	}
	if screen, err := w.main.GetScreen(); err == nil && screen != nil {
		x, y := w.main.Position()
		o.InitialPosition = application.WindowXY
		o.X, o.Y = place(x, y, n, screen.WorkArea)
	}
	win := w.shell.Window.NewWithOptions(o)
	w.mu.Lock()
	w.open[win.ID()] = &detailWindow{win: win, container: id}
	w.mu.Unlock()
	takeDrops(win)
	win.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) { w.closed(win.ID()) })
}

// place is where the nth window goes: each a step down and right of the
// one before, near the main window at x, y, and whole on its screen.
func place(x, y, n int, screen application.Rect) (int, int) {
	step := 40 * ((n-1)%8 + 1)
	fit := func(v, from, room, size int) int { return max(from, min(v, from+room-size)) }
	return fit(x+step+80, screen.X, screen.Width, detailWidth), fit(y+step, screen.Y, screen.Height, detailHeight)
}

func (w *windows) closed(id uint) {
	w.mu.Lock()
	held := w.held[id]
	delete(w.held, id)
	delete(w.open, id)
	w.gone[id] = true
	last := w.leaving && len(w.open) == 0
	w.mu.Unlock()
	go func() {
		for _, end := range held {
			end()
		}
	}()
	if last {
		w.quit()
	}
}

// closeMain is asked when closing the main window would end BoxForge. With
// containers' windows open it is only put away, and they stay.
func (w *windows) closeMain() (stays bool) {
	w.mu.Lock()
	w.leaving = len(w.open) > 0
	stays = w.leaving
	w.mu.Unlock()
	if stays {
		w.main.Hide()
	}
	return stays
}

// mainBack is told when the main window is shown again.
func (w *windows) mainBack() {
	w.mu.Lock()
	w.leaving = false
	w.mu.Unlock()
}

// Main brings the main window to the front.
func (w *windows) Main() { w.show() }

// Showing tells which container the calling window shows now: it follows
// one that is made again, or renamed.
func (w *windows) Showing(ctx context.Context, id, name string) {
	win, ok := ctx.Value(application.WindowKey).(application.Window)
	if !ok {
		return
	}
	w.mu.Lock()
	d := w.open[win.ID()]
	if d != nil {
		d.container = id
	}
	w.mu.Unlock()
	if d != nil {
		d.win.SetTitle(name + " — BoxForge")
	}
}

// hold ends something with the window that opened it. The main window is
// hidden, never closed, and ends its own.
func (w *windows) hold(ctx context.Context, end func()) {
	win, ok := ctx.Value(application.WindowKey).(application.Window)
	if !ok || win.ID() == w.main.ID() {
		return
	}
	w.mu.Lock()
	gone := w.gone[win.ID()]
	if !gone {
		w.held[win.ID()] = append(w.held[win.ID()], end)
	}
	w.mu.Unlock()
	if gone { // closed while it was being opened
		end()
	}
}

// TermOpen is App.TermOpen, for the calling window.
func (w *windows) TermOpen(ctx context.Context, id string, cols, rows int) (string, error) {
	session, err := w.app.TermOpen(id, cols, rows)
	if err == nil {
		w.hold(ctx, func() { w.app.TermClose(session) })
	}
	return session, err
}

// StartLogs is App.StartLogs, for the calling window.
func (w *windows) StartLogs(ctx context.Context, id, ticket string) string {
	w.app.StartLogs(id, ticket)
	w.hold(ctx, func() { w.app.StopLogs(ticket) })
	return ticket
}

// StartStats is App.StartStats, for the calling window.
func (w *windows) StartStats(ctx context.Context, id, ticket string) string {
	w.app.StartStats(id, ticket)
	w.hold(ctx, func() { w.app.StopStats(ticket) })
	return ticket
}

// takeDrops hands files dropped on the window to its page.
func takeDrops(win *application.WebviewWindow) {
	win.OnWindowEvent(events.Common.WindowFilesDropped, func(e *application.WindowEvent) {
		at := e.Context().DropTargetDetails()
		if at == nil {
			return
		}
		paths, _ := json.Marshal(e.Context().DroppedFiles())
		win.ExecJS(fmt.Sprintf("window.boxforgeDropped?.(%d,%d,%s)", at.X, at.Y, paths))
	})
}
