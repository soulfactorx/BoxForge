//go:build windows || linux || darwin

package main

import (
	_ "embed"
	"runtime"
	"time"

	"fyne.io/systray"
)

//go:embed build/trayicon.png
var trayPNG []byte

//go:embed build/trayicon.ico
var trayICO []byte

// trayTemplate is the menu bar's icon on macOS: black on clear, which
// macOS colors for a light or dark menu bar.
//
//go:embed build/trayicon-template.png
var trayTemplate []byte

func init() {
	// The tray's window (Windows) belongs to the thread that makes it, and
	// that thread has to be the one the app's own message loop runs on.
	runtime.LockOSThread()
}

// startTray puts BoxForge's icon in the taskbar's tray, with a menu to
// bring the window back and to quit. It reports whether there is a tray
// to be in: without one, a closed window could not be got back. wait is
// how long to wait for the desktop's tray (at sign-in it may come up after
// the app). A tray that comes up later still gets the icon, and came is
// called then.
func startTray(show, quit func(), up *trayUpdate, wait time.Duration, came func()) bool {
	now, later := trayHost(wait)
	if !later {
		return false
	}
	if !now {
		trayArrives(came)
	}
	start, _ := systray.RunWithExternalLoop(func() {
		switch runtime.GOOS {
		case "windows":
			systray.SetIcon(trayICO)
		case "darwin":
			systray.SetTemplateIcon(trayTemplate, trayPNG)
		default:
			systray.SetIcon(trayPNG)
		}
		systray.SetTooltip("BoxForge")
		if runtime.GOOS != "darwin" {
			// On macOS a title is written beside the icon in the menu
			// bar, and a click there opens the menu, as with every other
			// icon there.
			systray.SetTitle("BoxForge")
			systray.SetOnTapped(show)
		}
		open := systray.AddMenuItem("BoxForge 열기", "창을 다시 엽니다")
		upd := systray.AddMenuItem("업데이트 확인", "새 버전이 있으면 받아서 설치합니다")
		up.set = func(title string, enabled bool) {
			upd.SetTitle(title)
			if enabled {
				upd.Enable()
			} else {
				upd.Disable()
			}
		}
		up.idle()
		go up.notice()
		systray.AddSeparator()
		end := systray.AddMenuItem("종료", "BoxForge를 완전히 끕니다")
		go func() {
			for {
				select {
				case <-open.ClickedCh:
					show()
				case <-upd.ClickedCh:
					go up.click()
				case <-end.ClickedCh:
					quit()
				}
			}
		}()
	}, nil)
	// On Windows the app's own loop serves the tray's window; elsewhere
	// the tray is a service of its own to start.
	if runtime.GOOS != "windows" {
		start()
	}
	return now
}
