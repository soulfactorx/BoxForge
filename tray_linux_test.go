package main

import (
	"bufio"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/soulfactorx/boxforge/internal/app"
)

// watcher stands for the desktop's tray (KDE Plasma's StatusNotifierWatcher).
type watcher struct{ items chan string }

func (w watcher) RegisterStatusNotifierItem(item string) *dbus.Error {
	w.items <- item
	return nil
}

// TestTrayComesUpLater: BoxForge started (at sign-in) before the desktop's
// tray gets its icon once the tray is up, and is told so.
func TestTrayComesUpLater(t *testing.T) {
	if _, err := exec.LookPath("dbus-daemon"); err != nil {
		t.Skip("no dbus-daemon")
	}
	bus := exec.Command("dbus-daemon", "--session", "--nofork", "--print-address=1")
	out, _ := bus.StdoutPipe()
	if err := bus.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = bus.Process.Kill(); _ = bus.Wait() })
	addr, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	// Before anything here opens the session bus.
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", strings.TrimSpace(addr))
	_ = os.Unsetenv("DISPLAY")

	if now, later := trayHost(0); now || !later {
		t.Fatalf("no tray yet: now %v, later %v", now, later)
	}
	var came atomic.Bool
	up := &trayUpdate{
		check:   func() (app.UpdateInfo, error) { return app.UpdateInfo{}, os.ErrNotExist },
		apply:   func() error { return nil },
		restart: func() error { return nil },
		tell:    func(string, string) {},
	}
	if startTray(func() {}, func() {}, up, 500*time.Millisecond, func() { came.Store(true) }) {
		t.Fatal("a tray was said to be there before it was")
	}

	// The desktop's tray comes up.
	conn, err := dbus.Connect(strings.TrimSpace(addr))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	w := watcher{items: make(chan string, 4)}
	if err := conn.Export(w, "/StatusNotifierWatcher", "org.kde.StatusNotifierWatcher"); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.RequestName("org.kde.StatusNotifierWatcher", dbus.NameFlagDoNotQueue); err != nil {
		t.Fatal(err)
	}
	select {
	case item := <-w.items:
		if item == "" {
			t.Fatal("registered nothing")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the icon was not given to the tray that came up")
	}
	deadline := time.Now().Add(5 * time.Second)
	for !came.Load() && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if !came.Load() {
		t.Fatal("the app was not told the tray came up")
	}
}
