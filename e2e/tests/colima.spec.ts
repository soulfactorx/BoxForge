import { expect, test } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// colima's virtual disks (macOS). There is no Mac here: a stand-in colima
// lists two profiles and, asked for fstrim, shrinks the data disk file as
// the Mac would; the app reads the disk files from a colima folder made
// here.
test.describe.configure({ mode: "serial" });
const port = 34193;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), "bfe2e-colima-"));
const calls = join(dir, "colima-calls");
const home = join(dir, "colima-home");
const data = join(home, "_lima", "_disks", "colima", "datadisk");
let server: ChildProcess;

test.beforeAll(async () => {
  mkdirSync(join(home, "_lima", "_disks", "colima"), { recursive: true });
  mkdirSync(join(home, "_lima", "colima"), { recursive: true });
  mkdirSync(join(home, "_lima", "colima-work"), { recursive: true });
  execFileSync("fallocate", ["-l", "60M", data]);
  execFileSync("fallocate", ["-l", "10M", join(home, "_lima", "colima", "diffdisk")]);
  execFileSync("fallocate", ["-l", "5M", join(home, "_lima", "colima-work", "diffdisk")]);
  const colima = join(dir, "colima");
  writeFileSync(
    colima,
    `#!/bin/sh
echo "$*" >> ${calls}
case "$1" in
  list) echo '{"name":"default","status":"Running","arch":"aarch64","cpus":2,"memory":2147483648,"disk":107374182400,"runtime":"docker"}'
        echo '{"name":"work","status":"Stopped","arch":"aarch64","cpus":2,"memory":2147483648,"disk":64424509440,"runtime":"docker"}' ;;
  stop|start) ;;
  ssh) rm -f ${data}; fallocate -l 20M ${data}; echo "/mnt/lima-colima: 40 MiB (41943040 bytes) trimmed on /dev/vdb" ;;
esac
`,
  );
  chmodSync(colima, 0o755);
  const bin = join(__dirname, "..", ".bin", "devserver");
  execFileSync("go", ["build", "-o", bin, "../cmd/devserver"], { stdio: "inherit" });
  server = spawn(bin, ["-port", String(port), "-dist", "../frontend/dist"], {
    env: { ...process.env, XDG_CONFIG_HOME: join(dir, "config"), BOXFORGE_COLIMA: colima, COLIMA_HOME: home },
    stdio: "ignore",
  });
  for (let i = 0; i < 180; i++) {
    try {
      await fetch(base, { signal: AbortSignal.timeout(1000) });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});
test.afterAll(() => server?.kill());

test("a colima disk gives back what was deleted inside, the machine kept running", async ({ page }) => {
  await page.goto(base);
  await page.getByTestId("nav-settings").click();
  const panel = page.getByTestId("colima-disks");
  const def = panel.getByTestId("colima-disk-default");
  await expect(def).toContainText("70.0 MB");
  await expect(def).toContainText("최대 100 GB");
  await expect(def).toContainText("켜짐");
  const work = panel.getByTestId("colima-disk-work");
  await expect(work).toContainText("꺼짐");
  await expect(work.getByRole("button", { name: "줄이기" })).toBeDisabled();

  await def.getByRole("button", { name: "줄이기" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg).toContainText("멈추지 않습니다");
  await dlg.getByRole("button", { name: "줄이기" }).click();
  const result = page.getByTestId("colima-compact-result");
  await expect(result).toContainText("70.0 MB → 30.0 MB", { timeout: 30_000 });
  await expect(result).toContainText("fstrim: /mnt/lima-colima: 40 MiB");
  await expect(page.getByTestId("cli")).toContainText("colima ssh -p default -- sudo fstrim -av");
  await expect(def).toContainText("30.0 MB");
  const said = readFileSync(calls, "utf8");
  expect(said).toContain("ssh -p default -- sudo fstrim -av");
  expect(said).not.toContain("stop");
  expect(existsSync(data)).toBe(true);
});

test("a colima disk's maximum size is grown: stopped, started again with --disk", async ({ page }) => {
  await page.goto(base);
  await page.getByTestId("nav-settings").click();
  const def = page.getByTestId("colima-disks").getByTestId("colima-disk-default");
  await def.getByRole("button", { name: "최대 크기 바꾸기" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg).toContainText("늘릴 수만");
  await dlg.getByLabel("새 최대 크기 (GB)").fill("50");
  await expect(dlg.getByRole("button", { name: "멈추고 늘리기" })).toBeDisabled();
  await dlg.getByLabel("새 최대 크기 (GB)").fill("150");
  await dlg.getByRole("button", { name: "멈추고 늘리기" }).click();
  await expect(page.getByTestId("colima-grown")).toContainText("150 GB", { timeout: 30_000 });
  await expect(page.getByTestId("cli")).toContainText("colima stop -p default && colima start -p default --disk 150");
  const said = readFileSync(calls, "utf8");
  expect(said).toContain("stop -p default\nstart -p default --disk 150");
});
