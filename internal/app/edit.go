package app

import (
	"archive/tar"
	"bytes"
	"context"
	"fmt"
	"io"
	"path"
	"time"
)

// ContainerWrite replaces the text of a file in a container with text.
// was is the text it had when opened: if it has changed since, nothing is
// written. Its permissions and owner stay.
func (a *App) ContainerWrite(id, file, was, text string) error {
	return writeBack(func(ctx context.Context, item string) (io.ReadCloser, error) {
		return a.eng().Containers().Archive(ctx, id, item)
	}, func(ctx context.Context, dir string, r io.Reader) error {
		return a.eng().Containers().Put(ctx, id, dir, r)
	}, file, was, text)
}

// VolumeWrite is ContainerWrite for a file in a volume.
func (a *App) VolumeWrite(name, file, was, text string) error {
	return writeBack(func(ctx context.Context, item string) (io.ReadCloser, error) {
		return a.eng().Volumes().Archive(ctx, name, item)
	}, func(ctx context.Context, dir string, r io.Reader) error {
		return a.eng().Volumes().Put(ctx, name, dir, r)
	}, file, was, text)
}

func writeBack(get archiver, put func(context.Context, string, io.Reader) error, file, was, text string) error {
	ctx, cancel := context.WithTimeout(context.Background(), sizeTimeout)
	defer cancel()
	file = path.Clean("/" + file)
	rc, err := get(ctx, file)
	if err != nil {
		return err
	}
	tr, h, err := firstFile(rc)
	if err != nil {
		rc.Close()
		return err
	}
	if h.Size > previewLimit {
		rc.Close()
		return fmt.Errorf("파일이 커서 여기서 고칠 수 없습니다. 내 PC로 저장해 고친 뒤 \"파일 올리기\"로 넣어 주세요")
	}
	now, err := io.ReadAll(tr)
	rc.Close()
	if err != nil {
		return err
	}
	if string(now) != was {
		return fmt.Errorf("연 뒤에 파일이 바뀌었습니다. 다시 열어서 고쳐 주세요")
	}
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	nh := &tar.Header{
		Typeflag: tar.TypeReg, Name: path.Base(file), Size: int64(len(text)),
		Mode: h.Mode, Uid: h.Uid, Gid: h.Gid, Uname: h.Uname, Gname: h.Gname, ModTime: time.Now(),
	}
	if err := tw.WriteHeader(nh); err != nil {
		return err
	}
	if _, err := io.WriteString(tw, text); err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return put(ctx, path.Dir(file), &buf)
}
