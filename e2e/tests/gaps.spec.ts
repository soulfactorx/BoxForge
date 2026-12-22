import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, closeDetail, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.afterAll(sweep);

test("put a file into a running container and into a volume", async ({ page }) => {
  sh(`docker run -d --name bfe2e-up -v bfe2e-updata:/data ${ALPINE} sleep 1d`);
  const file = join(mkdtempSync(join(tmpdir(), "bfe2e-up-")), "hello.txt");
  writeFileSync(file, "from this device\n");
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "bfe2e-up", exact: true }).click();
  await page.getByRole("tab", { name: "파일" }).click();
  await page.getByTestId("file-srv").getByRole("button").first().click();
  await page.getByTestId("upload-input").setInputFiles(file);
  await expect(page.getByText("올렸습니다: hello.txt → /srv")).toBeVisible();
  await expect(page.getByTestId("file-hello.txt")).toBeVisible();
  expect(sh(`docker exec bfe2e-up cat /srv/hello.txt`)).toBe("from this device");
  await closeDetail(page);

  await go(page, "volumes");
  await page.locator("tr", { hasText: "bfe2e-updata" }).getByRole("button", { name: /파일 보기|내용 보기/ }).click();
  await page.getByTestId("upload-input").setInputFiles(file);
  await expect(page.getByText("올렸습니다: hello.txt → /")).toBeVisible({ timeout: 30_000 });
  expect(sh(`docker exec bfe2e-up cat /data/hello.txt`)).toBe("from this device");
});

test("the files tab stays as it was while another tab is looked at", async ({ page }) => {
  sh(`docker run -d --name bfe2e-stay ${ALPINE} sh -c 'mkdir -p /srv/deep; seq 1 500 > /srv/deep/long.txt; echo one > /srv/deep/note.txt; sleep 1d'`);
  await expect.poll(() => sh(`docker exec bfe2e-stay cat /srv/deep/note.txt`, true)).toBe("one");
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "bfe2e-stay", exact: true }).click();
  const tab = (name: string) => page.getByRole("tab", { name: new RegExp("^" + name) }).first().click({ timeout: 10_000 }); // "터미널 1" with one open
  await tab("파일");
  await page.getByTestId("file-srv").getByRole("button").first().click();
  await page.getByTestId("file-deep").getByRole("button").first().click();
  await expect(page.getByTestId("file-note.txt")).toBeVisible();
  // the folder is kept, and shows what was made in it meanwhile
  await tab("개요");
  await expect(page.getByTestId("file-browser")).toBeHidden();
  sh(`docker exec bfe2e-stay sh -c 'echo x > /srv/deep/new.txt; echo two > /srv/deep/note.txt'`);
  await tab("파일");
  await expect(page.getByTestId("file-new.txt")).toBeVisible();
  // a file only read is kept open, and read again
  await page.getByTestId("file-note.txt").getByRole("button").first().click();
  await expect(page.getByLabel("파일 내용 (읽기 전용)")).toHaveValue("two\n");
  await tab("로그");
  sh(`docker exec bfe2e-stay sh -c 'echo three > /srv/deep/note.txt'`);
  await tab("파일");
  await expect(page.getByLabel("파일 내용 (읽기 전용)")).toHaveValue("three\n");
  // one being edited: what is typed, the search and the place in it stay
  await page.getByRole("button", { name: "목록으로" }).click();
  await page.getByTestId("file-long.txt").getByRole("button").first().click();
  await page.getByRole("button", { name: "고치기" }).click();
  const box = page.getByLabel("파일 내용", { exact: true });
  await box.press("Control+Home");
  await page.keyboard.type("typed ");
  await page.keyboard.press("Control+f");
  await page.getByLabel("찾을 글").fill("typed");
  await box.evaluate((t) => (t.scrollTop = 3000));
  const tops = () => box.evaluate((t) => [t.scrollTop, t.parentElement!.querySelector("pre")!.scrollTop]);
  await expect.poll(tops).toEqual([3000, 3000]);
  for (const other of ["터미널", "프로세스", "원본"]) {
    await tab(other);
    await expect(box).toBeHidden();
    await tab("파일");
    await expect(box).toHaveValue(/^typed 1\n/);
    await expect(page.getByLabel("찾을 글")).toHaveValue("typed");
    expect(await tops()).toEqual([3000, 3000]);
  }
  // back and forth, each tab is there once, and only when it is looked at
  const terms = page.getByTestId("detail").getByRole("button", { name: /새 터미널/ });
  for (let i = 0; i < 4; i++) {
    await tab("터미널");
    await expect(terms).toHaveCount(1);
    await expect(page.getByTestId("detail").locator(".xterm")).toHaveCount(1);
    await tab("파일");
    await expect(box).toBeVisible();
    await expect(terms).toHaveCount(0);
    await expect(page.getByTestId("file-browser")).toHaveCount(1);
  }
  await box.press("Control+s");
  await expect(page.getByTestId("file-note")).toContainText("고친 내용을 저장했습니다");
  expect(sh(`docker exec bfe2e-stay head -n 1 /srv/deep/long.txt`)).toBe("typed 1");
});

test("edit a text file in a container, running or stopped, and in a volume", async ({ page }) => {
  sh(`docker rm -f bfe2e-ed; docker volume rm -f bfe2e-eddata`, true);
  sh(`docker run -d --name bfe2e-ed -v bfe2e-eddata:/data ${ALPINE} sh -c "[ -f /etc/app.conf ] || { printf 'port=1\\n' > /etc/app.conf; chmod 640 /etc/app.conf; chown nobody /etc/app.conf; echo v1 > /data/v.txt; }; sleep 1d"`);
  await expect.poll(() => sh(`docker exec bfe2e-ed cat /data/v.txt`, true)).toBe("v1");
  const errors = await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "bfe2e-ed", exact: true }).click();
  await page.getByRole("tab", { name: "파일" }).click();
  await page.getByTestId("file-etc").getByRole("button").first().click();
  await page.getByTestId("file-app.conf").getByRole("button").first().click();
  await expect(page.getByTestId("file-text")).toContainText("port=1");
  await page.getByRole("button", { name: "고치기" }).click();
  await page.getByLabel("파일 내용").fill("port=2\n");
  await page.getByRole("button", { name: "저장 (Ctrl+S)" }).click();
  await expect(page.getByText("고친 내용을 저장했습니다: /etc/app.conf")).toBeVisible();
  await expect(page.getByTestId("cli")).toContainText("docker cp ./app.conf bfe2e-ed:/etc/app.conf");
  await expect(page.getByTestId("file-text")).toContainText("port=2");
  expect(sh(`docker exec bfe2e-ed cat /etc/app.conf`)).toBe("port=2");
  // its permissions and owner stay
  expect(sh(`docker exec bfe2e-ed stat -c '%a %U' /etc/app.conf`)).toBe("640 nobody");

  // changed meanwhile by something else: nothing is written over it
  await page.getByRole("button", { name: "고치기" }).click();
  sh(`docker exec bfe2e-ed sh -c "echo port=9 > /etc/app.conf"`);
  await page.getByLabel("파일 내용").fill("port=3\n");
  await page.keyboard.press("Control+s");
  await expect(page.getByText("연 뒤에 파일이 바뀌었습니다")).toBeVisible();
  expect(sh(`docker exec bfe2e-ed cat /etc/app.conf`)).toBe("port=9");
  await page.getByRole("button", { name: "취소" }).click();
  await closeDetail(page);

  // a stopped container
  sh(`docker stop -t 0 bfe2e-ed`);
  await page.getByRole("button", { name: "bfe2e-ed", exact: true }).click();
  await page.getByRole("tab", { name: "파일" }).click();
  await page.getByTestId("file-etc").getByRole("button").first().click();
  await page.getByTestId("file-app.conf").getByRole("button").first().click();
  await expect(page.getByTestId("file-text")).toContainText("port=9");
  await page.getByRole("button", { name: "고치기" }).click();
  await page.getByLabel("파일 내용").fill("port=4\n");
  await page.getByRole("button", { name: "저장 (Ctrl+S)" }).click();
  await expect(page.getByText("고친 내용을 저장했습니다: /etc/app.conf")).toBeVisible();
  // the list is read again, not from an old copy
  await page.getByRole("button", { name: "목록으로" }).click();
  await page.getByTestId("file-app.conf").getByRole("button").first().click();
  await expect(page.getByTestId("file-text")).toContainText("port=4");
  await closeDetail(page);
  sh(`docker start bfe2e-ed`);
  expect(sh(`docker exec bfe2e-ed cat /etc/app.conf`)).toBe("port=4");

  // a volume
  await go(page, "volumes");
  await page.locator("tr", { hasText: "bfe2e-eddata" }).getByRole("button", { name: /파일 보기|내용 보기/ }).click();
  await page.getByTestId("file-v.txt").getByRole("button").first().click({ timeout: 30_000 });
  await expect(page.getByTestId("file-text")).toContainText("v1");
  await page.getByRole("button", { name: "고치기" }).click();
  await page.getByLabel("파일 내용").fill("v2\n");
  await page.getByRole("button", { name: "저장 (Ctrl+S)" }).click();
  await expect(page.getByText("고친 내용을 저장했습니다: /v.txt")).toBeVisible({ timeout: 30_000 });
  expect(sh(`docker exec bfe2e-ed cat /data/v.txt`)).toBe("v2");
  expect(errors).toEqual([]);
});

test("delete a file or a folder in a container and in a volume, after saying what goes", async ({ page }) => {
  sh(`docker rm -f bfe2e-del; docker volume rm -f bfe2e-deldata`, true);
  sh(`docker run -d --name bfe2e-del -v bfe2e-deldata:/data ${ALPINE} sh -c "mkdir -p /srv/old/sub && echo x > /srv/old/sub/a && echo y > /srv/gone.txt && echo z > /data/v.txt && sleep 1d"`);
  await expect.poll(() => sh(`docker exec bfe2e-del cat /data/v.txt`, true)).toBe("z");
  const errors = await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "bfe2e-del", exact: true }).click();
  await page.getByRole("tab", { name: "파일" }).click();
  await page.getByTestId("file-srv").getByRole("button").first().click();
  // a file, from its row
  await page.getByTestId("file-gone.txt").getByRole("button", { name: "지우기" }).click();
  let dlg = page.getByRole("dialog");
  await expect(dlg).toContainText("/srv/gone.txt가 지워지고 되돌릴 수 없습니다.");
  await dlg.getByRole("button", { name: "지우기" }).click();
  await expect(page.getByText("지웠습니다: /srv/gone.txt")).toBeVisible();
  await expect(page.getByTestId("file-gone.txt")).toBeHidden();
  // a folder with all in it; cancelled first
  await page.getByTestId("file-old").getByRole("button", { name: "지우기" }).click();
  await expect(dlg).toContainText("폴더 /srv/old와 그 안의 모든 파일 · 폴더가 지워지고");
  await dlg.getByRole("button", { name: "취소" }).click();
  expect(sh(`docker exec bfe2e-del cat /srv/old/sub/a`)).toBe("x");
  await page.getByTestId("file-old").getByRole("button", { name: "지우기" }).click();
  await dlg.getByRole("button", { name: "지우기" }).click();
  await expect(page.getByTestId("file-old")).toBeHidden();
  expect(sh(`docker exec bfe2e-del ls /srv`)).toBe("");
  await closeDetail(page);

  // a volume's file, from the file opened
  await go(page, "volumes");
  await page.locator("tr", { hasText: "bfe2e-deldata" }).getByRole("button", { name: /파일 보기|내용 보기/ }).click();
  await page.getByTestId("file-v.txt").getByRole("button").first().click({ timeout: 30_000 });
  await expect(page.getByTestId("file-text")).toContainText("z");
  await page.getByRole("button", { name: "지우기" }).click();
  dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "지우기" }).click();
  await expect(page.getByText("지웠습니다: /v.txt")).toBeVisible({ timeout: 30_000 });
  expect(sh(`docker exec bfe2e-del ls /data`)).toBe("");
  expect(errors).toEqual([]);
});

test("remaking fails on a port in use: docker's own reason is shown and the old container is back", async ({ page }) => {
  sh(`docker rm -f bfe2e-clash bfe2e-blocker`, true);
  sh(`docker run -d --name bfe2e-blocker -p 18094:80 ${ALPINE} sleep 1d`);
  sh(`docker run -d --name bfe2e-clash -p 18093:80 --hostname first ${ALPINE} sleep 1d`);
  await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-clash" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "설정 바꿔 다시 만들기" }).click();
  const dlg = page.getByRole("dialog");
  const options = dlg.getByRole("textbox", { name: "추가 옵션" });
  await expect(options).toHaveValue(/--hostname first/);
  // made by the docker command (the options changed), on a port taken
  await options.fill((await options.inputValue()).replace("--hostname first", "--hostname second"));
  await dlg.getByRole("textbox", { name: "포트 1: 내 PC 포트" }).fill("18094");
  await dlg.getByRole("button", { name: "지우고 다시 만들기" }).click();
  const alert = dlg.getByRole("alert");
  await expect(alert).toContainText(/port is already allocated|address already in use/, { timeout: 60_000 });
  await expect(alert).toContainText("18094번 포트를 이미 다른 프로그램이나 컨테이너가 쓰고 있습니다");
  await expect(alert).toContainText("원래 컨테이너는 그대로 되돌려 두었습니다.");
  await expect(alert).not.toContainText("--help");
  expect(sh(`docker inspect bfe2e-clash --format '{{.State.Status}} {{.Config.Hostname}}'`)).toBe("running first");
});

test("change a running container's limits without remaking it", async ({ page }) => {
  const id = sh(`docker inspect bfe2e-up --format '{{.Id}}'`);
  await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-up" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "자원 제한 바꾸기" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("메모리 (MB)").fill("128");
  await dlg.getByLabel("CPU (코어 수)").fill("0.5");
  await expect(dlg.locator("code")).toContainText("docker update --memory 128m --memory-swap 256m --cpus 0.5 bfe2e-up");
  await dlg.getByRole("button", { name: "바꾸기" }).click();
  await expect(dlg).toBeHidden();
  expect(sh(`docker inspect bfe2e-up --format '{{.Id}} {{.HostConfig.Memory}} {{.HostConfig.NanoCpus}}'`)).toBe(`${id} ${128 << 20} 500000000`);
  await page.getByRole("button", { name: "bfe2e-up", exact: true }).click();
  await expect(page.getByText("메모리 128MB · CPU 0.5코어")).toBeVisible();
});

test("health is shown, and a failure is announced", async ({ page }) => {
  sh(`docker run -d --name bfe2e-sick --health-cmd 'exit 1' --health-interval 1s --health-retries 1 ${ALPINE} sleep 1d`);
  sh(`docker run -d --name bfe2e-dies ${ALPINE} sh -c 'sleep 6; exit 3'`);
  await open(page);
  await go(page, "containers");
  await expect(page.locator("tr", { hasText: "bfe2e-sick" }).getByTestId("health")).toHaveText("이상", { timeout: 30_000 });
  const alerts = page.getByTestId("alerts");
  await expect(alerts).toContainText("bfe2e-dies", { timeout: 30_000 });
  await expect(alerts).toContainText("종료 코드 3");
  await alerts.getByRole("button", { name: /bfe2e-dies/ }).click();
  await expect(page.getByTestId("why")).toContainText("종료 코드 3");
});

test("a container stopped on request is not announced, though its program returns its own code", async ({ page }) => {
  // The program answers the stop signal with exit 3, as many do.
  sh(`docker run -d --name bfe2e-polite ${ALPINE} sh -c 'trap "exit 3" TERM; while true; do sleep 0.2; done'`);
  sh(`docker run -d --name bfe2e-later ${ALPINE} sh -c 'sleep 8; exit 4'`);
  await open(page);
  await go(page, "containers");
  await expect(page.locator("tr", { hasText: "bfe2e-polite" })).toBeVisible({ timeout: 30_000 });
  // Stopped from a terminal: the engine reports the stop.
  sh(`docker stop bfe2e-polite`);
  expect(sh(`docker inspect bfe2e-polite --format '{{.State.ExitCode}}'`)).toBe("3");
  // One that fails on its own afterwards is still announced, and only that one.
  const alerts = page.getByTestId("alerts");
  await expect(alerts).toContainText("bfe2e-later", { timeout: 30_000 });
  await expect(alerts).not.toContainText("bfe2e-polite");
});

test("a container that ends by itself with 0 is a green note, not a failure, also one run with --rm (soulfactorx/BoxForge#2)", async ({ page }) => {
  // --rm: dead for a moment while the engine removes it, its code not in the list.
  sh(`docker run -d --rm --name bfe2e-done-rm ${ALPINE} sh -c 'sleep 8; dd if=/dev/zero of=/big bs=1M count=100 2>/dev/null; exit 0'`);
  sh(`docker run -d --name bfe2e-done ${ALPINE} sh -c 'sleep 8; exit 0'`);
  const badName = "bfe2e-bad-rm-with-a-name-so-long-that-it-does-not-fit-on-one-line-of-the-note";
  sh(`docker run -d --rm --name ${badName} ${ALPINE} sh -c 'sleep 8; dd if=/dev/zero of=/big bs=1M count=100 2>/dev/null; exit 5'`);
  // Asked to stop, it ends with 0 too: nothing to say.
  sh(`docker run -d --name bfe2e-asked ${ALPINE} sh -c 'trap "exit 0" TERM; while true; do sleep 0.2; done'`);
  await open(page);
  await go(page, "containers");
  await expect(page.locator("tr", { hasText: "bfe2e-asked" })).toBeVisible({ timeout: 30_000 });
  sh(`docker stop bfe2e-asked`);
  const alerts = page.getByTestId("alerts");
  const done = alerts.locator(".alert", { has: page.getByText("bfe2e-done", { exact: true }) });
  await expect(done).toHaveAttribute("data-kind", "ok", { timeout: 30_000 });
  await expect(done).toContainText("정상적으로 끝났습니다 (종료 코드 0)");
  const rm = alerts.locator(".alert", { has: page.getByText("bfe2e-done-rm", { exact: true }) });
  await expect(rm).toHaveAttribute("data-kind", "ok", { timeout: 30_000 });
  await expect(rm).toContainText("(--rm)");
  const bad = alerts.locator(".alert", { has: page.getByText(badName, { exact: true }) });
  await expect(bad).toHaveAttribute("data-kind", "fail", { timeout: 30_000 });
  await expect(bad).toContainText("실패로 멈췄습니다 (종료 코드 5)");
  await expect(alerts).not.toContainText("bfe2e-asked");
  // The note opens the logs.
  await done.locator(".alert-body").click();
  await expect(page.getByTestId("detail").getByRole("tab", { name: "로그" })).toHaveAttribute("aria-selected", "true");
  // However long its text, the whole note is in the window and can be closed.
  const close = bad.getByRole("button", { name: "알림 닫기" });
  const width = page.viewportSize()!.width;
  for (const part of [bad, close]) {
    const b = (await part.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(width);
  }
  await page.screenshot({ path: "test-results/alert.png" });
  await close.click();
  await expect(bad).toHaveCount(0);
});

test("images BoxForge left behind can be cleared from home", async ({ page }) => {
  // An image of its own, as a cut-short copy leaves: nothing uses it.
  sh(`docker create --name bfe2e-left ${ALPINE} true`);
  sh(`docker commit bfe2e-left boxforge-copy/bfe2e:left`);
  sh(`docker rm bfe2e-left`);
  await open(page);
  const box = page.getByTestId("leftovers");
  await expect(box).toContainText("1개", { timeout: 30_000 });
  await box.getByRole("button", { name: "지우기" }).click();
  await expect(page.getByRole("dialog")).toContainText("boxforge-copy/bfe2e:left");
  await page.getByRole("dialog").getByRole("button", { name: "지우기" }).click();
  await expect(box).toHaveCount(0, { timeout: 30_000 });
  expect(sh(`docker image inspect boxforge-copy/bfe2e:left --format ok`, true)).toContain("ERR");
});

test("company certificates: the ones added are listed; one saved though the engine's restart failed says so", async ({ page }) => {
  let added = false;
  await page.route("**/api/call/TrustedCertificates", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ result: added ? [{ id: "ab12", name: "Company Root CA", issuer: "Company Root CA", expires: "2030-01-01T00:00:00Z" }] : [] }),
    }),
  );
  // Saved, and its engine's part failed (an engine that didn't start again in time).
  await page.route("**/api/call/TrustCertificate", (r) => {
    added = true;
    r.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ error: "인증서는 저장했습니다(AI 에이전트 상자 · Kubernetes 클러스터에 들어갑니다). 엔진(WSL)에 넣고 엔진을 다시 켜는 중에 실패했습니다: exit status 2" }),
    });
  });
  await open(page);
  await go(page, "settings");
  await expect(page.getByText("추가한 사내 인증서가 없습니다.")).toBeVisible();
  await page.getByRole("button", { name: "인증서 추가" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("인증서 파일 경로").fill("/tmp/company-root.crt");
  await d.getByRole("button", { name: "추가", exact: true }).click();
  await expect(d).toHaveCount(0);
  await expect(page.getByText(/인증서는 저장했습니다\(AI 에이전트 상자/).first()).toBeVisible();
  await expect(page.getByTestId("trusted-certs")).toContainText("Company Root CA");
  // A failure that saved nothing stays in the dialog, said there.
  await page.unroute("**/api/call/TrustCertificate");
  await page.route("**/api/call/TrustCertificate", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ error: "this is not a certificate in PEM form" }) }));
  await page.getByRole("button", { name: "인증서 추가" }).click();
  await page.getByRole("dialog").getByLabel("인증서 파일 경로").fill("/tmp/not-a-cert.txt");
  await page.getByRole("dialog").getByRole("button", { name: "추가", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("not a certificate");
});

// An engine with no small image (a Mac's colima with only Oracle's): the
// helper image is fetched first, said so, and then the list comes.
test("looking inside a volume fetches the helper image first when the engine has none", async ({ page }) => {
  sh(`docker volume create bfe2e-helper`);
  sh(`docker run --rm -v bfe2e-helper:/v ${ALPINE} sh -c "echo x > /v/inside.txt"`);
  let pulled = 0;
  await page.route("**/api/call/VolumeHelperMissing", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ result: pulled === 0 }) }));
  await page.route("**/api/call/PullVolumeHelper", async (r) => {
    await new Promise((ok) => setTimeout(ok, 800));
    pulled++;
    r.fulfill({ contentType: "application/json", body: JSON.stringify({ result: "busybox:latest" }) });
  });
  await open(page);
  await go(page, "volumes");
  await page.locator("tr", { hasText: "bfe2e-helper" }).getByRole("button", { name: /파일 보기|내용 보기/ }).click();
  const note = page.getByTestId("volume-helper");
  await expect(note).toContainText("작은 도우미 이미지(busybox, 약 2MB)가 필요한데 이 엔진에 없어서 받고 있습니다");
  await expect(page.getByTestId("cli")).toContainText("docker pull busybox");
  await expect(note).toContainText("도우미 이미지 busybox:latest를 받았습니다");
  await expect(page.getByTestId("file-inside.txt")).toBeVisible();
  expect(pulled).toBe(1);
  await page.keyboard.press("Escape");
  sh(`docker volume rm -f bfe2e-helper`, true);
});
