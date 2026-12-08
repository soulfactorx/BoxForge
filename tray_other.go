//go:build !windows && !linux && !darwin

package main

import "time"

// startTray: no tray here.
func startTray(show, quit func(), _ *trayUpdate, _ time.Duration, _ func()) bool { return false }
