package docker

import "testing"

func TestParseListingLinks(t *testing.T) {
	text := "directory/4096/1\nd\x00symbolic link/4/1\nlb\x00>none\nnope\x00symbolic link/1/1\nld\x00>dir\nd\x00symbolic link/13/1\nlf\x00>file\n/etc/hostname\x00"
	got, ok := parseListing(text)
	if !ok || len(got) != 4 {
		t.Fatalf("got %+v %v", got, ok)
	}
	want := map[string][2]string{"d": {"", ""}, "lb": {"nope", "none"}, "ld": {"d", "dir"}, "lf": {"/etc/hostname", "file"}}
	for _, e := range got {
		if w := want[e.Name]; e.Target != w[0] || e.TargetKind != w[1] {
			t.Errorf("%s: target %q kind %q, want %v", e.Name, e.Target, e.TargetKind, w)
		}
	}
}
