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
  await expect(row).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("cli")).toContainText("docker rename bfe2e-cf-web bfe2e-cf-web-old");
  expect(label("bfe2e-cf-web")).toBe("");
  expect(sh(`docker inspect -f '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}' bfe2e-cf-web`)).toBe("true unless-stopped");
  expect(sh(`docker port bfe2e-cf-web 80`)).toContain("18093");
  expect(data("bfe2e-cf-db")).toBe("kept");
  expect(sh(`docker exec bfe2e-cf-db sh -c 'echo $PASS'`)).toBe("a$b");
  expect(sh(`docker ps -a --format '{{.Names}}' --filter name=bfe2e-cf`).split("\n").sort()).toEqual(["bfe2e-cf-db", "bfe2e-cf-web"]);
});
