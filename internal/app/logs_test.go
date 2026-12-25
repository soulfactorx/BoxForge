package app

import (
	"sync"
	"testing"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine/fake"
)

// The same container's logs and figures in two windows: each gets its own,
// and one that closes leaves the other's going.
func TestSameContainerInTwoWindows(t *testing.T) {
	var mu sync.Mutex
	logs, stats := map[string]int{}, map[string]int{}
	a := &App{rt: fake.New()}
	a.emit = func(_ string, data any) {
		mu.Lock()
		defer mu.Unlock()
		switch d := data.(type) {
		case LogChunk:
			if d.Text != "" {
				logs[d.Ticket]++
			}
		case StatsSample:
			stats[d.Ticket]++
		}
	}
	for _, w := range []string{"one", "two"} {
		if got := a.StartLogs("c1", w); got != w {
			t.Fatalf("StartLogs returned %q, want its ticket", got)
		}
		a.StartStats("c1", w)
	}
	a.StopLogs("one")
	a.StopStats("one")
	time.Sleep(1500 * time.Millisecond)
	mu.Lock()
	if logs["two"] == 0 || stats["two"] == 0 {
		t.Errorf("the second window got %d logs, %d figures", logs["two"], stats["two"])
	}
	mu.Unlock()
	a.hangUp()
	if len(a.logs.open)+len(a.stats.open) != 0 {
		t.Error("streams left open")
	}
}

// Calls are not handled in turn: a stop may come before its start.
func TestStreamStoppedBeforeItsStart(t *testing.T) {
	var s streams
	s.stop("late")
	if _, ok := s.start("late"); ok {
		t.Fatal("a stream was opened after it was stopped")
	}
	ctx, ok := s.start("other")
	if !ok || ctx.Err() != nil {
		t.Fatal("another ticket's stream did not open")
	}
	s.stop("other")
	if ctx.Err() == nil {
		t.Fatal("stopped, and still going")
	}
}
