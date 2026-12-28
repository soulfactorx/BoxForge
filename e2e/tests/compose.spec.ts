import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
const dir = join(mkdtempSync(join(tmpdir(), "bfe2e-compose-")), "bfe2e-shop");
let holder: Server | null = null;
test.afterAll(() => {
  holder?.close();
  sh(`docker compose -p bfe2e-shop down -v`, true);
  sh(`docker compose -p bfe2e-cards down -v -t 1`, true);
  sweep();
});

test("a new project's text: pasted YAML goes in whole and its colours stay under the letters typed", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await go(page, "compose");
  await page.getByRole("button", { name: "새로 만들기" }).click();
  const form = page.getByRole("dialog", { name: "새 Compose 프로젝트" });
  await form.getByRole("tab", { name: "compose.yaml 글" }).click();
  const box = form.getByLabel("새 compose 파일 내용");
  const yml = Array.from({ length: 40 }, (_, i) => (i % 4 === 0 ? `svc${i}:` : `  key${i}: "value ${i} with a long tail that goes past the right edge of the box"`)).join("\n");
  await page.evaluate((t) => navigator.clipboard.writeText(t), yml);
  await box.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+v");
  await page.keyboard.type("\nend: 1");
  await expect(box).toHaveValue(yml + "\nend: 1");
  // the box is big enough to work in
  expect((await box.boundingBox())!.height).toBeGreaterThan(150);
  // the coloured copy under it is laid out line for line, and scrolled with it
  // (it follows the box's scroll events, which come a frame later)
  const gap = () =>
    box.evaluate((t: HTMLTextAreaElement) => {
      const p = t.parentElement!.querySelector("pre")!;
      return { tall: p.scrollHeight - t.scrollHeight < 60, top: p.scrollTop - t.scrollTop, left: p.scrollLeft - t.scrollLeft, pad: getComputedStyle(p).padding === getComputedStyle(t).padding };
    });
  await expect.poll(gap).toEqual({ tall: true, top: 0, left: 0, pad: true });
});

test("a new project: a taken port is found and moved, and it comes up", async ({ page }) => {
  // Something else holds 8080, as on many PCs.
  holder = createServer().listen(8080, "0.0.0.0");
  const errors = await open(page);
  await go(page, "compose");
  await page.getByRole("button", { name: "새로 만들기" }).click();
  const form = page.getByRole("dialog", { name: "새 Compose 프로젝트" });
  await form.getByRole("tab", { name: "compose.yaml 글" }).click();
  await expect(form.getByLabel("새 compose 파일 내용")).toHaveValue(/# 내 PC의 8080/);
  await expect(form.getByTestId("ports-taken")).toContainText("8080");
  await form.getByLabel("프로젝트 폴더").fill("not/a/whole/path");
  await form.getByRole("button", { name: "만들고 올리기" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await form.getByLabel("프로젝트 폴더").fill(dir);
  await form.getByTestId("ports-taken").getByRole("button", { name: "비어 있는 포트로 바꾸기" }).click();
  await expect(form.getByTestId("ports-taken")).toHaveCount(0);
  await form.getByRole("button", { name: "만들고 올리기" }).click();
  await expect(page.getByTestId("compose-progress")).toContainText("끝났습니다", { timeout: 120_000 });
  expect(sh(`docker ps --format '{{.Names}}'`)).toContain("bfe2e-shop-web-1");
  expect(readFileSync(join(dir, "compose.yaml"), "utf8")).not.toContain('"8080:80"');
  // all of it runs: bringing it up again is not offered on the list
  await expect(page.locator(".project", { hasText: "bfe2e-shop" }).getByRole("button", { name: /모두 실행 중/ })).toBeDisabled();
  expect(errors).toEqual([]);
});

test("change a service from the picture; the file keeps its comments", async ({ page }) => {
  await open(page);
  await go(page, "compose");
  await page.getByRole("button", { name: "자세히" }).first().click();
  await page.getByTestId("svc-edit-web").click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("환경변수").fill("MODE=prod");
  await dlg.getByRole("button", { name: "파일에 반영하고 확인하기" }).click();
  await expect(page.getByTestId("draft-note")).toBeVisible();
  const text = await page.getByLabel("compose 파일 내용").inputValue();
  expect(text).toContain("MODE=prod");
  expect(text).toContain("# 내 PC의");
  expect(readFileSync(join(dir, "compose.yaml"), "utf8")).not.toContain("MODE=prod");
  await page.getByRole("button", { name: /저장하고 적용/ }).click();
  await expect.poll(() => sh(`docker exec bfe2e-shop-web-1 sh -c 'echo $MODE'`, true), { timeout: 90_000 }).toBe("prod");
});

test("join two services in the picture by dragging, part them by clicking the line", async ({ page }) => {
  await open(page);
  await go(page, "compose");
  await page.getByRole("button", { name: "자세히" }).first().click();
  // A second service to join to.
  await page.getByRole("tab", { name: "Compose 파일" }).click();
  const box = page.getByLabel("compose 파일 내용");
  await expect(page.getByTestId("file-state")).toHaveText("저장됨");
  const before = await box.inputValue();
  await box.fill(before.replace(/^services:\n/m, `services:\n  worker:\n    image: ${ALPINE}\n    command: ["sleep", "infinity"]\n`));
  await page.getByRole("button", { name: /저장하고 적용/ }).click();
  await expect.poll(() => sh(`docker ps --format '{{.Names}}'`), { timeout: 90_000 }).toContain("bfe2e-shop-worker-1");

  await page.getByRole("tab", { name: "구조" }).click();
  await expect(page.getByTestId("edge-needs")).toHaveCount(0);
  await page.getByTestId("svc-link-worker").dragTo(page.getByTestId("svc-node-web"));
  await expect(page.getByTestId("draft-note")).toContainText("worker가 web를 기다리게 잇기");
  expect(await box.inputValue()).toMatch(/worker:[\s\S]*depends_on:\s*\n\s*- web/);
  await page.getByRole("button", { name: /저장하고 적용/ }).click();
  await expect.poll(() => readFileSync(join(dir, "compose.yaml"), "utf8")).toMatch(/depends_on:\s*\n\s*- web/);

  await page.getByRole("tab", { name: "구조" }).click();
  await expect(page.getByTestId("edge-needs")).toHaveCount(1);
  // The other way round would make each wait for the other: refused.
  await page.getByTestId("svc-link-web").dragTo(page.getByTestId("svc-node-worker"));
  await expect(page.getByRole("alert")).toContainText("둘 다 시작하지 못합니다");

  await page.getByTestId("edge-worker-web").click({ force: true });
  await expect(page.getByTestId("draft-note")).toContainText("worker → web 연결 끊기");
  expect(await box.inputValue()).not.toContain("depends_on");
  expect(await box.inputValue()).toContain("# 내 PC의");
});

test("a folder that isn't the user's is said above the file, the editor's columns kept", async ({ page }) => {
  // As a folder an import made as root looks to a user who isn't (the tests run as root here).
  await page.route("**/api/call/ComposeNotMine", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ result: dir }) }));
  await open(page);
  await go(page, "compose");
  await page.locator(".project", { hasText: "bfe2e-shop" }).getByRole("button", { name: "자세히" }).first().click();
  await page.getByRole("tab", { name: "Compose 파일" }).click();
  const note = page.getByTestId("not-mine");
  await expect(note).toContainText("다른 사용자(root)의 것");
  await expect(note.getByRole("button", { name: "내 것으로 바꾸기" })).toBeVisible();
  // Above the services, the file and the preview: not one of their columns.
  const n = (await note.boundingBox())!;
  const index = (await page.locator(".svc-index").boundingBox())!;
  expect(index.y).toBeGreaterThan(n.y + n.height - 1);
  expect(Math.abs(index.x - n.x)).toBeLessThan(2);
});

test("a stopped dependency is said in the plan, and applying stays possible", async ({ page }) => {
  // A service waiting for another to be healthy, that one stopped now: the
  // trial run can't start it (it starts nothing) and ends there.
  const where = mkdtempSync(join(tmpdir(), "bfe2e-dry-"));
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
    command: sleep 1d
    healthcheck: { test: ["CMD", "true"], interval: 2s }
`,
  );
  const compose = `docker compose -p bfe2e-dry -f ${join(where, "compose.yaml")}`;
  sh(`${compose} up -d`);
  sh(`${compose} stop`);
  try {
    await open(page);
    await go(page, "compose");
    await page.locator(".project", { hasText: "bfe2e-dry" }).getByRole("button", { name: "자세히" }).first().click();
    await page.getByRole("tab", { name: "Compose 파일" }).click();
    const plan = page.getByTestId("apply-plan");
    await expect(plan.getByTestId("plan-waits")).toContainText("bfe2e-dry-db-1", { timeout: 30_000 });
    await expect(plan).not.toContainText("이대로는 적용할 수 없습니다");
    await expect(page.getByRole("button", { name: "적용", exact: true })).toBeEnabled();
  } finally {
    sh(`${compose} down`, true);
  }
});

test("a service reached through host.docker.internal is offered its alias on plain Docker", async ({ page }) => {
  // As on Windows: the app finds its database through the PC. The engine
  // here is a plain Docker one, where that name doesn't lead to the PC.
  const where = mkdtempSync(join(tmpdir(), "bfe2e-hda-"));
  writeFileSync(
    join(where, "compose.yaml"),
    `services:
  db:
    image: ${ALPINE}
    command: sleep 1d
    ports:
      - "45921:45921" # the database
  app:
    image: ${ALPINE}
    command: sleep 1d
    environment:
      DB_URL: jdbc:oracle:thin:@host.docker.internal:45921/XE
    extra_hosts:
      - "host.docker.internal:host-gateway"
`,
  );
  const compose = `docker compose -p bfe2e-hda -f ${join(where, "compose.yaml")}`;
  sh(`${compose} up -d`);
  sh(`${compose} stop`);
  try {
    await open(page);
    await go(page, "compose");
    await page.locator(".project", { hasText: "bfe2e-hda" }).getByRole("button", { name: "자세히" }).first().click();
    await page.getByRole("tab", { name: "Compose 파일" }).click();
    const hint = page.getByTestId("host-hint");
    await expect(hint).toContainText("app이(가) db에 host.docker.internal:45921로 연결합니다", { timeout: 30_000 });
    await hint.getByRole("button", { name: "파일에 넣기" }).click();
    const box = page.getByLabel("compose 파일 내용");
    await expect(box).toHaveValue(/networks:\n\s+default:\n\s+aliases:\n\s+- host\.docker\.internal/);
    await expect(box).toHaveValue(/# the database/);
    await expect(box).not.toHaveValue(/host-gateway/);
    await expect(hint).toHaveCount(0);
    // Only the text: the file stays as it was until saved.
    expect(readFileSync(join(where, "compose.yaml"), "utf8")).toContain("host-gateway");
  } finally {
    sh(`${compose} down`, true);
  }
});

test("the file editor fills the window to its buttons, a flow list in colour", async ({ page }) => {
  // The window as it first opens, then a big one: the buttons under the editor show without scrolling.
  await page.setViewportSize({ width: 1264, height: 760 });
  const where = mkdtempSync(join(tmpdir(), "bfe2e-fit-"));
  writeFileSync(
    join(where, "compose.yaml"),
    `services:
  web:
    image: ${ALPINE}
    command: ["sh", "-c",
              "sleep 1d", "--port", "8080"]
`,
  );
  const compose = `docker compose -p bfe2e-fit -f ${join(where, "compose.yaml")}`;
  sh(`${compose} create`);
  try {
    await open(page);
    await go(page, "compose");
    await page.locator(".project", { hasText: "bfe2e-fit" }).getByRole("button", { name: "자세히" }).first().click();
    await page.getByRole("tab", { name: "Compose 파일" }).click();
    const under = page.locator(".code-under");
    await expect(under.locator(".y-str", { hasText: '"sh"' })).toHaveCount(1);
    await expect(under.locator(".y-str", { hasText: '"sleep 1d"' })).toHaveCount(1);
    await expect(under.locator(".y-punct", { hasText: "[" })).toHaveCount(1);
    for (const size of [{ width: 1264, height: 760 }, { width: 1904, height: 960 }]) {
      await page.setViewportSize(size);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const main = document.querySelector(".main")!;
            const apply = document.querySelector(".file-edit .dialog-actions")!.getBoundingClientRect();
            const edit = document.querySelector(".file-edit")!.getBoundingClientRect();
            const bar = document.querySelector(".file-bar")!.getBoundingClientRect();
            return main.scrollHeight <= main.clientHeight + 1 && apply.bottom <= main.getBoundingClientRect().bottom && bar.width <= edit.width + 1;
          }),
        )
        .toBe(true);
    }
  } finally {
    sh(`${compose} down`, true);
  }
});

test("a compose file made with cards: an image from this PC, its settings, the text beside it, then the file tab", async ({ page }) => {
  const cards = join(mkdtempSync(join(tmpdir(), "bfe2e-compose-")), "bfe2e-cards");
  await open(page);
  await go(page, "compose");
  await page.getByRole("button", { name: "새로 만들기" }).click();
  const form = page.getByRole("dialog", { name: "새 Compose 프로젝트" });
  await form.getByRole("button", { name: "거의 빈 파일" }).click();
  await expect(form.getByRole("tab", { name: "쉬운 편집" })).toHaveAttribute("aria-selected", "true");
  const app = form.getByRole("listitem", { name: "app 서비스" });
  await expect(app.getByLabel("이미지", { exact: true })).toHaveValue("nginx:alpine");

  // The image, found on this PC.
  await app.getByRole("button", { name: "찾기" }).click();
  const picker = page.getByRole("dialog", { name: "이미지 고르기" });
  await picker.getByRole("tab", { name: "내 PC" }).click();
  await picker.getByLabel("내 PC 이미지 거르기").fill(ALPINE);
  await picker.getByTestId("ip-local-list").getByText(ALPINE, { exact: true }).click();
  await expect(app.getByLabel("이미지", { exact: true })).toHaveValue(ALPINE);
  await app.getByLabel("실행 명령").fill("sleep 300");
  // Enter in a card's box does not send the whole form.
  await app.getByLabel("실행 명령").press("Enter");
  await expect(page.getByTestId("compose-progress")).toHaveCount(0);
  await app.getByRole("button", { name: "+ 환경 변수 추가" }).click();
  await app.getByLabel("환경 변수 1 이름").fill("MODE");
  await app.getByLabel("환경 변수 1 값").fill("cards");
  // Many at once, as found: Compose's own $ marks are kept right.
  await app.getByRole("button", { name: "여러 개 붙여넣기" }).click();
  await app.getByLabel("붙여넣을 환경변수").fill("docker run -e PASS='a$b' \\\n  -e WHO=${WHO:-me} nginx");
  await app.getByRole("button", { name: "2개 넣기" }).click();
  await expect(app.getByLabel("환경 변수 3 값")).toHaveValue("${WHO:-me}");
  await app.getByRole("button", { name: "+ 저장 공간 추가" }).click();
  await app.getByLabel("저장 공간 1", { exact: true }).fill("bfe2e-cards-data:/data");
  await app.getByLabel("꺼졌을 때").selectOption("always");

  // A second service, for the first to wait for.
  await form.getByRole("button", { name: "+ 서비스 추가" }).click();
  await form.getByLabel("새 서비스 이름").fill("worker");
  await form.getByLabel("새 서비스 이미지").fill(ALPINE);
  await form.getByRole("button", { name: "추가", exact: true }).click();
  const worker = form.getByRole("listitem", { name: "worker 서비스" });
  await worker.getByLabel("실행 명령").fill("sleep 300");
  await app.getByRole("checkbox", { name: "worker" }).check();

  // The text says the same, and what is changed there shows on the cards.
  await form.getByRole("tab", { name: "compose.yaml 글" }).click();
  const box = form.getByLabel("새 compose 파일 내용");
  const text = await box.inputValue();
  for (const want of [`image: ${ALPINE}`, "command: sleep 300", "- MODE=cards", "- bfe2e-cards-data:/data", "restart: always", "depends_on:", "- worker", "bfe2e-cards-data: {}"]) expect(text).toContain(want);
  await box.fill(text.replace("MODE=cards", "MODE=text"));
  await form.getByRole("tab", { name: "쉬운 편집" }).click();
  await expect(form.getByRole("listitem", { name: "app 서비스" }).getByLabel("환경 변수 1 값")).toHaveValue("text");

  await form.getByLabel("프로젝트 폴더").fill(cards);
  await form.getByRole("button", { name: "만들고 올리기" }).click();
  await expect(page.getByTestId("compose-progress")).toContainText("끝났습니다", { timeout: 120_000 });
  await expect.poll(() => sh(`docker exec bfe2e-cards-app-1 sh -c 'echo "$MODE $PASS $WHO"'`, true), { timeout: 60_000 }).toBe("text a$b me");

  // The project's file, edited with the cards too.
  await page.locator(".project", { hasText: "bfe2e-cards" }).getByRole("button", { name: "자세히" }).first().click();
  await page.getByRole("tab", { name: "Compose 파일" }).click();
  await page.getByRole("tab", { name: "쉬운 편집" }).click();
  const card = page.getByRole("listitem", { name: "app 서비스" });
  await card.getByLabel("환경 변수 1 값").fill("gui");
  await expect(page.getByTestId("file-state")).toHaveText("바뀜 · 아직 저장 안 함");
  await page.getByRole("button", { name: "저장만" }).click();
  await expect(page.getByTestId("file-state")).toHaveText("저장됨");
  expect(readFileSync(join(cards, "compose.yaml"), "utf8")).toContain("MODE=gui");
});
