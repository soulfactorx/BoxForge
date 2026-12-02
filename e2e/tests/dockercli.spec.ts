import { test, expect } from "@playwright/test";
import { rmSync } from "node:fs";
import { dockerConfig, dockerPipe } from "../playwright.config";
import { go, open, sh } from "./helpers";

// The docker command of Windows on BoxForge's engine. On Windows it is a
// named pipe; here a Unix socket stands in for it, relayed to this engine,
// and the docker command reads the tests' own settings folder.
const docker = (args: string) => sh(`DOCKER_CONFIG=${dockerConfig} docker ${args}`, true);

test.beforeAll(() => rmSync(dockerConfig, { recursive: true, force: true }));

test("docker command on BoxForge's engine: turned on, a context of its own, chosen as the default, turned off", async ({ page }) => {
  await open(page);
  await go(page, "settings");
  const panel = page.getByTestId("docker-cli");
  await expect(panel).toContainText("Windows 터미널에서 docker 명령");
  await expect(page.getByTestId("docker-context-current")).toHaveText("default");
  // The docker command found on this machine is shown; none to install.
  await expect(page.getByTestId("docker-cli-path")).toContainText("docker");
  await expect(panel.getByRole("button", { name: "docker 명령 설치" })).toHaveCount(0);

  const sw = panel.getByLabel("docker 명령에 BoxForge 엔진 연결");
  await sw.click();
  await expect(sw).toBeChecked();
  await expect(page.getByTestId("cli")).toContainText(`docker context create boxforge --docker host=unix://${dockerPipe}`);
  await expect(panel).toContainText('켜짐 · 파이프');
  await expect(page.getByTestId("docker-contexts")).toContainText("boxforge");

  // The docker command itself sees the context and reaches the engine through it.
  expect(docker("context ls --format '{{.Name}} {{.DockerEndpoint}}'")).toContain(`boxforge unix://${dockerPipe}`);
  expect(docker("--context boxforge version --format '{{.Server.Version}}'")).toBe(sh("docker version --format '{{.Server.Version}}'"));
  expect(docker("--context boxforge run --rm " + (process.env.E2E_ALPINE ?? "alpine:3") + " echo through-the-pipe")).toBe("through-the-pipe");

  // Chosen as the default: `docker context use boxforge`.
  await page.getByTestId("docker-contexts").getByRole("button", { name: "기본으로 쓰기" }).click();
  await expect(page.getByTestId("cli")).toContainText("docker context use boxforge");
  await expect(page.getByTestId("docker-context-current")).toHaveText("boxforge");
  expect(docker("context show")).toBe("boxforge");
  expect(docker("ps -q --filter name=nothing-bfe2e")).toBe("");

  // Back to the default, then off: the context goes, the socket closes.
  await page.getByTestId("docker-contexts").getByRole("listitem").filter({ hasText: "default" }).getByRole("button", { name: "이것으로 쓰기" }).click();
  await expect(page.getByTestId("docker-context-current")).toHaveText("default");
  await sw.click();
  await expect(sw).not.toBeChecked();
  await expect(page.getByTestId("cli")).toContainText("docker context rm boxforge");
  await expect(page.getByTestId("docker-contexts")).not.toContainText("boxforge");
  expect(docker("context ls --format '{{.Name}}'")).not.toContain("boxforge");
  expect(docker("-H unix://" + dockerPipe + " ps")).toMatch(/^ERR/);
});
