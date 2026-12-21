import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, REGISTRY, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.afterAll(() => {
  sh(`docker rm -f bfe2e-reg2`, true);
  sweep();
});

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
  // The cards come first; the text is a tab away.
  await expect(dlg.getByTestId("df-step").first()).toContainText("기반 이미지");
  await dlg.getByRole("tab", { name: "Dockerfile 글" }).click();
  const text = dlg.getByLabel("새 Dockerfile 내용");
  await expect(text).toHaveValue(/COPY server\.jar app\.jar/);
  await expect(text).toHaveValue(/# 1\) 기반 이미지/);
  // In colour: instructions, comments, the JSON form's strings.
  const under = dlg.locator(".code-under");
  await expect(under.locator(".d-ins", { hasText: /^FROM$/ }).first()).toBeVisible();
  await expect(under.locator(".d-ins", { hasText: /^COPY$/ }).first()).toBeVisible();
  await expect(under.locator(".y-com").first()).toContainText("#");
  expect(await under.locator(".y-com").first().evaluate((e) => getComputedStyle(e).fontStyle)).toBe("normal");
  await expect(under.locator(".y-str", { hasText: '"app.jar"' }).first()).toBeAttached();
  // Its size is dragged by its lower right corner; the editor takes the room.
  const before = (await dlg.boundingBox())!;
  const tall = (await text.boundingBox())!.height;
  await page.mouse.move(before.x + before.width - 3, before.y + before.height - 3);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 3 + 120, before.y + before.height - 3 + 30, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await dlg.boundingBox())!.width).toBeGreaterThan(before.width + 60);
  // (It stays in the middle: its corner is where it is now.)
  const now = (await dlg.boundingBox())!;
  await page.mouse.move(now.x + now.width - 3, now.y + now.height - 3);
  await page.mouse.down();
  await page.mouse.move(now.x + now.width - 3, now.y + now.height - 3 - 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await text.boundingBox())!.height).toBeLessThan(tall - 20);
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

test(".dockerignore: made to fit the project, edited, and what it lists stays out of the image", async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), "bfe2e-ignore-"));
  writeFileSync(join(dir, "Dockerfile"), `FROM ${ALPINE}\nCOPY . /app\n`);
  writeFileSync(join(dir, "package.json"), `{"name":"x"}`);
  writeFileSync(join(dir, "keep.txt"), "keep");
  writeFileSync(join(dir, "secret.txt"), "secret");
  writeFileSync(join(dir, ".env"), "KEY=1");
  sh(`mkdir -p ${dir}/node_modules && echo x > ${dir}/node_modules/x.js`);
  await open(page);
  await go(page, "builds");
  const newBuild = page.getByRole("button", { name: "새 빌드" });
  if (await newBuild.isEnabled()) await newBuild.click();
  await page.getByLabel("빌드할 폴더").fill(dir);

  // None yet: it is optional, and the one offered fits a Node.js project.
  const missing = page.getByTestId("dockerignore-missing");
  await expect(missing).toContainText(".dockerignore가 없습니다(선택).");
  await missing.getByRole("button", { name: ".dockerignore 만들기" }).click();
  const dlg = page.getByRole("dialog", { name: "새 .dockerignore" });
  const text = dlg.getByLabel(".dockerignore 내용");
  await expect(text).toHaveValue(/^node_modules$/m);
  await expect(text).toHaveValue(/^\.env$/m);
  await expect(dlg.locator(".code-under .y-com").first()).toContainText("#");
  await dlg.getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page.getByTestId("dockerignore-ok")).toBeVisible();
  expect(readFileSync(join(dir, ".dockerignore"), "utf8")).toMatch(/^node_modules$/m);
  await expect(page.getByTestId("cli")).toContainText("# .dockerignore 만들기");

  // Edited: one more line, saved over it.
  await page.getByTestId("dockerignore-ok").getByRole("button", { name: "보기·편집" }).click();
  const edit = page.getByRole("dialog", { name: ".dockerignore" });
  const save = edit.getByRole("button", { name: "저장", exact: true });
  await expect(save).toBeDisabled();
  const area = edit.getByLabel(".dockerignore 내용");
  await area.fill((await area.inputValue()) + "secret.txt\n");
  await save.click();
  await expect(edit).toBeHidden();
  expect(readFileSync(join(dir, ".dockerignore"), "utf8")).toMatch(/^secret\.txt$/m);

  // Built: what it lists is not in the image.
  await page.getByLabel("이미지 이름").fill("bfe2e-ignore:1");
  await page.locator("form.build-form button[type=submit]").click();
  await expect(page.getByTestId("build-next")).toBeVisible({ timeout: 120_000 });
  const files = sh(`docker run --rm bfe2e-ignore:1 ls -A /app`).split(/\s+/);
  expect(files).toContain("keep.txt");
  expect(files).not.toContain("secret.txt");
  expect(files).not.toContain(".env");
  expect(files).not.toContain("node_modules");
});

test("a Dockerfile made with cards: steps filled in, added and moved, the text shown beside it, then built and run", async ({ page }) => {
  const dir = join(mkdtempSync(join(tmpdir(), "bfe2e-gui-")), "bfe2e-cards");
  sh(`mkdir -p ${dir}`);
  writeFileSync(join(dir, "hello.txt"), "hi");
  await open(page);
  await go(page, "builds");
  const newBuild = page.getByRole("button", { name: "새 빌드" });
  if (await newBuild.isEnabled()) await newBuild.click();
  await page.getByLabel("빌드할 폴더").fill(dir);
  await page.getByTestId("dockerfile-missing").getByRole("button", { name: "Dockerfile 만들기" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("radio", { name: /빈 예시/ }).click();
  await expect(dlg.getByRole("tab", { name: "쉬운 편집" })).toHaveAttribute("aria-selected", "true");

  // The starter, as cards: FROM, WORKDIR, COPY, CMD, each with its line.
  const cards = dlg.getByTestId("df-step");
  await expect(cards).toHaveCount(4);
  const from = dlg.getByRole("listitem", { name: "1. 기반 이미지" });
  await expect(from.getByLabel("이미지", { exact: true })).toHaveValue("alpine:3");
  await expect(from.getByLabel("메모 (선택)")).toHaveValue(/^1\) 기반 이미지/);
  await from.getByLabel("이미지", { exact: true }).fill(ALPINE);
  await expect(from.getByLabel("이 단계의 Dockerfile 줄")).toHaveText(`FROM ${ALPINE}`);

  // A step added goes before the start command.
  await dlg.getByRole("button", { name: "+ 단계 더하기" }).click();
  await dlg.getByRole("button", { name: "환경 변수 더하기" }).click();
  const env = dlg.getByRole("listitem", { name: "4. 환경 변수" });
  await env.getByLabel("이름=값", { exact: true }).fill("GREETING=안녕 하세요");
  await expect(env.getByLabel("이 단계의 Dockerfile 줄")).toHaveText('ENV GREETING="안녕 하세요"');
  await expect(dlg.getByRole("listitem", { name: "5. 시작 명령" })).toBeVisible();
  const cmd = dlg.getByRole("listitem", { name: "5. 시작 명령" }).getByLabel("실행할 명령", { exact: true });
  await expect(cmd).toHaveValue('sh -c "echo hello; ls -la"');
  // What needs a shell (cd, &&) is handed to sh -c, and said so.
  const start = dlg.getByRole("listitem", { name: "5. 시작 명령" });
  await cmd.fill("cd bin && ./startup.sh");
  await expect(start.getByLabel("이 단계의 Dockerfile 줄")).toHaveText('CMD ["sh", "-c", "cd bin && ./startup.sh"]');
  await expect(start).toContainText("sh -c로 실행합니다");
  await cmd.fill("./startup.sh --port 8080");
  await expect(start.getByLabel("이 단계의 Dockerfile 줄")).toHaveText('CMD ["./startup.sh", "--port", "8080"]');
  await cmd.fill('sh -c "echo $GREETING; ls /app"');
  // Moved: the variable up above the folder.
  await env.getByRole("button", { name: "위로" }).click();
  await expect(dlg.getByRole("listitem", { name: "3. 환경 변수" })).toBeVisible();
  await expect(dlg.getByTestId("df-warns")).toHaveCount(0);

  // The text says the same; what is changed there shows on the cards.
  await dlg.getByRole("tab", { name: "Dockerfile 글" }).click();
  const text = dlg.getByLabel("새 Dockerfile 내용");
  const written = await text.inputValue();
  expect(written).toContain(`FROM ${ALPINE}\nWORKDIR /app`);
  expect(written).toMatch(/ENV GREETING="안녕 하세요"\n+(# .*\n)?COPY \. \./);
  expect(written).toContain('CMD ["sh", "-c", "echo $GREETING; ls /app"]');
  expect(written).toContain("# 2) 내 폴더의 파일을 이미지 안으로 복사합니다.");
  await text.fill(written.replace("WORKDIR /app", "WORKDIR /app\nEXPOSE 9000"));
  await dlg.getByRole("tab", { name: "쉬운 편집" }).click();
  await expect(dlg.getByRole("listitem", { name: "3. 포트 알리기" }).getByLabel("포트", { exact: true })).toHaveValue("9000");
  // Without a FROM it says so.
  await dlg.getByRole("listitem", { name: "1. 기반 이미지" }).getByRole("button", { name: "이 단계 빼기" }).click();
  await expect(dlg.getByTestId("df-warns")).toContainText("기반 이미지");
  await dlg.getByRole("tab", { name: "Dockerfile 글" }).click();
  await text.fill(written);
  await dlg.getByRole("tab", { name: "쉬운 편집" }).click();
  await expect(cards).toHaveCount(5);

  await dlg.getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page.getByTestId("dockerfile-ok")).toBeVisible();
  expect(readFileSync(join(dir, "Dockerfile"), "utf8")).toBe(written);
  await page.getByLabel("이미지 이름").fill("bfe2e-cards:1");
  await page.locator("form.build-form button[type=submit]").click();
  await expect(page.getByTestId("build-next")).toBeVisible({ timeout: 120_000 });
  const out = sh(`docker run --rm bfe2e-cards:1`);
  expect(out).toContain("안녕 하세요");
  expect(out).toContain("hello.txt");
});

test("Dockerfile cards: boxes line up, steps are found by keyword with examples, the base image comes from anywhere", async ({ page }) => {
  // A registry of one's own, with one image in it.
  sh(`docker rm -f bfe2e-reg2`, true);
  sh(`docker run -d --name bfe2e-reg2 -p 127.0.0.1:5056:5000 ${REGISTRY}`);
  sh(`docker tag ${ALPINE} localhost:5056/bfe2e/base:7`);
  await expect.poll(() => sh(`docker push localhost:5056/bfe2e/base:7`, true), { timeout: 60_000 }).not.toMatch(/^ERR/);
  sh(`docker rmi localhost:5056/bfe2e/base:7`, true);

  const dir = mkdtempSync(join(tmpdir(), "bfe2e-catalog-"));
  await open(page);
  await go(page, "builds");
  const newBuild = page.getByRole("button", { name: "새 빌드" });
  if (await newBuild.isEnabled()) await newBuild.click();
  await page.getByLabel("빌드할 폴더").fill(dir);
  await page.getByTestId("dockerfile-missing").getByRole("button", { name: "Dockerfile 만들기" }).click();
  const dlg = page.getByRole("dialog", { name: "Dockerfile 만들기" });
  await dlg.getByRole("radio", { name: /빈 예시/ }).click();

  // Every card's boxes start at the same place.
  const from = dlg.getByRole("listitem", { name: "1. 기반 이미지" });
  const workdir = dlg.getByRole("listitem", { name: "2. 작업 폴더" });
  const x1 = (await from.getByLabel("이미지", { exact: true }).boundingBox())!.x;
  const x2 = (await workdir.getByLabel("이미지 안의 폴더").boundingBox())!.x;
  const x3 = (await from.getByLabel("메모 (선택)").boundingBox())!.x;
  expect(Math.abs(x1 - x2)).toBeLessThan(2);
  expect(Math.abs(x1 - x3)).toBeLessThan(2);

  // The usual keywords first; the rest a click away; all found by what one wants to do.
  await dlg.getByRole("button", { name: "+ 단계 더하기" }).click();
  const catalog = dlg.getByRole("region", { name: "더할 단계" });
  await expect(catalog.getByTestId("kind-RUN")).toBeVisible();
  await expect(catalog.getByTestId("kind-HEALTHCHECK")).toHaveCount(0);
  await catalog.getByRole("button", { name: /더 많은 키워드 보기/ }).click();
  await expect(catalog.getByTestId("kind-HEALTHCHECK")).toBeVisible();
  await expect(catalog.getByTestId("kind-RUN")).toContainText("이럴 때:");
  await catalog.getByLabel("단계 찾기").fill("설치");
  await expect(catalog.getByTestId("kind-RUN")).toBeVisible();
  await expect(catalog.getByTestId("kind-EXPOSE")).toHaveCount(0);
  await catalog.getByTestId("kind-RUN").getByRole("button", { name: /alpine에 설치/ }).click();
  // In before the start command.
  const run = dlg.getByRole("listitem", { name: "4. 명령 실행" });
  await expect(run.getByLabel("명령", { exact: true })).toHaveValue("apk add --no-cache curl");
  await expect(dlg.getByRole("listitem", { name: "5. 시작 명령" })).toBeVisible();
  await dlg.getByRole("button", { name: "+ 단계 더하기" }).click();
  await catalog.getByLabel("단계 찾기").fill("healthcheck");
  await catalog.getByTestId("kind-HEALTHCHECK").getByRole("button", { name: /웹 주소 확인/ }).click();
  await expect(dlg.getByRole("listitem", { name: "5. 상태 검사" }).getByLabel("이 단계의 Dockerfile 줄")).toHaveText(
    "HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD curl -f http://localhost:8080/ || exit 1",
  );
  // Its "turn off" box sits where every box starts, with its words next to it.
  const health = dlg.getByRole("listitem", { name: "5. 상태 검사" });
  const off = (await health.getByRole("checkbox", { name: /기반 이미지의 상태 검사를 끄기/ }).boundingBox())!;
  expect(Math.abs(off.x - x1)).toBeLessThan(4);
  expect(off.width).toBeLessThan(30);
  await expect(health).toContainText("기반 이미지(FROM에 적은 이미지)에 상태 검사가 이미 들어 있으면");
  // A port asked by bash alone, as a list: Docker puts CMD before it itself.
  await dlg.getByRole("button", { name: "+ 단계 더하기" }).click();
  await catalog.getByLabel("단계 찾기").fill("healthcheck");
  await catalog.getByTestId("kind-HEALTHCHECK").getByRole("button", { name: /포트 열림 확인/ }).click();
  await expect(dlg.getByLabel("이 단계의 Dockerfile 줄").filter({ hasText: "/dev/tcp" })).toHaveText(
    'HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8080"]',
  );

  // The base image: the usual ones (scratch too), this PC, a registry of one's own, a public one.
  const image = from.getByLabel("이미지", { exact: true });
  await from.getByRole("button", { name: "찾기" }).click();
  const picker = page.getByRole("dialog", { name: "기반 이미지 고르기" });
  await picker.getByRole("button", { name: /^scratch/ }).click();
  await expect(picker).toBeHidden();
  await expect(image).toHaveValue("scratch");

  await from.getByRole("button", { name: "찾기" }).click();
  await picker.getByRole("tab", { name: "사내 · 개인 레지스트리" }).click();
  await picker.getByLabel("레지스트리 주소").fill("localhost:5056");
  await picker.getByRole("button", { name: "이미지 목록 보기" }).click();
  await expect(page.getByTestId("cli")).toContainText("localhost:5056/v2/_catalog");
  await picker.getByTestId("ip-repo-list").getByRole("button", { name: "bfe2e/base" }).click();
  await picker.getByTestId("ip-tag-list").getByRole("button", { name: "7", exact: true }).click();
  await expect(image).toHaveValue("localhost:5056/bfe2e/base:7");

  await from.getByRole("button", { name: "찾기" }).click();
  await picker.getByRole("tab", { name: "내 PC" }).click();
  await picker.getByLabel("내 PC 이미지 거르기").fill(ALPINE);
  await picker.getByTestId("ip-local-list").getByText(ALPINE, { exact: true }).click();
  await expect(image).toHaveValue(ALPINE);

  if (!process.env.E2E_OFFLINE) {
    await from.getByRole("button", { name: "찾기" }).click();
    await picker.getByRole("tab", { name: "퍼블릭 · 클라우드" }).click();
    await picker.getByLabel("레지스트리 이미지 주소").fill("mirror.gcr.io/library/alpine");
    await picker.getByRole("button", { name: "태그 보기" }).click();
    await picker.getByTestId("ip-tag-list").getByRole("button", { name: "latest", exact: true }).click();
    await expect(image).toHaveValue("mirror.gcr.io/library/alpine:latest");
  }
  await dlg.getByRole("button", { name: "취소" }).click();
});
