// Tries the desktop app itself on a real Windows: its window (WebView2) is
// driven through its debugging port, the rest from outside as a user would.
// For a machine of Actions: it sets a WebView2 policy and doesn't take it back.
//   node desktop/windows.mjs <the new boxforge.exe> <its version> [<a released exe>]
// With a released program, that one is started first and updates itself to
// the new one, from a stand-in for the release server.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";

const [fresh, version, released] = process.argv.slice(2);
const dir = path.resolve("test-results/desktop");
mkdirSync(dir, { recursive: true });
const exe = path.join(dir, "BoxForge.exe");
const PORT = 9333;
const env = { ...process.env };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ps = (script) => execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
const ok = (what, good, more = "") => {
  console.log(`${good ? "ok  " : "FAIL"} ${what}${more ? ` (${more})` : ""}`);
  if (!good) process.exitCode = 1;
};
async function until(what, f, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited in vain: ${what}`);
    await sleep(300);
  }
}
/** The running BoxForge: its process ids, and the title of the window shown ("" when hidden). */
const running = () => ps("Get-Process BoxForge -ErrorAction SilentlyContinue | % { \"$($_.Id)|$($_.MainWindowTitle)\" }; exit 0").split(/\r?\n/).filter(Boolean);
const shown = () => running().some((p) => p.endsWith("|BoxForge"));
const close = () => ps("Get-Process BoxForge | % { [void]$_.CloseMainWindow() }");
async function page() {
  const browser = await until("the window's page", () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`), 60_000);
  const p = await until("a page", () => browser.contexts()[0]?.pages().find((p) => p.url().includes("wails")));
  await p.locator(".sidebar").waitFor({ timeout: 30_000 });
  return { p, browser };
}
const call = (p, method, ...args) => p.evaluate(([m, a]) => window.go.app.App[m](...a).then((v) => ({ v }), (e) => ({ e: e?.message ?? String(e) })), [method, args]);
const shot = (name) =>
  ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.join(dir, name)}')`);

try {
  // The port is opened by WebView2's policy for this program's name (the app
  // clears the environment variable that would do it).
  for (const at of ["HKLM", "HKCU"])
    execFileSync("reg", ["add", `${at}\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments`, "/v", "BoxForge.exe", "/t", "REG_SZ", "/d", `--remote-debugging-port=${PORT}`, "/f"]);
  let p, browser;
  if (released) {
    // The release server's stand-in.
    const file = readFileSync(fresh);
    const sum = createHash("sha256").update(file).digest("hex");
    const next = version.split("-")[0];
    const server = createServer((req, res) => {
      const at = `http://127.0.0.1:${server.address().port}`;
      if (req.url === "/new.exe") return res.end(file);
      if (req.url === "/sums") return res.end(`${sum}  BoxForge-windows-amd64.exe\n`);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ tag_name: "v" + next, body: "", html_url: at, assets: [{ name: "BoxForge-windows-amd64.exe", browser_download_url: at + "/new.exe" }, { name: "checksums.txt", browser_download_url: at + "/sums" }] }));
    });
    await new Promise((up) => server.listen(0, "127.0.0.1", up));
    env.BOXFORGE_UPDATE_API = `http://127.0.0.1:${server.address().port}/latest`;

    copyFileSync(released, exe);
    spawn(exe, [], { env, detached: true, stdio: "ignore" }).unref();
    ({ p, browser } = await page());
    const was = (await call(p, "Version")).v;
    await p.evaluate(() => localStorage.setItem("bf.detailWidth", "555"));
    ok("the released app is running", !!was, was);
    const got = await call(p, "ApplyUpdate");
    ok("it updates itself", !got.e, got.e);
    await call(p, "Restart").catch(() => {}); // its page goes away
    await browser.close().catch(() => {});
    await until(
      "the new one instead of the old",
      async () => {
        ({ p, browser } = await page());
        if ((await call(p, "Version")).v === version) return true;
        await browser.close();
        return false;
      },
      60_000,
    );
    ok("the new version came up by itself", true, version);
    ok("what the page had kept is still there", (await p.evaluate(() => localStorage.getItem("bf.detailWidth"))) === "555", await p.evaluate(() => location.origin));
    ok("one BoxForge is running", running().length === 1, running().join(" "));
    server.close();
  } else {
    copyFileSync(fresh, exe);
    spawn(exe, [], { env, detached: true, stdio: "ignore" }).unref();
    ({ p, browser } = await page());
    ok("it starts", (await call(p, "Version")).v === version, version);
  }
  shot("1-started.png");
  await p.screenshot({ path: path.join(dir, "1-page.png") });

  const bad = await call(p, "InspectContainer", "no-such-container");
  ok("an error comes as the engine's own words", !!bad.e && !bad.e.startsWith("{"), bad.e);
  const told = p.evaluate(() => new Promise((yes) => (window.runtime.EventsOn("containers", () => yes(true)), window.go.app.App.Refresh().catch(() => {}), setTimeout(() => yes(false), 15_000))));
  console.log("     events reach the page:", await told, "(needs an engine)");
  ok("the clipboard can be read", (ps("Set-Clipboard 'from outside'"), (await p.evaluate(() => window.runtime.ClipboardGetText())) === "from outside"));
  // A drop, as the window tells the page of it.
  const drop = await p.evaluate(() => (window.runtime.OnFileDrop((x, y, paths) => (window.__drop = [x, y, paths])), window._wails.flags.enableFileDrop));
  ok("files can be dropped on the window", drop === true);
  // From where Wails takes over with the files' paths: to the app, and back to this page.
  await p.evaluate(() => window._wails.handlePlatformFileDrop(["C:\\a 'b' 한글.txt"], 300, 200));
  const got = await until("the drop", () => p.evaluate(() => window.__drop)).catch(() => null);
  ok("a drop reaches the page with its place and paths", JSON.stringify(got) === JSON.stringify([300, 200, ["C:\\a 'b' 한글.txt"]]), JSON.stringify(got));

  // A container's own window: opened, asked for again, closed.
  const extra = () => browser.contexts().flatMap((c) => c.pages()).filter((x) => x.url().includes("container="));
  const openOne = () => p.evaluate(() => window.boxforgeWindows.open("0123456789abcdef", "demo", "logs"));
  await openOne();
  await until("the container's window", () => extra().length === 1);
  await extra()[0].getByTestId("container-window").waitFor({ timeout: 20_000 });
  ok("a container opens in a window of its own", (await extra()[0].title()) === "demo — BoxForge", await extra()[0].title());
  await sleep(1000);
  shot("1-container.png");
  await openOne();
  await sleep(1500);
  ok("asked for again, it is the same window", extra().length === 1);
  ps(`Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'; [void][W.U]::PostMessage([W.U]::FindWindow([NullString]::Value, 'demo ' + [char]0x2014 + ' BoxForge'), 0x10, [IntPtr]::Zero, [IntPtr]::Zero)`);
  await until("the container's window closed", () => extra().length === 0);
  ok("closing it leaves the main one", shown());

  close();
  const ask = p.getByRole("dialog");
  await ask.waitFor({ timeout: 10_000 });
  ok("the first close asks", await until("window kept", shown));
  shot("2-asks.png");
  await ask.locator("button.primary").click();
  await until("the window hidden", () => !shown());
  ok("kept in the tray", running().length === 1);
  shot("3-tray.png");

  spawn(exe, [], { env, detached: true, stdio: "ignore" }).unref();
  await until("the window back", shown);
  await sleep(1500);
  ok("starting it again brings the window back, no second one", running().length === 1);
  close();
  await until("hidden again", () => !shown());
  ok("the next close hides it without asking", running().length === 1);

  await call(p, "CloseTo", false).catch(() => {});
  await until("the end", () => running().length === 0, 15_000);
  ok("quitting ends it", true);
  await browser.close().catch(() => {});
} catch (e) {
  ok(String(e.message ?? e), false);
  try {
    shot("failed.png");
  } catch {}
  console.log("running:", running().join(" ") || "nothing");
  ps("Get-Process BoxForge -ErrorAction SilentlyContinue | Stop-Process -Force");
}
writeFileSync(path.join(dir, "done.txt"), String(process.exitCode ?? 0));
process.exit(process.exitCode ?? 0);
