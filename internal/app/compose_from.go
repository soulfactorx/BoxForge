package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/soulfactorx/boxforge/internal/engine"
	"github.com/soulfactorx/boxforge/internal/engine/nerdctl"
	"gopkg.in/yaml.v3"
)

// What a container's description (docker inspect) says that a Compose
// service can say too.
type fromContainer struct {
	ID     string
	Name   string
	Config struct {
		Image       string
		Cmd         []string
		Entrypoint  []string
		Env         []string
		WorkingDir  string
		User        string
		Hostname    string
		Labels      map[string]string
		Tty         bool
		OpenStdin   bool
		MacAddress  string
		Healthcheck *fromHealth
	}
	HostConfig struct {
		PortBindings map[string][]struct {
			HostIP   string `json:"HostIp"`
			HostPort string
		}
		RestartPolicy struct {
			Name              string
			MaximumRetryCount int
		}
		Memory      int64
		NanoCpus    int64
		ShmSize     int64
		CapAdd      []string
		CapDrop     []string
		ExtraHosts  []string
		DNS         []string `json:"Dns"`
		Privileged  bool
		Init        *bool
		Tmpfs       map[string]string
		NetworkMode string
		AutoRemove  bool
		Devices     []struct {
			PathOnHost        string
			PathInContainer   string
			CgroupPermissions string
		}
	}
	Mounts []struct {
		Type        string
		Name        string
		Source      string
		Destination string
		RW          bool
	}
	NetworkSettings struct {
		MacAddress string
		Networks   map[string]struct {
			Aliases    []string
			IPAMConfig *struct {
				IPv4Address string
				IPv6Address string
			}
		}
	}
}

type fromHealth struct {
	Test        []string
	Interval    int64
	Timeout     int64
	StartPeriod int64
	Retries     int
}

// What the image already says: not written again.
type fromImage struct {
	Config struct {
		Cmd         []string
		Entrypoint  []string
		Env         []string
		WorkingDir  string
		User        string
		Labels      map[string]string
		Healthcheck *fromHealth
	}
}

// ComposeDraft is a compose file made from containers.
type ComposeDraft struct {
	Text string `json:"text"`
	// Notes say what a Compose file can't carry, by container.
	Notes []string `json:"notes"`
}

// ComposeFromContainers writes a compose file with a service for each of
// the containers, as they are now: what differs from their image, their
// volumes (the ones they use, data and all) and their networks.
func (a *App) ComposeFromContainers(ids []string) (ComposeDraft, error) {
	if len(ids) == 0 {
		return ComposeDraft{}, fmt.Errorf("choose the containers first")
	}
	ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
	defer cancel()
	var cs []fromContainer
	var imgs []fromImage
	for _, id := range ids {
		raw, err := a.eng().Containers().Inspect(ctx, id)
		if err != nil {
			return ComposeDraft{}, err
		}
		var c fromContainer
		if err := json.Unmarshal(raw, &c); err != nil {
			return ComposeDraft{}, err
		}
		var im fromImage
		if b, err := a.eng().Images().Inspect(ctx, c.Config.Image); err == nil {
			_ = json.Unmarshal(b, &im)
		}
		cs = append(cs, c)
		imgs = append(imgs, im)
	}
	text, notes, err := composeFrom(cs, imgs, time.Now())
	return ComposeDraft{Text: text, Notes: notes}, err
}

var notServiceChar = regexp.MustCompile(`[^a-z0-9_-]+`)

// serviceKey is a container's name as a Compose service may be named.
func serviceKey(name string, taken map[string]bool) string {
	s := strings.Trim(notServiceChar.ReplaceAllString(strings.ToLower(strings.TrimPrefix(name, "/")), "-"), "-_")
	if s == "" {
		s = "app"
	}
	base := s
	for i := 2; taken[s]; i++ {
		s = fmt.Sprintf("%s-%d", base, i)
	}
	taken[s] = true
	return s
}

// lit escapes what Compose would read as a variable.
func ylit(s string) string { return strings.ReplaceAll(s, "$", "$$") }

func ystr(s string) *yaml.Node { return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: s} }

func yquoted(s string) *yaml.Node {
	return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: s, Style: yaml.DoubleQuotedStyle}
}

func yscalar(tag, s string) *yaml.Node { return &yaml.Node{Kind: yaml.ScalarNode, Tag: tag, Value: s} }

func ymap() *yaml.Node { return &yaml.Node{Kind: yaml.MappingNode} }

func yput(m *yaml.Node, key string, v *yaml.Node) *yaml.Node {
	m.Content = append(m.Content, ystr(key), v)
	return v
}

func ylist(items []string, each func(string) *yaml.Node) *yaml.Node {
	n := &yaml.Node{Kind: yaml.SequenceNode}
	for _, s := range items {
		n.Content = append(n.Content, each(s))
	}
	return n
}

func yplain(s string) *yaml.Node { return ystr(ylit(s)) }

// duration writes nanoseconds as Compose reads them.
func ydur(ns int64) string { return time.Duration(ns).String() }

// size writes bytes as Compose reads them.
func ysize(b int64) string {
	switch {
	case b%(1<<30) == 0:
		return fmt.Sprintf("%dg", b>>30)
	case b%(1<<20) == 0:
		return fmt.Sprintf("%dm", b>>20)
	case b%(1<<10) == 0:
		return fmt.Sprintf("%dk", b>>10)
	}
	return fmt.Sprintf("%db", b)
}

// Labels Compose, BoxForge or the engine put on: not the user's.
func ownLabel(k string) bool {
	for _, p := range []string{"com.docker.compose.", "boxforge.", "io.boxforge.", "nerdctl/", "desktop.docker.io/"} {
		if strings.HasPrefix(k, p) {
			return true
		}
	}
	return false
}

// unnamedVolume reports whether a volume's name is one the engine made up.
var unnamedVolume = regexp.MustCompile(`^[0-9a-f]{64}$`)

func composeFrom(cs []fromContainer, imgs []fromImage, now time.Time) (string, []string, error) {
	var notes []string
	root := ymap()
	services := ymap()
	volumes := ymap()
	networks := ymap()
	taken := map[string]bool{}
	var names []string
	for i, c := range cs {
		im := imgs[i]
		name := strings.TrimPrefix(c.Name, "/")
		names = append(names, name)
		svc := yput(services, serviceKey(name, taken), ymap())
		yput(svc, "image", ystr(c.Config.Image))
		yput(svc, "container_name", ystr(name))
		if len(c.Config.Entrypoint) > 0 && !slices.Equal(c.Config.Entrypoint, im.Config.Entrypoint) {
			yput(svc, "entrypoint", ylist(c.Config.Entrypoint, yplain))
		}
		if len(c.Config.Cmd) > 0 && !slices.Equal(c.Config.Cmd, im.Config.Cmd) {
			yput(svc, "command", ylist(c.Config.Cmd, yplain))
		}
		var env []string
		for _, e := range c.Config.Env {
			if !slices.Contains(im.Config.Env, e) {
				env = append(env, e)
			}
		}
		if len(env) > 0 {
			yput(svc, "environment", ylist(env, yplain))
		}
		if c.Config.WorkingDir != "" && c.Config.WorkingDir != im.Config.WorkingDir {
			yput(svc, "working_dir", yplain(c.Config.WorkingDir))
		}
		if c.Config.User != "" && c.Config.User != im.Config.User {
			yput(svc, "user", yquoted(ylit(c.Config.User)))
		}
		if h := c.Config.Hostname; h != "" && !strings.HasPrefix(c.ID, h) {
			yput(svc, "hostname", yplain(h))
		}
		if c.Config.Tty {
			yput(svc, "tty", yscalar("!!bool", "true"))
		}
		if c.Config.OpenStdin {
			yput(svc, "stdin_open", yscalar("!!bool", "true"))
		}

		// Ports, as -p wrote them; one engine lists a port for IPv4 and IPv6.
		var ports []string
		keys := make([]string, 0, len(c.HostConfig.PortBindings))
		for k := range c.HostConfig.PortBindings {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			a, _ := strconv.Atoi(strings.Split(keys[i], "/")[0])
			b, _ := strconv.Atoi(strings.Split(keys[j], "/")[0])
			return a < b || a == b && keys[i] < keys[j]
		})
		for _, k := range keys {
			port, proto, _ := strings.Cut(k, "/")
			tail := port
			if proto != "" && proto != "tcp" {
				tail += "/" + proto
			}
			for _, b := range c.HostConfig.PortBindings[k] {
				p := tail
				if b.HostPort != "" {
					p = b.HostPort + ":" + tail
				}
				if ip := b.HostIP; ip != "" && ip != "0.0.0.0" && ip != "::" {
					if strings.Contains(ip, ":") {
						ip = "[" + ip + "]"
					}
					p = ip + ":" + p
				}
				if !slices.Contains(ports, p) {
					ports = append(ports, p)
				}
			}
		}
		if len(ports) > 0 {
			yput(svc, "ports", ylist(ports, yquoted))
		}

		// Volumes and folders. A volume the engine named (one the image
		// asked for) is named here, so that its data stays.
		var mounts []*yaml.Node
		for _, m := range c.Mounts {
			if engine.OwnMount(m.Source, m.Destination) {
				continue
			}
			ro := ""
			if !m.RW {
				ro = ":ro"
			}
			switch m.Type {
			case "volume":
				if m.Name == "" {
					continue
				}
				n := yplain(m.Name + ":" + m.Destination + ro)
				if unnamedVolume.MatchString(m.Name) {
					n.LineComment = "이름 없이 만들어진 볼륨: 지금 데이터를 그대로 씁니다"
				}
				mounts = append(mounts, n)
				if !yhas(volumes, m.Name) {
					v := yput(volumes, m.Name, ymap())
					yput(v, "external", yscalar("!!bool", "true"))
				}
			case "bind":
				mounts = append(mounts, yplain(m.Source+":"+m.Destination+ro))
			}
		}
		if len(mounts) > 0 {
			yput(svc, "volumes", &yaml.Node{Kind: yaml.SequenceNode, Content: mounts})
		}
		if len(c.HostConfig.Tmpfs) > 0 {
			var t []string
			for p := range c.HostConfig.Tmpfs {
				t = append(t, p)
			}
			sort.Strings(t)
			yput(svc, "tmpfs", ylist(t, yplain))
		}

		// Networks: the engine's own bridge is left out (Compose gives the
		// project a network of its own); the user's, with each address.
		nm := c.HostConfig.NetworkMode
		switch {
		case nm == "host" || nm == "none":
			yput(svc, "network_mode", ystr(nm))
		case strings.HasPrefix(nm, "container:"):
			notes = append(notes, fmt.Sprintf("%s: shares another container's network (%s); written as network_mode, which names a container that may be gone", name, nm))
			yput(svc, "network_mode", ystr(nm))
		default:
			var nets []string
			for n := range c.NetworkSettings.Networks {
				if n != "bridge" {
					nets = append(nets, n)
				}
			}
			sort.Strings(nets)
			// The MAC address the user gave, on the network it was made on
			// (Kiri's engine says it only at the top).
			mac := c.Config.MacAddress
			if mac == "" && nm != "" && nm != "default" && nm != "bridge" {
				mac = c.NetworkSettings.MacAddress
			}
			if len(nets) > 0 {
				sn := yput(svc, "networks", ymap())
				for _, n := range nets {
					ep := c.NetworkSettings.Networks[n]
					one := ymap()
					var aliases []string
					for _, al := range ep.Aliases {
						if al != name && !strings.HasPrefix(c.ID, al) && !slices.Contains(aliases, al) {
							aliases = append(aliases, al)
						}
					}
					if len(aliases) > 0 {
						yput(one, "aliases", ylist(aliases, yplain))
					}
					if ep.IPAMConfig != nil && ep.IPAMConfig.IPv4Address != "" {
						yput(one, "ipv4_address", ystr(ep.IPAMConfig.IPv4Address))
					}
					if ep.IPAMConfig != nil && ep.IPAMConfig.IPv6Address != "" {
						yput(one, "ipv6_address", ystr(ep.IPAMConfig.IPv6Address))
					}
					if mac != "" && (n == nm || len(nets) == 1) {
						yput(one, "mac_address", ystr(mac))
					}
					if len(one.Content) == 0 {
						one = yscalar("!!null", "")
					}
					yput(sn, n, one)
					if !yhas(networks, n) {
						v := yput(networks, n, ymap())
						yput(v, "external", yscalar("!!bool", "true"))
					}
				}
			}
		}

		if r := c.HostConfig.RestartPolicy; r.Name != "" && r.Name != "no" {
			p := r.Name
			if r.Name == "on-failure" && r.MaximumRetryCount > 0 {
				p += fmt.Sprintf(":%d", r.MaximumRetryCount)
			}
			yput(svc, "restart", ystr(p))
		}
		if c.HostConfig.Memory > 0 {
			yput(svc, "mem_limit", ystr(ysize(c.HostConfig.Memory)))
		}
		if c.HostConfig.NanoCpus > 0 {
			yput(svc, "cpus", yscalar("!!float", strconv.FormatFloat(float64(c.HostConfig.NanoCpus)/1e9, 'f', -1, 64)))
		}
		if s := c.HostConfig.ShmSize; s > 0 && s != 64<<20 {
			yput(svc, "shm_size", ystr(ysize(s)))
		}
		capsOf := func(l []string) []string {
			out := make([]string, len(l))
			for i, s := range l {
				out[i] = strings.TrimPrefix(s, "CAP_")
			}
			return out
		}
		if len(c.HostConfig.CapAdd) > 0 {
			yput(svc, "cap_add", ylist(capsOf(c.HostConfig.CapAdd), ystr))
		}
		if len(c.HostConfig.CapDrop) > 0 {
			yput(svc, "cap_drop", ylist(capsOf(c.HostConfig.CapDrop), ystr))
		}
		if len(c.HostConfig.ExtraHosts) > 0 {
			yput(svc, "extra_hosts", ylist(c.HostConfig.ExtraHosts, yquoted))
		}
		if len(c.HostConfig.DNS) > 0 {
			yput(svc, "dns", ylist(c.HostConfig.DNS, ystr))
		}
		if c.HostConfig.Privileged {
			yput(svc, "privileged", yscalar("!!bool", "true"))
		}
		if c.HostConfig.Init != nil && *c.HostConfig.Init {
			yput(svc, "init", yscalar("!!bool", "true"))
		}
		if len(c.HostConfig.Devices) > 0 {
			var d []string
			for _, dv := range c.HostConfig.Devices {
				s := dv.PathOnHost + ":" + dv.PathInContainer
				if dv.CgroupPermissions != "" && dv.CgroupPermissions != "rwm" {
					s += ":" + dv.CgroupPermissions
				}
				d = append(d, s)
			}
			yput(svc, "devices", ylist(d, ystr))
		}
		if h := c.Config.Healthcheck; h != nil && len(h.Test) > 0 && !sameHealth(h, im.Config.Healthcheck) {
			hc := yput(svc, "healthcheck", ymap())
			if h.Test[0] == "NONE" {
				yput(hc, "disable", yscalar("!!bool", "true"))
			} else {
				yput(hc, "test", ylist(h.Test, yplain))
				if h.Interval > 0 {
					yput(hc, "interval", ystr(ydur(h.Interval)))
				}
				if h.Timeout > 0 {
					yput(hc, "timeout", ystr(ydur(h.Timeout)))
				}
				if h.StartPeriod > 0 {
					yput(hc, "start_period", ystr(ydur(h.StartPeriod)))
				}
				if h.Retries > 0 {
					yput(hc, "retries", yscalar("!!int", strconv.Itoa(h.Retries)))
				}
			}
		}
		var labels []string
		for k, v := range c.Config.Labels {
			if !ownLabel(k) && im.Config.Labels[k] != v {
				labels = append(labels, k+"="+v)
			}
		}
		sort.Strings(labels)
		if len(labels) > 0 {
			yput(svc, "labels", ylist(labels, yplain))
		}
		if c.HostConfig.AutoRemove {
			notes = append(notes, fmt.Sprintf("%s: removes itself when it stops (--rm); Compose has no such setting, so it stays", name))
		}
	}
	yput(root, "services", services)
	if len(volumes.Content) > 0 {
		yput(root, "volumes", volumes)
	}
	if len(networks.Content) > 0 {
		yput(root, "networks", networks)
	}
	root.HeadComment = fmt.Sprintf("컨테이너 %s의 지금 설정으로 BoxForge가 만든 파일 (%s)\n이미 있는 볼륨 · 네트워크는 external로 그대로 씁니다(데이터 유지).", strings.Join(names, ", "), now.Format("2006-01-02 15:04"))
	var b bytes.Buffer
	enc := yaml.NewEncoder(&b)
	enc.SetIndent(2)
	if err := enc.Encode(&yaml.Node{Kind: yaml.DocumentNode, Content: []*yaml.Node{root}}); err != nil {
		return "", nil, err
	}
	_ = enc.Close()
	return b.String(), notes, nil
}

func yhas(m *yaml.Node, k string) bool {
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == k {
			return true
		}
	}
	return false
}

func sameHealth(a, b *fromHealth) bool {
	if b == nil {
		return false
	}
	return slices.Equal(a.Test, b.Test) && a.Interval == b.Interval && a.Timeout == b.Timeout && a.StartPeriod == b.StartPeriod && a.Retries == b.Retries
}

// aside is a container set aside while what replaces it is made: put back
// if that fails.
type aside struct {
	id, name string
	up       bool
}

// setAside stops the containers and renames them out of the way: their
// names and ports are wanted by what comes next.
func (a *App) setAside(ctx context.Context, members []engine.Container, say func(what, name string)) ([]aside, error) {
	cs := a.eng().Containers()
	stamp := time.Now().Format("150405")
	var done []aside
	for _, c := range members {
		up := c.State == "running" || c.State == "paused" || c.State == "restarting"
		if up {
			say("Stopping", c.Name)
			if err := cs.Stop(ctx, c.ID); err != nil {
				a.putBack(done)
				return nil, err
			}
			say("Stopped", c.Name)
		}
		if err := cs.Rename(ctx, c.ID, c.Name+"-old-"+stamp); err != nil {
			if up {
				_ = cs.Start(ctx, c.ID)
			}
			a.putBack(done)
			return nil, err
		}
		done = append(done, aside{c.ID, c.Name, up})
	}
	return done, nil
}

// putBack gives the containers set aside their names again, and starts the
// ones that ran.
func (a *App) putBack(set []aside) {
	ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
	defer cancel()
	cs := a.eng().Containers()
	for _, s := range set {
		_ = cs.Rename(ctx, s.id, s.name)
		if s.up {
			_ = cs.Start(ctx, s.id)
		}
	}
}

// members finds the containers by ID, as the engine lists them now.
func (a *App) members(ctx context.Context, keep func(engine.Container) bool) []engine.Container {
	var out []engine.Container
	for _, c := range a.listNow(ctx) {
		if keep(c) {
			out = append(out, c)
		}
	}
	return out
}

// ComposeMove makes the containers a Compose project: it writes the
// compose file (made by ComposeFromContainers, maybe changed) in dir, sets
// the containers aside and brings the project up in their place. If that
// fails, the project is taken down and the containers put back as they
// were; else they are removed (their volumes stay: the project uses them).
// Its output comes as "compose" events tagged key.
func (a *App) ComposeMove(key string, ids []string, dir, text string) (string, error) {
	if nerdctl.Is(a.eng()) {
		return "", fmt.Errorf("이 엔진에서는 아직 컨테이너를 Compose로 옮길 수 없습니다. 파일만 만들어 쓰세요")
	}
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	members := a.members(ctx, func(c engine.Container) bool { return slices.Contains(ids, c.ID) })
	if len(members) != len(ids) {
		return "", fmt.Errorf("some of the containers are no longer there")
	}
	for _, c := range members {
		if c.Labels[engine.LabelComposeProject] != "" {
			return "", fmt.Errorf("%s is in the Compose project %s already", c.Name, c.Labels[engine.LabelComposeProject])
		}
	}
	file, err := a.ComposeCreate(dir, text)
	if err != nil {
		return "", err
	}
	set, err := a.setAside(ctx, members, func(what, name string) {
		a.emit("compose", ComposeLine{Key: key, Line: " Container " + name + " " + what})
	})
	if err != nil {
		_ = os.Remove(file)
		return "", err
	}
	req := ComposeRequest{Key: key, WorkDir: filepath.Dir(file), Files: []string{file}, Action: "up"}
	if err := a.ComposeAction(req); err != nil {
		req.Action = "down"
		_ = a.ComposeAction(req)
		a.putBack(set)
		_ = os.Remove(file)
		return "", err
	}
	cs := a.eng().Containers()
	for _, s := range set {
		_ = cs.Remove(ctx, s.id, true, false)
	}
	return file, nil
}

// ComposeToPlain makes the containers of a Compose project plain ones:
// each made again from its own description, with the same name, settings,
// volumes and place on its networks, without Compose's labels, and started
// (those that ran) in the order the project started them. Compose no
// longer knows them; the compose file stays where it is. If one can't be
// made, those made are removed and the project's put back. How far it is
// comes as "compose" events tagged key, in Compose's own words with the
// steps done and to do in front: "[3/12] Container shop-db Starting".
func (a *App) ComposeToPlain(key, project string) ([]string, error) {
	if nerdctl.Is(a.eng()) {
		return nil, fmt.Errorf("이 엔진에서는 아직 Compose 프로젝트를 일반 컨테이너로 바꿀 수 없습니다")
	}
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	members := a.members(ctx, func(c engine.Container) bool { return c.Labels[engine.LabelComposeProject] == project })
	if len(members) == 0 {
		return nil, fmt.Errorf("the project %s has no containers", project)
	}
	members = startOrderOf(members)
	cs := a.eng().Containers()
	raws := map[string][]byte{}
	for _, c := range members {
		raw, err := cs.Inspect(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		plainRaw, err := withoutCompose(raw)
		if err != nil {
			return nil, err
		}
		raws[c.ID] = plainRaw
	}
	// Steps: each is made and its old one removed; those that ran are also
	// stopped and started.
	did, steps := 0, 2*len(members)
	for _, c := range members {
		if c.State == "running" || c.State == "paused" || c.State == "restarting" {
			steps += 2
		}
	}
	line := func(s string) {
		a.emit("compose", ComposeLine{Key: key, Line: fmt.Sprintf("[%d/%d] %s", did, steps, s)})
	}
	say := func(what, name string) {
		if strings.HasSuffix(what, "ed") {
			did++
		}
		line("Container " + name + " " + what)
	}
	set, err := a.setAside(ctx, members, say)
	if err != nil {
		return nil, err
	}
	var made []string
	undo := func() {
		ctx, cancel := context.WithTimeout(context.Background(), actionTimeout)
		defer cancel()
		line("만들던 것을 지우고 원래 컨테이너로 되돌리는 중…")
		for _, id := range made {
			_ = cs.Remove(ctx, id, true, false)
		}
		a.putBack(set)
	}
	for _, c := range members {
		say("Creating", c.Name)
		id, _, err := cs.CreateFrom(ctx, raws[c.ID], c.Image)
		if err != nil {
			undo()
			return nil, fmt.Errorf("%s: %w", c.Name, err)
		}
		made = append(made, id)
		say("Created", c.Name)
	}
	for i, s := range set {
		if !s.up {
			continue
		}
		say("Starting", s.name)
		if err := cs.Start(ctx, made[i]); err != nil {
			undo()
			return nil, fmt.Errorf("%s: %w", s.name, err)
		}
		say("Started", s.name)
	}
	for _, s := range set {
		say("Removing", s.name+"-old")
		_ = cs.Remove(ctx, s.id, true, false)
		say("Removed", s.name+"-old")
	}
	return made, nil
}

// withoutCompose is a container's description with Compose's labels taken
// out.
func withoutCompose(raw []byte) ([]byte, error) {
	var in map[string]any
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, err
	}
	if cfg, ok := in["Config"].(map[string]any); ok {
		if labels, ok := cfg["Labels"].(map[string]any); ok {
			for k := range labels {
				if strings.HasPrefix(k, "com.docker.compose.") {
					delete(labels, k)
				}
			}
		}
	}
	return json.Marshal(in)
}

// startOrderOf puts a project's containers in the order Compose starts
// them: each after the services its depends_on label names.
func startOrderOf(members []engine.Container) []engine.Container {
	bySvc := map[string][]engine.Container{}
	for _, c := range members {
		s := c.Labels[engine.LabelComposeService]
		bySvc[s] = append(bySvc[s], c)
	}
	var out []engine.Container
	placed := map[string]bool{}
	visiting := map[string]bool{}
	var place func(s string)
	place = func(s string) {
		if placed[s] || visiting[s] {
			return
		}
		visiting[s] = true
		for _, c := range bySvc[s] {
			for _, d := range strings.Split(c.Labels["com.docker.compose.depends_on"], ",") {
				if dep, _, _ := strings.Cut(d, ":"); dep != "" {
					place(dep)
				}
			}
		}
		placed[s] = true
		out = append(out, bySvc[s]...)
	}
	svcs := make([]string, 0, len(bySvc))
	for s := range bySvc {
		svcs = append(svcs, s)
	}
	sort.Strings(svcs)
	for _, s := range svcs {
		place(s)
	}
	return out
}
