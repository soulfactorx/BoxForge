package app

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine"
)

// Whose a volume is, and giving it to another. The owner is kept in the
// volume, as numbers: it is the same in every container that mounts it.

// OwnerInfo is a volume's owner and who its containers run as, to choose from.
type OwnerInfo struct {
	engine.VolumeOwner
	Runs []RunsAs `json:"runs"`
}

// RunsAs is the user the main program of a running container runs as.
type RunsAs struct {
	Name string `json:"name"`
	UID  int    `json:"uid"`
	GID  int    `json:"gid"`
}

// VolumeOwner tells whose the volume is, and as whom the running containers
// that mount it run.
func (a *App) VolumeOwner(name string) (OwnerInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), sizeTimeout)
	defer cancel()
	out := OwnerInfo{Runs: []RunsAs{}}
	if err := a.volumeThere(ctx, name); err != nil {
		return out, err
	}
	var err error
	if out.VolumeOwner, err = a.eng().Volumes().Owner(ctx, name); err != nil {
		return out, err
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, c := range a.listNow(ctx) {
		if c.State != "running" || !slices.Contains(c.Volumes, name) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			// Its first program as it runs now: a database starts as root and
			// goes on as its own user. An image without cat doesn't tell.
			text, _, code, err := a.eng().Containers().Output(ctx, c.ID, []string{"cat", "/proc/1/status"}, nil)
			if uid, gid, ok := statusUser(text); err == nil && code == 0 && ok {
				mu.Lock()
				out.Runs = append(out.Runs, RunsAs{Name: c.Name, UID: uid, GID: gid})
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	slices.SortFunc(out.Runs, func(x, y RunsAs) int { return strings.Compare(x.Name, y.Name) })
	return out, nil
}

// statusUser reads the effective user and group of a /proc/<pid>/status.
func statusUser(text string) (uid, gid int, ok bool) {
	uid, gid = -1, -1
	for _, line := range strings.Split(text, "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		n, err := strconv.Atoi(f[2])
		switch {
		case err != nil:
		case f[0] == "Uid:":
			uid = n
		case f[0] == "Gid:":
			gid = n
		}
	}
	return uid, gid, uid >= 0 && gid >= 0
}

// VolumeSetOwner gives the volume to a user and group, by number; with all,
// everything in it too.
func (a *App) VolumeSetOwner(name string, uid, gid int64, all bool) error {
	// The last number of 32 bits means "leave as it is" to chown.
	const most = 1<<32 - 2
	if uid < 0 || gid < 0 || uid > most || gid > most {
		return fmt.Errorf("사용자 · 그룹 번호는 0부터 %d까지의 숫자입니다", int64(most))
	}
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	if err := a.volumeThere(ctx, name); err != nil {
		return err
	}
	return a.eng().Volumes().SetOwner(ctx, name, int(uid), int(gid), all)
}

// volumeThere is an error when there is no such volume: mounting it would
// make one.
func (a *App) volumeThere(ctx context.Context, name string) error {
	have, err := a.eng().Volumes().List(ctx)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(have, func(v engine.Volume) bool { return v.Name == name }) {
		return fmt.Errorf("%s라는 볼륨이 없습니다", name)
	}
	return nil
}
