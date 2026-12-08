package provision

// colima's virtual disks (macOS, also Linux). colima runs the engine in a
// Lima virtual machine whose disks are files under ~/.colima/_lima: they
// grow as images and containers are written, and what is deleted inside
// stays taken on the Mac until the machine is told which blocks are free
// (fstrim). The files are sparse, so that is all shrinking takes: no
// compacting step, and the machine keeps running.

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/soulfactorx/boxforge/internal/clirunner"
)

// ColimaDisk is one colima profile's virtual machine and its disks.
type ColimaDisk struct {
	Profile string   `json:"profile"`
	Status  string   `json:"status"`
	Running bool     `json:"running"`
	Dir     string   `json:"dir"`   // the machine's folder
	Files   []string `json:"files"` // its disk files
	Bytes   int64    `json:"bytes"` // what the files take on the drive
	Max     int64    `json:"max"`   // the disk size colima was given (colima start --disk)
}

// colimaTool is the colima command: BOXFORGE_COLIMA names a stand-in in
// tests. An app opened from the Dock doesn't have Homebrew's folders on
// its PATH, so they are looked in too.
func colimaTool() (string, bool) {
	if p := os.Getenv("BOXFORGE_COLIMA"); p != "" {
		return p, true
	}
	if runtime.GOOS == "windows" {
		return "", false
	}
	if p, err := exec.LookPath("colima"); err == nil {
		return p, true
	}
	for _, p := range []string{"/opt/homebrew/bin/colima", "/usr/local/bin/colima"} {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, true
		}
	}
	return "", false
}

// colimaHome is colima's folder: $COLIMA_HOME, ~/.colima, or (newer
// installs) ~/.config/colima.
func colimaHome() string {
	if h := os.Getenv("COLIMA_HOME"); h != "" {
		return h
	}
	home, _ := os.UserHomeDir()
	old := filepath.Join(home, ".colima")
	if _, err := os.Stat(old); err == nil {
		return old
	}
	if x := os.Getenv("XDG_CONFIG_HOME"); x != "" {
		return filepath.Join(x, "colima")
	}
	return filepath.Join(home, ".config", "colima")
}

// limaName is the Lima machine colima makes for a profile.
func limaName(profile string) string {
	if profile == "" || profile == "default" {
		return "colima"
	}
	return "colima-" + profile
}

func colima(ctx context.Context, args ...string) (string, error) {
	p, ok := colimaTool()
	if !ok {
		return "", fmt.Errorf("colima를 찾지 못했습니다")
	}
	var out strings.Builder
	cmd := exec.CommandContext(ctx, p, args...)
	cmd.Stdout, cmd.Stderr = &out, &out
	clirunner.HideWindow(cmd)
	err := cmd.Run()
	s := strings.TrimSpace(out.String())
	if err != nil && s != "" {
		return s, fmt.Errorf("%s", s)
	}
	return s, err
}

// ColimaDisks lists colima's machines and their disks, largest first.
// Nothing when colima isn't installed, or doesn't answer.
func ColimaDisks(ctx context.Context) []ColimaDisk {
	disks, _ := ListColima(ctx)
	return disks
}

// ListColima is ColimaDisks, with why colima didn't answer: nothing and
// no error when colima isn't installed.
func ListColima(ctx context.Context) ([]ColimaDisk, error) {
	if _, ok := colimaTool(); !ok {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, err := colima(ctx, "list", "--json")
	if err != nil {
		return nil, fmt.Errorf("colima list: %w", err)
	}
	lima := filepath.Join(colimaHome(), "_lima")
	var disks []ColimaDisk
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var e struct {
			Name   string `json:"name"`
			Status string `json:"status"`
			Disk   int64  `json:"disk"`
		}
		if json.Unmarshal([]byte(line), &e) != nil || e.Name == "" {
			continue
		}
		inst := limaName(e.Name)
		d := ColimaDisk{Profile: e.Name, Status: e.Status, Running: strings.EqualFold(e.Status, "running"), Dir: filepath.Join(lima, inst), Max: e.Disk}
		d.Files, d.Bytes = diskFiles(filepath.Join(lima, inst), filepath.Join(lima, "_disks", inst))
		disks = append(disks, d)
	}
	sort.SliceStable(disks, func(i, j int) bool { return disks[i].Bytes > disks[j].Bytes })
	return disks, nil
}

// ColimaInstalled reports whether colima is on this PC.
func ColimaInstalled() bool {
	_, ok := colimaTool()
	return ok
}

// diskFiles is the disk files in a machine's folders and what they take
// on the drive: the machine's own disk (basedisk, diffdisk) and its data
// disk (where the images and containers are).
func diskFiles(dirs ...string) ([]string, int64) {
	files := []string{}
	var total int64
	for _, dir := range dirs {
		_ = filepath.WalkDir(dir, func(p string, e fs.DirEntry, err error) error {
			if err != nil || e.IsDir() {
				return nil
			}
			n := e.Name()
			if !strings.Contains(n, "disk") || strings.HasSuffix(n, ".log") {
				return nil
			}
			if !e.Type().IsRegular() {
				return nil
			}
			size, _ := onDisk(p)
			files = append(files, p)
			total += size
			return nil
		})
	}
	return files, total
}

// CompactColima gives back what was deleted inside a colima machine: it
// tells the machine's disks which blocks are free (fstrim), and the Mac
// frees them in the files. The machine has to be running; it isn't
// stopped.
func CompactColima(ctx context.Context, profile string, say func(string)) (Compacted, error) {
	var res Compacted
	var disk *ColimaDisk
	for _, d := range ColimaDisks(ctx) {
		if d.Profile == profile {
			d := d
			disk = &d
		}
	}
	if disk == nil {
		return res, fmt.Errorf("colima 프로필 %q를 찾지 못했습니다", profile)
	}
	if !disk.Running {
		return res, fmt.Errorf("colima %s가 꺼져 있습니다(%s). 켜져 있어야 줄일 수 있습니다: colima start -p %s 로 켠 뒤 다시 해 보세요", profile, disk.Status, profile)
	}
	res.Before, res.Sparse = disk.Bytes, true
	res.After = res.Before
	say("가상 머신 안에서 지운 파일의 자리를 비우는 중 (fstrim)")
	out, err := colima(ctx, "ssh", "-p", profile, "--", "sudo", "fstrim", "-av")
	res.Trim, res.Trimmed = strings.TrimSpace(out), err == nil
	if err != nil {
		return res, fmt.Errorf("fstrim을 하지 못했습니다: %w", err)
	}
	// The Mac frees the blocks a moment after.
	for i := 0; i < 5; i++ {
		_, res.After = diskFiles(disk.Dir, filepath.Join(filepath.Dir(disk.Dir), "_disks", filepath.Base(disk.Dir)))
		if res.After < res.Before {
			break
		}
		time.Sleep(time.Second)
	}
	return res, nil
}

// ResizeColima gives a colima machine a bigger disk: colima can only grow
// one, and does it as the machine starts (colima start --disk). A running
// machine is stopped first (its containers with it; those with a restart
// policy come back with the engine). say is told each step and what
// colima says.
func ResizeColima(ctx context.Context, profile string, gb int, say func(string)) error {
	var disk *ColimaDisk
	for _, d := range ColimaDisks(ctx) {
		if d.Profile == profile {
			d := d
			disk = &d
		}
	}
	if disk == nil {
		return fmt.Errorf("colima 프로필 %q를 찾지 못했습니다", profile)
	}
	if int64(gb)<<30 <= disk.Max {
		return fmt.Errorf("디스크는 늘릴 수만 있습니다: 지금 최대 크기(%d GB)보다 크게 정해 주세요", disk.Max>>30)
	}
	p, ok := colimaTool()
	if !ok {
		return fmt.Errorf("colima를 찾지 못했습니다")
	}
	if disk.Running {
		say("가상 머신을 멈추는 중 (colima stop)")
		if _, err := colima(ctx, "stop", "-p", profile); err != nil {
			return fmt.Errorf("멈추지 못했습니다: %w", err)
		}
	}
	say(fmt.Sprintf("디스크를 %d GB로 늘려 켜는 중 (colima start --disk %d)", gb, gb))
	var last string
	err := clirunner.Run(ctx, "", nil, p, []string{"start", "-p", profile, "--disk", fmt.Sprint(gb)}, func(l string) {
		last = l
		say(l)
	})
	if err != nil {
		if last != "" {
			return fmt.Errorf("%s", last)
		}
		return err
	}
	return nil
}
