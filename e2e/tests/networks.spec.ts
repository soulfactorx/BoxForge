import { expect, test } from "@playwright/test";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.beforeAll(() => {
  sh(`docker network create bfe2e-netpick`, true);
  for (const n of ["bfe2e-netpick-alpha", "bfe2e-netpick-beta", "bfe2e-netpick-gamma"]) sh(`docker run -d --name ${n} ${ALPINE} sleep 1d`, true);
});
test.afterAll(sweep);

test("a container to connect is found by typing, then connected", async ({ page }) => {
  await open(page);
  await go(page, "networks");
  await page.locator("tr", { hasText: "bfe2e-netpick" }).first().getByRole("button", { name: "컨테이너 연결" }).click();
  const dlg = page.getByRole("dialog");
  const list = dlg.getByRole("listbox", { name: "연결할 컨테이너" });
  const find = dlg.getByLabel("연결할 컨테이너 찾기");
  await expect(find).toBeFocused();
  await expect(list.getByRole("option", { name: /bfe2e-netpick-alpha/ })).toBeVisible();
  await find.fill("netpick-be");
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(list.getByRole("option", { name: /bfe2e-netpick-beta/ })).toBeVisible();
  await expect(dlg.getByRole("button", { name: "연결", exact: true })).toBeDisabled();
  // Enter takes the only one found.
  await find.press("Enter");
  await expect(list.getByRole("option", { name: /bfe2e-netpick-beta/ })).toHaveAttribute("aria-selected", "true");
  await find.fill("nothing-like-it");
  await expect(dlg).toContainText('"nothing-like-it"에 맞는 컨테이너가 없습니다.');
  await expect(dlg.getByRole("button", { name: "연결", exact: true })).toBeDisabled();
  await find.fill("gamma");
  await list.getByRole("option", { name: /bfe2e-netpick-gamma/ }).click();
  await dlg.getByRole("button", { name: "연결", exact: true }).click();
  await expect(page.getByTestId("cli")).toContainText("docker network connect bfe2e-netpick bfe2e-netpick-gamma");
  await expect.poll(() => sh(`docker inspect -f '{{json .NetworkSettings.Networks}}' bfe2e-netpick-gamma`)).toContain("bfe2e-netpick");
});
