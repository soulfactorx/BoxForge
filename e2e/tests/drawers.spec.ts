import { expect, test, type Page } from "@playwright/test";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.afterAll(sweep);

// Every detail panel on the right: widened by its left edge (one width for
// all, kept), and shown over the whole window and back.
async function resizes(page: Page, testid: string) {
  const panel = page.getByTestId(testid);
  await expect(panel).toBeVisible();
  await page.waitForTimeout(400); // still sliding in
  const width = async () => (await panel.boundingBox())!.width;
  const edge = page.getByTestId(testid + "-resize");
  await edge.dblclick(); // the usual width
  await expect.poll(width).toBeLessThan(640);
  const before = await width();
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x - 200, box.y + 200, { steps: 5 });
  await page.mouse.up();
  const wider = await width();
  expect(wider).toBeGreaterThan(before + 150);

  const view = page.viewportSize()!;
  await panel.getByRole("button", { name: "크게 보기" }).click();
  await expect.poll(width).toBeGreaterThan(view.width - 4);
  await page.keyboard.press("Shift+Escape");
  await expect.poll(width).toBeLessThan(wider + 3);
  await panel.getByRole("button", { name: "크게 보기" }).click();
  await panel.getByRole("button", { name: "원래 크기로 (Shift+Esc)" }).click();
  await expect.poll(width).toBeLessThan(wider + 3);
  return wider;
}

test("the image and volume panels are widened by their edge and shown over the whole window", async ({ page }) => {
  sh(`docker volume rm bfe2e-drawer 2>/dev/null || true`);
  sh(`docker volume create bfe2e-drawer`);
  const errors = await open(page);

  await go(page, "images");
  await page.locator("tr", { hasText: ALPINE.split(":")[0].split("/").pop()! }).first().getByTitle("레이어와 정보 보기").click();
  const wider = await resizes(page, "image-detail");
  await page.getByTestId("image-detail").getByRole("button", { name: "닫기" }).click();

  await go(page, "volumes");
  await page.locator("tr", { hasText: "bfe2e-drawer" }).getByRole("button", { name: /파일 보기|내용 보기/ }).click();
  const panel = page.getByTestId("volume-browser");
  await expect(panel).toBeVisible();
  await page.waitForTimeout(400);
  // The width chosen for the image's panel is every panel's.
  expect(Math.abs((await panel.boundingBox())!.width - wider)).toBeLessThan(3);
  await resizes(page, "volume-browser");
  await panel.getByRole("button", { name: "닫기" }).click();
  expect(errors).toEqual([]);
});
