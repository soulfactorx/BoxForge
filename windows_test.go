package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestPlaceKeepsWindowsApartAndOnTheScreen(t *testing.T) {
	screen := application.Rect{X: -1920, Y: 0, Width: 1920, Height: 1040}
	seen := map[[2]int]bool{}
	for n := 1; n <= 20; n++ {
		x, y := place(-1800, 40, n, screen)
		if x < screen.X || y < screen.Y || x+detailWidth > screen.X+screen.Width || y+detailHeight > screen.Y+screen.Height {
			t.Errorf("window %d at %d,%d is off the screen", n, x, y)
		}
		if n <= 8 && seen[[2]int{x, y}] {
			t.Errorf("window %d lies exactly on another", n)
		}
		seen[[2]int{x, y}] = true
	}
	if x, y := place(5000, 5000, 1, application.Rect{Width: 800, Height: 600}); x != 0 || y != 0 {
		t.Errorf("on a small screen: %d,%d, want its corner", x, y)
	}
}
