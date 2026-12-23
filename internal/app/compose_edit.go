package app

import (
	"bytes"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

// Editing a compose file from the picture of its services.
//
// The file stays the truth: an edit made in a form is written into the
// file's text, keeping everything else in it (comments, order, the parts
// the form knows nothing of), and the result goes to the same review the
// hand-edited file gets before anything is applied.

// ServiceEdit is a service as the form shows it, and a change to make.
// The lists are in compose's short forms: "8080:80", "KEY=value",
// "data:/var/lib/data".
type ServiceEdit struct {
	Op          string   `json:"op"` // set, add, remove
	Name        string   `json:"name"`
	Image       string   `json:"image"`
	Ports       []string `json:"ports"`
	Environment []string `json:"environment"`
	Volumes     []string `json:"volumes"`
	Restart     string   `json:"restart"`
	DependsOn   []string `json:"dependsOn"`
	// Locked names the fields written in a way the form can't show (the
	// long forms): they are left as they are.
	Locked []string `json:"locked"`
	// Build says the service is built from source rather than an image.
	Build bool `json:"build"`

	// The fields below are left as they are when they are not sent (nil),
	// so an edit that knows nothing of them keeps them.

	// BuildContext is the folder built from ("build: ./web" or its
	// "context").
	BuildContext *string `json:"buildContext,omitempty"`
	// Command replaces the image's start command, in shell words.
	Command *string `json:"command,omitempty"`
	// ContainerName fixes the container's name.
	ContainerName *string `json:"containerName,omitempty"`
	// Networks the service joins, by name.
	Networks []string `json:"networks,omitempty"`
	// Manual says the service is left out when the project is brought up:
	// it has the profile "manual", and is started by hand.
	Manual *bool `json:"manual,omitempty"`
	// Extra names the service's other settings, which only the text shows.
	Extra []string `json:"extra,omitempty"`
}

// ComposeOutline is a compose file as the cards show it.
type ComposeOutline struct {
	Services []ServiceEdit `json:"services"`
	Volumes  []string      `json:"volumes"`  // named volumes declared at the top
	Networks []string      `json:"networks"` // networks declared at the top
}

// The service settings the cards show; others are named in Extra.
var shownKeys = map[string]bool{"image": true, "build": true, "command": true, "container_name": true, "ports": true, "environment": true, "volumes": true, "networks": true, "restart": true, "depends_on": true, "profiles": true}

// ComposeOutlineOf reads a compose file's text for the cards: its services
// in the file's order, and the volumes and networks it declares.
func (a *App) ComposeOutlineOf(text string) (ComposeOutline, error) {
	out := ComposeOutline{Services: []ServiceEdit{}, Volumes: []string{}, Networks: []string{}}
	if strings.TrimSpace(text) == "" {
		return out, nil
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		return out, fmt.Errorf("the compose file can't be read: %w", err)
	}
	if len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		return out, fmt.Errorf("the compose file is not a mapping at its top")
	}
	root := doc.Content[0]
	for _, key := range []string{"volumes", "networks"} {
		if m := get(root, key); m != nil && m.Kind == yaml.MappingNode {
			for i := 0; i+1 < len(m.Content); i += 2 {
				if key == "volumes" {
					out.Volumes = append(out.Volumes, m.Content[i].Value)
				} else {
					out.Networks = append(out.Networks, m.Content[i].Value)
				}
			}
		}
	}
	all := get(root, "services")
	if all == nil {
		return out, nil
	}
	if all.Kind != yaml.MappingNode {
		return out, fmt.Errorf("\"services\" in the compose file is not a mapping")
	}
	for i := 0; i+1 < len(all.Content); i += 2 {
		e, err := a.ComposeService(text, all.Content[i].Value)
		if err != nil {
			continue
		}
		out.Services = append(out.Services, e)
	}
	return out, nil
}

// splitWords splits a command the way a shell would: quotes keep spaces.
func splitWords(s string) []string {
	out := []string{}
	var cur strings.Builder
	has, quote := false, rune(0)
	rs := []rune(s)
	for i := 0; i < len(rs); i++ {
		c := rs[i]
		switch {
		case quote != 0:
			if c == quote {
				quote = 0
			} else if c == '\\' && quote == '"' && i+1 < len(rs) {
				i++
				cur.WriteRune(rs[i])
			} else {
				cur.WriteRune(c)
			}
		case c == '"' || c == '\'':
			quote, has = c, true
		case c == '\\' && i+1 < len(rs):
			i++
			cur.WriteRune(rs[i])
			has = true
		case c == ' ' || c == '\t' || c == '\n':
			if has {
				out = append(out, cur.String())
			}
			cur.Reset()
			has = false
		default:
			cur.WriteRune(c)
			has = true
		}
	}
	if has {
		out = append(out, cur.String())
	}
	return out
}

// joinWords writes words back as one line, quoting those that need it.
func joinWords(words []string) string {
	parts := make([]string, len(words))
	for i, w := range words {
		if w == "" || strings.ContainsAny(w, " \t\n\"'\\$") {
			w = `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(w) + `"`
		}
		parts[i] = w
	}
	return strings.Join(parts, " ")
}

// namedVolume is the volume a "name:/path" entry uses, "" for a folder.
func namedVolume(entry string) string {
	src, _, has := strings.Cut(entry, ":")
	if !has || src == "" || strings.ContainsAny(src[:1], "./~$\\") || (len(src) == 1 && strings.Contains(entry, ":\\")) {
		return ""
	}
	if !serviceName.MatchString(src) {
		return ""
	}
	return src
}

// declare makes sure the top of the file declares a volume or network a
// service uses: compose refuses a name it doesn't know.
func declare(doc *yaml.Node, key, name string) {
	root := doc.Content[0]
	m := get(root, key)
	if m == nil {
		m = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		root.Content = append(root.Content, scalar(key), m)
	}
	if m.Kind != yaml.MappingNode || get(m, name) != nil {
		return
	}
	m.Content = append(m.Content, scalar(name), &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map", Style: yaml.FlowStyle})
}

var serviceName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]*$`)

// services finds the "services" mapping of a compose document, making it
// when asked to.
func services(doc *yaml.Node, make bool) (*yaml.Node, error) {
	if doc.Kind != yaml.DocumentNode || len(doc.Content) == 0 {
		if !make {
			return nil, fmt.Errorf("the compose file is empty")
		}
		doc.Kind = yaml.DocumentNode
		doc.Content = []*yaml.Node{{Kind: yaml.MappingNode, Tag: "!!map"}}
	}
	root := doc.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil, fmt.Errorf("the compose file is not a mapping at its top")
	}
	if s := get(root, "services"); s != nil {
		if s.Kind != yaml.MappingNode {
			return nil, fmt.Errorf("\"services\" in the compose file is not a mapping")
		}
		return s, nil
	}
	if !make {
		return nil, fmt.Errorf("the compose file has no services")
	}
	s := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
	root.Content = append(root.Content, scalar("services"), s)
	return s, nil
}

func scalar(v string) *yaml.Node {
	return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: v}
}

// quoted is a scalar written in quotes: for values YAML would otherwise
// read as something else ("8080:80" is fine, "80:80" is a base-60 number
// to old parsers; compose's own advice is to quote ports).
func quoted(v string) *yaml.Node {
	return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: v, Style: yaml.DoubleQuotedStyle}
}

// get returns the value of key in a mapping, nil when it has none.
func get(m *yaml.Node, key string) *yaml.Node {
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			return m.Content[i+1]
		}
	}
	return nil
}

// set puts key: value in a mapping, in the key's place if it is there.
func set(m *yaml.Node, key string, value *yaml.Node) {
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			old := m.Content[i+1]
			// The comments written beside the old value stay with the new.
			value.HeadComment, value.LineComment, value.FootComment = old.HeadComment, old.LineComment, old.FootComment
			if old.Kind == yaml.ScalarNode && value.Kind == yaml.ScalarNode && old.Value == value.Value {
				return // unchanged: left exactly as it is written
			}
			m.Content[i+1] = value
			return
		}
	}
	m.Content = append(m.Content, scalar(key), value)
}

func drop(m *yaml.Node, key string) {
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			m.Content = append(m.Content[:i], m.Content[i+2:]...)
			return
		}
	}
}

// list reads a field as short-form strings. ok is false when it is
// written in a way that can't be shown so.
func list(n *yaml.Node, pair string) (out []string, ok bool) {
	out = []string{}
	if n == nil {
		return out, true
	}
	switch n.Kind {
	case yaml.SequenceNode:
		for _, item := range n.Content {
			if item.Kind != yaml.ScalarNode {
				return nil, false // the long form: a mapping per entry
			}
			out = append(out, item.Value)
		}
		return out, true
	case yaml.MappingNode:
		if pair == "" {
			return nil, false
		}
		for i := 0; i+1 < len(n.Content); i += 2 {
			if n.Content[i+1].Kind != yaml.ScalarNode {
				return nil, false
			}
			if n.Content[i+1].Tag == "!!null" {
				out = append(out, n.Content[i].Value)
			} else {
				out = append(out, n.Content[i].Value+pair+n.Content[i+1].Value)
			}
		}
		return out, true
	}
	return nil, false
}

// ComposeService reads one service out of a compose file's text, for the
// form. An empty name lists the services' names in Locked instead.
func (a *App) ComposeService(text, name string) (ServiceEdit, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		return ServiceEdit{}, fmt.Errorf("the compose file can't be read: %w", err)
	}
	all, err := services(&doc, false)
	if err != nil {
		return ServiceEdit{}, err
	}
	svc := get(all, name)
	if svc == nil || svc.Kind != yaml.MappingNode {
		return ServiceEdit{}, fmt.Errorf("service %q is not in this file (it may be in another of the project's files)", name)
	}
	e := ServiceEdit{Op: "set", Name: name, Locked: []string{}}
	if n := get(svc, "image"); n != nil {
		e.Image = n.Value
	}
	e.Build = get(svc, "build") != nil
	if b := get(svc, "build"); b != nil {
		ctx := ""
		if b.Kind == yaml.ScalarNode {
			ctx = b.Value
		} else if c := get(b, "context"); c != nil {
			ctx = c.Value
		}
		e.BuildContext = &ctx
	}
	cmd := ""
	if n := get(svc, "command"); n != nil {
		switch n.Kind {
		case yaml.ScalarNode:
			cmd = n.Value
		case yaml.SequenceNode:
			words := []string{}
			for _, w := range n.Content {
				words = append(words, w.Value)
			}
			cmd = joinWords(words)
		default:
			e.Locked = append(e.Locked, "command")
		}
	}
	e.Command = &cmd
	name0 := ""
	if n := get(svc, "container_name"); n != nil {
		name0 = n.Value
	}
	e.ContainerName = &name0
	for i := 0; i+1 < len(svc.Content); i += 2 {
		if k := svc.Content[i].Value; !shownKeys[k] {
			e.Extra = append(e.Extra, k)
		}
	}
	if n := get(svc, "restart"); n != nil {
		e.Restart = n.Value
	}
	read := func(key, pair string) []string {
		l, ok := list(get(svc, key), pair)
		if !ok {
			e.Locked = append(e.Locked, key)
			return []string{}
		}
		return l
	}
	manual := len(profilesOf(svc)) > 0
	if manual && !isManual(svc) {
		e.Locked = append(e.Locked, "profiles") // names of its own: the text's to change
	}
	e.Manual = &manual
	e.Ports = read("ports", "")
	e.Volumes = read("volumes", "")
	e.Environment = read("environment", "=")
	if n := get(svc, "networks"); n != nil && n.Kind == yaml.MappingNode {
		// The long form (aliases, addresses): its names, left as written.
		e.Networks = []string{}
		for i := 0; i+1 < len(n.Content); i += 2 {
			e.Networks = append(e.Networks, n.Content[i].Value)
		}
		e.Locked = append(e.Locked, "networks")
	} else {
		e.Networks = read("networks", "")
	}
	// depends_on as a mapping carries conditions: its names are shown, and
	// it is left alone unless the names change.
	if n := get(svc, "depends_on"); n != nil && n.Kind == yaml.MappingNode {
		e.DependsOn = []string{}
		for i := 0; i+1 < len(n.Content); i += 2 {
			e.DependsOn = append(e.DependsOn, n.Content[i].Value)
		}
	} else {
		e.DependsOn = read("depends_on", "")
	}
	return e, nil
}

func clean(in []string) []string {
	out := []string{}
	for _, s := range in {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func same(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// manualProfile is the profile of the services BoxForge leaves off until
// they are started by hand.
const manualProfile = "manual"

// profilesOf lists the profiles a service is in.
func profilesOf(svc *yaml.Node) []string {
	l, _ := list(get(svc, "profiles"), "")
	return l
}

// isManual says whether the service is one started by hand only.
func isManual(svc *yaml.Node) bool { return same(profilesOf(svc), []string{manualProfile}) }

// manualServices names the services in the files that are started by hand
// only, and every profile the services are in.
func manualServices(files []string) (names, profiles []string) {
	for _, f := range files {
		text, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		ns, ps := manualIn(text)
		for _, n := range ns {
			if !slices.Contains(names, n) {
				names = append(names, n)
			}
		}
		for _, p := range ps {
			if !slices.Contains(profiles, p) {
				profiles = append(profiles, p)
			}
		}
	}
	return names, profiles
}

// manualIn is manualServices for one file's text.
func manualIn(text []byte) (names, profiles []string) {
	var doc yaml.Node
	if yaml.Unmarshal(text, &doc) != nil {
		return nil, nil
	}
	all, err := services(&doc, false)
	if err != nil {
		return nil, nil
	}
	for i := 0; i+1 < len(all.Content); i += 2 {
		svc := all.Content[i+1]
		if svc.Kind != yaml.MappingNode {
			continue
		}
		for _, p := range profilesOf(svc) {
			if serviceName.MatchString(p) && !slices.Contains(profiles, p) {
				profiles = append(profiles, p)
			}
		}
		if isManual(svc) {
			names = append(names, all.Content[i].Value)
		}
	}
	return names, profiles
}

// dropDependency takes name out of what the service waits for.
func dropDependency(svc *yaml.Node, name string) {
	dep := get(svc, "depends_on")
	if dep == nil {
		return
	}
	switch dep.Kind {
	case yaml.SequenceNode:
		kept := dep.Content[:0]
		for _, item := range dep.Content {
			if item.Value != name {
				kept = append(kept, item)
			}
		}
		dep.Content = kept
	case yaml.MappingNode:
		drop(dep, name)
	}
	if len(dep.Content) == 0 {
		drop(svc, "depends_on")
	}
}

// ComposeEdit applies an edit to a compose file's text and returns the
// new text. Nothing is saved: the caller shows it for review.
func (a *App) ComposeEdit(text string, e ServiceEdit) (string, error) {
	e.Name = strings.TrimSpace(e.Name)
	if !serviceName.MatchString(e.Name) {
		return "", fmt.Errorf("a service's name is letters, digits, dots, dashes and underscores")
	}
	var doc yaml.Node
	if strings.TrimSpace(text) != "" {
		if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
			return "", fmt.Errorf("the compose file can't be read: %w", err)
		}
	}
	all, err := services(&doc, e.Op == "add")
	if err != nil {
		return "", err
	}
	svc := get(all, e.Name)
	switch e.Op {
	case "remove":
		if svc == nil {
			return "", fmt.Errorf("service %q is not in this file", e.Name)
		}
		drop(all, e.Name)
		// Nobody can depend on what is gone.
		for i := 1; i < len(all.Content); i += 2 {
			other := all.Content[i]
			if other.Kind == yaml.MappingNode {
				dropDependency(other, e.Name)
			}
		}
	case "add":
		if svc != nil {
			return "", fmt.Errorf("there is a service named %q already", e.Name)
		}
		if strings.TrimSpace(e.Image) == "" && (e.BuildContext == nil || strings.TrimSpace(*e.BuildContext) == "") {
			return "", fmt.Errorf("a new service needs an image or a folder to build")
		}
		svc = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		all.Content = append(all.Content, scalar(e.Name), svc)
		fallthrough
	case "set":
		if svc == nil || svc.Kind != yaml.MappingNode {
			return "", fmt.Errorf("service %q is not in this file", e.Name)
		}
		locked := map[string]bool{}
		for _, k := range e.Locked {
			locked[k] = true
		}
		if img := strings.TrimSpace(e.Image); img != "" {
			set(svc, "image", scalar(img))
		}
		if r := strings.TrimSpace(e.Restart); r != "" {
			set(svc, "restart", scalar(r))
		} else {
			drop(svc, "restart")
		}
		put := func(key string, values []string, quote bool) {
			if locked[key] {
				return
			}
			values = clean(values)
			if len(values) == 0 {
				drop(svc, key)
				return
			}
			// The entries that stay keep their node, and with it the
			// comment written beside them.
			had := map[string]*yaml.Node{}
			if old := get(svc, key); old != nil && old.Kind == yaml.SequenceNode {
				for _, item := range old.Content {
					if item.Kind == yaml.ScalarNode {
						had[item.Value] = item
					}
				}
			}
			seq := &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
			for _, v := range values {
				switch {
				case had[v] != nil:
					seq.Content = append(seq.Content, had[v])
				case quote:
					seq.Content = append(seq.Content, quoted(v))
				default:
					seq.Content = append(seq.Content, scalar(v))
				}
			}
			set(svc, key, seq)
		}
		if e.BuildContext != nil {
			ctx := strings.TrimSpace(*e.BuildContext)
			b := get(svc, "build")
			switch {
			case b != nil && b.Kind == yaml.MappingNode:
				if ctx != "" {
					set(b, "context", scalar(ctx))
				}
			case ctx == "":
				drop(svc, "build")
			default:
				set(svc, "build", scalar(ctx))
			}
		}
		if e.Command != nil && !locked["command"] {
			c := strings.TrimSpace(*e.Command)
			old := get(svc, "command")
			switch {
			case c == "":
				drop(svc, "command")
			case old != nil && old.Kind == yaml.SequenceNode:
				seq := &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq", Style: old.Style}
				for _, w := range splitWords(c) {
					seq.Content = append(seq.Content, quoted(w))
				}
				if joinWords(splitWords(c)) != func() string {
					words := []string{}
					for _, w := range old.Content {
						words = append(words, w.Value)
					}
					return joinWords(words)
				}() {
					set(svc, "command", seq)
				}
			default:
				set(svc, "command", scalar(c))
			}
		}
		if e.ContainerName != nil {
			if c := strings.TrimSpace(*e.ContainerName); c != "" {
				set(svc, "container_name", scalar(c))
			} else {
				drop(svc, "container_name")
			}
		}
		if e.Networks != nil && !locked["networks"] {
			put := clean(e.Networks)
			if len(put) == 0 {
				drop(svc, "networks")
			} else {
				seq := &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
				for _, n := range put {
					seq.Content = append(seq.Content, scalar(n))
					if n != "default" {
						declare(&doc, "networks", n)
					}
				}
				if old, _ := list(get(svc, "networks"), ""); !same(old, put) {
					set(svc, "networks", seq)
				}
			}
		}
		if !locked["volumes"] {
			for _, v := range clean(e.Volumes) {
				if n := namedVolume(v); n != "" {
					declare(&doc, "volumes", n)
				}
			}
		}
		put("ports", e.Ports, true)
		put("volumes", e.Volumes, false)
		// Variables keep the form they are written in: a mapping stays one.
		if !locked["environment"] {
			env := clean(e.Environment)
			if old := get(svc, "environment"); old != nil && old.Kind == yaml.MappingNode && len(env) > 0 {
				m := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
				for _, kv := range env {
					k, v, has := strings.Cut(kv, "=")
					val := quoted(v)
					if !has {
						val = &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!null"}
					}
					m.Content = append(m.Content, scalar(strings.TrimSpace(k)), val)
				}
				set(svc, "environment", m)
			} else {
				put("environment", env, false)
			}
		}
		if !locked["depends_on"] {
			deps := clean(e.DependsOn)
			old := get(svc, "depends_on")
			if old != nil && old.Kind == yaml.MappingNode {
				// With conditions: only names that went away are taken out,
				// and new ones are added the plain way.
				have := []string{}
				for i := 0; i+1 < len(old.Content); i += 2 {
					have = append(have, old.Content[i].Value)
				}
				if !same(have, deps) {
					want := map[string]bool{}
					for _, d := range deps {
						want[d] = true
					}
					for _, h := range have {
						if !want[h] {
							drop(old, h)
						}
						delete(want, h)
					}
					for _, d := range deps {
						if want[d] {
							cond := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
							cond.Content = append(cond.Content, scalar("condition"), scalar("service_started"))
							old.Content = append(old.Content, scalar(d), cond)
						}
					}
					if len(old.Content) == 0 {
						drop(svc, "depends_on")
					}
				}
			} else {
				put("depends_on", deps, false)
			}
		}
		if e.Manual != nil && !locked["profiles"] && *e.Manual != isManual(svc) {
			if *e.Manual {
				set(svc, "profiles", &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq", Style: yaml.FlowStyle, Content: []*yaml.Node{quoted(manualProfile)}})
			} else {
				drop(svc, "profiles")
			}
			// Compose refuses a service that comes up by itself and waits
			// for one that doesn't.
			for i := 0; i+1 < len(all.Content); i += 2 {
				other := all.Content[i+1]
				if other.Kind != yaml.MappingNode || len(profilesOf(other)) > 0 {
					continue
				}
				for j := 0; j+1 < len(all.Content); j += 2 {
					if on := all.Content[j+1]; on.Kind == yaml.MappingNode && isManual(on) {
						dropDependency(other, all.Content[j].Value)
					}
				}
			}
		}
	default:
		return "", fmt.Errorf("unknown edit %q", e.Op)
	}
	var out bytes.Buffer
	enc := yaml.NewEncoder(&out)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		return "", err
	}
	_ = enc.Close()
	return out.String(), nil
}
