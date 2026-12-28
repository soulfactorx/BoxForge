import { expect, test } from "@playwright/test";
import { ALPINE, REGISTRY, go, open, sh, sweep } from "./helpers";

test.afterAll(() => {
  sh(`docker rm -f bfe2e-registry`, true);
  sweep();
});

test("layers of an image", async ({ page }) => {
  await open(page);
  await go(page, "images");
  await page.locator("tr", { hasText: ALPINE.split(":")[0].split("/").pop()! }).first().getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: "레이어 보기" }).click();
  await expect(page.getByTestId("layers").locator("li").first()).toBeVisible();
  await expect(page.getByTestId("layers")).toContainText(/ADD|COPY|CMD/);
});

test("clicking an image's name shows its layers, then its details", async ({ page }) => {
  await open(page);
  await go(page, "images");
  await page.locator("tr", { hasText: ALPINE.split(":")[0].split("/").pop()! }).first().getByTitle("레이어와 정보 보기").click();
  const panel = page.getByTestId("image-detail");
  await expect(panel.getByTestId("layer").first()).toBeVisible();
  await expect(panel.getByTestId("layers")).toContainText("단계 · 합계");
  // a row opens to its whole command
  await panel.getByTestId("layer").first().getByRole("button").first().click();
  await expect(panel.getByTestId("layer").first().getByRole("button").first()).toHaveAttribute("aria-expanded", "true");
  await panel.getByRole("tab", { name: "정보" }).click();
  await expect(panel.getByTestId("image-info")).toContainText("다이제스트");
  await expect(panel.getByTestId("image-info")).toContainText("PATH=");
});

test("push to a registry", async ({ page }) => {
  sh(`docker run -d --name bfe2e-registry -p 127.0.0.1:5055:5000 ${REGISTRY}`);
  await expect.poll(() => sh(`curl -s http://127.0.0.1:5055/v2/`, true)).toContain("{}"); // up and answering
  sh(`docker tag ${ALPINE} localhost:5055/bfe2e/alpine:1`);
  await open(page);
  await go(page, "images");
  await page.locator("tr", { hasText: "localhost:5055/bfe2e/alpine" }).getByRole("button", { name: "더보기" }).click();
  await page.getByRole("menuitem", { name: /레지스트리에 올리기/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "레지스트리에 올리기" }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 60_000 });
  await expect.poll(() => sh(`curl -s http://127.0.0.1:5055/v2/_catalog`, true)).toContain("bfe2e/alpine");
  sh(`docker rmi localhost:5055/bfe2e/alpine:1`, true);
});

test("an image found on Docker Hub is picked with its tag", async ({ page }) => {
  await open(page);
  await go(page, "images");
  await page.getByLabel("이미지 받기").fill("nginx");
  await page.getByRole("button", { name: "Docker Hub에서 찾기" }).click();
  await expect(page.getByTestId("cli")).toContainText("docker search nginx");
  await page.getByTestId("hub-list").getByRole("button", { name: /nginx/ }).click();

  // Its tags, newest first; one with no image for this engine's machine says so.
  const dlg = page.getByRole("dialog");
  await expect(dlg).toContainText("nginx 의 태그 고르기");
  const list = page.getByTestId("tag-list");
  await expect(list.locator("li")).toHaveCount(3);
  await expect(list.locator("li").first()).toContainText("1.27-alpine");
  await expect(page.getByTestId("tag-1.27-alpine")).toContainText("amd64 · arm64");
  await expect(page.getByTestId("tag-1.27-alpine")).not.toContainText("unknown");
  await expect(page.getByTestId("tag-1.27-alpine")).toContainText("1일 전");
  const arch = sh(`docker info --format '{{.Architecture}}'`);
  if (arch === "x86_64") await expect(page.getByTestId("tag-1.27-arm64-only")).toContainText("이 엔진에서 돌지 않음");
  await expect(page.getByTestId("tag-1.27-alpine")).not.toContainText("이 엔진에서 돌지 않음");
  await expect(page.getByTestId("cli")).toContainText("hub.docker.com/v2/repositories/library/nginx/tags");

  // More of them, and only those with a name.
  await dlg.getByRole("button", { name: "더 보기" }).click();
  await expect(list.locator("li")).toHaveCount(5);
  await expect(dlg.getByRole("button", { name: "더 보기" })).toHaveCount(0);
  await dlg.getByLabel("태그 이름으로 거르기").fill("alpine");
  await dlg.getByRole("button", { name: "거르기" }).click();
  await expect(list.locator("li")).toHaveCount(2);
  await dlg.getByLabel("태그 이름으로 거르기").fill("nothing-like-it");
  await dlg.getByRole("button", { name: "거르기" }).click();
  await expect(dlg).toContainText('"nothing-like-it"이(가) 든 태그가 없습니다.');
  await dlg.getByLabel("태그 이름으로 거르기").fill("");
  await dlg.getByRole("button", { name: "거르기" }).click();

  // Picked: the name with its tag goes into the pull box.
  await page.getByTestId("tag-1.27").click();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByLabel("이미지 받기")).toHaveValue("nginx:1.27");
  await expect(page.getByTestId("cli")).toContainText("docker pull nginx:1.27");

  // Or with no tag at all.
  await page.getByRole("button", { name: "Docker Hub에서 찾기" }).click();
  await page.getByTestId("hub-list").getByRole("button", { name: /nginx/ }).click();
  await page.getByRole("button", { name: "태그 없이 넣기(latest)" }).click();
  await expect(page.getByLabel("이미지 받기")).toHaveValue("nginx");
});
