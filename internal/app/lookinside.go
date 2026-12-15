package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Labels of a copy made to look inside a stopped container.
const (
	lookOfLabel    = "boxforge.look-inside-of"
	lookImageLabel = "boxforge.look-inside-image"
)

// lookScript is what the copy runs instead of the program: it says what
// the program was ("$@") and waits (stopped at once by docker stop).
const lookScript = `echo "[BoxForge] A copy for looking inside: the program was not started. It was: $* / 살펴보기용 복사본입니다. 프로그램은 실행하지 않았습니다. 원래 시작 명령: $*"
trap 'exit 0' TERM INT
while :; do sleep 3600 & wait $!; done`

// LookInside makes and starts a copy of a stopped container for finding
// out why it stopped: its files as they are now (committed to an image),
// its folders and volumes, settings and networks, but the program not
// started: a shell waits, for the terminal. Its ports are left out (the
// container may take them back), and it is no part of a Compose project.
// It is named <name>-debug; one made before is replaced. Removing it
// removes its image.
func (a *App) LookInside(id string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	cs := a.eng().Containers()
	raw, err := cs.Inspect(ctx, id)
	if err != nil {
		return "", err
	}
	var in map[string]any
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", err
	}
	cfg, _ := in["Config"].(map[string]any)
	host, _ := in["HostConfig"].(map[string]any)
	state, _ := in["State"].(map[string]any)
	if cfg == nil || host == nil {
		return "", fmt.Errorf("the container's settings could not be read")
	}
	if running, _ := state["Running"].(bool); running {
		return "", fmt.Errorf("it is running: open its terminal instead")
	}
	name := strings.TrimPrefix(fmt.Sprint(in["Name"]), "/")
	labels, _ := cfg["Labels"].(map[string]any)
	if labels[lookOfLabel] != nil {
		return "", fmt.Errorf("this is already a copy for looking inside")
	}
	copyName := name + "-debug"
	// One made before is replaced: what is inside now is what is wanted.
	for _, c := range a.listNow(ctx) {
		if c.Name == copyName {
			if c.Labels[lookOfLabel] == "" {
				return "", fmt.Errorf("a container named %s is already there", copyName)
			}
			if err := cs.Remove(ctx, c.ID, true, false); err != nil {
				return "", err
			}
		}
	}
	ref := "boxforge-debug/" + strings.ToLower(name) + ":" + time.Now().Format("20060102-150405")
	if err := cs.Commit(ctx, id, ref); err != nil {
		return "", err
	}
	// What it ran: the program shown in the copy's log.
	was := []string{}
	if p, _ := in["Path"].(string); p != "" {
		was = append(was, p)
	}
	if args, ok := in["Args"].([]any); ok {
		for _, x := range args {
			was = append(was, fmt.Sprint(x))
		}
	}
	entry := []any{"/bin/sh", "-c", lookScript, "sh"}
	for _, w := range was {
		entry = append(entry, w)
	}
	cfg["Entrypoint"], cfg["Cmd"] = entry, []any{}
	cfg["Tty"], cfg["OpenStdin"] = true, true
	cfg["Healthcheck"] = map[string]any{"Test": []any{"NONE"}}
	kept := map[string]any{}
	for k, v := range labels {
		if !strings.HasPrefix(k, "com.docker.compose.") && k != keepUpLabel {
			kept[k] = v
		}
	}
	kept[lookOfLabel], kept[lookImageLabel] = name, ref
	cfg["Labels"] = kept
	host["PortBindings"] = map[string]any{}
	host["PublishAllPorts"] = false
	host["RestartPolicy"] = map[string]any{"Name": "no"}
	host["AutoRemove"] = false
	in["Name"] = "/" + copyName
	in["Path"], in["Args"] = "/bin/sh", []any{"-c", lookScript}
	edited, err := json.Marshal(in)
	if err != nil {
		return "", err
	}
	made, _, err := cs.CreateFrom(ctx, edited, ref)
	if err == nil {
		if err = cs.Start(ctx, made); err != nil {
			_ = cs.Remove(ctx, made, true, false)
			made = ""
		}
	}
	if err != nil {
		_ = a.eng().Images().Remove(ctx, ref, false)
		if strings.Contains(err.Error(), "/bin/sh") {
			return "", fmt.Errorf("this image has no shell (/bin/sh), so it can't be looked inside this way: look at its log and its files")
		}
		return "", err
	}
	return made, nil
}
