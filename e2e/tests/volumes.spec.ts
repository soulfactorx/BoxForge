import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALPINE, closeDetail, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.beforeAll(sweep);
test.afterAll(sweep);

const base = mkdtempSync(join(tmpdir(), "bfe2e-vol-"));
const files = (vol: string, dir = "/v") => sh(`docker run --rm -v ${vol}:/v ${ALPINE} sh -c 'cd ${dir} && find . -type f | sort'`).split("\n");
const row = (page, name: string) => page.getByTestId(`volume-${name}`);

test("several files, and a folder with its subfolders, go into a volume and a container", async ({ page }) => {
  sh(`docker volume create bfe2e-many`);
  sh(`docker run -d --name bfe2e-many-c ${ALPINE} sleep 1d`);
  const site = join(base, "site");
  mkdirSync(join(site, "css", "deep"), { recursive: true });
  writeFileSync(join(site, "index.html"), "<p>hi</p>");
  writeFileSync(join(site, "css", "a.css"), "p{}");
  writeFileSync(join(site, "css", "deep", "b.css"), "b{}");
  writeFileSync(join(base, "one.txt"), "1");
  writeFileSync(join(base, "two.txt"), "2");

  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-many").getByRole("button", { name: "내용 보기" }).click();
  await expect(page.getByRole("button", { name: "폴더 올리기" })).toBeVisible();
  await page.getByTestId("upload-input").setInputFiles([join(base, "one.txt"), join(base, "two.txt")]);
  await expect(page.getByText("올렸습니다: one.txt 외 1개 → / (파일 2개)")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("upload-folder-input").setInputFiles(site);
  await expect(page.getByText("올렸습니다: site → / (파일 3개)")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("file-site")).toBeVisible();
  expect(files("bfe2e-many")).toEqual(["./one.txt", "./site/css/a.css", "./site/css/deep/b.css", "./site/index.html", "./two.txt"]);
  expect(sh(`docker run --rm -v bfe2e-many:/v ${ALPINE} cat /v/site/css/deep/b.css`)).toBe("b{}");
  await page.keyboard.press("Escape");

  // a container's folder takes them the same way
  await go(page, "containers");
  await page.getByRole("button", { name: "bfe2e-many-c", exact: true }).click();
  await page.getByRole("tab", { name: "파일" }).click();
  await page.getByTestId("file-srv").getByRole("button").first().click();
  await page.getByTestId("upload-folder-input").setInputFiles(site);
  await expect(page.getByText("올렸습니다: site → /srv (파일 3개)")).toBeVisible({ timeout: 30_000 });
  expect(sh(`docker exec bfe2e-many-c cat /srv/site/css/deep/b.css`)).toBe("b{}");
  await closeDetail(page);
});

test("a whole volume is saved as one .tar file", async ({ page }) => {
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-many").getByRole("button", { name: "통째로 내 PC에 저장(.tar)" }).click();
  const note = page.getByText(/bfe2e-many 볼륨을 통째로 저장했습니다: /);
  await expect(note).toBeVisible({ timeout: 30_000 });
  const saved = (await note.innerText()).replace(/^.*저장했습니다: /, "").trim();
  expect(saved).toMatch(/bfe2e-many.*\.tar$/);
  expect(existsSync(saved)).toBe(true);
  const list = sh(`tar -tf ${JSON.stringify(saved)}`);
  expect(list).toContain("site/css/deep/b.css");
  expect(list).toContain("one.txt");
  await expect(page.getByTestId("cli")).toContainText("tar -cf - -C /v .");
});

test("a volume is renamed: its data and the container using it go along", async ({ page }) => {
  sh(`docker volume create bfe2e-oldname`);
  sh(`docker run -d --name bfe2e-renuser -v bfe2e-oldname:/data ${ALPINE} sh -c "echo kept > /data/note; head -c 20000000 /dev/urandom > /data/big; sleep 1d"`);
  await expect.poll(() => sh(`docker exec bfe2e-renuser cat /data/note`, true)).toBe("kept");
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-oldname").getByRole("button", { name: "이름 바꾸기" }).click();
  const d = page.getByRole("dialog", { name: "볼륨 이름 바꾸기" });
  await expect(d.getByTestId("rename-users")).toContainText("bfe2e-renuser");
  await d.getByLabel("새 볼륨 이름").fill("bfe2e-many");
  await d.getByRole("button", { name: "바꾸기" }).click();
  await expect(d.getByRole("alert")).toContainText("이미 있습니다");
  await d.getByLabel("새 볼륨 이름").fill("bfe2e-newname");
  // every step it shows while it works, kept to look at after
  await page.evaluate(() => {
    const seen: string[] = ((window as any).renameSteps = []);
    new MutationObserver(() => {
      const t = document.querySelector('[data-testid="rename-progress"]')?.textContent;
      if (t && seen[seen.length - 1] !== t) seen.push(t);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await d.getByRole("button", { name: "바꾸기" }).click();
  await expect(page.getByText("볼륨 이름을 bfe2e-oldname → bfe2e-newname(으)로 바꿨습니다.")).toBeVisible({ timeout: 60_000 });
  await expect(row(page, "bfe2e-newname")).toBeVisible();
  await expect(row(page, "bfe2e-oldname")).toHaveCount(0);
  expect(sh(`docker volume ls -q --filter name=bfe2e-oldname`)).toBe("");
  expect(sh(`docker inspect -f '{{.State.Running}} {{range .Mounts}}{{.Name}}{{end}}' bfe2e-renuser`)).toBe("true bfe2e-newname");
  expect(sh(`docker exec bfe2e-renuser cat /data/note`)).toBe("kept");
  const steps = (await page.evaluate(() => (window as any).renameSteps)).join("\n");
  for (const step of ["컨테이너를 멈추는 중", "데이터를 새 볼륨으로 옮기는 중", "다시 만드는 중", "지금 볼륨을 지우는 중"]) expect(steps).toContain(step);
  expect(sh(`docker ps -a --format '{{.Names}}' --filter name=bfe2e-renuser`)).toBe("bfe2e-renuser");
});

test("files dragged onto a volume's files go into the folder shown; the note it leaves can be closed", async ({ page }) => {
  sh(`docker volume create bfe2e-drop`);
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-drop").getByRole("button", { name: "내용 보기" }).click();
  const area = page.getByTestId("drop-area");
  await expect(page.getByRole("button", { name: "폴더 올리기" })).toBeVisible();
  // What a file manager hands over, made in the page.
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(["dropped a"], "a.txt", { type: "text/plain" }));
    d.items.add(new File(["dropped b"], "b.txt", { type: "text/plain" }));
    return d;
  });
  await area.dispatchEvent("dragover", { dataTransfer: dt });
  await expect(page.getByText("여기에 놓으면 /에 올립니다 (파일 · 폴더)")).toBeVisible();
  await area.dispatchEvent("drop", { dataTransfer: dt });
  await expect(page.getByText("여기에 놓으면")).toHaveCount(0);
  const note = page.getByTestId("file-note");
  await expect(note).toContainText("올렸습니다: a.txt 외 1개 → / (파일 2개)", { timeout: 30_000 });
  expect(files("bfe2e-drop")).toEqual(["./a.txt", "./b.txt"]);
  expect(sh(`docker run --rm -v bfe2e-drop:/v ${ALPINE} cat /v/b.txt`)).toBe("dropped b");
  await note.getByRole("button", { name: "닫기" }).click();
  await expect(note).toHaveCount(0);
});

test("a text file is coloured by its kind; words are found, and replaced while editing", async ({ page }) => {
  sh(`docker volume create bfe2e-text`);
  const py = ["import os", "", "def hello(name):", '    print("hi", name)  # greet', "    return 42", "", 'print("done")', ""].join("\n");
  sh(`docker run --rm -i -v bfe2e-text:/v ${ALPINE} sh -c 'cat > /v/app.py' <<'PYEOF'\n${py}PYEOF`);
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-text").getByRole("button", { name: "내용 보기" }).click();
  await page.getByTestId("file-app.py").getByRole("button").first().click();
  const view = page.getByTestId("file-text");
  await expect(view.locator(".hljs-keyword", { hasText: "def" })).toBeVisible();
  await expect(view.locator(".hljs-string").first()).toHaveText('"hi"');
  await expect(view.locator(".hljs-comment")).toHaveText("# greet");
  // upright like the text over it: an italic comment may take a wider font and push the caret off
  expect(await view.locator(".hljs-comment").evaluate((e) => getComputedStyle(e).fontStyle)).toBe("normal");
  await expect(page.getByLabel("문법 색")).toHaveValue("auto");
  await expect(page.getByLabel("문법 색").locator("option").first()).toHaveText("자동: Python");
  // the colours lie under the text, line for line
  const lay = () =>
    view.evaluate((d) => {
      const t = d.querySelector("textarea")!;
      const p = d.querySelector("pre.code-under")!;
      return { same: p.textContent === t.value + "\n\n", tall: Math.abs(p.scrollHeight - t.scrollHeight) < 45 };
    });
  expect(await lay()).toEqual({ same: true, tall: true });

  // found while only read
  await page.getByLabel("파일 내용 (읽기 전용)").click();
  await page.keyboard.press("Control+f");
  const find = page.getByLabel("찾을 글");
  await expect(find).toBeFocused();
  await find.fill("print");
  await expect(page.getByTestId("find-count")).toHaveText("1 / 2");
  await expect(view.locator("mark")).toHaveCount(2);
  await find.press("Enter");
  await expect(page.getByTestId("find-count")).toHaveText("2 / 2");
  await expect(view.locator("mark.cur")).toHaveText("print");
  await find.fill("PRINT");
  await expect(page.getByTestId("find-count")).toHaveText("1 / 2");
  await page.getByRole("checkbox", { name: "대소문자 구분" }).check();
  await expect(page.getByTestId("find-count")).toHaveText("없음");
  await expect(page.getByTestId("find-bar").getByRole("button", { name: /바꾸기/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "바꾸기 (Ctrl+H)" })).toHaveCount(0);

  // replaced while editing, one and then all; a pattern's $1 used
  await page.getByRole("button", { name: "고치기" }).click();
  const box = page.getByLabel("파일 내용", { exact: true });
  await box.click();
  await page.keyboard.press("Control+h");
  await page.getByLabel("찾을 글").fill("print");
  await page.getByLabel("바꿀 글").fill("log");
  await page.getByTestId("find-bar").getByRole("button", { name: "바꾸기", exact: true }).click();
  await expect(box).toHaveValue(/log\("hi", name\)[\s\S]*print\("done"\)/);
  await page.getByRole("checkbox", { name: "정규식" }).check();
  await page.getByLabel("찾을 글").fill("return (\\d+)");
  await page.getByLabel("바꿀 글").fill("return [$1]");
  await page.getByTestId("find-bar").getByRole("button", { name: /모두 바꾸기/ }).click();
  await expect(box).toHaveValue(/return \[42\]/);
  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("file-note")).toContainText("고친 내용을 저장했습니다");
  const saved = sh(`docker run --rm -v bfe2e-text:/v ${ALPINE} cat /v/app.py`);
  expect(saved).toContain('log("hi", name)');
  expect(saved).toContain('print("done")');
  expect(saved).toContain("return [42]");
  await page.screenshot({ path: "test-results/text-file.png" });
});

test("a file with Windows line ends: found pieces lie on their line, and it is saved with the same ends", async ({ page }) => {
  sh(`docker volume create bfe2e-crlf`);
  sh(`docker run --rm -v bfe2e-crlf:/v ${ALPINE} sh -c 'printf "# Server\\r\\nserver.port=21610\\r\\nserver.thread.size=20\\r\\npool.size=5\\r\\n" > /v/app.properties'`);
  expect(sh(`docker run --rm -v bfe2e-crlf:/v ${ALPINE} sh -c 'tr -cd "\\r" < /v/app.properties | wc -c'`)).toBe("4");
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-crlf").getByRole("button", { name: "내용 보기" }).click();
  await page.getByTestId("file-app.properties").getByRole("button").first().click();
  const view = page.getByTestId("file-text");
  await expect(view.locator(".hljs-attr").first()).toHaveText("server.port");
  // drawn line for line with the text box: no line of its own for "\r"
  expect(
    await view.evaluate((d) => {
      const t = d.querySelector("textarea")!;
      return [...d.querySelectorAll("pre.code-under")].every((p) => p.textContent === t.value + "\n\n");
    }),
  ).toBe(true);
  await page.getByLabel("파일 내용 (읽기 전용)").click();
  await page.keyboard.press("Control+f");
  await page.getByLabel("찾을 글").fill("size");
  await expect(page.getByTestId("find-count")).toHaveText("1 / 2");
  // the first "size" is on the third line (0-based 2)
  const line = await view.evaluate((d) => {
    const m = d.querySelector("mark.cur")!.getBoundingClientRect();
    const p = d.querySelector("pre.code-marks")!;
    const top = p.getBoundingClientRect().top + parseFloat(getComputedStyle(p).paddingTop) + 1 - p.scrollTop;
    return Math.round((m.top - top) / parseFloat(getComputedStyle(p).lineHeight));
  });
  expect(line).toBe(2);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "고치기" }).click();
  const box = page.getByLabel("파일 내용", { exact: true });
  await box.click();
  await page.keyboard.press("Control+h");
  await page.getByLabel("찾을 글").fill("20");
  await page.getByLabel("바꿀 글").fill("40");
  await page.getByTestId("find-bar").getByRole("button", { name: /모두 바꾸기/ }).click();
  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("file-note")).toContainText("고친 내용을 저장했습니다");
  const saved = sh(`docker run --rm -v bfe2e-crlf:/v ${ALPINE} cat /v/app.properties`);
  expect(saved).toBe("# Server\r\nserver.port=21610\r\nserver.thread.size=40\r\npool.size=5"); // the last end trimmed by sh
  expect(sh(`docker run --rm -v bfe2e-crlf:/v ${ALPINE} sh -c 'tr -cd "\\r" < /v/app.properties | wc -c'`)).toBe("4");
});

test("in the text box each letter lies on its coloured copy, to the end of a long line, scrolled too", async ({ page }) => {
  sh(`docker volume create bfe2e-caret`);
  const long = `<fileset dir="\${shared.resource.dir}/h2" includes="*.jar" note="${"한글 abc ".repeat(40)}"/>`;
  const xml = Array.from({ length: 80 }, () => long).join("\n") + "\n";
  const yml = "command: " + "abc ".repeat(80) + "# " + "주석 abc ".repeat(40) + "\n" + "a: 1\n".repeat(80);
  for (const [name, text] of [["server.xml", xml], ["app.yml", yml]])
    execFileSync("docker", ["run", "--rm", "-i", "-v", "bfe2e-caret:/v", ALPINE, "sh", "-c", `cat > /v/${name}`], { input: text });
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-caret").getByRole("button", { name: "내용 보기" }).click();
  for (const name of ["server.xml", "app.yml"]) {
    await page.getByTestId(`file-${name}`).getByRole("button").first().click();
    await page.getByRole("button", { name: "고치기" }).click();
    const box = page.getByLabel("파일 내용", { exact: true });
    await expect(box).toBeVisible();
    const off = await box.evaluate(async (t: HTMLTextAreaElement) => {
      const p = t.parentElement!.querySelector<HTMLElement>("pre.code-under")!;
      const look = (e: Element) => {
        const c = getComputedStyle(e);
        return [c.fontFamily, c.fontSize, c.fontWeight, c.lineHeight, c.letterSpacing, c.wordSpacing, c.tabSize, c.fontVariantLigatures, c.fontKerning, c.textRendering, c.paddingLeft, c.paddingTop].join("|");
      };
      // How wide the first line is, set as each of the two sets it.
      const wide = (e: Element) => {
        const c = getComputedStyle(e);
        const s = document.createElement("span");
        s.style.cssText = `position:absolute;white-space:pre;font:${c.font};letter-spacing:${c.letterSpacing};word-spacing:${c.wordSpacing}`;
        s.textContent = t.value.split("\n")[0];
        document.body.append(s);
        const w = s.getBoundingClientRect().width;
        s.remove();
        return w;
      };
      t.scrollLeft = t.scrollTop = 1e6;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { looks: look(t) === look(p), wide: Math.round(wide(t) - wide(p)), scrolled: t.scrollLeft > 100 && t.scrollTop > 100, x: Math.round(t.scrollLeft - p.scrollLeft), y: Math.round(t.scrollTop - p.scrollTop) };
    });
    expect(off, name).toEqual({ looks: true, wide: 0, scrolled: true, x: 0, y: 0 });
    await page.getByRole("navigation", { name: "현재 위치" }).getByRole("button", { name: "bfe2e-caret" }).click();
  }
});

test("a volume's owner is shown and changed, with all in it or the top folder alone", async ({ page }) => {
  sh(`docker volume create bfe2e-own`);
  sh(`docker run --rm -v bfe2e-own:/v ${ALPINE} sh -c 'mkdir /v/d && echo a > /v/d/a && echo b > /v/b && chown 5:6 /v/b && ln -s /etc/passwd /v/l'`);
  sh(`docker run -d --name bfe2e-owner --user 1234:2345 -v bfe2e-own:/data ${ALPINE} sleep 1d`);
  const owners = () => sh(`docker run --rm -v bfe2e-own:/v ${ALPINE} stat -c '%u:%g' /v /v/d /v/d/a /v/b /v/l`).split("\n").join(" ");
  await open(page);
  await go(page, "volumes");
  const ask = () => row(page, "bfe2e-own").getByRole("button", { name: "소유자 보기 · 바꾸기" }).click();
  const d = page.getByRole("dialog", { name: "볼륨 소유자" });
  await ask();
  await expect(d.getByTestId("owner-now")).toContainText("지금 소유자: 0:0 (root)");
  await expect(d.getByTestId("owner-now")).toContainText("0:0 (root) × 2, 5:6 × 1");
  await expect(d.getByTestId("owner-users")).toContainText("bfe2e-owner");
  // filled in from the container that uses it
  await d.getByTestId("owner-picks").getByRole("button", { name: /bfe2e-owner/ }).click();
  await expect(d.getByLabel("사용자 번호(UID)")).toHaveValue("1234");
  await expect(d.getByLabel("그룹 번호(GID)")).toHaveValue("2345");
  await page.screenshot({ path: "test-results/owner.png" });
  await d.getByRole("button", { name: "소유자 바꾸기" }).click();
  await expect(page.getByText("bfe2e-own 볼륨의 소유자를 1234:2345(으)로 바꿨습니다.")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".cli code")).toContainText("docker run --rm -v bfe2e-own:/v alpine chown -h -R 1234:2345 /v");
  expect(owners()).toBe(Array(5).fill("1234:2345").join(" "));
  sh(`docker exec bfe2e-owner sh -c 'echo mine > /data/d/a'`);
  // the top folder alone; the group left out is the user's number
  await ask();
  await expect(d.getByTestId("owner-now")).toContainText("지금 소유자: 1234:2345");
  await d.getByLabel("사용자 번호(UID)").fill("77");
  await d.getByLabel("그룹 번호(GID)").fill("");
  await d.getByRole("checkbox", { name: /모두 바꾸기/ }).uncheck();
  await d.getByRole("button", { name: "소유자 바꾸기" }).click();
  await expect(page.getByText("77:77(으)로 바꿨습니다.")).toBeVisible({ timeout: 60_000 });
  expect(owners()).toBe("77:77 " + Array(4).fill("1234:2345").join(" "));
});

test("a link shows where it points, and goes there when clicked", async ({ page }) => {
  sh(`docker volume create bfe2e-links`);
  sh(
    `docker run --rm -v bfe2e-links:/v ${ALPINE} sh -c 'mkdir -p /v/data/sub && echo linked > /v/data/a.txt && cd /v && ln -s data cur && ln -s data/a.txt note && ln -s /etc abs && ln -s nope broken && ln -s ../../x up'`,
  );
  await open(page);
  await go(page, "volumes");
  await row(page, "bfe2e-links").getByRole("button", { name: "내용 보기" }).click();
  const link = (n: string) => page.getByTestId(`file-${n}`);
  await expect(link("cur").getByTestId("link-target")).toHaveText("(바로가기 → data)");
  await expect(link("abs").getByTestId("link-target")).toContainText("컨테이너 안의 경로");
  await expect(link("broken").getByTestId("link-target")).toContainText("가리키는 것이 없습니다");
  await expect(link("up").getByTestId("link-target")).toContainText("볼륨 밖");
  for (const n of ["abs", "broken", "up"]) await expect(link(n).getByRole("button", { name: n })).toHaveCount(0);
  // a link to a file opens it, one to a folder goes into it
  await link("note").getByRole("button", { name: "note" }).click();
  await expect(page.getByTestId("file-text")).toContainText("linked");
  await page.getByRole("navigation", { name: "현재 위치" }).getByRole("button", { name: "bfe2e-links" }).click();
  await link("cur").getByRole("button", { name: "cur" }).click();
  await expect(page.getByTestId("file-sub")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "현재 위치" })).toContainText("data");
  await closeDetail(page);

  // in a container, a path from / is followed
  sh(`docker run -d --name bfe2e-linker ${ALPINE} sh -c 'ln -s /etc/apk /apklink; sleep 1d'`);
  await expect.poll(() => sh(`docker exec bfe2e-linker readlink /apklink`, true)).toBe("/etc/apk");
  await go(page, "containers");
  await page.locator("tr", { hasText: "bfe2e-linker" }).getByRole("button", { name: "bfe2e-linker" }).first().click();
  await page.getByRole("tab", { name: "파일" }).click();
  await expect(link("apklink").getByTestId("link-target")).toHaveText("(바로가기 → /etc/apk)");
  await link("apklink").getByRole("button", { name: "apklink" }).click();
  await expect(page.getByTestId("file-repositories")).toBeVisible();
});
