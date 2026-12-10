// Package hub keeps a live copy of the engine's state and pushes it to the
// UI whenever the engine reports a change, so the UI never polls. Changes
// made outside the app (a `docker` command in a terminal) arrive the same way.
package hub

import (
	"context"
	"sync"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine"
)

// Event names sent to the UI.
const (
	EventEngine     = "engine"     // payload: Status
	EventContainers = "containers" // payload: []engine.Container
	// EventEnded: a container's program ended, as the engine reports it
	// (also one run with --rm, gone before a list would show it ended).
	EventEnded    = "ended"    // payload: Ended
	EventImages   = "images"   // payload: []engine.Image
	EventVolumes  = "volumes"  // payload: []engine.Volume
	EventNetworks = "networks" // payload: []engine.Network
)

// Status is whether the engine is reachable, and what it is.
type Status struct {
	Connected bool         `json:"connected"`
	Error     string       `json:"error"`
	Info      *engine.Info `json:"info"`
}

// Emit delivers one event to the UI.
type Emit func(event string, data any)

// Hub mirrors one engine.
type Hub struct {
	rt   engine.Runtime
	emit Emit

	// How long to collect a burst of engine events before reloading, and
	// the first and longest waits between connection attempts.
	Debounce           time.Duration
	RetryMin, RetryMax time.Duration
	// Resync reloads everything this often even with no event: some
	// engines (Kiri's) don't report every change, and a list that missed
	// one would keep showing a container already gone.
	Resync time.Duration

	mu         sync.Mutex
	status     Status
	containers []engine.Container
	images     []engine.Image
	volumes    []engine.Volume
	networks   []engine.Network
	// stopped holds the containers someone asked to stop (a kill or stop
	// event, or a stop from the app) since they last started. A program
	// that handles the stop signal can end with any code it likes (exit 1
	// or 3 is common); that is not a failure.
	stopped map[string]bool
}

func New(rt engine.Runtime, emit Emit) *Hub {
	return &Hub{
		rt: rt, emit: emit, containers: []engine.Container{}, images: []engine.Image{},
		volumes: []engine.Volume{}, networks: []engine.Network{}, stopped: map[string]bool{},
		Debounce: 150 * time.Millisecond, RetryMin: time.Second, RetryMax: 10 * time.Second, Resync: 20 * time.Second,
	}
}

// Status returns the last known engine status.
func (h *Hub) Status() Status {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.status
}

// Containers returns the last known container list.
func (h *Hub) Containers() []engine.Container {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.containers
}

// Images returns the last known image list.
func (h *Hub) Images() []engine.Image {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.images
}

// Volumes returns the last known volume list.
func (h *Hub) Volumes() []engine.Volume {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.volumes
}

// Networks returns the last known network list.
func (h *Hub) Networks() []engine.Network {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.networks
}

// mirrored are the kinds of engine event that mean a list changed.
var mirrored = map[string]bool{"container": true, "image": true, "volume": true, "network": true}

// Run connects, mirrors, and reconnects after a lost connection, until ctx ends.
func (h *Hub) Run(ctx context.Context) {
	wait := h.RetryMin
	for ctx.Err() == nil {
		started := time.Now()
		err := h.session(ctx)
		if ctx.Err() != nil {
			return
		}
		msg := "engine connection closed"
		if err != nil {
			msg = err.Error()
		}
		h.setStatus(Status{Error: msg})
		// A session that lasted starts the backoff over.
		if time.Since(started) > h.RetryMax {
			wait = h.RetryMin
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		if wait *= 2; wait > h.RetryMax {
			wait = h.RetryMax
		}
	}
}

// session is one connection's life: load everything, then follow events.
func (h *Hub) session(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// Subscribe before the first load, so a change between the two is not lost.
	events, errs := h.rt.Events(ctx)
	if err := h.reload(ctx); err != nil {
		return err
	}
	var timer *time.Timer
	var due <-chan time.Time
	every := h.Resync
	if every <= 0 {
		every = 20 * time.Second
	}
	resync := time.NewTicker(every)
	defer resync.Stop()
	for {
		select {
		case <-resync.C:
			if err := h.reload(ctx); err != nil {
				return err
			}
		case ev, ok := <-events:
			if !ok {
				return <-errs
			}
			if ev.Type == "container" {
				h.note(ev)
			}
			if !mirrored[ev.Type] || due != nil {
				continue
			}
			timer = time.NewTimer(h.Debounce)
			due = timer.C
		case <-due:
			due = nil
			if err := h.reload(ctx); err != nil {
				return err
			}
		case err := <-errs:
			if timer != nil {
				timer.Stop()
			}
			return err
		}
	}
}

func (h *Hub) reload(ctx context.Context) error {
	info, err := h.rt.Info(ctx)
	if err != nil {
		return err
	}
	list, err := h.rt.Containers().List(ctx)
	if err != nil {
		return err
	}
	if list == nil {
		list = []engine.Container{}
	}
	// The containers go out first: listing images, volumes and networks can
	// take seconds (many volumes), and a container just started would show
	// as "created" all that while; an action on it then left it out.
	h.mu.Lock()
	for i := range list {
		if (list[i].State == "exited" || list[i].State == "dead") && h.stopped[list[i].ID] {
			list[i].Failed = false
			list[i].Asked = true
		}
	}
	h.containers = list
	h.mu.Unlock()
	h.emit(EventContainers, list)
	images, err := h.rt.Images().List(ctx)
	if err != nil {
		return err
	}
	if images == nil {
		images = []engine.Image{}
	}
	uses := map[string]int{}
	for _, c := range list {
		uses[c.ImageID]++
	}
	for i := range images {
		images[i].InUse = uses[images[i].ID]
	}
	// Volumes and networks are extras: an engine that can't list them still
	// gets its containers and images shown.
	volumes, err := h.rt.Volumes().List(ctx)
	if err != nil || volumes == nil {
		volumes = []engine.Volume{}
	}
	networks, err := h.rt.Networks().List(ctx)
	if err != nil || networks == nil {
		networks = []engine.Network{}
	}
	h.mu.Lock()
	h.images = images
	h.volumes = volumes
	h.networks = networks
	h.mu.Unlock()
	h.setStatus(Status{Connected: true, Info: &info})
	h.emit(EventImages, images)
	h.emit(EventVolumes, volumes)
	h.emit(EventNetworks, networks)
	return nil
}

// Ended is how a container's program ended.
type Ended struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Code   int    `json:"code"`
	Failed bool   `json:"failed"`
	// Asked: it was asked to stop (the app, `docker stop` or kill).
	Asked bool `json:"asked"`
}

// note remembers which containers were asked to stop, from engine events,
// and tells how each one's program ended.
func (h *Hub) note(ev engine.Event) {
	switch ev.Action {
	case "kill", "stop":
		h.Stopping(ev.ID)
	case "start", "destroy":
		h.Started(ev.ID)
	case "die":
		if ev.ExitCode == nil || engine.SystemName(ev.Name) {
			return
		}
		h.mu.Lock()
		asked := h.stopped[ev.ID]
		h.mu.Unlock()
		h.emit(EventEnded, Ended{ID: ev.ID, Name: ev.Name, Code: *ev.ExitCode, Failed: !asked && engine.FailedCode(*ev.ExitCode), Asked: asked})
	}
}

// Started forgets a stop request: the container runs again, and a later
// end that no one asked for is the program's own.
func (h *Hub) Started(id string) {
	h.mu.Lock()
	delete(h.stopped, id)
	h.mu.Unlock()
}

// Stopping records that the app asked a container to stop, for engines
// that don't report the stop as an event of its own.
func (h *Hub) Stopping(id string) {
	if id == "" {
		return
	}
	h.mu.Lock()
	h.stopped[id] = true
	h.mu.Unlock()
}

// Refresh reloads everything now and pushes it to the UI, for an engine
// whose events missed a change (and for the UI's refresh button).
func (h *Hub) Refresh(ctx context.Context) error {
	if !h.Status().Connected {
		return nil // the connection loop is already trying
	}
	return h.reload(ctx)
}

func (h *Hub) setStatus(s Status) {
	h.mu.Lock()
	h.status = s
	h.mu.Unlock()
	h.emit(EventEngine, s)
}
