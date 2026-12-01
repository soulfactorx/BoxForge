package main

import (
	"fmt"
	"sync"

	"github.com/soulfactorx/boxforge/internal/app"
)

// trayUpdate is the tray menu's update entry: one click checks for a new
// version; if there is one it is downloaded and put in place (the window
// needn't be open); a click after that starts the new one. The entry's
// text says where it stands.
type trayUpdate struct {
	check   func() (app.UpdateInfo, error)
	apply   func() error
	restart func() error
	// set shows a text on the entry, and whether it can be clicked.
	set func(title string, enabled bool)
	// tell shows a notification of the desktop (the window may be closed,
	// the tray's menu shut: what came of a click is said where it is seen).
	tell func(title, body string)

	mu    sync.Mutex
	busy  bool
	ready string // the version put in place, to start on the next click
}

func (u *trayUpdate) idle() { u.set("업데이트 확인", true) }

func (u *trayUpdate) say(title, body string) {
	if u.tell != nil {
		u.tell(title, body)
	}
}

// click does the entry's next step. It returns when that step is done.
func (u *trayUpdate) click() {
	u.mu.Lock()
	if u.busy {
		u.mu.Unlock()
		return
	}
	ready := u.ready
	u.busy = true
	u.mu.Unlock()
	defer func() {
		u.mu.Lock()
		u.busy = false
		u.mu.Unlock()
	}()

	if ready != "" {
		u.set(fmt.Sprintf("v%s로 다시 시작하는 중…", ready), false)
		if err := u.restart(); err != nil {
			u.set("다시 시작하지 못했습니다 · 다시 누르기", true)
			u.say("BoxForge를 다시 시작하지 못했습니다", err.Error())
		}
		return
	}
	u.set("업데이트 확인 중…", false)
	info, err := u.check()
	switch {
	case err != nil:
		u.set("업데이트를 확인하지 못했습니다 · 다시 누르기", true)
		u.say("BoxForge 업데이트를 확인하지 못했습니다", err.Error())
		return
	case info.Installed:
		u.ready = info.Latest
		u.set(fmt.Sprintf("v%s 설치됨 · 눌러서 다시 시작", info.Latest), true)
		u.say(fmt.Sprintf("BoxForge v%s 설치됨", info.Latest), "트레이 메뉴에서 \"다시 시작\"을 누르면 새 버전으로 켜집니다.")
		return
	case !info.Available:
		u.set(fmt.Sprintf("최신 버전입니다 (v%s) · 다시 확인", info.Current), true)
		u.say("BoxForge는 최신 버전입니다", fmt.Sprintf("지금 쓰는 v%s가 가장 새 버전입니다.", info.Current))
		return
	}
	u.set(fmt.Sprintf("v%s 받는 중…", info.Latest), false)
	u.say(fmt.Sprintf("BoxForge v%s 받는 중", info.Latest), "다 받으면 다시 알려 드립니다. 창은 닫아 두어도 됩니다.")
	if err := u.apply(); err != nil {
		u.set("업데이트하지 못했습니다 · 다시 누르기", true)
		u.say("BoxForge를 업데이트하지 못했습니다", err.Error())
		return
	}
	u.mu.Lock()
	u.ready = info.Latest
	u.mu.Unlock()
	u.set(fmt.Sprintf("v%s 설치됨 · 눌러서 다시 시작", info.Latest), true)
	u.say(fmt.Sprintf("BoxForge v%s 설치됨", info.Latest), "트레이 메뉴에서 \"다시 시작\"을 누르면 새 버전으로 켜집니다.")
}

// notice checks quietly (at start): a new version shows on the entry.
func (u *trayUpdate) notice() {
	info, err := u.check()
	if err != nil {
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.busy || u.ready != "" {
		return
	}
	switch {
	case info.Installed:
		u.ready = info.Latest
		u.set(fmt.Sprintf("v%s 설치됨 · 눌러서 다시 시작", info.Latest), true)
	case info.Available:
		u.set(fmt.Sprintf("새 버전 v%s 설치하기", info.Latest), true)
		u.say(fmt.Sprintf("BoxForge 새 버전 v%s", info.Latest), "트레이 아이콘의 메뉴에서 \"새 버전 설치하기\"를 누르면 받아서 설치합니다.")
	}
}
