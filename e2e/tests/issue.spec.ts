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
