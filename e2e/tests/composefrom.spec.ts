import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, go, open, sh, sweep } from "./helpers";

// Running containers made into a compose file, moved into Compose, and made plain again.
test.describe.configure({ mode: "serial" });
const base = mkdtempSync(join(tmpdir(), "bfe2e-cf-"));
const only = join(base, "bfe2e-cfonly");
const moved = join(base, "bfe2e-cfmove");
const label = (name: string) => sh(`docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' ${name}`);
const data = (name: string) => sh(`docker exec ${name} cat /data/note`);

test.beforeAll(() => {
  sweep();
  sh(`docker network create bfe2e-cf-net`);
  sh(`docker volume create bfe2e-cf-data`);
  sh(`docker run -d --name bfe2e-cf-db --network bfe2e-cf-net --network-alias db -e PASS='a$b' -v bfe2e-cf-data:/data ${ALPINE} sh -c "echo kept > /data/note; sleep 3600"`);
  sh(`docker run -d --name bfe2e-cf-web --network bfe2e-cf-net --restart unless-stopped -p 18093:80 ${ALPINE} sleep 3600`);
});
test.afterAll(() => {
  sh(`docker compose -p bfe2e-cfmove down -t 1`, true);
  sweep();
});

async function draft(page) {
  await open(page);
  await go(page, "containers");
  await page.getByLabel("bfe2e-cf-db 고르기").check();
  await page.getByLabel("bfe2e-cf-web 고르기").check();
  await page.getByRole("button", { name: "Compose로 만들기" }).click();
  const d = page.getByRole("dialog", { name: "컨테이너로 Compose 파일 만들기" });
  await expect(d.getByRole("listitem", { name: "bfe2e-cf-web 서비스" })).toBeVisible();
  await d.getByRole("tab", { name: "compose.yaml 글" }).click();
  const text = d.getByLabel("만들 compose 파일 내용");
  await expect(text).toHaveValue(/container_name: bfe2e-cf-web/);
  return d;
}

test("picked containers become a compose file in a folder; they are left as they are", async ({ page }) => {
  const d = await draft(page);
  const text = await d.getByLabel("만들 compose 파일 내용").inputValue();
  expect(text).toContain("container_name: bfe2e-cf-db");
  expect(text).toContain("a$$b");
  expect(text).toContain('"18093:80"');
  expect(text).toMatch(/bfe2e-cf-data:\s*\n\s*external: true/);
  await expect(page.getByTestId("cli")).toContainText("docker inspect");
  await d.getByLabel("프로젝트 폴더").fill(only);
  await d.getByRole("button", { name: "파일만 만들기" }).click();
  await expect(d.getByTestId("compose-from-saved")).toContainText("compose.yaml");
  expect(existsSync(join(only, "compose.yaml"))).toBe(true);
  expect(readFileSync(join(only, "compose.yaml"), "utf8")).toContain("bfe2e-cf-web");
  // the file is a good one, and the containers were not touched
  sh(`docker compose -f ${join(only, "compose.yaml")} config -q`);
  expect(label("bfe2e-cf-web")).toBe("");
  expect(sh(`docker inspect -f '{{.State.Running}}' bfe2e-cf-web`)).toBe("true");
});

test("long names: services to start first line up, the card heads and the buttons stay inside", async ({ page }) => {
  const names = ["bfe2e-cf-long-ide-server-springboot", "bfe2e-cf-long-ide-server-tcp", "bfe2e-cf-long-nodemanager"];
  for (const n of names) sh(`docker create --name ${n} ${n === names[0] ? "-p 18094:80 -p 18095:81 -p 18096:82" : ""} ${ALPINE} sleep 1`);
  try {
    await open(page);
    await go(page, "containers");
    for (const n of ["bfe2e-cf-db", ...names]) await page.getByLabel(`${n} 고르기`).check();
    await page.getByRole("button", { name: "Compose로 만들기" }).click();
    const d = page.getByRole("dialog", { name: "컨테이너로 Compose 파일 만들기" });
    await d.getByRole("tab", { name: "쉬운 편집" }).click();
    const cards = d.getByTestId("cg-svc");
    await expect(cards).toHaveCount(4);
    const boxes = cards.first().locator(".cg-checks:not(.one) input");
    await expect(boxes).toHaveCount(3);
    for (const [w, h] of [[1280, 800], [656, 960], [420, 800]]) {
      await page.setViewportSize({ width: w, height: h });
      const rows = await boxes.evaluateAll((all) =>
        all.map((b) => {
          const i = b.getBoundingClientRect(), t = b.nextElementSibling!.getBoundingClientRect(), g = b.closest(".cg-checks")!.getBoundingClientRect();
          return { left: Math.round(i.left - g.left), width: i.width, gap: Math.round(t.left - i.right), out: t.right > g.right + 1 };
        }),
      );
      for (const r of rows) expect(r, `${w}px`).toMatchObject({ width: 15, gap: 8, out: false });
      if (w < 700) expect(new Set(rows.map((r) => r.left)).size).toBe(1);
      const wide = await cards.evaluateAll((all) => all.filter((c) => c.scrollWidth > c.clientWidth + 1).length);
      expect(wide, `${w}px`).toBe(0);
      await expect(d.getByRole("button", { name: "파일만 만들기" })).toBeInViewport({ ratio: 1 });
      if (process.env.SHOTS) {
        await boxes.last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.SHOTS}/cf-${w}.png` });
        await cards.last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.SHOTS}/cf-${w}b.png` });
      }
    }
    await boxes.nth(1).check();
    await d.getByRole("tab", { name: "compose.yaml 글" }).click();
    await expect(d.getByLabel("만들 compose 파일 내용")).toHaveValue(/depends_on:/);
  } finally {
    sh(`docker rm -f ${names.join(" ")}`, true);
  }
});

test("two that want one port of this PC: said before the move, and changed at a press", async ({ page }) => {
  // the second can only be stopped: the first has the port
  sh(`docker create --name bfe2e-cf-a -p 18093:80 ${ALPINE} sleep 1`);
  sh(`docker run -d --name bfe2e-cf-else -p 18097:80 ${ALPINE} sleep 3600`);
  sh(`docker create --name bfe2e-cf-b -p 18097:80 ${ALPINE} sleep 1`);
  try {
    await open(page);
    await go(page, "containers");
    for (const n of ["bfe2e-cf-a", "bfe2e-cf-b", "bfe2e-cf-web"]) await page.getByLabel(`${n} 고르기`).check();
    await page.getByRole("button", { name: "Compose로 만들기" }).click();
    const d = page.getByRole("dialog", { name: "컨테이너로 Compose 파일 만들기" });
    await d.getByLabel("프로젝트 폴더").fill(join(base, "bfe2e-cfports"));
    const box = d.getByTestId("compose-from-ports");
    await expect(box).toContainText("18093번 포트를");
    await expect(box).toContainText("18097번 포트는 고르지 않은");
    const go2 = d.getByRole("button", { name: "Compose로 옮기기…" });
    await expect(go2).toBeDisabled();
    await expect(d.getByRole("button", { name: "파일만 만들기" })).toBeEnabled();
    await box.getByRole("button", { name: "비어 있는 포트로 바꾸기" }).click();
    await expect(box).toHaveCount(0);
    await expect(go2).toBeEnabled();
    await d.getByRole("tab", { name: "compose.yaml 글" }).click();
    const text = await d.getByLabel("만들 compose 파일 내용").inputValue();
    // the one that runs keeps its port
    expect(text.match(/"?18093:80/g)).toHaveLength(1);
    expect(text).toMatch(/container_name: bfe2e-cf-web[\s\S]*?18093:80/);
    expect(text).not.toContain("18097:80");
  } finally {
    sh(`docker rm -f bfe2e-cf-a bfe2e-cf-b bfe2e-cf-else`, true);
  }
});

test("two that take turns on one port: one comes up, the other is there to be started by hand", async ({ page }) => {
  sh(`docker run -d --name bfe2e-cf-p1 -p 18098:80 ${ALPINE} sleep 3600`);
  sh(`docker create --name bfe2e-cf-p2 -p 18098:80 ${ALPINE} sleep 3600`);
  const state = (n: string) => sh(`docker inspect -f '{{.State.Status}}' ${n}`, true);
  try {
    await open(page);
    await go(page, "containers");
    for (const n of ["bfe2e-cf-p2", "bfe2e-cf-p1"]) await page.getByLabel(`${n} 고르기`).check();
    await page.getByRole("button", { name: "Compose로 만들기" }).click();
    const d = page.getByRole("dialog", { name: "컨테이너로 Compose 파일 만들기" });
    await d.getByRole("tab", { name: "쉬운 편집" }).click();
    await d.getByLabel("프로젝트 폴더").fill(join(base, "bfe2e-cfturns"));
    await d.getByTestId("compose-from-ports").getByRole("button", { name: "하나만 켜고 나머지는 수동으로" }).click();
    await expect(d.getByTestId("compose-from-ports")).toHaveCount(0);
    const card = (n: string) => d.getByRole("listitem", { name: `${n} 서비스` });
    await expect(card("bfe2e-cf-p2").getByLabel("수동으로만 켜기 (올릴 때 켜지 않음)")).toBeChecked();
    await expect(card("bfe2e-cf-p1").getByLabel("수동으로만 켜기 (올릴 때 켜지 않음)")).not.toBeChecked();
    // it can't be waited for by one that comes up by itself
    await expect(card("bfe2e-cf-p1").getByLabel("bfe2e-cf-p2", { exact: true })).toBeDisabled();
    await d.getByRole("button", { name: "Compose로 옮기기…" }).click();
    await d.getByTestId("compose-from-confirm").getByRole("button", { name: "옮기기" }).click();
    const row = page.getByTestId("project-bfe2e-cfturns");
    await expect(row).toBeVisible({ timeout: 60_000 });
    expect([state("bfe2e-cf-p1"), state("bfe2e-cf-p2")]).toEqual(["running", "created"]);
    expect(label("bfe2e-cf-p2")).toBe("bfe2e-cfturns");
    // the other's turn, from the list
    await go(page, "containers");
    const one = (n: string) => page.getByRole("row").filter({ has: page.getByRole("button", { name: n, exact: true }) });
    await one("bfe2e-cf-p1").getByRole("button", { name: /멈추기|정지|중지/ }).first().click();
    await expect.poll(() => state("bfe2e-cf-p1"), { timeout: 30_000 }).toBe("exited");
    await one("bfe2e-cf-p2").getByRole("button", { name: /시작/ }).first().click();
    await expect.poll(() => state("bfe2e-cf-p2")).toBe("running");
    // taken down, both go
    await go(page, "compose");
    await row.getByRole("button", { name: "내리기" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "내리기" }).click();
    await expect.poll(() => state("bfe2e-cf-p1") + state("bfe2e-cf-p2"), { timeout: 60_000 }).not.toMatch(/running|created|exited/);
  } finally {
    sh(`docker rm -f bfe2e-cf-p1 bfe2e-cf-p2`, true);
  }
});

test("a move that fails puts the containers back and takes the file away", async ({ page }) => {
  const d = await draft(page);
  const box = d.getByLabel("만들 compose 파일 내용");
  const text = await box.inputValue();
  await box.fill(text.replace(/image: \S*alpine:3\n(\s*container_name: bfe2e-cf-web)/, "image: bfe2e-no-such:none\n$1"));
  const bad = join(base, "bfe2e-cfbad");
  await d.getByLabel("프로젝트 폴더").fill(bad);
  await d.getByRole("button", { name: "Compose로 옮기기…" }).click();
  await d.getByTestId("compose-from-confirm").getByRole("button", { name: "옮기기" }).click();
  await expect(d.getByRole("alert")).toContainText("원래 컨테이너는 그대로 되돌려 두었고", { timeout: 60_000 });
  expect(existsSync(join(bad, "compose.yaml"))).toBe(false);
  expect(sh(`docker ps --format '{{.Names}}' --filter name=bfe2e-cf`).split("\n").sort()).toEqual(["bfe2e-cf-db", "bfe2e-cf-web"]);
  expect(label("bfe2e-cf-web")).toBe("");
  expect(data("bfe2e-cf-db")).toBe("kept");
});

test("moved into Compose: the same names, the data kept, the old ones gone", async ({ page }) => {
  const d = await draft(page);
  await d.getByLabel("프로젝트 폴더").fill(moved);
  await d.getByRole("button", { name: "Compose로 옮기기…" }).click();
  await expect(d.getByTestId("compose-from-confirm")).toContainText("bfe2e-cf-web");
  await d.getByTestId("compose-from-confirm").getByRole("button", { name: "옮기기" }).click();
  await expect(page.getByTestId("project-bfe2e-cfmove")).toBeVisible({ timeout: 60_000 });
  expect(label("bfe2e-cf-web")).toBe("bfe2e-cfmove");
  expect(label("bfe2e-cf-db")).toBe("bfe2e-cfmove");
  expect(data("bfe2e-cf-db")).toBe("kept");
  expect(sh(`docker exec bfe2e-cf-web ping -c1 -W2 db`)).toContain("1 packets received");
  expect(sh(`docker ps -a --format '{{.Names}}' --filter name=bfe2e-cf`).split("\n").sort()).toEqual(["bfe2e-cf-db", "bfe2e-cf-web"]);
});

test("a Compose project made plain again: the names, settings and data stay, Compose's marks go", async ({ page }) => {
  await open(page);
  await go(page, "compose");
  const row = page.getByTestId("project-bfe2e-cfmove");
  await row.getByRole("button", { name: "일반 컨테이너로" }).click();
  const d = page.getByRole("dialog", { name: "bfe2e-cfmove: 일반 컨테이너로 바꾸기" });
  await expect(d).toContainText("bfe2e-cf-db");
  await d.getByRole("button", { name: "바꾸기" }).click();
  // how far it is: two containers, each stopped, made, started, and its old one removed
  const out = page.getByTestId("compose-output");
  await expect(out.getByTestId("compose-progress")).toContainText("8단계 중");
  await expect(row).toHaveCount(0, { timeout: 60_000 });
  await expect(out.getByTestId("compose-progress")).toContainText("8단계 중 8단계 완료", { timeout: 30_000 });
  await expect(out).toContainText("Container bfe2e-cf-web Started");
  await expect(out).toContainText("✔ 끝났습니다");
  await expect(page.getByTestId("cli")).toContainText("docker rename bfe2e-cf-web bfe2e-cf-web-old");
  expect(label("bfe2e-cf-web")).toBe("");
  expect(sh(`docker inspect -f '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}' bfe2e-cf-web`)).toBe("true unless-stopped");
  expect(sh(`docker port bfe2e-cf-web 80`)).toContain("18093");
  expect(data("bfe2e-cf-db")).toBe("kept");
  expect(sh(`docker exec bfe2e-cf-db sh -c 'echo $PASS'`)).toBe("a$b");
  expect(sh(`docker ps -a --format '{{.Names}}' --filter name=bfe2e-cf`).split("\n").sort()).toEqual(["bfe2e-cf-db", "bfe2e-cf-web"]);
});
