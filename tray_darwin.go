package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

// The menu bar's item is made before Wails starts the app: the app object
// is made first (Wails then takes the same one).
static void boxforgeAppFirst(void) { [NSApplication sharedApplication]; }
*/
import "C"

import "time"

// trayHost: macOS's menu bar is always there.
func trayHost(time.Duration) (now, later bool) {
	C.boxforgeAppFirst()
	return true, true
}

// trayArrives: the menu bar never comes later.
func trayArrives(func()) {}
