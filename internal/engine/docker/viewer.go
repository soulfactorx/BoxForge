package docker

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/image"

	"github.com/soulfactorx/boxforge/internal/engine"
)

// viewerLabel marks the copies of stopped containers made to list their
// files (and their images): BoxForge's own, not shown.
const viewerLabel = "boxforge.viewer"

// viewerIdle is how long a copy is kept after it was last asked.
const viewerIdle = 2 * time.Minute

type viewer struct {
	id, image, finished string
	timer               *time.Timer
}

var viewers = struct {
	sync.Mutex
	m map[string]*viewer
}{m: map[string]*viewer{}}

// viewer is a running copy of the stopped container id, with its files
// and its volumes and folders, doing nothing (sleep): a shell to list its
// folders in. It is made once (its changes committed to an image, about a
// second) and removed after it has not been asked for viewerIdle, or when
// the container has run and stopped again since.
func (c containers) viewer(ctx context.Context, id string) (string, error) {
	in, err := c.cli.ContainerInspect(ctx, id)
	if err != nil || in.State == nil || in.State.Running || in.Config == nil {
		return "", fmt.Errorf("not a stopped container")
	}
	viewers.Lock()
	defer viewers.Unlock()
	if v := viewers.m[in.ID]; v != nil {
		if v.finished == in.State.FinishedAt {
			v.timer.Reset(viewerIdle)
			return v.id, nil
		}
		v.timer.Stop()
		c.dropViewer(in.ID, v)
	}
	c.sweepViewers(ctx)
	labels := map[string]string{viewerLabel: in.ID}
	made, err := c.cli.ContainerCommit(ctx, in.ID, container.CommitOptions{Config: &container.Config{Labels: labels}})
	if err != nil {
		return "", err
	}
	name := engine.HelperPrefix + "view-" + in.ID[:12]
	_ = c.cli.ContainerRemove(ctx, name, container.RemoveOptions{Force: true})
	cfg := &container.Config{Image: made.ID, Entrypoint: []string{"sleep"}, Cmd: []string{"infinity"}, Labels: labels, User: "0"}
	host := &container.HostConfig{VolumesFrom: []string{in.ID}, NetworkMode: "none", AutoRemove: false}
	created, err := c.cli.ContainerCreate(ctx, cfg, host, nil, nil, name)
	if err == nil {
		err = c.cli.ContainerStart(ctx, created.ID, container.StartOptions{})
	}
	if err != nil {
		v := &viewer{id: created.ID, image: made.ID}
		if created.ID == "" {
			v.id = name
		}
		c.dropViewer(in.ID, v)
		return "", err
	}
	v := &viewer{id: created.ID, image: made.ID, finished: in.State.FinishedAt}
	key := in.ID
	v.timer = time.AfterFunc(viewerIdle, func() {
		viewers.Lock()
		defer viewers.Unlock()
		if viewers.m[key] == v {
			c.dropViewer(key, v)
		}
	})
	viewers.m[key] = v
	return v.id, nil
}

// dropViewer removes a copy and its image (viewers is held).
func (c containers) dropViewer(key string, v *viewer) {
	delete(viewers.m, key)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_ = c.cli.ContainerRemove(ctx, v.id, container.RemoveOptions{Force: true})
	if v.image != "" {
		_, _ = c.cli.ImageRemove(ctx, v.image, image.RemoveOptions{Force: true, PruneChildren: true})
	}
}

// sweepViewers removes copies an earlier run of BoxForge left (it ended
// before their time was up). viewers is held.
func (c containers) sweepViewers(ctx context.Context) {
	known := map[string]bool{}
	for _, v := range viewers.m {
		known[v.id] = true
	}
	list, err := c.cli.ContainerList(ctx, container.ListOptions{All: true, Filters: filters.NewArgs(filters.Arg("label", viewerLabel))})
	if err != nil {
		return
	}
	for _, s := range list {
		if !known[s.ID] {
			_ = c.cli.ContainerRemove(ctx, s.ID, container.RemoveOptions{Force: true})
			_, _ = c.cli.ImageRemove(ctx, s.ImageID, image.RemoveOptions{Force: true, PruneChildren: true})
		}
	}
}

// dropViewersOf removes the copies of the container id (by any name).
func (c containers) dropViewersOf(ctx context.Context, id string) {
	in, err := c.cli.ContainerInspect(ctx, id)
	if err != nil || in.ContainerJSONBase == nil {
		return
	}
	viewers.Lock()
	defer viewers.Unlock()
	if v := viewers.m[in.ID]; v != nil {
		v.timer.Stop()
		c.dropViewer(in.ID, v)
	}
	list, err := c.cli.ContainerList(ctx, container.ListOptions{All: true, Filters: filters.NewArgs(filters.Arg("label", viewerLabel+"="+in.ID))})
	if err != nil {
		return
	}
	for _, s := range list {
		c.dropViewer("", &viewer{id: s.ID, image: s.ImageID})
	}
}
