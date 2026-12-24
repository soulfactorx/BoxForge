package main

import "time"

// trayHost: macOS's menu bar is always there.
func trayHost(time.Duration) (now, later bool) { return true, true }

// trayArrives: the menu bar never comes later.
func trayArrives(func()) {}
