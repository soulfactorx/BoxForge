package app

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSaveIssueImage(t *testing.T) {
	SetRemote(t.TempDir())
	defer SetRemote("")
	a := &App{}
	png := "\x89PNG\r\n\x1a\nrest"
	p, err := a.SaveIssueImage(base64.StdEncoding.EncodeToString([]byte(png)))
	if err != nil || !strings.HasSuffix(p, ".png") || !strings.HasPrefix(filepath.Base(p), "boxforge-issue-") {
		t.Fatalf("%q %v", p, err)
	}
	if got, _ := os.ReadFile(p); string(got) != png {
		t.Fatalf("wrote %q", got)
	}
	if _, err := a.SaveIssueImage(base64.StdEncoding.EncodeToString([]byte("<html>"))); err == nil {
		t.Fatal("a file that is not a PNG was written")
	}
}
