package main

import (
	"time"

	"github.com/godbus/dbus/v5"
)

const trayWatcher = "org.kde.StatusNotifierWatcher"

// trayHost reports whether this desktop shows tray icons now: whether
// anyone answers for the tray on the session bus, waiting up to wait for
// one. GNOME without an extension for it does not. later is whether one
// may still come: at sign-in the app can start before the desktop's own
// panel (KDE Plasma started by systemd does so), and an icon made then is
// shown once the tray comes up.
func trayHost(wait time.Duration) (now, later bool) {
	conn, err := dbus.SessionBus()
	if err != nil {
		return false, false
	}
	end := time.Now().Add(wait)
	for {
		var has bool
		err = conn.BusObject().Call("org.freedesktop.DBus.NameHasOwner", 0, trayWatcher).Store(&has)
		if err == nil && has {
			return true, true
		}
		if time.Now().After(end) {
			return false, true
		}
		time.Sleep(300 * time.Millisecond)
	}
}

// trayArrives calls came once the desktop's tray comes up.
func trayArrives(came func()) {
	go func() {
		for {
			if now, later := trayHost(time.Minute); now {
				came()
				return
			} else if !later {
				return
			}
		}
	}()
}
