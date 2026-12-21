// BoxForge: the desktop app. The window is a web view showing frontend/dist;
// the page calls the methods of internal/app.App.
package main

import (
	"context"
	_ "embed"
	"fmt"
	"log"
	"os"
	goruntime "runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"github.com/soulfactorx/boxforge/frontend"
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
	// ctx is the window, once there is one. quitting is set when the app is
	// to end for real, not go to the tray.
	var ctx atomic.Value
	var quitting atomic.Bool
	show := func() {
		if c, ok := ctx.Load().(context.Context); ok {
			if goruntime.GOOS == "darwin" {
				runtime.Show(c) // the app, hidden by closing its window
			}
			runtime.WindowShow(c)
			runtime.WindowUnminimise(c)
		}
	}
	quit := func() {
		quitting.Store(true)
		if c, ok := ctx.Load().(context.Context); ok {
			runtime.Quit(c)
		}
	}
	app.SetQuit(quit)
	// A notification of the desktop (Windows' toast, Linux's notifier): what
	// an update from the tray came to, seen with the window closed.
	var notifications sync.Once
	tell := func(title, body string) {
		var c context.Context
		// At start the window (and so the notifier) may not be there yet.
		for i := 0; i < 100; i++ {
			if v, ok := ctx.Load().(context.Context); ok {
				c = v
				break
			}
			time.Sleep(200 * time.Millisecond)
		}
		if c == nil {
			return
		}
		notifications.Do(func() {
			if err := runtime.InitializeNotifications(c); err != nil {
				log.Printf("notifications: %v", err)
			}
		})
		if err := runtime.SendNotification(c, runtime.NotificationOptions{ID: fmt.Sprintf("boxforge-%d", time.Now().UnixNano()), Title: title, Body: body}); err != nil {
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
	tray := startTray(show, quit, &trayUpdate{check: a.CheckUpdate, apply: a.ApplyUpdate, restart: a.Restart, tell: tell}, wait, app.TrayCameUp)
	hidden := signIn && tray
	app.SetTray(tray, func() {
		if c, ok := ctx.Load().(context.Context); ok {
			runtime.WindowHide(c)
		}
	})
	// macOS: the window's close button hides BoxForge (as Mac apps do: the
	// Dock's icon or the menu bar's brings it back) and ⌘Q quits. Both
	// reach the app as the same "close", so it is told apart here.
	hideOnClose := goruntime.GOOS == "darwin" && tray && engines.Setting("tray.close") != "off"
	err = wails.Run(&options.App{
		StartHidden: hidden,
		// Files and folders dragged from the PC onto a files view are put
		// there: the window gives their paths (frontend/src/drops.ts).
		DragAndDrop: &options.DragAndDrop{EnableFileDrop: true},
		// Opening BoxForge while it is running (in the tray, perhaps)
		// brings its window back instead of starting another.
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId:               "boxforge-6f1c2a54-7d0e-4b57-9d0b-2f3a1c9e8b11",
			OnSecondInstanceLaunch: func(options.SecondInstanceData) { show() },
		},
		// Closing the window keeps BoxForge in the tray, when there is one
		// and the user has not chosen otherwise.
		OnBeforeClose: func(context.Context) bool {
			if goruntime.GOOS == "darwin" {
				return false // ⌘Q, the Dock's Quit, the menu bar's 종료
			}
			return !quitting.Load() && a.Closing()
		},
		HideWindowOnClose: hideOnClose,
		Linux:             &linux.Options{Icon: icon, ProgramName: desktop.Name},
		Title:             "BoxForge",
		Width:             1280,
		Height:            800,
		MinWidth:          900,
		MinHeight:         560,
		AssetServer:       &assetserver.Options{Assets: frontend.Dist},
		OnStartup: func(c context.Context) {
			ctx.Store(c)
			ctx := c
			app.Start(a, func(event string, data any) { runtime.EventsEmit(ctx, event, data) })
			app.SetCertPicker(func() (string, error) {
				return runtime.OpenFileDialog(ctx, runtime.OpenDialogOptions{
					Title:   "인증서 파일 선택",
					Filters: []runtime.FileFilter{{DisplayName: "인증서 (*.crt, *.pem, *.cer)", Pattern: "*.crt;*.pem;*.cer"}},
				})
			})
			app.SetUploadPickers(
				func() ([]string, error) {
					return runtime.OpenMultipleFilesDialog(ctx, runtime.OpenDialogOptions{Title: "올릴 파일 (여러 개 고를 수 있음)"})
				},
				func() (string, error) {
					return runtime.OpenDirectoryDialog(ctx, runtime.OpenDialogOptions{Title: "올릴 폴더"})
				},
			)
			bundles := []runtime.FileFilter{{DisplayName: "BoxForge 묶음 (*.boxforge)", Pattern: "*.boxforge"}}
			app.SetBundlePickers(
				func(name string) (string, error) {
					return runtime.SaveFileDialog(ctx, runtime.SaveDialogOptions{Title: "내보낼 파일", DefaultFilename: name, Filters: bundles})
				},
				func() (string, error) {
					return runtime.OpenFileDialog(ctx, runtime.OpenDialogOptions{Title: "가져올 파일", Filters: bundles})
				},
			)
			app.SetSavePicker(func(dir, name string) (string, error) {
				return runtime.SaveFileDialog(ctx, runtime.SaveDialogOptions{Title: "내 PC에 저장", DefaultDirectory: dir, DefaultFilename: name})
			})
			app.SetFolderPicker(func() (string, error) {
				return runtime.OpenDirectoryDialog(ctx, runtime.OpenDialogOptions{Title: "빌드할 폴더 선택"})
			})
			app.SetFilePicker(func() (string, error) {
				return runtime.OpenFileDialog(ctx, runtime.OpenDialogOptions{
					Title:   "Compose 파일 열기",
					Filters: []runtime.FileFilter{{DisplayName: "Compose (*.yml, *.yaml)", Pattern: "*.yml;*.yaml"}},
				})
			})
		},
		OnShutdown: func(context.Context) { app.Stop(a) },
		Bind:       []any{a},
	})
	if err != nil {
		log.Fatal(err)
	}
}
