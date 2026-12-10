import { test, expect } from "@playwright/test";
import { go, open } from "./helpers";

// Right-click anywhere: an issue about that place, with what is needed to
// find and reproduce it, written for the user to read over and send.
test("issue report from the right-click menu: the place, the commands, secrets hidden, GitHub's page opened", async ({ page }) => {
  // The new-issue page is not opened here: its address is kept.
  await page.addInitScript(() => {
    (window as any).__opened = [];
    window.open = ((url: string) => ((window as any).__opened.push(url), null)) as any;
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await go(page, "volumes");

  // Closed by Escape.
  await page.getByTestId("nav-images").click({ button: "right" });
  const menu = page.getByTestId("issue-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "여기 개선 제안…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await page.getByTestId("nav-images").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "여기 버그 신고…" }).click();
  const dlg = page.getByTestId("issue-dialog");
  await expect(dlg).toContainText("누른 곳: 볼륨");

  await dlg.getByLabel("무엇이 잘못됐나요?").fill("목록이 비어 보입니다 API_KEY=abc123secretvalue ghp_abcdefghijklmnopqrstuvwxyz0123");
  await dlg.getByLabel("어떻게 되기를 기대했나요?").fill("볼륨이 보여야 합니다");
  const body = dlg.getByTestId("issue-body");
  await expect(body).toHaveValue(/## 무엇이 잘못됐나요/);
  await expect(body).toHaveValue(/API_KEY=\*\*\*/);
  await expect(body).not.toHaveValue(/abc123secretvalue|ghp_abcdef/);
  await expect(body).toHaveValue(/- 화면: 볼륨 \(`volumes`\)/);
  await expect(body).toHaveValue(/data-testid: .*`nav-images`/);
  await expect(body).toHaveValue(/## 최근 명령[\s\S]*docker volume ls/);
  await expect(body).toHaveValue(/BoxForge: \S+ \(/);
  await expect(body).toHaveValue(/boxforge-issue v1/);
  await expect(dlg.getByLabel("이슈 제목")).toHaveValue(/^\[버그\] 볼륨/);

  // Without the commands.
  await dlg.getByText(/최근 명령 \d+개 넣기/).click();
  await expect(body).not.toHaveValue(/## 최근 명령/);

  // Without the screenshot: the body is what goes on the clipboard.
  await dlg.getByTestId("issue-image-0").getByRole("button", { name: "빼기" }).click();
  await expect(dlg.getByTestId("issue-image-0")).toHaveCount(0);
  await dlg.getByRole("button", { name: "GitHub에 이슈 쓰기" }).click();
  await expect(dlg.getByTestId("issue-sent")).toContainText("GitHub 이슈 쓰기 화면을 열었습니다");
  await expect(page.getByTestId("cli")).toContainText("# GitHub 이슈 등록: https://github.com/soulfactorx/BoxForge/issues/new (bug)");
  const opened: string[] = await page.evaluate(() => (window as any).__opened);
  expect(opened).toHaveLength(1);
  // The desktop app opens no address with any of these in it (the body
  // has "(" and "`" in it): they go as %XX.
  expect(opened[0]).not.toMatch(/[;|`$\\<>*{}[\]()~! \t\n\r]/);
  const url = new URL(opened[0]);
  expect(url.searchParams.get("body")).toContain("- 화면: 볼륨 (`volumes`)");
  expect(url.origin + url.pathname).toBe("https://github.com/soulfactorx/BoxForge/issues/new");
  expect(url.searchParams.get("labels")).toBe("bug");
  expect(url.searchParams.get("title")).toMatch(/^\[버그\] 볼륨/);
  expect(url.searchParams.get("body")).toContain("볼륨이 보여야 합니다");
  expect(url.searchParams.get("body")).not.toContain("abc123secretvalue");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("## 기대한 동작");
});

test("issue report: the right-click of a field is the browser's own", async ({ page }) => {
  await open(page);
  await go(page, "images");
  const field = page.locator("input").first();
  await field.click({ button: "right" });
  await expect(page.getByTestId("issue-menu")).toHaveCount(0);
});

// Pictures: the screen as it was when the report was asked for (without
// the menu), and images pasted or chosen; the first goes on the clipboard
// when GitHub's page opens, each can be copied or saved.
test("issue report: a screenshot of the screen, images added, copied for pasting into GitHub", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__opened = [];
    window.open = ((url: string) => ((window as any).__opened.push(url), null)) as any;
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await go(page, "images");
  await page.getByTestId("nav-volumes").click({ button: "right" });
  await page.getByTestId("issue-menu").getByRole("menuitem", { name: "여기 버그 신고…" }).click();
  const dlg = page.getByTestId("issue-dialog");
  const first = dlg.getByTestId("issue-image-0");
  await expect(first).toContainText("지금 화면", { timeout: 20_000 });
  // A real picture of the window, at its size.
  const size = await first.locator("img").evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  });
  expect(size).toEqual(await page.evaluate(() => [window.innerWidth, window.innerHeight]));
  await expect(dlg.getByTestId("issue-body")).toHaveValue(/## 스크린샷\n\n<!-- 이미지 1개/);

  // A file chosen, and one pasted (a JPEG, made PNG).
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await dlg.getByTestId("issue-image-input").setInputFiles({ name: "mine.png", mimeType: "image/png", buffer: png });
  await expect(dlg.getByTestId("issue-image-1")).toContainText("mine.png");
  await dlg.getByLabel("무엇이 잘못됐나요?").evaluate(async (el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    const jpeg: Blob = await new Promise((ok) => canvas.toBlob((b) => ok(b!), "image/jpeg"));
    const data = new DataTransfer();
    data.items.add(new File([jpeg], "pasted.jpg", { type: "image/jpeg" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    return bytes.length;
  }, png.toString("base64"));
  await expect(dlg.getByTestId("issue-image-2")).toContainText("pasted.jpg");
  await expect(dlg.getByTestId("issue-body")).toHaveValue(/<!-- 이미지 3개/);
  await dlg.getByTestId("issue-image-1").getByRole("button", { name: "빼기" }).click();
  await expect(dlg.getByTestId("issue-body")).toHaveValue(/<!-- 이미지 2개/);

  await dlg.getByLabel("무엇이 잘못됐나요?").fill("목록이 비어 보입니다");
  await dlg.getByRole("button", { name: "GitHub에 이슈 쓰기" }).click();
  await expect(dlg.getByTestId("issue-sent")).toContainText("첫 번째 이미지를 클립보드에 복사했으니");
  const clip = async () =>
    page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const blob = await item.getType("image/png");
      const bmp = await createImageBitmap(blob);
      return [bmp.width, bmp.height];
    });
  expect(await clip()).toEqual(size);
  // The next one, copied by its button: the pasted JPEG, as a PNG.
  await dlg.getByTestId("issue-image-1").getByRole("button", { name: "복사" }).click();
  await expect(dlg.getByTestId("issue-image-note")).toContainText("이미지 2을(를) 클립보드에 복사했습니다");
  expect(await clip()).toEqual([4, 4]);
  // Saved: the browser downloads it.
  const [dl] = await Promise.all([page.waitForEvent("download"), dlg.getByTestId("issue-image-0").getByRole("button", { name: "파일로 저장" }).click()]);
  expect(dl.suggestedFilename()).toBe("boxforge-issue-1.png");
});

// For a browser not signed in to GitHub, or another browser: the address to
// paste there, nothing opened.
test("issue report: the new-issue address copied, to open in any browser", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__opened = [];
    window.open = ((url: string) => ((window as any).__opened.push(url), null)) as any;
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await go(page, "volumes");
  await page.getByTestId("nav-images").click({ button: "right" });
  await page.getByTestId("issue-menu").getByRole("menuitem", { name: "여기 개선 제안…" }).click();
  const dlg = page.getByTestId("issue-dialog");
  await dlg.getByTestId("issue-image-0").getByRole("button", { name: "빼기" }).click();
  await expect(dlg.getByRole("button", { name: "주소 복사" })).toBeDisabled();
  await dlg.getByLabel("무엇을 바라나요?").fill("이미지 목록을 크기로 정렬하고 싶습니다");
  await dlg.getByRole("button", { name: "주소 복사" }).click();
  await expect(dlg.getByTestId("issue-sent")).toContainText("이슈 쓰기 주소를 클립보드에 복사했습니다");
  await expect(page.getByTestId("cli")).toContainText("# GitHub 이슈 쓰기 주소 복사: https://github.com/soulfactorx/BoxForge/issues/new (enhancement)");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  await expect(dlg.getByTestId("issue-url")).toHaveValue(copied);
  const url = new URL(copied);
  expect(url.origin + url.pathname).toBe("https://github.com/soulfactorx/BoxForge/issues/new");
  expect(url.searchParams.get("labels")).toBe("enhancement");
  expect(url.searchParams.get("body")).toContain("이미지 목록을 크기로 정렬하고 싶습니다");
  expect(await page.evaluate(() => (window as any).__opened)).toHaveLength(0);

  // Too long for an address: the address with a note, and the report copied apart.
  await dlg.getByTestId("issue-body").fill("가".repeat(5000));
  await dlg.getByRole("button", { name: "주소 복사" }).click();
  await expect(dlg.getByTestId("issue-sent")).toContainText("보고서가 길어 주소에 내용을 다 담지 못했습니다");
  expect(new URL(await page.evaluate(() => navigator.clipboard.readText())).searchParams.get("body")).toContain("붙여넣으세요");
  await dlg.getByRole("button", { name: "내용만 복사" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("가".repeat(5000));
});
