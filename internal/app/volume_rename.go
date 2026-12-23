package app

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine"
	"github.com/soulfactorx/boxforge/internal/engine/nerdctl"
)

// Renaming a volume. Docker can't rename one: a volume of the new name is
// made, the data copied into it, the containers that used the old one made
// again on the new one (same names, same settings), and the old one removed.
// If any step fails, all is put back as it was.

// volumeName is what Docker takes as a volume's name.
var volumeName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)

// VolumeUser is a container that mounts a volume.
type VolumeUser struct {
	Name    string `json:"name"`
	Project string `json:"project"` // its Compose project, "" for none
	Up      bool   `json:"up"`
}

// VolumeUsers lists the containers that mount the volume, running or not.
func (a *App) VolumeUsers(name string) []VolumeUser {
	ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
	defer cancel()
	out := []VolumeUser{}
	for _, c := range a.listNow(ctx) {
		if slices.Contains(c.Volumes, name) {
			out = append(out, VolumeUser{Name: c.Name, Project: c.Labels[engine.LabelComposeProject], Up: c.State == "running" || c.State == "paused" || c.State == "restarting"})
		}
	}
	return out
}

// RenameState is how far a rename has got, sent as "volume-rename" events:
// the step under way and, while the data moves, the bytes moved of about
// Total (0 when the size is not known).
type RenameState struct {
	Volume string `json:"volume"`
	Step   string `json:"step"`
	Done   int64  `json:"done"`
	Total  int64  `json:"total"`
}

// VolumeRename gives the volume another name, as said above.
func (a *App) VolumeRename(old, name string) error {
	name = strings.TrimSpace(name)
	switch {
	case name == old:
		return fmt.Errorf("새 이름이 지금 이름과 같습니다")
	case !volumeName.MatchString(name):
		return fmt.Errorf("볼륨 이름은 영문자 · 숫자로 시작하고 영문자 · 숫자 · _ · . · -만 쓸 수 있습니다")
	}
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	vs := a.eng().Volumes()
	have, err := vs.List(ctx)
	if err != nil {
		return err
	}
	if slices.ContainsFunc(have, func(v engine.Volume) bool { return v.Name == name }) {
		return fmt.Errorf("%s라는 볼륨이 이미 있습니다. 다른 이름을 쓰세요", name)
	}
	users := a.members(ctx, func(c engine.Container) bool { return slices.Contains(c.Volumes, old) })
	for _, c := range users {
		if p := c.Labels[engine.LabelComposeProject]; p != "" {
			return fmt.Errorf("Compose 프로젝트 %s의 컨테이너(%s)가 쓰는 볼륨은 여기서 이름을 바꿀 수 없습니다. compose 파일에 적힌 볼륨 이름을 바꿔 주세요", p, c.Name)
		}
	}
	if len(users) > 0 && nerdctl.Is(a.eng()) {
		return fmt.Errorf("이 엔진에서는 컨테이너가 쓰는 볼륨의 이름을 아직 바꿀 수 없습니다. 그 컨테이너를 지운 뒤 바꾸세요")
	}
	cs := a.eng().Containers()
	raws := map[string][]byte{}
	for _, c := range users {
		raw, err := cs.Inspect(ctx, c.ID)
		if err != nil {
			return err
		}
		if raws[c.ID], err = onVolume(raw, old, name); err != nil {
			return err
		}
	}
	var total int64
	say := func(step string, done int64) {
		a.emit("volume-rename", RenameState{Volume: old, Step: step, Done: done, Total: total})
	}
	say("데이터 크기를 재는 중", 0)
	// Only to show how far the copy has got: without it the bar just moves.
	sctx, scancel := context.WithTimeout(ctx, 30*time.Second)
	if sizes, err := vs.Sizes(sctx); err == nil {
		total = sizes[old]
	}
	scancel()
	if len(users) > 0 {
		say("이 볼륨을 쓰는 컨테이너를 멈추는 중", 0)
	}
	// Stopped first, so that nothing writes while the data is copied.
	set, err := a.setAside(ctx, users, func(string, string) {})
	if err != nil {
		return err
	}
	var made []string
	copied := false
	undo := func() {
		ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
		defer cancel()
		for _, id := range made {
			_ = cs.Remove(ctx, id, true, false)
		}
		if copied {
			_ = vs.Remove(ctx, name)
		}
		a.putBack(set)
	}
	say("데이터를 새 볼륨으로 옮기는 중", 0)
	data, err := vs.Archive(ctx, old, "/")
	if err != nil {
		undo()
		return err
	}
	copied = true
	err = vs.Restore(ctx, name, &counting{r: data, tell: func(n int64) { say("데이터를 새 볼륨으로 옮기는 중", n) }})
	data.Close()
	if err != nil {
		undo()
		return fmt.Errorf("데이터를 새 볼륨으로 옮기지 못했습니다: %w", err)
	}
	if len(users) > 0 {
		say("컨테이너를 새 볼륨으로 다시 만드는 중", 0)
	}
	for _, c := range users {
		id, _, err := cs.CreateFrom(ctx, raws[c.ID], c.Image)
		if err != nil {
			undo()
			return fmt.Errorf("%s: %w", c.Name, err)
		}
		made = append(made, id)
	}
	for i, s := range set {
		if s.up {
			if err := cs.Start(ctx, made[i]); err != nil {
				undo()
				return fmt.Errorf("%s: %w", s.name, err)
			}
		}
	}
	for _, s := range set {
		_ = cs.Remove(ctx, s.id, true, false)
	}
	say("지금 볼륨을 지우는 중", 0)
	return vs.Remove(ctx, old)
}

// onVolume is a container's description with the volume old named name
// wherever it is mounted.
func onVolume(raw []byte, old, name string) ([]byte, error) {
	var in map[string]any
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, err
	}
	if hc, ok := in["HostConfig"].(map[string]any); ok {
		if binds, ok := hc["Binds"].([]any); ok {
			for i, b := range binds {
				if s, ok := b.(string); ok && strings.HasPrefix(s, old+":") {
					binds[i] = name + strings.TrimPrefix(s, old)
				}
			}
		}
		if ms, ok := hc["Mounts"].([]any); ok {
			for _, m := range ms {
				if m, ok := m.(map[string]any); ok && m["Type"] == "volume" && m["Source"] == old {
					m["Source"] = name
				}
			}
		}
	}
	if ms, ok := in["Mounts"].([]any); ok {
		for _, m := range ms {
			if m, ok := m.(map[string]any); ok && m["Type"] == "volume" && m["Name"] == old {
				m["Name"] = name
				delete(m, "Source") // the old one's folder on the engine
			}
		}
	}
	return json.Marshal(in)
}
