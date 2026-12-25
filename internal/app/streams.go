package app

import (
	"context"
	"sync"
)

// streams are what the pages have open from the engine (logs, figures),
// each by the ticket the page made for it. Calls are handled at once, not
// in turn: a stop may arrive before the start it is for, so the tickets
// stopped that way are remembered, and their start opens nothing. The zero
// value is ready for use.
type streams struct {
	mu      sync.Mutex
	open    map[string]context.CancelFunc
	stopped map[string]bool
}

// start opens the ticket's stream: it goes on until the context ends. Not
// ok when the ticket was stopped already.
func (s *streams) start(ticket string) (context.Context, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped[ticket] {
		delete(s.stopped, ticket)
		return nil, false
	}
	if s.open == nil {
		s.open = map[string]context.CancelFunc{}
	}
	if old := s.open[ticket]; old != nil {
		old()
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.open[ticket] = cancel
	return ctx, true
}

func (s *streams) stop(ticket string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cancel := s.open[ticket]; cancel != nil {
		cancel()
		delete(s.open, ticket)
		return
	}
	if ticket == "" {
		return
	}
	if s.stopped == nil || len(s.stopped) > 1000 {
		s.stopped = map[string]bool{}
	}
	s.stopped[ticket] = true
}

func (s *streams) stopAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, cancel := range s.open {
		cancel()
	}
	clear(s.open)
}
