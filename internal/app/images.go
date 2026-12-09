package app

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/soulfactorx/boxforge/internal/clirunner"
	"github.com/soulfactorx/boxforge/internal/engine"
)

// PushImage uploads an image to its registry with the docker command,
// which knows the sign-ins made with "docker login". What it says arrives
// as "transfer" events.
func (a *App) PushImage(key, ref string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.HasPrefix(ref, "-") {
		return fmt.Errorf("name the image to push")
	}
	ctx, cancel := context.WithTimeout(context.Background(), pullTimeout)
	defer cancel()
	name, full, env := a.docker("push", ref)
	var last string
	err := clirunner.Run(ctx, "", env, name, full, func(line string) {
		if line = strings.TrimSpace(line); line != "" {
			last = line
			a.emit("transfer", Transfer{Key: key, Text: line})
		}
	})
	if err != nil && last != "" {
		return fmt.Errorf("%s", last)
	}
	return err
}

// ImageHistory returns the steps an image was built in, newest first, as
// `docker history` shows them: what each did and how much it added.
func (a *App) ImageHistory(ref string) ([]engine.Layer, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	list, err := a.eng().Images().History(ctx, strings.TrimSpace(ref))
	if list == nil {
		list = []engine.Layer{}
	}
	return list, err
}

// HubImage is one result of a search on Docker Hub.
type HubImage struct {
	Name     string `json:"name"`
	About    string `json:"about"`
	Stars    int    `json:"stars"`
	Official bool   `json:"official"`
}

// Where images are searched for. BOXFORGE_HUB_SEARCH names a stand-in for
// tests.
func hubSearch() string {
	if u := os.Getenv("BOXFORGE_HUB_SEARCH"); u != "" {
		return u
	}
	return "https://hub.docker.com/v2/search/repositories/"
}

// SearchImages looks for images on Docker Hub by name. BoxForge asks
// Docker Hub itself (through the proxy, if one is set), so it works with
// any engine.
func (a *App) SearchImages(query string) ([]HubImage, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []HubImage{}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", hubSearch()+"?page_size=25&query="+url.QueryEscape(query), nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Docker Hub could not be reached: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Docker Hub answered %s", res.Status)
	}
	var body struct {
		Results []struct {
			RepoName         string `json:"repo_name"`
			ShortDescription string `json:"short_description"`
			StarCount        int    `json:"star_count"`
			IsOfficial       bool   `json:"is_official"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&body); err != nil {
		return nil, err
	}
	list := make([]HubImage, 0, len(body.Results))
	for _, r := range body.Results {
		list = append(list, HubImage{Name: r.RepoName, About: r.ShortDescription, Stars: r.StarCount, Official: r.IsOfficial})
	}
	return list, nil
}

// HubTag is one tag of an image on Docker Hub.
type HubTag struct {
	Name    string   `json:"name"`
	Size    int64    `json:"size"`    // of the image for this engine's machine, else the largest
	Updated int64    `json:"updated"` // unix seconds, 0 when unknown
	Archs   []string `json:"archs"`   // amd64, arm64, arm/v7, ...
	Fits    bool     `json:"fits"`    // has an image for this engine's machine (true when that is unknown)
}

// HubTags is one page of an image's tags, newest first.
type HubTags struct {
	Tags []HubTag `json:"tags"`
	More bool     `json:"more"`
	Arch string   `json:"arch"` // this engine's machine, as Docker Hub names it ("" when unknown)
}

// Where an image's tags are asked for. BOXFORGE_HUB_TAGS names a stand-in
// for tests.
func hubTags() string {
	if u := os.Getenv("BOXFORGE_HUB_TAGS"); u != "" {
		return strings.TrimSuffix(u, "/") + "/"
	}
	return "https://hub.docker.com/v2/repositories/"
}

// hubRepo is a Docker Hub image name as its address has it: "nginx" is
// "library/nginx". Names of other registries, digests and tags are not.
func hubRepo(name string) (string, error) {
	name = strings.TrimPrefix(strings.TrimSpace(name), "docker.io/")
	parts := strings.Split(name, "/")
	if len(parts) == 1 {
		parts = []string{"library", parts[0]}
	}
	if len(parts) != 2 {
		return "", fmt.Errorf("%q is not an image name on Docker Hub", name)
	}
	for _, p := range parts {
		if p == "" || strings.Trim(p, "abcdefghijklmnopqrstuvwxyz0123456789._-") != "" {
			return "", fmt.Errorf("%q is not an image name on Docker Hub", name)
		}
	}
	return parts[0] + "/" + parts[1], nil
}

// hubArch is a machine as Docker Hub names it: x86_64 is amd64.
func hubArch(arch string) string {
	switch strings.ToLower(arch) {
	case "x86_64", "amd64":
		return "amd64"
	case "aarch64", "arm64":
		return "arm64"
	}
	return ""
}

// ImageTags lists the tags of an image on Docker Hub, newest first, page
// by page (from 1); filter keeps those whose name has it. The docker
// command has no way to list them, so BoxForge asks Docker Hub itself.
func (a *App) ImageTags(name, filter string, page int) (HubTags, error) {
	repo, err := hubRepo(name)
	if err != nil {
		return HubTags{}, err
	}
	if page < 1 {
		page = 1
	}
	out := HubTags{Tags: []HubTag{}}
	if h := a.mirror(); h != nil {
		if s := h.Status(); s.Info != nil {
			out.Arch = hubArch(s.Info.Arch)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	q := url.Values{"page_size": {"50"}, "page": {fmt.Sprint(page)}, "ordering": {"last_updated"}}
	if f := strings.TrimSpace(filter); f != "" {
		q.Set("name", f)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", hubTags()+repo+"/tags?"+q.Encode(), nil)
	if err != nil {
		return out, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return out, fmt.Errorf("Docker Hub could not be reached: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return out, fmt.Errorf("Docker Hub has no image %s", name)
	}
	if res.StatusCode != http.StatusOK {
		return out, fmt.Errorf("Docker Hub answered %s", res.Status)
	}
	var body struct {
		Next    string `json:"next"`
		Results []struct {
			Name        string `json:"name"`
			FullSize    int64  `json:"full_size"`
			LastUpdated string `json:"last_updated"`
			Images      []struct {
				Architecture string `json:"architecture"`
				Variant      string `json:"variant"`
				OS           string `json:"os"`
				Size         int64  `json:"size"`
			} `json:"images"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&body); err != nil {
		return out, err
	}
	out.More = body.Next != ""
	for _, r := range body.Results {
		t := HubTag{Name: r.Name, Size: r.FullSize, Archs: []string{}, Fits: out.Arch == ""}
		if when, err := time.Parse(time.RFC3339Nano, r.LastUpdated); err == nil {
			t.Updated = when.Unix()
		}
		seen := map[string]bool{}
		for _, im := range r.Images {
			// Signatures and build records are listed as "unknown"; Windows
			// images don't run on these engines.
			if im.Architecture == "" || im.Architecture == "unknown" || (im.OS != "" && im.OS != "linux") {
				continue
			}
			arch := im.Architecture
			if im.Variant != "" {
				arch += "/" + im.Variant
			}
			if !seen[arch] {
				seen[arch] = true
				t.Archs = append(t.Archs, arch)
			}
			if im.Architecture == out.Arch {
				if !t.Fits {
					t.Size = im.Size
				}
				t.Fits = true
			}
		}
		if len(r.Images) == 0 {
			t.Fits = true // Docker Hub says nothing of its machines
		}
		out.Tags = append(out.Tags, t)
	}
	return out, nil
}
