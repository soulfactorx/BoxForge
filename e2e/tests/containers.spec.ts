import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, closeDetail, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.afterAll(sweep);

test("run a container from the form, then look inside it", async ({ page }) => {
  const errors = await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-one");
  await dlg.getByRole("button", { name: "추가" }).nth(1).click();
  await dlg.getByPlaceholder("볼륨 이름 또는 폴더").fill("bfe2e-data");
  await dlg.getByPlaceholder("컨테이너 안 경로").fill("/data");
  await dlg.getByRole("button", { name: "추가" }).nth(2).click();
  await dlg.getByPlaceholder("이름").last().fill("MODE");
  await dlg.getByPlaceholder("값").last().fill("first");
  await dlg.getByPlaceholder("비워 두면 이미지에 정해진 대로 실행합니다").fill('sh -c "echo ready-$MODE; echo kept > /data/k.txt; sleep 1d"');
  const cli = await dlg.getByTestId("run-cli").innerText();
  expect(cli).toContain("docker run -d --name bfe2e-one -v bfe2e-data:/data -e MODE=first");
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await expect.poll(() => sh(`docker inspect bfe2e-one --format '{{.State.Status}}'`, true)).toBe("running");

  // the detail opens on its logs
  await expect(page.getByTestId("logs")).toContainText("ready-first");
  await page.getByRole("tab", { name: "파일" }).click();
  await page.getByTestId("file-data").getByRole("button").first().click();
  await page.getByTestId("file-k.txt").getByRole("button").first().click();
  await expect(page.getByTestId("file-text")).toContainText("kept");
  await page.getByRole("tab", { name: "터미널" }).click();
  await page.locator(".xterm").first().click();
  await page.waitForTimeout(1500);
  await page.keyboard.type("echo t-$((6*7))\n");
  await expect(page.locator(".xterm-rows").first()).toContainText("t-42");
  await closeDetail(page);
  expect(errors).toEqual([]);
});

test("a folder from this PC, with one path in it left as the image has it (-v without a colon)", async ({ page }) => {
  const host = mkdtempSync(join(tmpdir(), "bfe2e-keep-"));
  writeFileSync(join(host, "mine.txt"), "from the PC");
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-keep");
  await dlg.getByRole("button", { name: "추가" }).nth(1).click();
  await dlg.getByPlaceholder("볼륨 이름 또는 폴더").fill(host);
  await dlg.getByPlaceholder("컨테이너 안 경로").fill("/etc/apk");
  await dlg.getByRole("button", { name: "추가" }).nth(1).click();
  await dlg.getByPlaceholder("컨테이너 안 경로").last().fill("/etc/apk/keys");
  await dlg.getByPlaceholder("비워 두면 이미지에 정해진 대로 실행합니다").fill("sleep 1d");
  await expect(dlg.getByTestId("run-cli")).toContainText(`-v ${host}:/etc/apk -v /etc/apk/keys `);
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await expect.poll(() => sh(`docker inspect bfe2e-keep --format '{{.State.Status}}'`, true)).toBe("running");
  // the PC's folder is there, and inside it the image's own keys
  expect(sh(`docker exec bfe2e-keep cat /etc/apk/mine.txt`)).toBe("from the PC");
  expect(sh(`docker exec bfe2e-keep ls /etc/apk/keys`)).toMatch(/\.pub/);
  expect(sh(`docker inspect bfe2e-keep --format '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}'`)).toContain("volume:/etc/apk/keys");
  await closeDetail(page);
  sh(`docker rm -fv bfe2e-keep`);
});

test("a base image is kept running with a terminal", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-shell");
  await expect(dlg.getByTestId("shell-note")).toBeVisible();
  await expect(dlg.getByTestId("run-cli")).toContainText("docker run -dit");
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await page.waitForTimeout(3000);
  expect(sh(`docker inspect bfe2e-shell --format '{{.State.Status}}'`)).toBe("running");
});

test("more docker run options are typed or picked and go into the container", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-opts");
  await dlg.getByPlaceholder("비워 두면 이미지에 정해진 대로 실행합니다").fill("sleep 1d");
  const options = dlg.getByRole("textbox", { name: "추가 옵션" });
  // the image belongs in its own field
  await options.fill("alpine");
  await expect(dlg.getByText("추가 옵션은 - 또는 --로 시작해야 합니다", { exact: false })).toBeVisible();
  await expect(dlg.getByRole("button", { name: "실행", exact: true })).toBeDisabled();
  await options.fill('--hostname bfe2e-host --label "note=two words"');
  await dlg.getByRole("button", { name: "--memory 2g" }).click();
  await expect(options).toHaveValue('--hostname bfe2e-host --label "note=two words" --memory 2g');
  await expect(dlg.getByTestId("run-cli")).toContainText(`--hostname bfe2e-host --label 'note=two words' --memory 2g ${ALPINE} sleep 1d`);
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await expect.poll(() => sh(`docker inspect bfe2e-opts --format '{{.State.Status}}'`, true)).toBe("running");
  expect(sh(`docker inspect bfe2e-opts --format '{{.Config.Hostname}} {{.HostConfig.Memory}} {{index .Config.Labels "note"}}'`)).toBe("bfe2e-host 2147483648 two words");
  await expect(page.getByTestId("detail")).toBeVisible();
  await closeDetail(page);
});

test("remade with more options, a container keeps what the form doesn't show, its place on its networks too", async ({ page }) => {
  sh(`docker network create --subnet 172.31.77.0/24 bfe2e-keepnet && docker network create bfe2e-keepnet2`);
  sh(`docker run -d --name bfe2e-keep --network name=bfe2e-keepnet,alias=lic,ip=172.31.77.7,mac-address=02:42:ac:1f:4d:07 --network name=bfe2e-keepnet2,alias=web --hostname keep-host --memory 1g --cap-add NET_ADMIN ${ALPINE} sleep 1d`);
  await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-keep" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "설정 바꿔 다시 만들기" }).click();
  const dlg = page.getByRole("dialog");
  // what is kept is filled into the more options, to be changed or taken out
  const options = dlg.getByRole("textbox", { name: "추가 옵션" });
  const kept =
    "--network name=bfe2e-keepnet,alias=lic,ip=172.31.77.7,mac-address=02:42:ac:1f:4d:07 --network name=bfe2e-keepnet2,alias=web --hostname keep-host --cap-add CAP_NET_ADMIN --memory 1073741824b";
  await expect(options).toHaveValue(kept);
  await expect(dlg.getByTestId("kept-note")).toBeVisible();
  // the networks are said there, so the form's is set aside
  await expect(dlg.getByLabel("네트워크")).toBeDisabled();
  await expect(dlg.getByTestId("run-cli")).toContainText(`docker rm -f bfe2e-keep && docker run -d --name bfe2e-keep ${kept} ${ALPINE} sleep 1d`);
  await options.fill(kept.replace(" --cap-add CAP_NET_ADMIN", "").replace("--memory 1073741824b", "--memory 512m --cpus 1"));
  await expect(dlg.getByTestId("run-cli")).toContainText(`--hostname keep-host --memory 512m --cpus 1 ${ALPINE} sleep 1d`);
  const before = sh(`docker inspect bfe2e-keep --format '{{.Id}}'`);
  await dlg.getByRole("button", { name: "지우고 다시 만들기" }).click();
  await expect(dlg).toBeHidden({ timeout: 60_000 });
  expect(sh(`docker inspect bfe2e-keep --format '{{.Id}}'`)).not.toBe(before);
  // made as written: kept, changed, and taken out
  expect(sh(`docker inspect bfe2e-keep --format '{{.State.Status}} {{.Config.Hostname}} {{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.CapAdd}}'`)).toBe(
    "running keep-host 536870912 1000000000 <no value>",
  );
  expect(sh(`docker inspect bfe2e-keep --format '{{with index .NetworkSettings.Networks "bfe2e-keepnet"}}{{.IPAddress}} {{.MacAddress}} {{.Aliases}}{{end}} {{with index .NetworkSettings.Networks "bfe2e-keepnet2"}}{{.Aliases}}{{end}}'`)).toBe(
    "172.31.77.7 02:42:ac:1f:4d:07 [lic] [web]",
  );
  // the one set aside is gone
  expect(sh(`docker ps -a --format '{{.Names}}' --filter name=bfe2e-keep-old`)).toBe("");
});

test("after remaking, the log tab shows the new container's output as it comes", async ({ page }) => {
  sh(`docker run -d --name bfe2e-relog --hostname h1 ${ALPINE} sh -c 'i=0; while true; do i=$((i+1)); echo tick-$i; sleep 1; done'`);
  await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-relog" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "설정 바꿔 다시 만들기" }).click();
  const dlg = page.getByRole("dialog");
  const options = dlg.getByRole("textbox", { name: "추가 옵션" });
  await expect(options).toHaveValue(/--hostname h1/);
  await options.fill("--hostname h2");
  await dlg.getByRole("button", { name: "지우고 다시 만들기" }).click();
  await expect(dlg).toBeHidden({ timeout: 60_000 });
  // without going to another tab and back
  await expect(page.getByTestId("logs")).toContainText("tick-3", { timeout: 15_000 });
  await expect(page.getByTestId("logs")).toContainText("tick-6", { timeout: 15_000 });
  await closeDetail(page);
});

test("a pasted docker run keeps the flags without a field as more options", async ({ page }) => {
  await open(page);
  // Ctrl+K may come before the screen listens for it: pressed again until the box is there
  const box = page.getByLabel("찾을 이름이나 docker run 명령");
  await expect(async () => {
    if (!(await box.isVisible())) await page.keyboard.press("Control+k");
    await expect(box).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await box.fill(`docker run -it --rm --name bfe2e-pasted --network host -v /srv:/srv:ro -p 8080:80 --memory=2g --cap-add NET_ADMIN ${ALPINE} sh`);
  await page.getByText(`실행 창에서 열기: ${ALPINE}`).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("textbox", { name: "추가 옵션" })).toHaveValue("--rm -v /srv:/srv:ro --memory 2g --cap-add NET_ADMIN");
  await expect(dlg.getByLabel("네트워크")).toHaveValue("host");
  await expect(dlg.getByRole("checkbox", { name: "터미널을 연 채로 켜 두기" })).toBeChecked();
  await expect(dlg.getByTestId("run-cli")).toContainText(`docker run -dit --network host --name bfe2e-pasted -p 8080:80 --rm -v /srv:/srv:ro --memory 2g --cap-add NET_ADMIN ${ALPINE} sh`);
  await dlg.getByRole("button", { name: "취소" }).click();
});

test("change settings by remaking the container, keeping its data", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-one" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "설정 바꿔 다시 만들기" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByTestId("run-cli")).toContainText("-e MODE=first");
  await dlg.getByLabel("환경변수 1: 값").fill("second");
  const before = sh(`docker inspect bfe2e-one --format '{{.Id}}'`);
  await dlg.getByRole("button", { name: "지우고 다시 만들기" }).click();
  await expect(dlg).toBeHidden({ timeout: 60_000 });
  expect(sh(`docker inspect bfe2e-one --format '{{.Id}}'`)).not.toBe(before);
  expect(sh(`docker exec bfe2e-one sh -c 'echo $MODE; cat /data/k.txt'`)).toBe("second\nkept");
});

test("processes, log levels and editing the environment from the detail", async ({ page }) => {
  sh(`docker run -d --name bfe2e-lv ${ALPINE} sh -c 'echo "level=info started"; echo "ERROR disk full"; echo "WARN slow"; sleep 1d'`);
  await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-lv" }).getByRole("button", { name: "bfe2e-lv" }).first().click();
  await page.getByRole("tab", { name: "로그" }).click();
  await expect(page.getByTestId("logs")).toContainText("ERROR disk full");
  const levels = page.getByRole("group", { name: "로그 수준" });
  await levels.getByRole("button", { name: /오류/ }).click();
  await expect(page.getByTestId("logs")).toContainText("ERROR disk full");
  await expect(page.getByTestId("logs")).not.toContainText("WARN slow");
  await levels.getByRole("button", { name: /전체/ }).click();
  await expect(page.getByTestId("logs")).toContainText("WARN slow");

  await page.getByRole("tab", { name: "프로세스" }).click();
  await expect(page.getByTestId("processes")).toContainText("sleep");

  await page.getByRole("tab", { name: "개요" }).click();
  await page.getByRole("button", { name: "고치기" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("button", { name: "지우고 다시 만들기" })).toBeVisible();
  await dlg.getByRole("button", { name: "취소" }).click();
  await closeDetail(page);
  sh(`docker rm -f bfe2e-lv`, true);
});

test("rename, stop and delete", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  const row = page.locator("tr", { hasText: "bfe2e-shell" });
  await row.hover();
  await row.getByRole("button", { name: "이름 변경" }).click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("bfe2e-renamed\n");
  await expect.poll(() => sh(`docker inspect bfe2e-renamed --format ok`, true)).toBe("ok");
  const renamed = page.locator("tr", { hasText: "bfe2e-renamed" });
  await renamed.getByRole("button", { name: "중지" }).click();
  await expect(renamed.getByText("중지됨")).toBeVisible({ timeout: 30_000 });
  await renamed.getByRole("button", { name: "삭제" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /삭제/ }).last().click();
  await expect(renamed).toHaveCount(0, { timeout: 15_000 });
});

test("the lists can be read again by hand", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  const button = page.getByRole("button", { name: "목록 새로 고침" });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByTestId("cli")).toContainText("docker ps -a");
  await expect(button).toBeEnabled();
});

test("several containers and volumes are picked and handled at once", async ({ page }) => {
  for (const n of ["bfe2e-many-a", "bfe2e-many-b", "bfe2e-many-c"]) sh(`docker run -d --name ${n} ${ALPINE} sleep 1d`);
  sh(`docker volume create bfe2e-many-v1 && docker volume create bfe2e-many-v2`);
  await open(page);
  await go(page, "containers");
  await page.getByPlaceholder("이름·이미지·프로젝트 검색").fill("bfe2e-many");
  await page.getByRole("checkbox", { name: "bfe2e-many-a 고르기" }).check();
  await page.getByRole("checkbox", { name: "bfe2e-many-b 고르기" }).check();
  const bar = page.getByTestId("bulk-bar");
  await expect(bar).toContainText("2개 골랐습니다");
  await bar.getByRole("button", { name: "중지" }).click();
  await expect.poll(() => sh(`docker inspect -f '{{.State.Running}}' bfe2e-many-a bfe2e-many-b bfe2e-many-c`)).toBe("false\nfalse\ntrue");
  await expect(page.getByTestId("cli")).toContainText("docker stop bfe2e-many-a bfe2e-many-b");

  // All shown, then delete: what goes is listed first.
  await page.getByRole("checkbox", { name: "보이는 컨테이너 모두 고르기" }).check();
  await expect(bar).toContainText("3개 골랐습니다");
  await bar.getByRole("button", { name: "삭제" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByTestId("bulk-remove-list")).toContainText("bfe2e-many-c");
  await expect(dlg.getByTestId("bulk-remove-list")).toContainText("실행 중");
  await dlg.getByRole("button", { name: "3개 삭제" }).click();
  await expect.poll(() => sh(`docker ps -a -q --filter name=bfe2e-many`)).toBe("");
  await expect(bar).toBeHidden();

  await go(page, "volumes");
  await page.getByPlaceholder("이름·프로젝트 검색").fill("bfe2e-many");
  await page.getByRole("checkbox", { name: "보이는 볼륨 모두 고르기" }).check();
  await page.getByTestId("bulk-bar").getByRole("button", { name: "삭제" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "2개 삭제" }).click();
  await expect.poll(() => sh(`docker volume ls -q --filter name=bfe2e-many`)).toBe("");
});

test("a Compose project's start-all on the containers screen keeps its order, as Compose does", async ({ page }) => {
  // db is ready only after a few seconds; app waits for it (depends_on: service_healthy).
  const where = mkdtempSync(join(tmpdir(), "bfe2e-order-"));
  writeFileSync(
    join(where, "compose.yaml"),
    `services:
  app:
    image: ${ALPINE}
    command: sleep 1d
    depends_on:
      db:
        condition: service_healthy
  db:
    image: ${ALPINE}
    command: sh -c "rm -f /ok; sleep 4; touch /ok; sleep 1d"
    healthcheck: { test: ["CMD", "test", "-f", "/ok"], interval: 1s, retries: 30 }
`,
  );
  const compose = `docker compose -p bfe2e-order -f ${join(where, "compose.yaml")}`;
  sh(`${compose} up -d`);
  sh(`${compose} stop`);
  try {
    await open(page);
    await go(page, "containers");
    const group = page.getByTestId("group-bfe2e-order");
    await group.getByRole("button", { name: "모두 시작" }).click();
    await expect(page.getByTestId("cli")).toContainText("docker compose -p bfe2e-order start");
    await expect(group).toContainText("2개 중 2개 실행", { timeout: 60_000 });
    const started = (n: string) => Date.parse(sh(`docker inspect -f '{{.State.StartedAt}}' bfe2e-order-${n}-1`));
    // app started once db was ready, not beside it.
    expect(started("app") - started("db")).toBeGreaterThan(3500);

    // The project's own screen: the command given stays in the status bar
    // once the containers have stopped (nothing reloading takes its place).
    await go(page, "compose");
    await page.locator(".project", { hasText: "bfe2e-order" }).getByRole("button", { name: "자세히" }).first().click();
    await page.getByRole("button", { name: "모두 중지 (컨테이너는 남김)" }).click();
    await expect(page.getByText("2개 중 0개 실행").first()).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(2000);
    await expect(page.getByTestId("cli")).toContainText("docker compose -p bfe2e-order stop");
    await page.getByRole("button", { name: /^올리기/ }).click();
    await expect(page.getByText("2개 중 2개 실행").first()).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(2000);
    await expect(page.getByTestId("cli")).toContainText("docker compose -p bfe2e-order up");
    await go(page, "containers");

    // Picked one by one, they go at once: said where they are picked.
    await group.getByRole("checkbox", { name: "bfe2e-order 프로젝트 모두 고르기" }).check();
    await expect(page.getByTestId("bulk-compose-note")).toContainText("순서 없이 한꺼번에");
  } finally {
    sh(`${compose} down`, true);
  }
});

test("Compose projects and standalone containers are two parts of the list, and either can be shown alone", async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), "bfe2e-kinds-"));
  writeFileSync(join(dir, "compose.yaml"), `services:\n  web:\n    image: ${ALPINE}\n    command: sleep 1d\n`);
  const compose = `docker compose -p bfe2e-kinds -f ${join(dir, "compose.yaml")}`;
  sh(`${compose} up -d`);
  sh(`docker run -d --name bfe2e-kinds-solo ${ALPINE} sleep 1d`);
  try {
    await open(page);
    await go(page, "containers");
    const search = page.getByLabel("컨테이너 검색");
    await search.fill("bfe2e-kinds");
    // Both parts, each under its heading; the project's header says it is a Compose project.
    await expect(page.getByTestId("section-compose")).toContainText("Compose 프로젝트 1개");
    await expect(page.getByTestId("section-single")).toContainText("일반 컨테이너 1개");
    await expect(page.getByTestId("group-bfe2e-kinds")).toContainText("Compose");
    await expect(page.getByTestId("row-bfe2e-kinds-web-1")).toHaveClass(/nested/);
    await expect(page.getByTestId("kind-compose")).toContainText("1");
    await expect(page.getByTestId("kind-single")).toContainText("1");

    await page.getByTestId("kind-single").click();
    await expect(page.getByTestId("row-bfe2e-kinds-solo")).toBeVisible();
    await expect(page.getByTestId("group-bfe2e-kinds")).toHaveCount(0);
    await expect(page.getByTestId("section-single")).toHaveCount(0);

    await page.getByTestId("kind-compose").click();
    await expect(page.getByTestId("group-bfe2e-kinds")).toBeVisible();
    await expect(page.getByTestId("row-bfe2e-kinds-solo")).toHaveCount(0);

    // The search goes by name, and by the service's name too.
    await page.getByTestId("kind-all").click();
    await search.fill("solo");
    await expect(page.getByTestId("row-bfe2e-kinds-solo")).toBeVisible();
    await expect(page.getByTestId("group-bfe2e-kinds")).toHaveCount(0);
  } finally {
    sh(`${compose} down`, true);
  }
});

test("terminals in the detail stay open across tabs, more can be opened, and each closed", async ({ page }) => {
  // The shells running in the container.
  const shells = () => sh(`docker exec bfe2e-terms ps -o args`).split("\n").filter((l) => /^(\/bin\/)?sh\b/.test(l.trim())).length;
  sh(`docker rm -f bfe2e-terms 2>/dev/null || true`);
  sh(`docker run -d --name bfe2e-terms ${ALPINE} sleep 1d`);
  const errors = await open(page);
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-terms" }).getByRole("button", { name: "bfe2e-terms" }).first().click();
  const detail = page.getByTestId("detail");
  await detail.getByRole("tab", { name: "터미널" }).click();
  const tabs = detail.getByRole("tablist", { name: "열린 터미널" }).getByRole("tab");
  await expect(tabs).toHaveCount(1);
  const shown = detail.locator(".term-pane:not([hidden])");
  await shown.locator(".xterm").click();
  await page.waitForTimeout(1500);
  await page.keyboard.type("K=kept-$((6*7)); echo $K\n");
  await expect(shown.locator(".xterm-rows")).toContainText("kept-42");

  // Away to the logs and back, then closing the detail and opening it again: the same shell.
  await detail.getByRole("tab", { name: "로그" }).click();
  await detail.getByRole("tab", { name: "터미널" }).click();
  await expect(tabs).toHaveCount(1);
  await expect(shown.locator(".xterm-rows")).toContainText("kept-42");
  await closeDetail(page);
  await page.locator("tr", { hasText: "bfe2e-terms" }).getByRole("button", { name: "bfe2e-terms" }).first().click();
  await detail.getByRole("tab", { name: "터미널" }).click();
  await expect(tabs).toHaveCount(1);
  await shown.locator(".xterm").click();
  await page.keyboard.type("echo again-$K\n");
  await expect(shown.locator(".xterm-rows")).toContainText("again-kept-42");

  // A second terminal is a shell of its own; the first is still there.
  await detail.getByRole("button", { name: "+ 새 터미널" }).click();
  await expect(tabs).toHaveCount(2);
  await expect(detail.locator(".tabs > [role=tab]", { hasText: "터미널" })).toHaveText("터미널2");
  await shown.locator(".xterm").click();
  await page.waitForTimeout(1500);
  await page.keyboard.type("echo second-[$K]\n");
  await expect(shown.locator(".xterm-rows")).toContainText("second-[]");
  await expect.poll(() => shells()).toBe(2);
  await tabs.filter({ hasText: "터미널 1" }).click();
  await expect(shown.locator(".xterm-rows")).toContainText("again-kept-42");

  // Closed, its shell ends.
  await detail.getByRole("button", { name: "터미널 2 닫기" }).click();
  await expect(tabs).toHaveCount(1);
  await expect.poll(() => shells()).toBe(1);
  await detail.getByRole("button", { name: "터미널 1 닫기" }).click();
  await expect(tabs).toHaveCount(0);
  await expect(detail.getByText("열린 터미널이 없습니다.")).toBeVisible();
  await expect.poll(() => shells()).toBe(0);
  await closeDetail(page);
  sh(`docker rm -f bfe2e-terms`);
  expect(errors).toEqual([]);
});

test("the detail is widened by its left edge, remembered, and shown over the whole window", async ({ page }) => {
  sh(`docker rm -f bfe2e-wide 2>/dev/null || true`);
  sh(`docker run -d --name bfe2e-wide ${ALPINE} sleep 1d`);
  const errors = await open(page);
  await go(page, "containers");
  const opened = () => page.locator("tr", { hasText: "bfe2e-wide" }).getByRole("button", { name: "bfe2e-wide" }).first().click();
  await opened();
  const detail = page.getByTestId("detail");
  const width = async () => (await detail.boundingBox())!.width;
  // Still sliding in for a moment.
  await page.waitForTimeout(400);
  const before = await width();
  const edge = (await page.getByTestId("detail-resize").boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
  await page.mouse.down();
  await page.mouse.move(edge.x - 200, edge.y + 200, { steps: 5 });
  await page.mouse.up();
  const wider = await width();
  expect(wider).toBeGreaterThan(before + 150);

  // Kept for the next time it opens.
  await closeDetail(page);
  await page.reload();
  await go(page, "containers");
  await opened();
  expect(Math.abs((await width()) - wider)).toBeLessThan(3);

  // Over the whole window, and back.
  const view = page.viewportSize()!;
  await detail.getByRole("button", { name: "크게 보기" }).click();
  await expect.poll(width).toBeGreaterThan(view.width - 4);
  await page.keyboard.press("Shift+Escape");
  await expect.poll(width).toBeLessThan(wider + 3);
  await detail.getByRole("button", { name: "크게 보기" }).click();
  await detail.getByRole("button", { name: "원래 크기로 (Shift+Esc)" }).click();
  await expect.poll(width).toBeLessThan(wider + 3);

  // Double-click: the usual width again.
  await page.getByTestId("detail-resize").dblclick();
  await expect.poll(width).toBeLessThan(wider - 100);
  await closeDetail(page);
  sh(`docker rm -f bfe2e-wide`);
  expect(errors).toEqual([]);
});

test("kept up when its program ends, a container can be looked inside", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-keepup");
  await dlg.getByPlaceholder("비워 두면 이미지에 정해진 대로 실행합니다").fill('sh -c "echo boom; exit 7"');
  await dlg.getByRole("checkbox", { name: "프로그램이 끝나도 켜 두기" }).check();
  // what is shown is what runs: the program under the script that keeps it up
  await expect(dlg.getByTestId("run-cli")).toContainText(`--entrypoint /bin/sh ${ALPINE} -c`);
  await expect(dlg.getByTestId("run-cli")).toContainText("sh -c 'echo boom; exit 7'");
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await expect.poll(() => sh(`docker logs bfe2e-keepup 2>&1`, true), { timeout: 20_000 }).toContain("exit code 7");
  expect(sh(`docker inspect bfe2e-keepup --format '{{.State.Status}}'`)).toBe("running");
  expect(sh(`docker exec bfe2e-keepup echo inside`)).toBe("inside");
  // stopped at once
  const t = Date.now();
  sh(`docker stop bfe2e-keepup`);
  expect(Date.now() - t).toBeLessThan(5000);
  // remade, it is still kept up: the box is ticked again
  await expect(page.getByTestId("detail")).toBeVisible();
  await closeDetail(page);
  await page.locator("tr", { hasText: "bfe2e-keepup" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "설정 바꿔 다시 만들기" }).click();
  await expect(page.getByRole("dialog").getByRole("checkbox", { name: "프로그램이 끝나도 켜 두기" })).toBeChecked();
  await page.getByRole("dialog").getByRole("button", { name: "취소" }).click();
});

test("a stopped container is looked inside through a copy that doesn't run its program", async ({ page }) => {
  sh(`docker run --name bfe2e-failed -v bfe2e-failed-v:/data ${ALPINE} sh -c "echo vol > /data/v.txt; echo here > /made.txt; exit 3" || true`);
  await open(page);
  await go(page, "containers");
  // its files are listed while it is stopped
  await page.locator("tr", { hasText: "bfe2e-failed" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "상세 보기" }).click();
  await page.getByRole("tab", { name: "파일" }).click();
  await expect(page.getByTestId("file-made.txt")).toBeVisible();
  await page.getByRole("tab", { name: "개요" }).click();
  await page.getByTestId("why").getByRole("button", { name: "살펴보기용으로 켜기" }).click();
  // the copy's terminal is open, its program not started
  await expect.poll(() => sh(`docker inspect bfe2e-failed-debug --format '{{.State.Status}}'`, true), { timeout: 30_000 }).toBe("running");
  expect(sh(`docker exec bfe2e-failed-debug cat /made.txt /data/v.txt`)).toBe("here\nvol");
  expect(sh(`docker logs bfe2e-failed-debug 2>&1`)).toContain("원래 시작 명령: sh -c echo vol");
  expect(sh(`docker inspect bfe2e-failed --format '{{.State.Status}}'`)).toBe("exited");
  await expect(page.getByTestId("detail")).toContainText("bfe2e-failed-debug");
  await closeDetail(page);
  // removed, it takes its image with it
  const img = sh(`docker inspect bfe2e-failed-debug --format '{{index .Config.Labels "boxforge.look-inside-image"}}'`);
  expect(img).toMatch(/^boxforge-debug\/bfe2e-failed:/);
  const row = page.locator("tr", { hasText: "bfe2e-failed-debug" });
  await row.getByRole("button", { name: "삭제" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /삭제/ }).last().click();
  await expect.poll(() => sh(`docker images -q ${img}`, true)).toBe("");
});

test("a click beside a window, or Escape, asks before what was typed is lost", async ({ page }) => {
  await open(page);
  await go(page, "containers");
  const form = page.getByRole("dialog", { name: "새 컨테이너 실행" });
  const ask = page.getByRole("dialog", { name: "입력한 내용을 버리고 닫을까요?" });
  const start = () => page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  // nothing typed: it just closes
  await start();
  await page.mouse.click(5, 5);
  await expect(form).toHaveCount(0);

  await start();
  const name = form.getByPlaceholder("비워 두면 Docker가 지어 줍니다");
  await name.fill("kept-name");
  await page.mouse.click(5, 5);
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "계속 입력" }).click();
  await expect(ask).toHaveCount(0);
  await expect(name).toHaveValue("kept-name");
  // Escape asks, and once more goes back to the form, not past it
  await page.keyboard.press("Escape");
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(name).toHaveValue("kept-name");
  await page.mouse.click(5, 5);
  await ask.getByRole("button", { name: "버리고 닫기" }).click();
  await expect(form).toHaveCount(0);

  // filled by a button only
  await start();
  await form.getByRole("button", { name: "nginx" }).click();
  await page.mouse.click(5, 5);
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "계속 입력" }).click();
  await form.getByRole("button", { name: "취소" }).click();
  await expect(form).toHaveCount(0);
});
