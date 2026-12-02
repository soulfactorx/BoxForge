//go:build windows

package dockercli

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// SetUserPath puts dir on the user's PATH (HKCU\Environment), or takes it
// off, and tells Windows so: terminals opened after it find the docker
// command. No administrator is needed.
func SetUserPath(dir string, on bool) error {
	k, err := registry.OpenKey(registry.CURRENT_USER, `Environment`, registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	cur, typ, err := k.GetStringValue("Path")
	if err != nil && err != registry.ErrNotExist {
		return err
	}
	next := EditPath(cur, dir, on)
	if next == cur {
		return nil
	}
	if typ == registry.SZ {
		err = k.SetStringValue("Path", next)
	} else {
		err = k.SetExpandStringValue("Path", next)
	}
	if err != nil {
		return err
	}
	broadcastEnvironment()
	return nil
}

// broadcastEnvironment tells the running programs (Explorer, from which
// new terminals start) that the environment changed.
func broadcastEnvironment() {
	user32 := windows.NewLazySystemDLL("user32.dll")
	send := user32.NewProc("SendMessageTimeoutW")
	env, _ := syscall.UTF16PtrFromString("Environment")
	const hwndBroadcast, wmSettingChange, smtoAbortIfHung = 0xffff, 0x001A, 0x0002
	var result uintptr
	_, _, _ = send.Call(hwndBroadcast, wmSettingChange, 0, uintptr(unsafe.Pointer(env)), smtoAbortIfHung, 3000, uintptr(unsafe.Pointer(&result)))
}

// searchPath is the PATH a terminal opened now would have: the system's
// and the user's as the registry has them, then this process's own.
func searchPath() []string {
	var out []string
	read := func(root registry.Key, path string) {
		k, err := registry.OpenKey(root, path, registry.QUERY_VALUE)
		if err != nil {
			return
		}
		defer k.Close()
		v, _, err := k.GetStringValue("Path")
		if err != nil {
			return
		}
		for _, d := range strings.Split(v, ";") {
			if d = strings.TrimSpace(d); d != "" {
				if x, err := registry.ExpandString(d); err == nil {
					d = x
				}
				out = append(out, filepath.Clean(d))
			}
		}
	}
	read(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`)
	read(registry.CURRENT_USER, `Environment`)
	return append(out, filepath.SplitList(os.Getenv("PATH"))...)
}
