package update

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// Updated twice without a restart (Windows): the program runs from ….old,
// which can't be removed; the second update moves the new one aside to
// ….old1 instead of failing with "Access is denied".
func TestMoveAsideTwice(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "BoxForge.exe")
	write := func(p, s string) {
		if err := os.WriteFile(p, []byte(s), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write(exe, "v2")
	write(exe+".old", "v1, running")
	removeAll = func(p string) error {
		if p == exe+".old" {
			return &os.PathError{Op: "remove", Path: p, Err: os.ErrPermission}
		}
		return os.RemoveAll(p)
	}
	defer func() { removeAll = os.RemoveAll }()

	old, err := moveAside(exe)
	if err != nil {
		t.Fatal(err)
	}
	if old != exe+".old1" {
		t.Fatal(old)
	}
	if b, _ := os.ReadFile(exe + ".old"); string(b) != "v1, running" {
		t.Fatal("the running one was touched")
	}
	if b, _ := os.ReadFile(old); string(b) != "v2" {
		t.Fatal(string(b))
	}
	if _, err := os.Stat(exe); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("still in place")
	}
}

func TestMoveAsideFirst(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "BoxForge.exe")
	if err := os.WriteFile(exe, []byte("v1"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe+".old", []byte("v0, ended"), 0o755); err != nil {
		t.Fatal(err)
	}
	old, err := moveAside(exe)
	if err != nil || old != exe+".old" {
		t.Fatal(old, err)
	}
	if b, _ := os.ReadFile(old); string(b) != "v1" {
		t.Fatal(string(b))
	}
}
