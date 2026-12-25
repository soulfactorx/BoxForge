// BoxForge: the desktop app. The window is a web view showing frontend/dist;
// the page calls the methods of internal/app.App.
package main

import (
	"context"
	_ "embed"
	"fmt"
	"log"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/soulfactorx/boxforge/internal/app"
	"github.com/soulfactorx/boxforge/internal/desktop"
	"github.com/soulfactorx/boxforge/internal/engines"
)

//go:embed build/appicon.png
var icon []byte

func main() {
	if os.Getenv("BOXFORGE_RESTARTED") != "" {
		// Started by the version this one replaces, which is on its way
		// out: give it a moment, or it would be taken for a second copy.
		time.Sleep(1500 * time.Millisecond)
	}
	// Opened from the Dock or a menu: docker, compose and colima are in
	// folders only a terminal has.
	desktop.FixPath()
	a, err := app.New()
	if err != nil {
		log.Fatal(err)
	}
	// Linux: the menu entry the desktop takes the window's icon from.
	if err := desktop.Register(icon); err != nil {
		log.Printf("desktop entry: %v", err)
	}
	page, err := assets()
	if err != nil {
		log.Fatal(err)
	}
	var win *application.WebviewWindow
	details := newWindows(a)
	started := make(chan struct{})
	show := func() {
		if win == nil {
			return
		}
		details.mainBack()
		win.UnMinimise()
		win.Show()
		win.Focus()
	}
	var shell *application.App
	shell = application.New(application.Options{
		Name: "BoxForge",
		Icon: icon,
		Services: []application.Service{
			application.NewService(a),
			application.NewService(details),
			application.NewService(&starter{func() {
				app.Start(a, func(event string, data any) { shell.Event.Emit(event, data) })
			}}),
		},
		Assets: application.AssetOptions{Handler: page},
		// Opening BoxForge while it is running (in the tray, perhaps)
		// brings its window back instead of starting another.
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               "boxforge-6f1c2a54-7d0e-4b57-9d0b-2f3a1c9e8b11",
			OnSecondInstanceLaunch: func(application.SecondInstanceData) { show() },
		},
		Linux:      application.LinuxOptions{ProgramName: desktop.Name},
		OnShutdown: func() { app.Stop(a) },
	})
	quit := func() { shell.Quit() }
	app.SetQuit(quit)
	// A notification of the desktop (Windows' toast, Linux's notifier): what
	// an update from the tray came to, seen with the window closed.
	notifier := notifications.New()
	var notifierUp sync.Once
	tell := func(title, body string) {
		<-started
		notifierUp.Do(func() {
			if err := notifier.ServiceStartup(shell.Context(), application.ServiceOptions{}); err != nil {
				log.Printf("notifications: %v", err)
				return
			}
			if runtime.GOOS == "darwin" { // macOS shows none until the user has allowed them
				if _, err := notifier.RequestNotificationAuthorization(); err != nil {
					log.Printf("notifications: %v", err)
				}
			}
		})
		if err := notifier.SendNotification(notifications.NotificationOptions{ID: fmt.Sprintf("boxforge-%d", time.Now().UnixNano()), Title: title, Body: body}); err != nil {
			log.Printf("notification: %v", err)
		}
	}
	// Started at sign-in: to the tray, with no window, when there is a
	// tray. The desktop's tray may not be up yet then: it is waited for.
	signIn := false
	for _, a := range os.Args[1:] {
		signIn = signIn || a == desktop.HiddenFlag
	}
	wait := time.Duration(0)
	if signIn {
		wait = 30 * time.Second
	}
	tray := startTray(shell, show, quit, &trayUpdate{check: a.CheckUpdate, apply: a.ApplyUpdate, restart: a.Restart, tell: tell}, started, wait, app.TrayCameUp)

	win = shell.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:      "main",
		Title:     "BoxForge",
		URL:       "/",
		Width:     1280,
		Height:    800,
		MinWidth:  900,
		MinHeight: 560,
		Hidden:    signIn && tray,
		// Files and folders dragged from the PC onto a files view are put
		// there: the window gives their paths (frontend/src/drops.ts).
		EnableFileDrop: true,
		Linux:          application.LinuxWindow{Icon: icon},
	})
	details.shell, details.main, details.show, details.quit = shell, win, show, quit
	app.SetTray(tray, func() { win.Hide() })
	takeDrops(win)
	// Closing the window keeps BoxForge in the tray, when there is one and
	// the user has not chosen otherwise. Quitting (the tray's 종료, ⌘Q on
	// macOS) does not come by here.
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if runtime.GOOS == "darwin" {
			// As Mac apps do: closing hides it (the Dock's icon or the menu
			// bar's brings it back), without asking.
			e.Cancel()
			if tray && engines.Setting("tray.close") != "off" {
				win.Hide()
			} else if !details.closeMain() {
				quit()
			}
			return
		}
		if a.Closing() {
			e.Cancel()
			if win.IsVisible() { // it is asking: not behind a container's window
				win.Focus()
			}
		} else if details.closeMain() {
			e.Cancel()
		}
	})
	// The Dock's icon: Wails shows the windows when none is to be seen; with
	// only a container's open, the main one is wanted.
	shell.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) {
		if !win.IsVisible() {
			show()
		}
	})
	setPickers(shell)
	var once sync.Once
	shell.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		once.Do(func() { close(started) })
	})
	if err := shell.Run(); err != nil {
		log.Fatal(err)
	}
}

// starter starts the app's own work before there is a window: the page
// calls its methods as soon as it is there.
type starter struct{ start func() }

func (s *starter) ServiceStartup(context.Context, application.ServiceOptions) error {
	s.start()
	return nil
}

// setPickers gives the app the desktop's file dialogs.
func setPickers(shell *application.App) {
	open := func(title string, filters ...application.FileFilter) *application.OpenFileDialogStruct {
		return shell.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{Title: title, CanChooseFiles: true, Filters: filters})
	}
	folder := func(title string) (string, error) {
		return shell.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{Title: title, CanChooseDirectories: true, CanCreateDirectories: true}).PromptForSingleSelection()
	}
	save := func(title, dir, name string, filters ...application.FileFilter) (string, error) {
		return shell.Dialog.SaveFileWithOptions(&application.SaveFileDialogOptions{Title: title, Directory: dir, Filename: name, CanCreateDirectories: true, Filters: filters}).PromptForSingleSelection()
	}
	bundles := application.FileFilter{DisplayName: "BoxForge 묶음 (*.boxforge)", Pattern: "*.boxforge"}
	app.SetCertPicker(func() (string, error) {
		return open("인증서 파일 선택", application.FileFilter{DisplayName: "인증서 (*.crt, *.pem, *.cer)", Pattern: "*.crt;*.pem;*.cer"}).PromptForSingleSelection()
	})
	app.SetUploadPickers(
		func() ([]string, error) {
			return open("올릴 파일 (여러 개 고를 수 있음)").PromptForMultipleSelection()
		},
		func() (string, error) { return folder("올릴 폴더") },
	)
	app.SetBundlePickers(
		func(name string) (string, error) { return save("내보낼 파일", "", name, bundles) },
		func() (string, error) { return open("가져올 파일", bundles).PromptForSingleSelection() },
	)
	app.SetSavePicker(func(dir, name string) (string, error) { return save("내 PC에 저장", dir, name) })
	app.SetFolderPicker(func() (string, error) { return folder("빌드할 폴더 선택") })
	app.SetFilePicker(func() (string, error) {
		return open("Compose 파일 열기", application.FileFilter{DisplayName: "Compose (*.yml, *.yaml)", Pattern: "*.yml;*.yaml"}).PromptForSingleSelection()
	})
}
