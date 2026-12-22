package app

import "testing"

func TestStatusUser(t *testing.T) {
	uid, gid, ok := statusUser("Name:\tpostgres\nUid:\t0\t999\t999\t999\nGid:\t0\t998\t998\t998\nGroups:\t101 102\n")
	if !ok || uid != 999 || gid != 998 {
		t.Fatalf("%d %d %v", uid, gid, ok)
	}
	if _, _, ok := statusUser("cat: not found"); ok {
		t.Fatal("read a user out of nothing")
	}
}
