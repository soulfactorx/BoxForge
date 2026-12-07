package main

import "time"

// trayHost: Windows always has a tray.
func trayHost(time.Duration) (now, later bool) { return true, true }

// trayArrives is not needed: the tray is always there.
func trayArrives(func()) {}
