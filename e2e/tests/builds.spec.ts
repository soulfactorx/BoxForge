import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.afterAll(sweep);

test("a first build, step by step: a folder, a Dockerfile made for it, a name, the build, then run it", async ({ page }) => {
  const dir = join(mkdtempSync(join(tmpdir(), "bfe2e-build-")), "bfe2e-myapp");
  sh(`mkdir -p ${dir}`);
  writeFileSync(join(dir, "server.jar"), "not really a jar");
  await open(page);
  await go(page, "builds");
  const newBuild = page.getByRole("button", { name: "새 빌드" });
  if (await newBuild.isEnabled()) await newBuild.click();
  const submit = page.locator("form.build-form button[type=submit]");
  await expect(page.getByTestId("build-blocked")).toHaveText("먼저 ① 폴더를 고르세요.");
  await expect(submit).toBeDisabled();

  // ① The folder: what is in it, and what kind of project it looks like.
  await page.getByLabel("빌드할 폴더").fill(dir);
  await expect(page.getByTestId("folder-files")).toContainText("server.jar");
  const missing = page.getByTestId("dockerfile-missing");
  await expect(missing).toContainText("Java (만들어 둔 jar 파일) 프로젝트로 보입니다");
  await expect(page.getByTestId("build-blocked")).toHaveText("② Dockerfile이 아직 없습니다.");
  await expect(submit).toBeDisabled();

  // ② A Dockerfile made for it: the one that fits is chosen, with the jar's name.
  await missing.getByRole("button", { name: "Dockerfile 만들기" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("radio", { name: /Java \(만들어 둔 jar 파일\)/ })).toHaveAttribute("aria-checked", "true");
  await expect(dlg.getByRole("radio", { name: /Java \(만들어 둔 jar 파일\)/ })).toContainText("추천");
  const text = dlg.getByLabel("새 Dockerfile 내용");
  await expect(text).toHaveValue(/COPY server\.jar app\.jar/);
  await expect(text).toHaveValue(/# 1\) 기반 이미지/);
  // Here only a mirror of Docker Hub is reached: the blank example, from it.
  await dlg.getByRole("radio", { name: /빈 예시/ }).click();
  await expect(text).toHaveValue(/FROM alpine:3/);
  await text.fill((await text.inputValue()).replace("FROM alpine:3", `FROM ${ALPINE}`));
  await dlg.getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page.getByTestId("dockerfile-ok")).toBeVisible();
  expect(readFileSync(join(dir, "Dockerfile"), "utf8")).toContain(`FROM ${ALPINE}`);

  // ③ The name: taken from the folder, and a name Docker won't take is said.
  const name = page.getByLabel("이미지 이름");
  await expect(name).toHaveValue("bfe2e-myapp:latest");
  await name.fill("My App");
  await expect(page.getByTestId("bstep-name")).toContainText("대문자나 빈칸은 안 됩니다");
  await expect(submit).toBeDisabled();
  await name.fill("bfe2e-myapp:1.0");
  await expect(page.getByTestId("build-cli")).toContainText("docker build -t bfe2e-myapp:1.0");

  // ④ The build, and what to do next.
  await submit.click();
  const next = page.getByTestId("build-next");
  await expect(next).toContainText("이미지 bfe2e-myapp:1.0을(를) 만들었습니다.", { timeout: 120_000 });
  expect(sh(`docker images -q bfe2e-myapp:1.0`)).not.toBe("");
  await next.getByRole("button", { name: "컨테이너로 실행" }).click();
  await expect(page.getByRole("dialog")).toContainText("bfe2e-myapp:1.0");
});

test("a failed build says in plain words what went wrong", async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), "bfe2e-buildfail-"));
  writeFileSync(join(dir, "Dockerfile"), `FROM ${ALPINE}\nCOPY not-here.txt /\n`);
  await open(page);
  await go(page, "builds");
  const newBuild = page.getByRole("button", { name: "새 빌드" });
  if (await newBuild.isEnabled()) await newBuild.click();
  await page.getByLabel("빌드할 폴더").fill(dir);
  await expect(page.getByTestId("dockerfile-ok")).toBeVisible();
  await page.getByLabel("이미지 이름").fill("bfe2e-broken:1");
  await page.locator("form.build-form button[type=submit]").click();
  await expect(page.getByTestId("build-hint")).toContainText("COPY할 파일을 폴더에서 찾지 못했습니다", { timeout: 120_000 });
  expect(existsSync(join(dir, "Dockerfile"))).toBe(true);
});
