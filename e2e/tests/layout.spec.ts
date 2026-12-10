import { devices, expect, test } from "@playwright/test";
import { ALPINE, go, open, sh, sweep } from "./helpers";

const pages = ["home", "containers", "compose", "map", "images", "volumes", "networks", "builds", "kube", "settings"];

test.beforeAll(() => {
  sh(`docker run -d --name bfe2e-layout ${ALPINE} sleep 1d`, true);
});
test.afterAll(sweep);

/** What sticks out past the window's sides, outside the tables (which scroll inside their own box). */
const spill = () => {
  const w = window.innerWidth;
  const out: string[] = [];
  for (const e of document.querySelectorAll(".main *")) {
    if (e.closest("table, pre, .xterm, .map-wrap, svg")) continue;
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && (r.right > w + 1 || r.left < -1)) out.push(`${e.tagName.toLowerCase()}.${e.className}`.slice(0, 60));
  }
  return out.slice(0, 5);
};

test.describe("the window as it first opens", () => {
  // main.go opens 1280×800; this is what is left inside the window's frame.
  test.use({ viewport: { width: 1264, height: 760 }, locale: "ko-KR" });
  test.beforeAll(() => {
    // Long names are what push a table sideways.
    sh(`docker network create bfe2e-a-network-with-a-rather-long-name-for-the-table`, true);
    sh(`docker tag ${ALPINE} bfe2e-agent/a-rather-long-image-name:24-bookworm-slim`, true);
    for (const n of ["bfe2e-a-container-with-a-rather-long-name-for-the-table", "bfe2e-another-container-with-a-long-name"])
      sh(`docker run -d --name ${n} --network bfe2e-a-network-with-a-rather-long-name-for-the-table bfe2e-agent/a-rather-long-image-name:24-bookworm-slim sleep 1d`, true);
    sh(`docker run -d --name bfe2e-a-container-with-many-ports -p 18091:80 -p 18092:81 -p 18093:82 ${ALPINE} sleep 1d`, true);
  });
  /** Boxes that scroll sideways, the side menu if it scrolls at all. */
  const scrollers = () => {
    const out: string[] = [];
    const side = document.querySelector(".sidebar");
    if (side && side.scrollHeight > side.clientHeight + 1) out.push(`side menu ${side.scrollHeight - side.clientHeight}px`);
    for (const e of document.querySelectorAll(".main, .main *")) {
      const x = getComputedStyle(e).overflowX;
      if ((x === "auto" || x === "scroll") && e.scrollWidth > e.clientWidth + 1) out.push(`${e.tagName.toLowerCase()}.${e.className} ${e.scrollWidth - e.clientWidth}px`.slice(0, 80));
    }
    // Nothing in a table cell runs over the cell beside it.
    for (const td of document.querySelectorAll(".main table td")) {
      const t = td.getBoundingClientRect();
      for (const c of td.querySelectorAll("*")) {
        const a = c.getBoundingClientRect();
        if (a.width > 0 && (a.left < t.left - 1 || a.right > t.right + 1)) {
          out.push(`over the cell: ${c.textContent?.slice(0, 40)}`);
          break;
        }
      }
    }
    return out;
  };
  for (const id of pages) {
    test(`${id}: no sideways scrollbar, the side menu fits`, async ({ page }) => {
      await open(page);
      await go(page, id);
      await page.waitForTimeout(800);
      expect(await page.evaluate(scrollers)).toEqual([]);
      if (id === "home") {
        // However many failures are listed above it, the rest of the home screen fits without scrolling.
        const over = await page.evaluate(() => {
          const m = document.querySelector(".main")!;
          const extra = (document.querySelector("[data-testid=attention]") as HTMLElement | null)?.offsetHeight ?? 0;
          const leftovers = (document.querySelector("[data-testid=leftovers]") as HTMLElement | null)?.offsetHeight ?? 0;
          return m.scrollHeight - extra - leftovers - m.clientHeight;
        });
        expect(over).toBeLessThanOrEqual(1);
      }
    });
  }
  test("the glossary opens from the home screen", async ({ page }) => {
    await open(page);
    await page.getByTestId("glossary-open").click();
    await expect(page.getByRole("dialog")).toContainText("이미지");
    await page.getByRole("dialog").getByRole("button", { name: "닫기" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("phone, upright", () => {
  const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices["Pixel 7"];
  test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent, locale: "ko-KR" });
  for (const id of pages) {
    test(`${id}: nothing runs off the screen`, async ({ page }) => {
      await open(page);
      await go(page, id);
      await page.waitForTimeout(800);
      expect(await page.evaluate(spill)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });
  }
  test("a container can be renamed without a mouse", async ({ page }) => {
    await open(page);
    await go(page, "containers");
    await expect(page.locator("tr", { hasText: "bfe2e-layout" }).getByRole("button", { name: "이름 변경" })).toBeVisible();
  });
  test("the cells of a table row stay in line", async ({ page }) => {
    await open(page);
    await go(page, "containers");
    const rows = await page.locator("table.grid tbody tr").evaluateAll((trs) => trs.map((tr) => new Set([...tr.children].map((td) => Math.round(td.getBoundingClientRect().top))).size));
    expect(rows.every((n) => n === 1)).toBe(true);
  });
});

test.describe("phone, sideways", () => {
  test.use({ viewport: { width: 844, height: 390 }, locale: "ko-KR" });
  test("every menu entry can be reached and used", async ({ page }) => {
    await open(page);
    for (const id of pages) {
      const entry = page.getByTestId("nav-" + id);
      await entry.scrollIntoViewIfNeeded();
      const hit = await entry.evaluate((e) => {
        const r = e.getBoundingClientRect();
        const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.height >= 20 && (e === t || e.contains(t));
      });
      expect(hit, id).toBe(true);
    }
  });
});

test.describe("menus", () => {
  test.use({ viewport: { width: 1000, height: 600 }, locale: "ko-KR" });
  test("a row's menu shows whole, even at the bottom", async ({ page }) => {
    for (let i = 0; i < 6; i++) sh(`docker run -d --name bfe2e-menu${i} ${ALPINE} sleep 1d`, true);
    await open(page);
    await go(page, "containers");
    await page.waitForTimeout(2000);
    const more = page.getByRole("button", { name: "더보기" });
    await more.last().scrollIntoViewIfNeeded();
    await more.last().click();
    const box = (await page.getByRole("menu").boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(600);
  });
});

test("back and forward between screens, and the side menu folded to its icons", async ({ page }) => {
  await open(page);
  const back = page.getByRole("button", { name: "이전 화면 (Alt+←)" });
  const forward = page.getByRole("button", { name: "다음 화면 (Alt+→)" });
  await expect(back).toBeDisabled();
  await go(page, "images");
  await go(page, "volumes");
  await back.click();
  await expect(page.getByRole("heading", { name: "이미지", exact: true })).toBeVisible();
  await expect(forward).toBeEnabled();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.getByTestId("nav-home")).toHaveClass(/active/);
  await expect(back).toBeDisabled();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.getByTestId("nav-images")).toHaveClass(/active/);
  await forward.click();
  await expect(page.getByTestId("nav-volumes")).toHaveClass(/active/);
  await expect(forward).toBeDisabled();
  // A new screen after going back drops what was ahead.
  await back.click();
  await go(page, "networks");
  await expect(forward).toBeDisabled();

  // Folded: icons only, named when pointed at; kept for the next start.
  const side = page.locator("aside.sidebar");
  const wide = (await side.boundingBox())!.width;
  await page.getByRole("button", { name: "메뉴 접기" }).click();
  await expect.poll(async () => (await side.boundingBox())!.width).toBeLessThan(80);
  await expect(page.getByTestId("nav-images")).toHaveAttribute("title", "이미지");
  await expect(page.getByTestId("nav-images").getByText("이미지")).toBeHidden();
  await page.getByTestId("nav-images").click();
  await expect(page.getByTestId("nav-images")).toHaveClass(/active/);
  await page.reload();
  await expect(page.getByRole("button", { name: "메뉴 펼치기" })).toBeVisible();
  await page.getByRole("button", { name: "메뉴 펼치기" }).click();
  await expect.poll(async () => (await side.boundingBox())!.width).toBe(wide);
});
