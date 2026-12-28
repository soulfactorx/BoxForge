import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.afterAll(sweep);

const start = (name: string, more = "") => sh(`docker run -d --name ${name} ${more} ${ALPINE} sh -c 'i=0; while true; do i=$((i+1)); echo ${name} line $i; sleep 1; done'`);

/** Opens a container's window from its row's menu. */
async function openWindow(page: Page, context: BrowserContext, name: string) {
  const comes = context.waitForEvent("page");
  const row = page.getByTestId(`row-${name}`);
  await row.getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  const win = await comes;
  await expect(win.getByTestId("container-window")).toBeVisible();
  return win;
}
const tab = (p: Page, name: string) => p.getByTestId("detail").getByRole("tab", { name }).click();

test("several containers' windows at once, beside the main one", async ({ page, context }) => {
  sh(`docker rm -f bfe2e-win-a bfe2e-win-b 2>/dev/null || true`);
  start("bfe2e-win-a");
  start("bfe2e-win-b");
  const errors = await open(page);
  await go(page, "containers");
  const a = await openWindow(page, context, "bfe2e-win-a");
  const b = await openWindow(page, context, "bfe2e-win-b");
  await expect(a).toHaveTitle("bfe2e-win-a — BoxForge");
  await expect(b).toHaveTitle("bfe2e-win-b — BoxForge");
  await expect(a.getByTestId("window-state")).toHaveText("실행 중");

  // Its figures, its logs, its terminal; each window's own.
  await expect(b.getByTestId("charts")).toContainText("메모리 한도");
  await tab(a, "로그");
  await expect(a.getByTestId("logs")).toContainText("bfe2e-win-a line");
  await expect(a.getByTestId("cli")).toContainText("docker logs -f --tail 1000 bfe2e-win-a");
  await tab(b, "터미널");
  await b.locator(".xterm").click();
  // The shell asks where its cursor is at the first prompt, and drops what comes right with the answer.
  await expect(b.locator(".xterm-rows")).toContainText("/ #");
  await b.waitForTimeout(500);
  await b.keyboard.type("echo in-$((40+2))\n");
  await expect(b.locator(".xterm-rows")).toContainText("in-42");

  // The same container in the main window too: both have its logs, and
  // closing one leaves the other's going.
  await page.getByTestId("row-bfe2e-win-a").getByTitle("bfe2e-win-a", { exact: true }).click();
  await tab(page, "로그");
  await expect(page.getByTestId("logs")).toContainText("bfe2e-win-a line");
  await page.getByTestId("detail").getByRole("button", { name: "닫기" }).first().click();
  const seen = async () => (await a.getByTestId("logs").innerText()).split("\n").length;
  const n = await seen();
  await expect.poll(seen).toBeGreaterThan(n + 1);

  // Asked for again: the window it has.
  await page.getByTestId("row-bfe2e-win-a").getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  await page.waitForTimeout(500);
  expect(context.pages()).toHaveLength(3);
  await expect(a.getByTestId("logs")).toContainText("bfe2e-win-a line"); // not started over

  // A window closed takes its shell along.
  const shells = () => sh(`docker top bfe2e-win-b -eo pid,args`)
      .split("\n")
      .filter((l) => /^\s*\d+\s+\S*sh\s*$/.test(l)).length;
  await expect.poll(shells).toBeGreaterThan(0);
  await b.close({ runBeforeUnload: true });
  await expect.poll(shells, { timeout: 15_000 }).toBe(0);
  expect(errors).toEqual([]);
});

test("the detail panel moves to a window; it follows a container made again, and says when it is gone", async ({ page, context }) => {
  sh(`docker rm -f bfe2e-win-c 2>/dev/null || true`);
  start("bfe2e-win-c");
  await open(page);
  await go(page, "containers");
  await page.getByTestId("row-bfe2e-win-c").getByTitle("bfe2e-win-c", { exact: true }).click();
  await tab(page, "로그");
  const comes = context.waitForEvent("page");
  await page.getByTestId("detail").getByRole("button", { name: "새 창으로 열기" }).click();
  const win = await comes;
  await expect(page.getByTestId("detail")).toHaveCount(0);
  await expect(win.getByRole("tab", { name: "로그" })).toHaveAttribute("aria-selected", "true");
  await expect(win.getByTestId("logs")).toContainText("bfe2e-win-c line");

  // Made again elsewhere, with the old one set aside under another name first.
  sh(`docker rename bfe2e-win-c bfe2e-win-c-old`);
  await expect(win).toHaveTitle("bfe2e-win-c-old — BoxForge");
  start("bfe2e-win-c", "-e MARK=again");
  sh(`docker rm -f bfe2e-win-c-old`);
  await expect(win).toHaveTitle("bfe2e-win-c — BoxForge");
  await tab(win, "개요");
  await expect(win.getByTestId("detail")).toContainText("MARK");

  // Made again from the window itself.
  await win.getByRole("button", { name: "고치기" }).click();
  await win.getByRole("dialog").getByRole("button", { name: /다시 만들기/ }).last().click();
  await expect(win.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
  await expect(win.getByRole("tab", { name: "로그" })).toHaveAttribute("aria-selected", "true");
  await expect(win.getByTestId("logs")).toContainText("bfe2e-win-c line");

  sh(`docker rm -f bfe2e-win-c`);
  await expect(win.getByTestId("window-gone")).toContainText("bfe2e-win-c 컨테이너가 없습니다");
  start("bfe2e-win-c");
  await expect(win.getByTestId("logs")).toContainText("bfe2e-win-c line");
});

test("without HTTPS a fourth window is refused, and says why", async ({ page, context }) => {
  const names = ["d", "e", "f", "g"].map((x) => `bfe2e-win-${x}`);
  sh(`docker rm -f ${names.join(" ")} 2>/dev/null || true`);
  names.forEach((n) => start(n));
  await open(page);
  await go(page, "containers");
  const wins = [];
  for (const n of names.slice(0, 3)) wins.push(await openWindow(page, context, n));
  const more = async () => {
    await page.getByTestId(`row-${names[3]}`).getByRole("button", { name: "더보기" }).click();
    await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  };
  await more();
  await expect(page.getByTestId("error")).toContainText("3개까지만");
  await wins[0].close();
  const comes = context.waitForEvent("page");
  await more();
  await expect((await comes).getByTestId("detail")).toBeVisible();
});

test("from the files tab the panel moves too, to the same file; unsaved edits are asked about", async ({ page, context }) => {
  sh(`docker rm -f bfe2e-win-h 2>/dev/null || true`);
  start("bfe2e-win-h");
  sh(`docker exec bfe2e-win-h sh -c 'mkdir -p /data && echo hello-file > /data/note.txt'`);
  await open(page);
  await go(page, "containers");
  await page.getByTestId("row-bfe2e-win-h").getByTitle("bfe2e-win-h", { exact: true }).click();
  await tab(page, "파일");
  const panel = page.getByTestId("detail");
  await panel.getByRole("button", { name: "data", exact: true }).click();

  // At a folder: the panel closes, the window is at the folder.
  let comes = context.waitForEvent("page");
  await panel.getByRole("button", { name: "새 창으로 열기" }).click();
  let win = await comes;
  await expect(panel).toHaveCount(0);
  await expect(win.getByTestId("detail").getByRole("button", { name: "note.txt" })).toBeVisible();
  await win.close();

  // With an edit not saved: asked, and kept when told to.
  await page.getByTestId("row-bfe2e-win-h").getByTitle("bfe2e-win-h", { exact: true }).click();
  await tab(page, "파일");
  await panel.getByRole("button", { name: "data", exact: true }).click();
  await panel.getByRole("button", { name: "note.txt" }).click();
  await panel.getByRole("button", { name: "고치기" }).click();
  await panel.getByRole("textbox", { name: "파일 내용" }).fill("changed");
  await panel.getByRole("button", { name: "새 창으로 열기" }).click();
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText("/data/note.txt");
  await ask.getByRole("button", { name: "계속 고치기" }).click();
  await expect(panel.getByRole("textbox", { name: "파일 내용" })).toHaveValue("changed");
  comes = context.waitForEvent("page");
  await panel.getByRole("button", { name: "새 창으로 열기" }).click();
  await ask.getByRole("button", { name: "버리고 새 창으로 열기" }).click();
  win = await comes;
  await expect(panel).toHaveCount(0);
  await expect(win.getByTestId("file-text")).toContainText("hello-file");
});
