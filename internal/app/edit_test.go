package app

import (
	"archive/tar"
	"bytes"
	"context"
	"io"
	"strings"
	"testing"
)

func TestWriteBack(t *testing.T) {
	var file bytes.Buffer
	tw := tar.NewWriter(&file)
	_ = tw.WriteHeader(&tar.Header{Name: "app.conf", Mode: 0o640, Uid: 7, Gid: 8, Size: 3, Typeflag: tar.TypeReg})
	_, _ = tw.Write([]byte("old"))
	_ = tw.Close()
	get := func(ctx context.Context, item string) (io.ReadCloser, error) {
		if item != "/etc/app.conf" {
			t.Fatalf("read %s", item)
		}
		return io.NopCloser(bytes.NewReader(file.Bytes())), nil
	}
	var dir string
	var got *tar.Header
	var body []byte
	put := func(ctx context.Context, d string, r io.Reader) error {
		dir = d
		tr := tar.NewReader(r)
		h, err := tr.Next()
		if err != nil {
			return err
		}
		got = h
		body, _ = io.ReadAll(tr)
		return nil
	}
	if err := writeBack(get, put, "etc/app.conf", "old", "new text\n"); err != nil {
		t.Fatal(err)
	}
	if dir != "/etc" || got.Name != "app.conf" || got.Mode != 0o640 || got.Uid != 7 || got.Gid != 8 || string(body) != "new text\n" {
		t.Fatalf("wrote %s %+v %q", dir, got, body)
	}
	got = nil
	if err := writeBack(get, put, "/etc/app.conf", "other", "x"); err == nil || !strings.Contains(err.Error(), "바뀌었습니다") || got != nil {
		t.Fatalf("a changed file was written over: %v", err)
	}
}
