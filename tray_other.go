//go:build !windows && !linux

package main

import "time"

// startTray: no tray here. On macOS the app stays in the Dock instead.
func startTray(show, quit func(), _ *trayUpdate, _ time.Duration, _ func()) bool { return false }
