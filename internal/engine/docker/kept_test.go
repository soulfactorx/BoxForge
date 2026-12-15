package docker

import (
	"strings"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
)

func TestKeptFlags(t *testing.T) {
	yes := true
	in := container.InspectResponse{
		ContainerJSONBase: &container.ContainerJSONBase{
			ID: "0123456789abcdef",
			HostConfig: &container.HostConfig{
				NetworkMode: "back",
				CapAdd:      []string{"NET_ADMIN"},
				ExtraHosts:  []string{"db.local:10.0.0.5"},
				ShmSize:     1 << 30,
				Init:        &yes,
				Resources:   container.Resources{Memory: 2 << 30, NanoCPUs: 1500000000},
			},
		},
		Config: &container.Config{Hostname: "lic-host", User: "app", WorkingDir: "/srv", Image: "app:1"},
		NetworkSettings: &container.NetworkSettings{
			DefaultNetworkSettings: container.DefaultNetworkSettings{MacAddress: "02:42:ac:11:00:09"}, //nolint:staticcheck
			Networks: map[string]*network.EndpointSettings{
				"back":  {Aliases: []string{"0123456789ab", "api"}, IPAMConfig: &network.EndpointIPAMConfig{IPv4Address: "172.30.0.9"}},
				"front": {Aliases: []string{"web"}},
			},
		},
	}
	// The image says user app itself: not repeated.
	k := keptFlags(in, &container.Config{User: "app"}, "app:1", "back")
	if got, want := strings.Join(k.Flags, " "), "--hostname lic-host --workdir /srv --cap-add NET_ADMIN --add-host db.local:10.0.0.5 --shm-size 1073741824b --init --memory 2147483648b --cpus 1.5"; got != want {
		t.Errorf("flags %s\nwant  %s", got, want)
	}
	if got, want := strings.Join(k.Network, " "), "--network name=back,alias=api,ip=172.30.0.9,mac-address=02:42:ac:11:00:09 --network name=front,alias=web"; got != want {
		t.Errorf("network %s\nwant    %s", got, want)
	}
	// On another network it takes a new place there.
	if k := keptFlags(in, nil, "app:1", "other"); len(k.Network) != 0 {
		t.Errorf("network kept on another: %v", k.Network)
	}
	// Plain: on the default network with nothing to keep.
	in.HostConfig.NetworkMode = "default"
	in.NetworkSettings.Networks = map[string]*network.EndpointSettings{"bridge": {}}
	in.NetworkSettings.MacAddress = "" //nolint:staticcheck
	if k := keptFlags(in, nil, "app:1", ""); len(k.Network) != 0 {
		t.Errorf("network %v", k.Network)
	}
}
