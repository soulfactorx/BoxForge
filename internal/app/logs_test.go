package app

import (
	"sync"
	"testing"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine/fake"
)

// The page stops a stream and starts the next; the stop may arrive last.
func TestLogsStopArrivingLate(t *testing.T) {
	var mu sync.Mutex
	got := 0
	a := &App{rt: fake.New(), logs: map[string]logStream{}, logsStopped: map[string]bool{}}
	a.emit = func(name string, data any) {
		if c, ok := data.(LogChunk); ok && name == "logs" && c.Text != "" {
			mu.Lock()
			got++
			mu.Unlock()
		}
	}
	a.StartLogs("c1", "first")
	a.StartLogs("c1", "second")
	a.StopLogs("c1", "first") // late: must not end "second"
	a.mu.Lock()
	open := a.logs["c1"].ticket
	a.mu.Unlock()
	if open != "second" {
		t.Fatalf("open stream %q, want second", open)
	}
	// and a start arriving after its own stop does not open a stream
	a.StopLogs("c2", "third")
	a.StartLogs("c2", "third")
	a.mu.Lock()
	_, leaked := a.logs["c2"]
	a.mu.Unlock()
	if leaked {
		t.Fatal("a stream was opened after it was stopped")
	}
	time.Sleep(300 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if got == 0 {
		t.Fatal("no log was sent")
	}
	a.StopLogs("c1", "second")
}
