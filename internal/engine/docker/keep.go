package docker

// Putting a container back as it was: on its own networks (made again when
// the engine lacks them, with the same subnet when it is free), with its
// aliases, its fixed address and its MAC address, and with the settings no
// form shows (hostname, capabilities, extra hosts, devices, …). Images that
// check where they run (a licence bound to a MAC address or a hostname)
// rely on these.

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/errdefs"

	"github.com/soulfactorx/boxforge/internal/engine"
)

// joined is a container's place on its networks: the one it is made on and
// the endpoints, by network name; the others are connected after.
type joined struct {
	primary string
	first   *network.EndpointSettings
	rest    map[string]*network.EndpointSettings
}

// rejoin works out (and makes what is missing of) the networks a container
// described by in was on. mac is the MAC address the user gave, if any.
func (c containers) rejoin(ctx context.Context, in container.InspectResponse, mac string) (joined, []string) {
	var notes []string
	j := joined{primary: string(in.HostConfig.NetworkMode), rest: map[string]*network.EndpointSettings{}}
	if j.primary == "" || j.primary == "default" {
		j.primary = "bridge"
	}
	if j.primary == "host" || j.primary == "none" || strings.HasPrefix(j.primary, "container:") {
		return j, nil
	}
	var nets map[string]*network.EndpointSettings
	if in.NetworkSettings != nil {
		nets = in.NetworkSettings.Networks
	}
	names := make([]string, 0, len(nets))
	for name := range nets {
		names = append(names, name)
	}
	sort.Strings(names)
	if _, ok := nets[j.primary]; !ok {
		names = append([]string{j.primary}, names...)
	}
	short := ""
	if len(in.ID) >= 12 {
		short = in.ID[:12]
	}
	for _, name := range names {
		was := nets[name]
		if was == nil {
			was = &network.EndpointSettings{}
		}
		ep := &network.EndpointSettings{}
		if name == j.primary && mac != "" {
			ep.MacAddress = mac
		}
		if engine.BuiltinNetwork(name) {
			// The engine's own: always there; no aliases or fixed address.
			if name == j.primary {
				j.first = ep
			} else {
				j.rest[name] = ep
			}
			continue
		}
		subnetKept := true
		if _, err := c.cli.NetworkInspect(ctx, name, network.InspectOptions{}); errdefs.IsNotFound(err) {
			made, kept := c.remake(ctx, name, in.Config.Labels, was)
			if !made {
				notes = append(notes, "network:"+name)
				if name == j.primary {
					j.primary = "bridge"
					j.first = &network.EndpointSettings{MacAddress: ep.MacAddress}
				}
				continue
			}
			subnetKept = kept
			notes = append(notes, "network-made:"+name)
		}
		for _, a := range was.Aliases {
			// The container's own name stays among them: Docker finds a
			// container by name anyway, but Kiri's engine only by its aliases.
			if a != short && a != "" && !slices.Contains(ep.Aliases, a) {
				ep.Aliases = append(ep.Aliases, a)
			}
		}
		if was.IPAMConfig != nil && (was.IPAMConfig.IPv4Address != "" || was.IPAMConfig.IPv6Address != "") {
			if subnetKept {
				ep.IPAMConfig = &network.EndpointIPAMConfig{IPv4Address: was.IPAMConfig.IPv4Address, IPv6Address: was.IPAMConfig.IPv6Address}
			} else {
				notes = append(notes, "ip:"+name+"="+was.IPAMConfig.IPv4Address)
			}
		}
		if name == j.primary {
			j.first = ep
		} else {
			j.rest[name] = ep
		}
	}
	return j, notes
}

// remake makes a network a container was on, as near as can be told from
// the container's side: a bridge with the subnet its address was in, owned
// by its Compose project when it was one of the project's (Compose checks).
// kept says whether the subnet is the same.
func (c containers) remake(ctx context.Context, name string, labels map[string]string, ep *network.EndpointSettings) (made, kept bool) {
	opts := network.CreateOptions{Driver: "bridge", Labels: map[string]string{}}
	if p := labels["com.docker.compose.project"]; p != "" && strings.HasPrefix(name, p+"_") {
		opts.Labels["com.docker.compose.project"] = p
		opts.Labels["com.docker.compose.network"] = strings.TrimPrefix(name, p+"_")
		if v := labels["com.docker.compose.version"]; v != "" {
			opts.Labels["com.docker.compose.version"] = v
		}
	}
	// The subnet: the one its address was in, or, for a container that
	// never ran (no address yet), the /24 around its fixed one.
	cidr, gateway := "", ""
	if ep.IPAddress != "" && ep.IPPrefixLen > 0 {
		cidr, gateway = ep.IPAddress+"/"+strconv.Itoa(ep.IPPrefixLen), ep.Gateway
	} else if ep.IPAMConfig != nil && ep.IPAMConfig.IPv4Address != "" {
		cidr = ep.IPAMConfig.IPv4Address + "/24"
	}
	if _, sub, err := net.ParseCIDR(cidr); err == nil {
		with := opts
		with.IPAM = &network.IPAM{Config: []network.IPAMConfig{{Subnet: sub.String(), Gateway: gateway}}}
		if _, err := c.cli.NetworkCreate(ctx, name, with); err == nil {
			return true, true
		}
	}
	// Taken here (another network has that subnet): one the engine picks,
	// and a fixed address can't be kept.
	if _, err := c.cli.NetworkCreate(ctx, name, opts); err != nil {
		return false, false
	}
	return true, ep.IPAMConfig == nil || ep.IPAMConfig.IPv4Address == ""
}

// networking is what ContainerCreate takes for the first network.
func (j joined) networking() *network.NetworkingConfig {
	if j.first == nil {
		return nil
	}
	return &network.NetworkingConfig{EndpointsConfig: map[string]*network.EndpointSettings{j.primary: j.first}}
}

// connectRest puts a made container on its other networks.
func (c containers) connectRest(ctx context.Context, id string, j joined) []string {
	var notes []string
	names := make([]string, 0, len(j.rest))
	for name := range j.rest {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if err := c.cli.NetworkConnect(ctx, name, id, j.rest[name]); err != nil {
			notes = append(notes, "network:"+name)
		}
	}
	return notes
}

// keepUnshown copies onto a new container's settings what the run form
// doesn't show, from the container it replaces.
func keepUnshown(cfg *container.Config, host *container.HostConfig, in container.InspectResponse) {
	old, oh := in.Config, in.HostConfig
	if old.Hostname != "" && !strings.HasPrefix(in.ID, old.Hostname) {
		cfg.Hostname = old.Hostname
	}
	cfg.Domainname = old.Domainname
	cfg.MacAddress = old.MacAddress                                                                                                       //nolint:staticcheck // what API 1.51 still reports
	if nm := string(oh.NetworkMode); cfg.MacAddress == "" && in.NetworkSettings != nil && nm != "" && nm != "default" && nm != "bridge" { //nolint:staticcheck
		cfg.MacAddress = in.NetworkSettings.MacAddress //nolint:staticcheck // where Kiri's engine says it
	}
	cfg.User = old.User
	cfg.StopSignal = old.StopSignal
	// Its own entrypoint is kept, not one given now, nor BoxForge's
	// wrapper that kept it up (a label says).
	if old.Image == cfg.Image || strings.TrimPrefix(old.Image, "docker.io/") == cfg.Image {
		if len(cfg.Entrypoint) == 0 && old.Labels["boxforge.keep-up"] == "" {
			cfg.Entrypoint = old.Entrypoint
		}
		cfg.WorkingDir = old.WorkingDir
	}
	host.CapAdd, host.CapDrop = oh.CapAdd, oh.CapDrop
	host.ExtraHosts = oh.ExtraHosts
	host.DNS, host.DNSSearch, host.DNSOptions = oh.DNS, oh.DNSSearch, oh.DNSOptions
	host.SecurityOpt = oh.SecurityOpt
	host.Sysctls = oh.Sysctls
	host.ShmSize = oh.ShmSize
	host.Init = oh.Init
	host.Resources.Devices = oh.Resources.Devices
	host.Resources.Ulimits = oh.Resources.Ulimits
	host.Resources.Memory, host.Resources.MemorySwap, host.Resources.NanoCPUs = oh.Resources.Memory, oh.Resources.MemorySwap, oh.Resources.NanoCPUs
}

// givesHostName reports whether the engine gives every container the name
// host.docker.internal by itself: Docker Desktop, Kiri's engine and Podman
// do; a plain Docker engine (BoxForge's own, a Linux one) doesn't. Where it
// does, an entry of ours would only replace its own (host-gateway may mean
// another place there).
func (c containers) givesHostName(ctx context.Context) bool {
	i, err := c.cli.Info(ctx)
	if err != nil {
		return true // unknown: left to the engine
	}
	look := strings.ToLower(strings.Join(append([]string{i.OperatingSystem, i.Name, i.DockerRootDir, i.ServerVersion, i.Driver, i.InitBinary, i.KernelVersion}, i.Labels...), " "))
	if strings.Contains(look, "docker desktop") || strings.Contains(look, "kiri") || strings.Contains(look, "podman") {
		return true
	}
	if v, err := c.cli.ServerVersion(ctx); err == nil {
		for _, comp := range v.Components {
			n := strings.ToLower(comp.Name)
			if strings.Contains(n, "podman") || strings.Contains(n, "kiri") {
				return true
			}
		}
		// Moby's own daemon names itself "Engine"; another program
		// answering the same API is not plain Docker.
		engine := false
		for _, comp := range v.Components {
			engine = engine || comp.Name == "Engine"
		}
		if !engine {
			return true
		}
	}
	return false
}

// GivesHostName tells (engine.HostNameGiver) whether the engine gives
// every container host.docker.internal by itself.
func (c containers) GivesHostName(ctx context.Context) bool { return c.givesHostName(ctx) }

// Kept says as docker run's flags what keepUnshown and rejoin keep of a
// container made again: what a container made by the docker command (one
// with more options) needs to be given to keep it too. Values the image
// gives anyway are left out.
func (c containers) Kept(ctx context.Context, raw []byte, img, net string) (engine.Kept, error) {
	var in container.InspectResponse
	if err := json.Unmarshal(raw, &in); err != nil || in.ContainerJSONBase == nil || in.Config == nil || in.HostConfig == nil {
		return engine.Kept{}, fmt.Errorf("the container's settings could not be read")
	}
	var ic *container.Config
	if ii, err := c.cli.ImageInspect(ctx, img); err == nil && ii.Config != nil {
		ic = &container.Config{User: ii.Config.User, StopSignal: ii.Config.StopSignal, WorkingDir: ii.Config.WorkingDir, Entrypoint: ii.Config.Entrypoint}
	}
	return keptFlags(in, ic, img, net), nil
}

// keptFlags is Kept with the image's own settings (ic, nil when unknown).
func keptFlags(in container.InspectResponse, ic *container.Config, img, net string) engine.Kept {
	old, oh := in.Config, in.HostConfig
	var f []string
	add := func(flag string, vals ...string) {
		for _, v := range vals {
			if v != "" {
				f = append(f, flag, v)
			}
		}
	}
	if ic == nil {
		ic = &container.Config{}
	}
	if old.Hostname != "" && !strings.HasPrefix(in.ID, old.Hostname) {
		add("--hostname", old.Hostname)
	}
	add("--domainname", old.Domainname)
	if old.User != ic.User {
		add("--user", old.User)
	}
	if old.StopSignal != ic.StopSignal {
		add("--stop-signal", old.StopSignal)
	}
	if old.Image == img || strings.TrimPrefix(old.Image, "docker.io/") == img {
		if old.WorkingDir != ic.WorkingDir {
			add("--workdir", old.WorkingDir)
		}
		// Only one word fits --entrypoint.
		if len(old.Entrypoint) == 1 && !slices.Equal(old.Entrypoint, ic.Entrypoint) {
			add("--entrypoint", old.Entrypoint[0])
		}
	}
	add("--cap-add", oh.CapAdd...)
	add("--cap-drop", oh.CapDrop...)
	add("--add-host", oh.ExtraHosts...)
	add("--dns", oh.DNS...)
	add("--dns-search", oh.DNSSearch...)
	add("--dns-option", oh.DNSOptions...)
	add("--security-opt", oh.SecurityOpt...)
	keys := make([]string, 0, len(oh.Sysctls))
	for k := range oh.Sysctls {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		add("--sysctl", k+"="+oh.Sysctls[k])
	}
	if oh.ShmSize > 0 && oh.ShmSize != 64<<20 {
		add("--shm-size", strconv.FormatInt(oh.ShmSize, 10)+"b")
	}
	if oh.Init != nil && *oh.Init {
		f = append(f, "--init")
	}
	for _, d := range oh.Resources.Devices {
		v := d.PathOnHost
		if d.PathInContainer != "" {
			v += ":" + d.PathInContainer
			if d.CgroupPermissions != "" && d.CgroupPermissions != "rwm" {
				v += ":" + d.CgroupPermissions
			}
		}
		add("--device", v)
	}
	for _, u := range oh.Resources.Ulimits {
		add("--ulimit", fmt.Sprintf("%s=%d:%d", u.Name, u.Soft, u.Hard))
	}
	if oh.Resources.Memory > 0 {
		add("--memory", strconv.FormatInt(oh.Resources.Memory, 10)+"b")
	}
	// Docker sets the swap to twice the memory by itself: only one chosen.
	if oh.Resources.MemorySwap > 0 && oh.Resources.MemorySwap != 2*oh.Resources.Memory {
		add("--memory-swap", strconv.FormatInt(oh.Resources.MemorySwap, 10)+"b")
	}
	if oh.Resources.NanoCPUs > 0 {
		add("--cpus", strconv.FormatFloat(float64(oh.Resources.NanoCPUs)/1e9, 'f', -1, 64))
	}
	return engine.Kept{Flags: f, Network: keptNetworks(in, net), Known: true}
}

// keptNetworks is the networks a container was on, with its aliases, fixed
// addresses and MAC address, as --network name=…,alias=…,ip=… (docker
// 25 and later): when the form keeps its network. None when there is
// nothing to keep beyond the form's --network.
func keptNetworks(in container.InspectResponse, net string) []string {
	primary := string(in.HostConfig.NetworkMode)
	if primary == "" || primary == "default" {
		primary = "bridge"
	}
	if net != primary && (net != "" || primary != "bridge") {
		return nil // another network: a new place on it
	}
	mac := in.Config.MacAddress //nolint:staticcheck // what API 1.51 still reports
	var nets map[string]*network.EndpointSettings
	if in.NetworkSettings != nil {
		nets = in.NetworkSettings.Networks
		if mac == "" && primary != "bridge" {
			mac = in.NetworkSettings.MacAddress //nolint:staticcheck // where Kiri's engine says it
		}
	}
	if primary == "host" || primary == "none" || strings.HasPrefix(primary, "container:") {
		return nil
	}
	short := ""
	if len(in.ID) >= 12 {
		short = in.ID[:12]
	}
	names := []string{primary}
	rest := make([]string, 0, len(nets))
	for n := range nets {
		if n != primary {
			rest = append(rest, n)
		}
	}
	sort.Strings(rest)
	names = append(names, rest...)
	var out []string
	plain := true
	for _, name := range names {
		v := "name=" + name
		if was := nets[name]; was != nil && !engine.BuiltinNetwork(name) {
			for _, a := range was.Aliases {
				if a != short && a != "" {
					v += ",alias=" + a
				}
			}
			if was.IPAMConfig != nil {
				if was.IPAMConfig.IPv4Address != "" {
					v += ",ip=" + was.IPAMConfig.IPv4Address
				}
				if was.IPAMConfig.IPv6Address != "" {
					v += ",ip6=" + was.IPAMConfig.IPv6Address
				}
			}
		}
		if name == primary && mac != "" {
			v += ",mac-address=" + mac
		}
		if v != "name="+name || name != primary {
			plain = false
		}
		out = append(out, "--network", v)
	}
	if plain {
		return nil
	}
	return out
}
