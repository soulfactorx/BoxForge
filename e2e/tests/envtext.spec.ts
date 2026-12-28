import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeRows, parseEnv } from "../../frontend/src/envtext";
import { shq, words } from "../../frontend/src/format";
import { parseRun } from "../../frontend/src/recipes";
import { ALPINE, go, open, sh, sweep } from "./helpers";

test.describe.configure({ mode: "serial" });
test.afterAll(sweep);

const read = (t: string, keep = false) => Object.fromEntries(parseEnv(t, keep).rows.map((r) => [r.a, r.b]));

test("variables are read from the shapes they are found in", () => {
  expect(read(`# database\r\nexport DB=app\r\nPW="p#1 \\"q\\"" # secret\nURL=http://a/?x=1&y=2#top\nEMPTY=\nN='a $b'\n; note\n\u00a0TZ = Asia/Seoul # here`)).toEqual({ DB: "app", PW: 'p#1 "q"', URL: "http://a/?x=1&y=2#top", EMPTY: "", N: "a $b", TZ: "Asia/Seoul" });
  expect(read("KEY=\"-----BEGIN\nabc\n-----END\"\nB=“smart”")).toEqual({ KEY: "-----BEGIN\nabc\n-----END", B: "smart" });
  expect(read(`$ docker run -d --name db \\\n  -e POSTGRES_PASSWORD="my secret" \\\n  --env=MODE=x -eA=1 \\\n  -p 1:2 postgres:17`)).toEqual({ POSTGRES_PASSWORD: "my secret", MODE: "x", A: "1" });
  expect(read("-e A=1 -e B='two words'")).toEqual({ A: "1", B: "two words" });
  const compose = `services:
  db:
    image: postgres # x
    environment:
      POSTGRES_USER: \${DB_USER:-app}
      POSTGRES_PASSWORD: "\${DB_PASSWORD}"
      PRICE: "a$$b"
    ports:
      - "5432:5432"
  web:
    environment:
    - MODE=dev
    - "URL=http://db: 1"
    - HOME
`;
  expect(read(compose)).toEqual({ POSTGRES_USER: "app", POSTGRES_PASSWORD: "${DB_PASSWORD}", PRICE: "a$b", MODE: "dev", URL: "http://db: 1", HOME: "" });
  expect(parseEnv(compose).open).toEqual(["POSTGRES_PASSWORD"]);
  expect(read(compose, true)).toMatchObject({ POSTGRES_USER: "${DB_USER:-app}", PRICE: "a$$b" });
  expect(read("PW=a$b\nU=${X}", true)).toEqual({ PW: "a$$b", U: "${X}" });
  expect(read("spec:\n  containers:\n  - name: web\n    env:\n    - name: A\n      value: \"1\"\n    - name: S\n      valueFrom:\n        secretKeyRef:\n          name: x\n          key: y\n    - name: B\n      value: two\n    ports: []")).toEqual({ A: "1", B: "two" });
  expect(read("apiVersion: v1\nkind: Secret\nmetadata:\n  name: x\ndata:\n  PW: c2VjcmV0")).toEqual({ PW: "secret" });
  expect(read("services:\n  web:\n    image: nginx")).toEqual({});
  expect(read("FROM node\nENV A=1 B=\"two words\" \\\n    C=3\nENV OLD some value\nRUN x")).toEqual({ A: "1", B: "two words", C: "3", OLD: "some value" });
  expect(read('{"env": {"A": "x", "N": 3}, "other": "no"}')).toEqual({ A: "x", N: "3" });
  expect(read('{"Config": {"Env": ["A=1", "B=2=3"]}}')).toEqual({ A: "1", B: "2=3" });
  expect(read('"env": {\n  "A": "x",\n  "B": "y",\n}')).toEqual({ A: "x", B: "y" });
  expect(read("set A=1\nset \"B=two words\"\n$env:C = 'x'")).toEqual({ A: "1", B: "two words", C: "x" });
  expect(read("DB_HOST: localhost\nport: 80")).toEqual({ DB_HOST: "localhost", port: "80" });
  expect(read("NAME\tVALUE\nA_B\tone\n| C_D | `two` |")).toMatchObject({ A_B: "one", C_D: "two" });
  const prose = parseEnv("Set these before you start the server:\nNote: they are required\nDB_HOST=x");
  expect(prose.rows).toEqual([{ a: "DB_HOST", b: "x" }]);
  expect(prose.skipped).toHaveLength(2);
  expect(read("A=1\nA=2")).toEqual({ A: "2" });
  expect(mergeRows([{ a: "A", b: "1" }, { a: "", b: "" }], [{ a: "A", b: "2" }, { a: "B", b: "3" }])).toEqual([{ a: "A", b: "2" }, { a: "B", b: "3" }]);
});

test("a command line is split as a shell does", () => {
  expect(words(`-e A="x y" --p='q r' "say \\"hi\\"" C:\\work\\a it's`)).toEqual(["-e", "A=x y", "--p=q r", 'say "hi"', "C:\\work\\a", "it's"]);
  for (const w of ["it's", 'a "b" c', "back\\slash x"]) expect(words(shq(w))).toEqual([w]);
  const run = parseRun(`docker run -d \\\n  -e A="x y" \\\n  --env-file ./app.env \\\n  nginx sh -c 'echo "a b"'`)!;
  expect(run).toMatchObject({ image: "nginx", env: [{ a: "A", b: "x y" }], options: "--env-file ./app.env" });
  expect(words(run.command!)).toEqual(["sh", "-c", 'echo "a b"']);
});

test("many variables are pasted or read from a file, seen, and go into the container", async ({ page }) => {
  const errors = await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-env");
  await dlg.getByPlaceholder("비워 두면 이미지에 정해진 대로 실행합니다").fill("sleep 1d");
  await dlg.getByRole("button", { name: "여러 개 붙여넣기" }).click();
  await dlg.getByLabel("붙여넣을 환경변수").fill('# from a page\nenvironment:\n  MODE: dev\n  GREETING: "hello there"\n  TOKEN: ${TOKEN}\n');
  await expect(dlg.getByTestId("env-found")).toContainText("3개");
  await expect(dlg.getByTestId("env-paste")).toContainText("TOKEN: ${…} 자리는");
  await dlg.getByRole("button", { name: "3개 넣기" }).click();
  await expect(dlg.getByLabel("환경변수 2: 값")).toHaveValue("hello there");

  const file = join(mkdtempSync(join(tmpdir(), "bfe2e-env-")), "app.env");
  writeFileSync(file, 'MODE=prod\r\nTOKEN=abc\r\nPEM="one\r\ntwo"\r\n');
  await dlg.getByTestId("env-file").setInputFiles(file);
  await expect(dlg.getByTestId("env-paste")).toContainText("app.env");
  await expect(dlg.getByTestId("env-paste")).toContainText("이미 있음");
  await dlg.getByRole("button", { name: "3개 넣기" }).click();
  await expect(dlg.getByTestId("env-done")).toContainText("이미 있던 2개는");
  await dlg.getByRole("button", { name: "되돌리기" }).click();
  await expect(dlg.getByLabel("환경변수 1: 값")).toHaveValue("dev");
  await dlg.getByTestId("env-file").setInputFiles(file);
  await dlg.getByRole("button", { name: "3개 넣기" }).click();

  // pasted straight into a name's box
  const row = dlg.locator("fieldset", { has: page.getByText("환경변수", { exact: true }) });
  await row.getByRole("button", { name: "추가", exact: true }).click();
  await dlg.getByLabel("환경변수 5: 이름").evaluate((el) => {
    const d = new DataTransfer();
    d.setData("text/plain", "X=1\nY=2");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
  });
  await expect(dlg.getByLabel("환경변수 6: 이름")).toHaveValue("Y");
  await expect(dlg.getByTestId("run-cli")).toContainText("-e MODE=prod -e 'GREETING=hello there' -e TOKEN=abc");
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await expect.poll(() => sh(`docker inspect bfe2e-env --format '{{.State.Status}}'`, true)).toBe("running");
  expect(sh(`docker exec bfe2e-env sh -c 'echo "$MODE|$GREETING|$TOKEN|$PEM|$X$Y"'`).trim()).toBe("prod|hello there|abc|one\ntwo|12");
  expect(errors).toEqual([]);
});

test("--env-file among the more options is docker's own", async ({ page }) => {
  const file = join(mkdtempSync(join(tmpdir(), "bfe2e-env-")), "app.env");
  writeFileSync(file, "FROM_FILE=yes\n");
  await open(page);
  await go(page, "containers");
  await page.getByRole("button", { name: "새 컨테이너 실행" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("예: nginx, postgres:17").fill(ALPINE);
  await dlg.getByPlaceholder("비워 두면 Docker가 지어 줍니다").fill("bfe2e-envfile");
  await dlg.getByPlaceholder("비워 두면 이미지에 정해진 대로 실행합니다").fill("sleep 1d");
  await dlg.getByRole("textbox", { name: "추가 옵션" }).fill(`--env-file ${file}`);
  await expect(dlg.getByTestId("env-file-note")).toBeVisible();
  await dlg.getByRole("button", { name: "실행", exact: true }).click();
  await expect.poll(() => sh(`docker exec bfe2e-envfile printenv FROM_FILE`, true).trim()).toBe("yes");
});
