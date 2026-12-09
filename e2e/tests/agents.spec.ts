import { devices, expect, test, type Page } from "@playwright/test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(600_000);

// The box's user is an ordinary one (1000 when the tests run as root):
// the folder is opened to it as a user's own folder would be.
const work = mkdtempSync(join(tmpdir(), "bfe2e-agent-"));
chmodSync(work, 0o777);
const box = "bfa-bfe2e-box";
const inBox = (cmd: string) => sh(`docker exec ${box}-agent sh -c '${cmd}'`);

test.afterAll(() => {
  sh(`docker compose -p ${box} down --volumes --remove-orphans`, true);
  sh(`docker compose -p bfa-bfe2e-pi down --volumes --rmi local --remove-orphans`, true);
  sh(`docker compose -p bfa-bfe2e-web down --volumes --remove-orphans`, true);
  sh(`docker compose -p bfa-bfe2e-oc down --volumes --remove-orphans`, true);
  sh(`docker rmi boxforge-agent/bfe2e-oc:latest`, true);
  sh(`docker compose -p bfa-bfe2e-hm down --volumes --remove-orphans`, true);
  sh(`docker rmi boxforge-agent/bfe2e-hm:latest`, true);
  sh(`docker compose -p bfa-bfe2e-guide down --volumes --rmi local --remove-orphans`, true);
  sh(`docker rm -f bfe2e-target`, true);
  sh(`docker compose -p bfa-bfe2e-watch down --volumes --remove-orphans`, true);
  sweep();
});

// A retry starts from nothing: what a failed try left of this box goes
// (else "there is a box named … already").
async function fresh(page: Page, name: string) {
  sh(`docker compose -p bfa-${name} down --volumes --remove-orphans`, true);
  await page.request.post(`/api/call/AgentForget`, { data: [name] }).catch(() => {});
}

async function make(page: Page, name: string, fill: (d: ReturnType<Page["getByRole"]>) => Promise<void>) {
  await fresh(page, name);
  await open(page);
  await go(page, "agents");
  await page.getByRole("button", { name: "새 에이전트 상자" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("상자 이름").fill(name);
  await d.getByRole("textbox", { name: "작업 폴더" }).fill(work);
  await fill(d);
  await d.getByRole("button", { name: "만들고 시작" }).click();
}

test("an agent box: keys kept out of the container's settings, only listed addresses, changes, saved copies, delete", async ({ page }) => {
  await make(page, "bfe2e-box", async (d) => {
    await d.getByLabel("내가 가진 이미지로 (에이전트를 넣지 않음)").check();
    await d.getByLabel("이미지", { exact: true }).fill(ALPINE);
    await d.getByLabel("에이전트를 시작하는 명령").fill("sh");
    await d.getByLabel("연결해도 되는 주소").fill("example.org");
  });
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 180_000 });
  await expect(page.getByTestId("agent-output")).toContainText("끝났습니다");

  // Made safe whatever the image: an ordinary user, no privileges, no way out but the proxy.
  const cfg = JSON.parse(sh(`docker inspect ${box}-agent`))[0];
  expect(cfg.Config.User).not.toBe("");
  expect(cfg.HostConfig.CapDrop).toContain("ALL");
  expect(cfg.HostConfig.SecurityOpt.join()).toContain("no-new-privileges");
  expect(Object.keys(cfg.NetworkSettings.Networks)).toEqual([`${box}_inside`]);

  // A key: in the box's file, not in what the engine shows.
  await page.getByRole("tab", { name: "API 키" }).click();
  await page.getByLabel("키 이름").fill("BFE2E_KEY");
  await page.getByLabel("키 값").fill("s3cret-value");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByTestId("agent-keys")).toContainText("BFE2E_KEY");
  await expect(page.getByTestId("agent-keys")).not.toContainText("s3cret-value");
  expect(sh(`docker inspect ${box}-agent`)).not.toContain("s3cret-value");
  // What a terminal outside the app runs: plain words, the keys read in the box.
  expect(sh(`docker exec ${box}-agent sh /opt/boxforge/run printenv BFE2E_KEY`)).toBe("s3cret-value");
  expect(sh(`docker exec ${box}-agent sh /opt/boxforge/run pwd`)).toBe("/workspace");

  // The terminals, as an editor's tabs: the first opened with the box.
  await page.getByRole("tab", { name: "터미널" }).click();
  const tabs = page.getByTestId("term-tabs");
  await expect(tabs.getByRole("tab")).toHaveText(["sh"]);
  // A new one beside it: a key saved after a terminal opened reaches the next one.
  await page.locator(".agent-term").getByRole("button", { name: "+ sh" }).click();
  await expect(tabs.getByRole("tab")).toHaveText(["sh", "sh 2"]);
  const pane = page.locator('[data-testid="term-pane"]:not([hidden])');
  const rows = pane.locator(".xterm-rows");
  // Typed once the shell is there: keys pressed before the session opens are not kept.
  await expect(rows).toContainText("/workspace", { timeout: 30_000 });
  await pane.locator(".xterm").click();
  await page.keyboard.type("wget -q -T 5 -O- http://blocked.bfe2e.test; echo key-is-$BFE2E_KEY\n");
  await expect(rows).toContainText("key-is-s3cret-value", { timeout: 30_000 });

  // The right-click menu: paste what is on the clipboard, select all, copy.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("echo pasted-$((40+2))"));
  await pane.locator(".term-box").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^복사/ })).toBeDisabled();
  await page.getByRole("menuitem", { name: /붙여넣기/ }).click();
  await expect(rows).toContainText("echo pasted-$((40+2))");
  await pane.locator(".xterm").click();
  await page.keyboard.press("Enter");
  await expect(rows).toContainText("pasted-42");
  await pane.locator(".term-box").click({ button: "right" });
  await page.getByRole("menuitem", { name: "모두 선택" }).click();
  await pane.locator(".term-box").click({ button: "right" });
  await page.getByRole("menuitem", { name: /^복사/ }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("pasted-42");

  // The special-key bar (shown on a phone by itself; here asked for): Ctrl
  // for the next key typed, Tab, and the arrows.
  await pane.getByRole("button", { name: /특수 키 보이기/ }).click();
  const keys = pane.getByTestId("term-keys");
  await pane.locator(".xterm").click();
  await page.keyboard.type("sleep 555\n");
  await expect.poll(() => inBox("ps -o args")).toContain("sleep 555");
  await keys.getByRole("button", { name: "Ctrl" }).click();
  await expect(keys.getByRole("button", { name: "Ctrl" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.type("c");
  await expect.poll(() => inBox("ps -o args")).not.toContain("sleep 555");
  await expect(keys.getByRole("button", { name: "Ctrl" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.type("echo key");
  await keys.getByRole("button", { name: "Tab" }).click(); // no file "key…": the shell rings, nothing more
  await page.keyboard.type("bar-ok\n");
  await expect(rows).toContainText("keybar-ok");
  await keys.getByRole("button", { name: "위" }).click();
  await keys.getByRole("button", { name: "Esc" }).click(); // a lone Esc changes nothing at the prompt here
  await page.keyboard.press("Enter");
  await expect.poll(async () => ((await rows.innerText()).match(/^keybar-ok$/gm) ?? []).length).toBe(2);
  await keys.getByRole("button", { name: "Fn" }).click();
  await expect(keys.getByRole("button", { name: "F12" })).toBeVisible();

  // A full-screen program that ended without leaving its page (a setup, a
  // TUI): its page and what came before are both there to copy.
  await pane.locator(".xterm").click();
  await page.keyboard.type("printf '\\033[?1049h\\033[Hfull-screen-page\\n'\n");
  await expect(rows).toContainText("full-screen-page");
  await pane.locator(".term-box").click({ button: "right" });
  await page.getByRole("menuitem", { name: "글로 보고 골라 복사" }).click();
  const shown = page.getByTestId("term-text").getByLabel("터미널에 나온 글");
  await expect(shown).toContainText("keybar-ok");
  await expect(shown).toContainText("full-screen-page");
  await page.getByTestId("term-text").getByRole("button", { name: "닫기" }).click();
  await pane.locator(".xterm").click();
  await page.keyboard.type("printf '\\033[?1049l'\n");

  // Another page of the box and back: the same terminal, what runs in it still running.
  await page.keyboard.type("sleep 777\n");
  await expect.poll(() => inBox("ps -o args")).toContain("sleep 777");
  await page.getByRole("tab", { name: "API 키" }).click();
  await page.getByRole("tab", { name: "터미널" }).click();
  await expect(rows).toContainText("sleep 777");
  // The list of boxes and back: still open, and counted on the box.
  await page.locator(".crumbs:visible").getByRole("button", { name: "AI 에이전트" }).click();
  await expect(page.getByTestId("agent-bfe2e-box")).toContainText("터미널 2개 열림");
  await page.getByTestId("agent-bfe2e-box").getByRole("button", { name: "제어판 열기" }).click();
  await expect(rows).toContainText("sleep 777");
  expect(inBox("ps -o args")).toContain("sleep 777");
  // Each tab is a terminal of its own.
  await tabs.getByRole("tab", { name: "sh", exact: true }).click();
  await expect(rows).toContainText("/workspace");
  await expect(rows).not.toContainText("sleep 777");

  // Its size: dragged shorter, and the whole window and back.
  const before = (await pane.locator(".term-box").boundingBox())!.height;
  const handle = page.getByRole("separator", { name: "터미널 높이 조절" });
  await handle.scrollIntoViewIfNeeded();
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 120, { steps: 5 });
  await page.mouse.up();
  expect((await pane.locator(".term-box").boundingBox())!.height).toBeLessThan(before - 100);
  await page.getByRole("button", { name: "크게 보기" }).click();
  expect((await pane.locator(".term-box").boundingBox())!.height).toBeGreaterThan(700);
  await page.getByRole("button", { name: "원래 크기로" }).click();
  expect((await pane.locator(".term-box").boundingBox())!.height).toBeLessThan(before - 100);

  // All but this one closed: what the other ran is stopped, not left in the box.
  await tabs.getByRole("button", { name: "이 탭 빼고 모두 닫기" }).click();
  await expect(tabs.getByRole("tab")).toHaveText(["sh"]);
  await expect.poll(() => inBox("ps -o args"), { timeout: 15_000 }).not.toContain("sleep 777");

  await page.locator(".agent-term").getByRole("button", { name: "+ 셸" }).click();
  await expect(tabs.getByRole("tab")).toHaveText(["sh", "셸"]);

  // On a phone, the bar is there without asking.
  const phone = await page.context().browser()!.newContext({ ...devices["Pixel 7"], locale: "ko-KR" });
  const mobile = await phone.newPage();
  await mobile.goto(page.url());
  await go(mobile, "agents");
  await mobile.getByTestId("agent-bfe2e-box").getByRole("button", { name: "제어판 열기" }).click();
  const mpane = mobile.locator('[data-testid="term-pane"]:not([hidden])');
  await expect(mpane.getByTestId("term-keys")).toBeVisible();
  // A finger drawn down the terminal scrolls back through what it showed;
  // its scrollbar can be dragged with a finger too.
  const mrows = mpane.locator(".xterm-rows");
  await expect(mrows).toContainText("/workspace", { timeout: 30_000 });
  await mpane.locator(".xterm").tap();
  await mobile.keyboard.type("seq 1 300\n");
  await expect(mrows).toContainText("300");
  const last = () => mrows.innerText().then((t) => Math.max(0, ...(t.match(/^\d+$/gm) ?? ["0"]).map(Number)));
  expect(await last()).toBe(300);
  const cdp = await phone.newCDPSession(mobile);
  const touch = async (x: number, from: number, to: number) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
    for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from + ((to - from) * i) / 10 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const area = (await mpane.locator(".xterm-screen").boundingBox())!;
  await touch(area.x + area.width / 2, area.y + 40, area.y + area.height - 40);
  await expect.poll(last).toBeLessThan(290);
  const swiped = await last();
  const slider = mpane.locator(".xterm-scrollable-element > .scrollbar.vertical > .slider");
  const knob = (await slider.boundingBox())!;
  await touch(knob.x + knob.width / 2, knob.y + knob.height / 2, area.y + 5);
  await expect.poll(last).toBeLessThan(swiped - 50);
  // All of it as text, past the screen too: a part selected and copied, then all.
  await phone.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mpane.getByTestId("term-keys").getByRole("button", { name: "복사", exact: true }).click();
  const view = mobile.getByTestId("term-text");
  const text = view.getByLabel("터미널에 나온 글");
  await expect(text).toContainText("150");
  // A line tapped to start, another to end; the range shown, and copied.
  await text.locator('[data-line]', { hasText: /^150$/ }).tap();
  await text.locator('[data-line]', { hasText: /^152$/ }).tap();
  await expect(view).toContainText("3줄을 골랐습니다");
  await expect(text.locator(".term-line.picked")).toHaveText(["150", "151", "152"]);
  await view.getByRole("button", { name: "고른 것 복사" }).click();
  await expect(view).toContainText("3줄을 복사했습니다");
  expect(await mobile.evaluate(() => navigator.clipboard.readText())).toBe("150\n151\n152");
  await view.getByRole("button", { name: "모두 복사" }).click();
  const all = await mobile.evaluate(() => navigator.clipboard.readText());
  expect(all).toContain("\n1\n2\n");
  expect(all).toContain("\n300\n");
  await view.getByRole("button", { name: "닫기" }).click();
  await expect(view).toHaveCount(0);
  // A phone's keyboard composing a word at a time (Samsung's, Google's, even
  // for English) and Korean letter by letter (ㅎ→하→한): each letter reaches
  // the program as it is made, not a word later with spaces between.
  await mpane.locator(".xterm").tap();
  // The keyboard's events, as a phone's keyboard gives them.
  const ime = (steps: [string, ...string[]][]) =>
    mobile.evaluate((steps) => {
      const ta = document.querySelector('[data-testid="term-pane"]:not([hidden]) .xterm-helper-textarea') as HTMLTextAreaElement;
      for (const [what, ...args] of steps) {
        if (what === "input") {
          ta.value = args[0];
          ta.dispatchEvent(new InputEvent("input", { inputType: args[1], data: args[2], bubbles: true }));
        } else ta.dispatchEvent(new CompositionEvent(what, { bubbles: true, data: args[0] ?? "" }));
      }
    }, steps);
  const composing = (before: string, parts: string[]): [string, ...string[]][] => parts.flatMap((p) => [["compositionupdate", p], ["input", before + p, "insertCompositionText", p]] as [string, ...string[]][]);
  await ime([["compositionstart"], ...composing("", ["e", "ec", "ech", "echo"]), ["compositionend", "echo"], ["input", "echo ", "insertText", " "]]);
  await ime([["compositionstart"], ...composing("echo ", ["ㅎ", "하", "한", "한ㄱ", "한그"])]);
  // Still being composed, and already with the program (a word later, before).
  await expect(mrows).toContainText("echo 한그", { timeout: 10_000 });
  await ime([...composing("echo ", ["한글"]), ["compositionend", "한글"], ["input", "echo 한글 ", "insertText", " "]]);
  await ime([["compositionstart"], ...composing("echo 한글 ", ["o", "ok"]), ["compositionend", "ok"]]);
  await expect(mrows).toContainText("echo 한글 ok", { timeout: 10_000 });
  await mobile.keyboard.press("Enter");
  await expect.poll(() => mrows.innerText()).toMatch(/^한글 ok$/m);
  expect(await mrows.innerText()).not.toMatch(/한 글|echoecho|okok/);
  // The head of the panel on a phone: its state on one line, not broken letter by letter.
  const head = (await mobile.getByTestId("agent-state").boundingBox())!;
  expect(head.height).toBeLessThan(40);

  // A page opened while a job runs (a browser closed during a build) finds
  // it, shows what it said, follows it to its end; another start meanwhile is refused.
  let calls = 0;
  await mobile.route("**/api/call/ComposeJobs", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ result: [{ key: "earlier-1", project: box, action: "upbuild", running: calls++ < 2, lines: ["#5 [agent 3/4] RUN npm install -g openclaw"] }] }),
    }),
  );
  await mobile.reload();
  await go(mobile, "agents");
  await expect(mobile.getByTestId("agent-bfe2e-box")).toContainText("작업 중");
  await mobile.getByTestId("agent-bfe2e-box").getByRole("button", { name: "제어판 열기" }).click();
  const out = mobile.getByTestId("agent-output").filter({ visible: true });
  await expect(out).toContainText("(진행 중이던 작업)");
  await expect(out).toContainText("RUN npm install -g openclaw");
  await expect(out).toContainText("끝났습니다", { timeout: 15_000 });
  await phone.close();

  await tabs.getByRole("button", { name: "모두 닫기", exact: true }).click();
  await expect(page.locator(".agent-term")).toContainText("열린 터미널이 없습니다");

  await page.getByRole("tab", { name: "연결 기록" }).click();
  const conns = page.getByTestId("agent-connections");
  const row = conns.getByRole("row", { name: /blocked\.bfe2e\.test/ });
  await expect(row).toContainText("막힘", { timeout: 15_000 });
  await row.getByRole("button", { name: "허용" }).click();
  await expect(row).toContainText("허용함");
  const dir = sh(`docker inspect ${box}-egress --format '{{range .Mounts}}{{.Source}}{{end}}'`);
  expect(readFileSync(join(dir, "allow.txt"), "utf8")).toContain("blocked.bfe2e.test");

  // What the agent changed, and going back to a saved copy.
  inBox("echo first > /workspace/notes.txt");
  await page.getByRole("tab", { name: "저장 · 되돌리기" }).click();
  await page.getByLabel("저장 이름").fill("before");
  await page.getByRole("button", { name: "지금 상태 저장" }).click();
  await expect(page.getByTestId("agent-snapshots")).toContainText("before");
  inBox("echo second > /workspace/notes.txt; echo x > /workspace/extra.txt");

  await page.getByRole("tab", { name: "바뀐 파일" }).click();
  const changes = page.getByTestId("agent-changes");
  await expect(changes).toContainText("extra.txt");
  await changes.getByRole("button", { name: "notes.txt" }).click();
  await expect(page.locator(".log-box.diff")).toContainText("second");

  await page.getByRole("tab", { name: "저장 · 되돌리기" }).click();
  await page.getByTestId("agent-snapshots").getByRole("button", { name: "되돌리기" }).click();
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText("모두 지워지고");
  await ask.getByRole("button", { name: "되돌리기" }).click();
  await expect.poll(() => inBox("cat /workspace/notes.txt; ls /workspace")).toBe("first\nnotes.txt");

  // A page gone without its last request arriving (its terminals' close
  // lost on the way): the server ends what it opened, once it isn't back.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await go(other, "agents");
  await other.getByTestId("agent-bfe2e-box").getByRole("button", { name: "제어판 열기" }).click();
  await other.locator(".agent-term").getByRole("button", { name: "+ 셸" }).click();
  const opane = other.locator('[data-testid="term-pane"]:not([hidden])');
  await expect(opane.locator(".xterm-rows")).toContainText("/workspace", { timeout: 30_000 });
  await opane.locator(".xterm").click();
  await other.keyboard.type("sleep 778\n");
  await expect.poll(() => inBox("ps -o args"), { timeout: 15_000 }).toContain("sleep 778");
  await other.route("**/api/call/TermClose", (r) => r.abort());
  await other.close();
  await expect.poll(() => inBox("ps -o args"), { timeout: 30_000 }).not.toContain("sleep 778");

  // Deleting says what goes, and takes the box and its copies away; the folder stays.
  await page.getByRole("button", { name: "상자 삭제" }).click();
  const del = page.getByRole("dialog");
  await expect(del).toContainText("저장해 둔 작업 폴더 복사본");
  await expect(del).toContainText(work);
  await del.getByRole("button", { name: "삭제" }).click();
  await expect(page.getByRole("button", { name: "새 에이전트 상자" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("agent-bfe2e-box")).toHaveCount(0);
  expect(sh(`docker ps -aq --filter name=${box}`)).toBe("");
  expect(sh(`docker volume ls -q --filter name=${box}`)).toBe("");
  expect(readFileSync(join(work, "notes.txt"), "utf8")).toBe("first\n");
});

test("a box's port opens at once, the box running on; its browser box shows the box's own page", async ({ page, request }) => {
  await make(page, "bfe2e-web", async (d) => {
    await d.getByLabel("내가 가진 이미지로 (에이전트를 넣지 않음)").check();
    await d.getByLabel("이미지", { exact: true }).fill(ALPINE);
    await d.getByLabel("에이전트를 시작하는 명령").fill("sh");
    await d.getByLabel("브라우저 상자 함께 만들기").check();
  });
  const web = "bfa-bfe2e-web";
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 300_000 });
  await expect.poll(() => sh(`docker inspect -f '{{.State.Running}}' ${web}-browser`, true), { timeout: 120_000 }).toBe("true");
  // Built by BoxForge with a font for Korean (where its packages can be fetched),
  // and Firefox's policies in place.
  if (!process.env.E2E_NO_BROWSER_FONT) expect(sh(`docker exec ${web}-browser sh -c 'fc-list :lang=ko | head -n 1'`, true)).toContain("CJK");
  expect(sh(`docker exec ${web}-browser cat /usr/lib/firefox/distribution/policies.json`, true)).toContain('"policies"');
  // A page served in the box on its localhost only: each request written down.
  sh(`docker exec -d ${web}-agent sh -c 'while true; do printf "HTTP/1.0 200 OK\\r\\nContent-Length: 10\\r\\n\\r\\nhello-port" | nc -l -s 127.0.0.1 -p 18080 >> /tmp/req; done'`);
  const id = sh(`docker inspect -f '{{.Id}}' ${web}-agent`);

  await page.getByRole("tab", { name: "웹 · 포트" }).click();
  const ports = page.getByTestId("agent-ports");
  await ports.getByLabel("열 포트").fill("18080");
  await ports.getByRole("button", { name: "포트 열기" }).click();
  const row = ports.getByRole("row", { name: /localhost:18080/ });
  await expect(row).toContainText("127.0.0.1:");
  const local = +(/127\.0\.0\.1:(\d+)/.exec(await row.innerText())![1]);
  await expect.poll(async () => (await request.get(`http://127.0.0.1:${local}/`).catch(() => null))?.text() ?? "").toBe("hello-port");
  // Opened at once: the box wasn't made again.
  expect(sh(`docker inspect -f '{{.Id}}' ${web}-agent`)).toBe(id);

  // The browser box opens the box's page as its own localhost; on this PC only its picture's page opens.
  const shown = page.context().waitForEvent("page");
  await row.getByRole("button", { name: "브라우저 상자로" }).click();
  const view = await shown;
  await view.waitForLoadState();
  expect(view.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
  // The screen itself (a websocket) comes through BoxForge's way in: the VNC server answers.
  const rfb = await view.evaluate(
    () =>
      new Promise<string>((done) => {
        const ws = new WebSocket(`ws://${location.host}/websockify`, ["binary"]);
        ws.binaryType = "arraybuffer";
        ws.onmessage = (e) => (done(new TextDecoder().decode(e.data as ArrayBuffer)), ws.close());
        ws.onerror = () => done("error");
        setTimeout(() => done("timeout"), 15_000);
      }),
  );
  expect(rfb).toContain("RFB");
  await expect.poll(() => sh(`docker exec ${web}-agent cat /tmp/req`, true), { timeout: 90_000 }).toContain("GET / HTTP");
  await view.close();
  // Its screen is locked: the agent beside it, in the same network, is
  // refused (only BoxForge's way in has the key), and there is no VNC port.
  expect(sh(`docker exec ${web}-agent sh -c 'wget -q -O- http://127.0.0.1:5800/ 2>&1; true'`, true)).toContain("403");
  expect(sh(`docker exec ${web}-agent sh -c 'nc -z -w 3 127.0.0.1 5900; echo "vnc $?"'`, true)).toContain("vnc 1");

  await row.getByRole("button", { name: "빼기" }).click();
  await expect(ports.getByRole("row", { name: /localhost:18080/ })).toHaveCount(0);
  await expect.poll(async () => (await request.get(`http://127.0.0.1:${local}/`, { timeout: 3000 }).catch(() => null)) === null).toBe(true);

  // A service kept running beside the box: its state, what it last wrote,
  // and starting it again, from the same tab.
  const spec = (await (await request.post("/api/call/AgentBoxes", { data: [] })).json()).result.find((b: { spec: { name: string } }) => b.spec.name === "bfe2e-web");
  await request.post("/api/call/AgentSave", { data: [{ ...spec.spec, service: "sh -c 'echo gateway-said-hello; exec sleep 1d'" }, false] });
  await page.getByRole("button", { name: "설정대로 다시 올리기" }).click();
  await expect(page.getByTestId("agent-output").filter({ visible: true })).toContainText("끝났습니다", { timeout: 120_000 });
  await page.getByRole("tab", { name: "웹 · 포트" }).click();
  const gw = page.getByTestId("agent-gateway");
  await expect(gw).toContainText("게이트웨이: 실행 중", { timeout: 30_000 });
  await gw.getByRole("button", { name: "게이트웨이 기록 보기" }).click();
  await expect(gw.locator(".gateway-log")).toContainText("gateway-said-hello");
  // It shares the box's processes: seen from the box itself.
  expect(sh(`docker exec ${web}-agent ps -o args`)).toContain("sleep 1d");
  await gw.getByRole("button", { name: "게이트웨이 다시 켜기" }).click();
  await expect(page.getByTestId("cli")).toContainText(`docker compose -p ${web} restart service`);
  sh(`docker compose -p ${web} down --volumes --remove-orphans`, true);
});

test("the whole internet, recorded: where the box connects is written down, and what is open now is seen", async ({ page }) => {
  await make(page, "bfe2e-watch", async (d) => {
    await d.getByLabel("내가 가진 이미지로 (에이전트를 넣지 않음)").check();
    await d.getByLabel("이미지", { exact: true }).fill(ALPINE);
    await d.getByLabel("에이전트를 시작하는 명령").fill("sh");
    await d.getByRole("radio", { name: /인터넷 전체 · 기록/ }).check();
  });
  const w = "bfa-bfe2e-watch";
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 300_000 });
  await expect.poll(() => sh(`docker inspect -f '{{.State.Running}}' ${w}-egress`, true), { timeout: 60_000 }).toBe("true");
  // Somewhere to go: a little server beside the box (the internet, here).
  sh(`docker run -d --name bfe2e-target --network ${w}_default ${ALPINE} sh -c 'sleep 600 | nc -l -p 9001 & while true; do printf "HTTP/1.0 200 OK\\r\\n\\r\\nhi" | nc -l -p 9000; done'`);
  // Through the proxy (wget takes it): let through, and written down by name.
  await expect.poll(() => sh(`docker exec ${w}-agent wget -qO- http://bfe2e-target:9000/`, true), { timeout: 30_000 }).toBe("hi");
  await page.getByRole("tab", { name: "연결 기록" }).click();
  const log = page.getByTestId("agent-connections");
  await expect(log.getByRole("row", { name: /bfe2e-target:9000/ })).toContainText("허용", { timeout: 15_000 });
  // Not through the proxy (nc goes its own way): not stopped, and seen among what is open now.
  sh(`docker exec -d ${w}-agent sh -c 'sleep 600 | nc bfe2e-target 9001'`);
  const ip = sh(`docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' bfe2e-target`);
  await page.getByRole("button", { name: "보기", exact: true }).click();
  const open = page.getByTestId("agent-sockets");
  await expect(open.getByRole("row", { name: new RegExp(`${ip.replace(/\./g, "\\.")}:9001`) })).toContainText("nc", { timeout: 15_000 });
  await expect(page.getByTestId("cli")).toContainText(`docker exec ${w}-agent cat /proc/net/tcp`);
  // Its settings open (a box not on "AI services only" has no list of addresses).
  await page.getByRole("button", { name: "설정 바꾸기" }).click();
  await expect(page.getByRole("dialog")).toContainText("bfe2e-watch 설정 바꾸기");
  await expect(page.getByRole("dialog").getByRole("radio", { name: /인터넷 전체 · 기록/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  sh(`docker rm -f bfe2e-target`, true);
  sh(`docker compose -p ${w} down --volumes --remove-orphans`, true);
});

test("an agent's update that runs out of its time, or fails, says so above its terminal", async ({ page, request }) => {
  // A recipe of the user's: its update is stopped at its time limit (3 s).
  // The box is the agents' base image as it is (nothing to build).
  const recipes = join(tmpdir(), "bfe2e-recipes");
  const file = join(recipes, "bfe2e-upd.yaml");
  const recipe = (update: string) => writeFileSync(file, `id: bfe2e-upd\nname: BFE2E Upd\ngroup: hot\ncommand: sh\nupdate: ${update}\n`);
  mkdirSync(recipes, { recursive: true });
  recipe("timeout -k 2 3 sleep 60");
  const base = process.env.E2E_NODE || "node:24-bookworm-slim";
  try {
    await fresh(page, "bfe2e-upd");
    const made = await (
      await request.post("/api/call/AgentSave", { data: [{ name: "bfe2e-upd", agents: ["bfe2e-upd"], workspace: work, network: "none", memory: 1, cpus: 1, pids: 128 }, true] })
    ).json();
    if (!sh(`docker image inspect -f ok ${base}`, true).includes("ok")) sh(`docker pull -q ${base}`);
    sh(`docker tag ${base} boxforge-agent/bfe2e-upd:latest`);
    sh(`docker compose -f '${made.result.file}' up -d --no-build`);
    const panel = async () => {
      await open(page);
      await go(page, "agents");
      await page.getByTestId("agent-bfe2e-upd").getByRole("button", { name: "제어판 열기" }).click();
    };
    await panel();
    await page.getByRole("button", { name: "에이전트 업데이트" }).click();
    await expect(page.getByRole("tab", { name: "BFE2E Upd 업데이트" })).toBeVisible();
    await expect(page.getByTestId("cli")).toContainText("sh /opt/boxforge/run timeout -k 2 3 sleep 60");
    const late = page.getByTestId("term-late");
    await expect(late).toContainText('"BFE2E Upd 업데이트"이 3초 안에 끝나지 않아 멈췄습니다', { timeout: 30_000 });
    await expect(page.getByTestId("term-failed")).toHaveCount(0);
    await late.getByRole("button", { name: "닫기" }).click();
    await expect(late).toHaveCount(0);

    // One that fails at once: its exit code is said.
    recipe("ls /bfe2e-no-such-folder");
    await panel();
    await page.getByRole("button", { name: "에이전트 업데이트" }).click();
    await expect(page.getByTestId("term-failed")).toContainText('"BFE2E Upd 업데이트"이 실패했습니다(종료 코드 2)', { timeout: 30_000 });
    await expect(page.getByTestId("term-late")).toHaveCount(0);

    // One that works says nothing.
    recipe("true");
    await panel();
    await page.getByRole("button", { name: "에이전트 업데이트" }).click();
    await expect(page.locator(".term-tab.ended", { hasText: "BFE2E Upd 업데이트" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("term-failed")).toHaveCount(0);
    await expect(page.getByTestId("term-late")).toHaveCount(0);
  } finally {
    rmSync(file, { force: true });
    sh(`docker compose -p bfa-bfe2e-upd down --volumes --remove-orphans`, true);
    sh(`docker rmi boxforge-agent/bfe2e-upd:latest`, true);
  }
});

test("a Pi box is built with the agent in it", async ({ page }) => {
  // Builds install from the internet: not where builds can't reach it.
  test.skip(!!process.env.E2E_NO_AGENT_BUILD, "builds can't reach the internet here");
  await make(page, "bfe2e-pi", async (d) => {
    await expect(d.getByLabel(/Pi Coding Agent/)).toBeChecked();
  });
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 540_000 });
  expect(sh(`docker exec bfa-bfe2e-pi-agent sh -c 'id -u; command -v pi'`)).toMatch(/^\d+\n.*\/pi$/);
});

test("an OpenClaw box opens with its setup; its gateway waits for that, then starts by itself", async ({ page, request }) => {
  // OpenClaw is installed from the internet. Where builds can't reach it,
  // E2E_OPENCLAW_IMAGE names an image with OpenClaw in it, used as the box's.
  const standin = process.env.E2E_OPENCLAW_IMAGE;
  test.skip(!!process.env.E2E_NO_AGENT_BUILD && !standin, "builds can't reach the internet here");
  const oc = "bfa-bfe2e-oc";
  test.setTimeout(1_500_000); // built, then updated, from the internet
  const procs = () => sh(`docker exec ${oc}-agent sh -c 'for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null; echo; done'`, true)
      .split("\n")
      .filter((l) => !l.includes("BoxForge:")) // the gateway's wait names the setup too
      .join("\n");
  // Its setup running in the box: OpenClaw may rename its process to a bare
  // "openclaw" (its arguments gone), and nothing else in the box is OpenClaw.
  const setup = () => procs().split("\n").some((l) => /onboard/.test(l) || l.trim() === "openclaw");
  const panel = async () => {
    await go(page, "agents");
    await page.getByTestId("agent-bfe2e-oc").getByRole("button", { name: "제어판 열기" }).click();
  };
  if (standin) {
    await fresh(page, "bfe2e-oc");
    const made = await (
      await request.post("/api/call/AgentSave", {
        data: [{ name: "bfe2e-oc", agents: ["openclaw"], workspace: work, network: "full", ports: [18789], service: "openclaw gateway --port 18789 --bind loopback", memory: 4, cpus: 2, pids: 512 }, true],
      })
    ).json();
    sh(`docker tag ${standin} boxforge-agent/bfe2e-oc:latest`);
    sh(`docker compose -f '${made.result.file}' up -d --no-build`);
    await open(page);
    await panel();
  } else {
    await make(page, "bfe2e-oc", async (d) => {
      await d.getByLabel(/Pi Coding Agent/).uncheck();
      await d.getByLabel(/^OpenClaw \(/).check();
      await d.getByLabel(/브라우저 상자 함께 만들기/).uncheck();
      // Its gateway is kept running from the start: it waits for the setup.
      await expect(d.getByLabel(/메신저 게이트웨이처럼/)).toBeChecked();
      // A limit its gateway runs well in.
      await expect(d.getByLabel(/메모리 \(GB\)/)).toHaveValue("8");
    });
  }
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 540_000 });

  // Not set up: the terminal opens with its setup, and the gateway waits
  // for it (not ending, to be started again and again).
  await expect(page.getByRole("tab", { name: "OpenClaw 설정" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("setup-needed")).toContainText("OpenClaw 설정이 아직 안 됐습니다");
  await expect(page.getByTestId("cli")).toContainText(`docker exec -it ${oc}-agent sh /opt/boxforge/run openclaw onboard`);
  await expect.poll(() => sh(`docker logs ${oc}-service 2>&1`, true), { timeout: 60_000 }).toContain("설정을 기다리는 중");
  await page.getByRole("tab", { name: "웹 · 포트" }).click();
  await expect(page.getByTestId("page-setup-needed")).toBeVisible();
  await expect(page.getByTestId("gateway-stage")).toContainText("게이트웨이: 설정을 기다리는 중", { timeout: 30_000 });

  // The page left half-way: its setup ends with it (else the next one
  // finds the last one still holding its lock).
  await expect.poll(setup, { timeout: 60_000 }).toBe(true);
  await page.reload();
  await expect.poll(setup, { timeout: 30_000 }).toBe(false);

  // Opened again it starts its setup again; set up meanwhile (as its wizard
  // would, which may go on into OpenClaw's chat instead of ending): the screen
  // sees it, and the gateway starts by itself, once.
  await panel();
  await expect(page.getByTestId("setup-needed")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("agent-facts")).toContainText(/OpenClaw \(\d/, { timeout: 60_000 }); // its version
  await page.getByRole("button", { name: "OpenClaw 설정 닫기" }).click();
  await expect.poll(setup, { timeout: 30_000 }).toBe(false);
  sh(`docker exec ${oc}-agent sh /opt/boxforge/run openclaw onboard --non-interactive --accept-risk --mode local --no-install-daemon --skip-health --auth-choice skip`);
  await expect(page.getByTestId("setup-done")).toContainText("OpenClaw 설정이 끝났습니다", { timeout: 30_000 });
  await expect(page.getByTestId("setup-needed")).toHaveCount(0);
  await page.getByRole("button", { name: "웹 화면 열러 가기" }).click();
  // Its state says how far it is: ready once it answers on its port.
  await expect(page.getByTestId("gateway-stage")).toContainText("게이트웨이: 준비됨", { timeout: 180_000 });
  await expect.poll(() => sh(`docker logs ${oc}-service 2>&1`, true), { timeout: 60_000 }).toContain("[gateway] ready");
  expect(sh(`docker inspect -f '{{.RestartCount}}' ${oc}-service`)).toBe("0");
  // What the screen asks of the box while it shows all this doesn't pile up
  // there (piled up, the checks took the box's threads and memory).
  for (let i = 0; i < 15; i++) {
    expect(procs().split("\n").filter((l) => l.trim()).length).toBeLessThan(30);
    await page.waitForTimeout(1000);
  }
  // Its link takes a few seconds: the button says so, and isn't pressed twice.
  const shown = page.context().waitForEvent("page", { timeout: 90_000 });
  const opener = page.getByTestId("agent-page").getByRole("button", { name: /내 PC 브라우저로 열기|여는 중/ });
  await opener.click();
  await expect(opener).toBeDisabled();
  await expect(opener).toContainText("여는 중");
  const view = await shown;
  expect(view.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
  await view.close();
  await expect(opener).toBeEnabled();
  await page.reload();
  await panel();
  await expect(page.getByRole("tab", { name: "셸" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("setup-needed")).toHaveCount(0);

  // OpenClaw knows BoxForge keeps its gateway running: its own update says
  // to update from here, instead of failing half-way.
  expect(sh(`docker exec ${oc}-service printenv OPENCLAW_SUPERVISOR_MODE`)).toBe("external");
  if (standin) return; // brought up again, the box is built: not where builds can't reach the internet
  // Updated: its gateway stopped while the package is replaced, started again after.
  await page.getByRole("button", { name: "에이전트 업데이트" }).click();
  await expect(page.getByTestId("cli")).toContainText(`docker compose -p ${oc} -f`, { timeout: 120_000 });
  await expect.poll(() => sh(`docker inspect -f '{{.State.Running}}' ${oc}-service`, true), { timeout: 180_000 }).toBe("false");
  await expect(page.getByRole("tab", { name: "OpenClaw 업데이트" })).toBeVisible({ timeout: 60_000 });
  // npm from the internet: a stalled download is given up after a minute
  // and tried again; the whole update is stopped at 10 minutes, and the
  // page says so. Ended, its gateway is started again either way.
  await expect(page.getByTestId("cli")).toContainText(`docker compose -p ${oc} -f`, { timeout: 660_000 });
  await expect(page.getByTestId("term-late"), "the update ran out of its 10 minutes: npm's download stalled (see the terminal)").toHaveCount(0);
  await expect.poll(() => sh(`docker inspect -f '{{.State.Running}}' ${oc}-service`, true), { timeout: 300_000 }).toBe("true");
  await page.getByRole("tab", { name: "웹 · 포트" }).click();
  await expect(page.getByTestId("gateway-stage")).toContainText("게이트웨이: 준비됨", { timeout: 180_000 });
});

test("a Hermes box: installed as its maker has it, its page and its gateway kept running, its setup, its check-up", async ({ page, request }) => {
  // Hermes is installed from the internet by its own installer. Where builds
  // can't reach it, E2E_HERMES_IMAGE names an image with Hermes in the home.
  const standin = process.env.E2E_HERMES_IMAGE;
  test.skip(!!process.env.E2E_NO_AGENT_BUILD && !standin, "builds can't reach the internet here");
  const hm = "bfa-bfe2e-hm";
  const panel = async () => {
    await go(page, "agents");
    await page.getByTestId("agent-bfe2e-hm").getByRole("button", { name: "제어판 열기" }).click();
  };
  if (standin) {
    const kinds = (await (await request.post("/api/call/AgentCatalog", { data: [] })).json()).result.kinds;
    const k = kinds.find((x: { id: string }) => x.id === "hermes");
    await fresh(page, "bfe2e-hm");
    const made = await (
      await request.post("/api/call/AgentSave", {
        data: [{ name: "bfe2e-hm", agents: ["hermes"], workspace: work, network: k.network, ports: [k.port], service: k.service, memory: k.memory, cpus: 2, pids: k.pids }, true],
      })
    ).json();
    sh(`docker tag ${standin} boxforge-agent/bfe2e-hm:latest`);
    sh(`docker compose -f '${made.result.file}' up -d --no-build`);
    await open(page);
    await panel();
  } else {
    await make(page, "bfe2e-hm", async (d) => {
      await d.getByLabel(/Pi Coding Agent/).uncheck();
      await d.getByLabel(/^Hermes Agent \(/).check();
      await d.getByLabel(/브라우저 상자 함께 만들기/).uncheck();
      // Set for it: the internet (it fetches its tools), its page and its gateway kept running.
      await expect(d).toContainText("네트워크를 \"인터넷 전체 · 기록\"로 바꿨습니다");
      await expect(d.getByRole("textbox", { name: /서비스 명령/ })).toHaveValue(/hermes dashboard[\s\S]*hermes gateway/);
    });
  }
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 900_000 });
  // Installed into the box user's home, as its installer does it.
  expect(sh(`docker exec ${hm}-agent sh -c 'command -v hermes; id -u'`)).toMatch(/^\/home\/agent\/.*hermes\n\d+$/);

  // Not set up: the terminal opens with its setup; its version and check-up are at hand.
  await expect(page.getByRole("tab", { name: "Hermes Agent 설정" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("setup-needed")).toContainText("Hermes Agent 설정이 아직 안 됐습니다");
  await expect(page.getByTestId("agent-facts")).toContainText(/Hermes Agent \(.+\)/, { timeout: 90_000 });
  await page.getByRole("button", { name: "+ Hermes Agent 진단" }).click();
  await expect(page.getByRole("tab", { name: "Hermes Agent 진단" })).toBeVisible();
  await expect(page.getByTestId("cli")).toContainText(`docker exec -it ${hm}-agent sh /opt/boxforge/run hermes doctor`);

  // Its page and its gateway both kept running; its page opens here before the setup (keys are set there too).
  await page.getByRole("tab", { name: "웹 · 포트" }).click();
  await expect(page.getByTestId("gateway-stage")).toContainText("게이트웨이: 준비됨", { timeout: 300_000 });
  const log = sh(`docker logs ${hm}-service 2>&1`, true);
  expect(log).toContain("켭니다: hermes dashboard");
  expect(log).toContain("켭니다: hermes gateway");
  const shown = page.context().waitForEvent("page", { timeout: 90_000 });
  await page.getByTestId("agent-page").getByRole("button", { name: /내 PC 브라우저로 열기/ }).click();
  const view = await shown;
  await view.waitForLoadState();
  await expect(view).toHaveTitle(/Hermes/, { timeout: 60_000 });
  await view.close();

  // A key put in (as its setup or its page would): set up, seen at once.
  sh(`docker exec ${hm}-agent sh -c 'mkdir -p ~/.hermes && echo OPENROUTER_API_KEY=sk-or-e2e >> ~/.hermes/.env'`);
  await page.getByRole("tab", { name: "터미널" }).click();
  await expect(page.getByTestId("setup-done")).toContainText("Hermes Agent 설정이 끝났습니다", { timeout: 30_000 });
  expect(sh(`docker inspect -f '{{.RestartCount}}' ${hm}-service`)).toBe("0");
});

test("an agent of a guide: an empty box, installed from its terminal by the steps shown", async ({ page }) => {
  test.skip(!!process.env.E2E_NO_AGENT_BUILD, "builds can't reach the internet here");
  await make(page, "bfe2e-guide", async (d) => {
    await d.getByLabel(/Pi Coding Agent/).uncheck();
    await d.getByLabel(/^Gemini CLI \(/).check();
    // Its installer fetches from many places (node headers for a native module): the whole internet.
    await expect(d).toContainText("설치할 때 여러 곳에서 받아 오므로 네트워크를 \"인터넷 전체\"로 바꿨습니다");
  });
  await expect(page.getByTestId("agent-state")).toContainText("실행 중", { timeout: 540_000 });
  // Not put in when the box was made: its steps instead.
  expect(sh(`docker exec bfa-bfe2e-guide-agent sh -c 'command -v gemini || echo none'`)).toBe("none");
  const guide = page.getByTestId("agent-guide");
  await expect(guide).toContainText("Gemini CLI 설치 안내");
  await expect(guide).toContainText("npm install -g @google/gemini-cli");
  await expect(page.getByRole("button", { name: "+ Gemini CLI", exact: true })).toHaveCount(0);
  await guide.getByRole("button", { name: "터미널에서 실행" }).first().click();
  await expect(page.getByTestId("setup-done")).toContainText("Gemini CLI이(가) 설치됐습니다", { timeout: 300_000 });
  await expect(guide).toHaveCount(0);
  await expect(page.getByRole("button", { name: "+ Gemini CLI", exact: true })).toBeVisible();
  expect(sh(`docker exec bfa-bfe2e-guide-agent sh -c 'command -v gemini'`)).toMatch(/^\/home\/agent\//);
});

test("a certificate error while making a box: what to do, by the kind of error", async ({ page }) => {
  test.skip(!!process.env.E2E_NO_AGENT_BUILD, "builds can't reach the internet here");
  // A recipe of the user's whose install fails as Python 3.13+ does on a company certificate.
  const recipes = join(tmpdir(), "bfe2e-recipes");
  mkdirSync(recipes, { recursive: true });
  writeFileSync(
    join(recipes, "bfe2e-cert.yaml"),
    'id: bfe2e-cert\nname: BFE2E Cert\ncommand: sh\ninstall: |\n  RUN echo "urlopen error [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: CA cert does not include key usage extension" && exit 1\n',
  );
  try {
    await make(page, "bfe2e-cert", async (d) => {
      await d.getByLabel(/Pi Coding Agent/).uncheck();
      await d.getByLabel(/^BFE2E Cert \(/).check();
    });
    const hint = page.getByTestId("agent-cert-hint");
    await expect(hint).toContainText("최신 Python(3.13 이상)의 엄격한 검사", { timeout: 300_000 });
    await expect(hint).not.toContainText("IT 부서에서 받은 회사 루트 인증서");
  } finally {
    rmSync(join(recipes, "bfe2e-cert.yaml"), { force: true });
  }
});
