//go:build windows || linux || darwin

package main

import (
	_ "embed"
	"runtime"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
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

// startTray puts BoxForge's icon in the taskbar's tray (macOS: the menu
// bar), with a menu to bring the window back and to quit. It reports
// whether there is a tray to be in: without one, a closed window could not
// be got back. wait is how long to wait for the desktop's tray (at sign-in
// it may come up after the app). A tray that comes up later still gets the
// icon, and came is called then. started is closed once the app runs.
func startTray(shell *application.App, show, quit func(), up *trayUpdate, started <-chan struct{}, wait time.Duration, came func()) bool {
	now, later := trayHost(wait)
	if !later {
		return false
	}
	if !now {
		trayArrives(came)
	}
	tray := shell.SystemTray.New()
	switch runtime.GOOS {
	case "windows":
		tray.SetIcon(trayICO)
	case "darwin":
		tray.SetTemplateIcon(trayTemplate)
	default:
		tray.SetIcon(trayPNG)
	}
	tray.SetTooltip("BoxForge")
	if runtime.GOOS != "darwin" {
		// On macOS a label is written beside the icon in the menu bar, and
		// a click there opens the menu, as with every other icon there.
		tray.SetLabel("BoxForge")
		tray.OnClick(show)
	}
	menu := shell.NewMenu()
	menu.Add("BoxForge 열기").OnClick(func(*application.Context) { show() })
	upd := menu.Add("업데이트 확인").OnClick(func(*application.Context) { go up.click() })
	up.set = func(title string, enabled bool) {
		upd.SetLabel(title)
		upd.SetEnabled(enabled)
	}
	menu.AddSeparator()
	menu.Add("종료").OnClick(func(*application.Context) { quit() })
	tray.SetMenu(menu)
	go func() {
		<-started
		up.notice()
	}()
	return now
}
