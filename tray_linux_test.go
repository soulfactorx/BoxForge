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
)

// TestTrayComesUpLater: BoxForge started (at sign-in) before the desktop's
// tray is told once the tray is up. (Wails gives it the icon then.)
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
	trayArrives(func() { came.Store(true) })
	time.Sleep(500 * time.Millisecond)
	if came.Load() {
		t.Fatal("a tray was said to be there before it was")
	}

	// The desktop's tray comes up.
	conn, err := dbus.Connect(strings.TrimSpace(addr))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.RequestName("org.kde.StatusNotifierWatcher", dbus.NameFlagDoNotQueue); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for !came.Load() && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if !came.Load() {
		t.Fatal("the app was not told the tray came up")
	}
}
