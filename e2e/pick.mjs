// Picks the screen tests to run for what changed since a commit.
//
//   node pick.mjs <base>     (a commit, tag or branch; default: the last release tag)
//
// Prints the spec files to run, on one line; nothing when all of them run
// (so that `npx playwright test $(node pick.mjs)` works either way). The core tests (the
// everyday Docker work: containers, images, networks, Compose, the side
// panels) always run; the others run when a file they cover changed. A
// change to something everything leans on (the engine layer, the app's
// bridge, the test helpers, the tools' versions…) runs all of them, as do
// a base that can't be found and E2E_ALL=1.
//
// The rules are below: when a screen or a test is added, give it its files
// here. A file no rule names runs only the core tests.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";

const core = ["containers", "images", "networks", "compose", "drawers"];

/** Changes that touch every screen: everything runs. */
const all = [
  /^go\.(mod|sum)$/,
  /^(frontend|e2e)\/package(-lock)?\.json$/,
  /^e2e\/(playwright\.config|global-setup|hub-standin)\.ts$/,
  /^e2e\/tests\/helpers\.ts$/,
  /^e2e\/pick\.mjs$/,
  /^internal\/(engine|clirunner)\//,
  /^frontend\/src\/(bridge\.ts|main\.tsx)$/,
  /^cmd\/devserver\//,
  /^\.github\/workflows\//,
];

/** Each spec beyond the core, and the files whose change runs it. */
const rules = {
  agents: [/^frontend\/src\/Agents\.tsx$/, /^internal\/app\/(agents?|agent_recipes)[^/]*\.go$/, /^internal\/app\/recipes\//, /^frontend\/src\/(Terminal|ContainerTerms|termkeys)\./],
  builds: [/^frontend\/src\/(Builds|DockerfileGui|ImagePicker|CodeEditor)\.tsx$/, /^frontend\/src\/dockerfiles\.ts$/, /^internal\/app\/build[^/]*\.go$/],
  bundle: [/^frontend\/src\/(Bundle|EngineCopy)\.tsx$/, /^internal\/app\/(bundle|upload)[^/]*\.go$/, /^e2e\/rewrite-bundle\.py$/],
  colima: [/^frontend\/src\/(ColimaDisks|EngineDialog|EngineResources)\.tsx$/, /^internal\/(provision|engines)\//],
  composefrom: [/^frontend\/src\/(ComposeFrom|portClash|ComposeProject|ComposeGui|Containers)\.tsx$/, /^internal\/app\/compose_from[^/]*\.go$/],
  dockercli: [/^frontend\/src\/DockerCLI\.tsx$/, /^internal\/dockercli\//, /^internal\/app\/dockerpipe[^/]*\.go$/],
  english: [/^frontend\/src\/i18n/, /^frontend\/src\/(App|ui)\.tsx$/],
  envtext: [/^frontend\/src\/(EnvPaste|RunDialog)\.tsx$/, /^frontend\/src\/(envtext|recipes|format)\.ts$/],
  gaps: [/^frontend\/src\/(VolumeBrowser|VolumeOwner|Volumes|RunDialog|Detail|Alerts|Home|Settings|Containers)\.tsx$/, /^frontend\/src\/format\.ts$/, /^internal\/app\/(app|edit|browse|lookinside|images|strictca|enginecfg)[^/]*\.go$/],
  issue: [/^frontend\/src\/IssueReport\.tsx$/, /^frontend\/src\/(issue|shot)\.ts$/, /^internal\/app\/issue[^/]*\.go$/],
  kube: [/^frontend\/src\/(Kubernetes|KubeExtras|ComposeKube|ProjectCheck|CodeEditor)\.tsx$/, /^internal\/app\/(kube|forward)[^/]*\.go$/],
  layout: [/^frontend\/src\/(App|ui|Home|Palette|Topology|brand|PathPicker)\.tsx$/, /^frontend\/src\/style\.css$/],
  server: [/^cmd\/boxforge-server\//, /^internal\/webserver\//, /^frontend\/src\/Login\.tsx$/],
  volumes: [/^frontend\/src\/(drops|syntax)\.ts$/, /^frontend\/src\/(VolumeBrowser|Volumes|TextFile|CodeEditor)\.tsx$/, /^internal\/app\/(upload|volume)[^/]*\.go$/],
  windows: [/^frontend\/src\/(ContainerWindow|Detail|VolumeBrowser|ContainerTerms|Terminal|Commands|Charts|Drawer)\.tsx$/, /^internal\/app\/streams\.go$/, /^(windows|main)\.go$/, /^desktop\.js$/],
  wsl: [/^frontend\/src\/(WSLDisks|SetupWizard|EngineDialog|EngineResources)\.tsx$/, /^internal\/(provision|engines|extterm)\//, /^internal\/app\/compose[^/]*\.go$/],
};

const known = new Set(readdirSync(new URL("./tests/", import.meta.url)).filter((f) => f.endsWith(".spec.ts")).map((f) => f.replace(/\.spec\.ts$/, "")));
for (const s of [...core, ...Object.keys(rules)]) if (!known.has(s)) throw new Error(`pick.mjs names tests/${s}.spec.ts, which is not there`);

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
function base() {
  if (process.argv[2]) return process.argv[2];
  try {
    return git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "HEAD");
  } catch {
    return "";
  }
}

const say = (line) => {
  console.error(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n");
};
const answer = (out) => {
  console.log(out === "all" ? "" : out);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `specs=${out === "all" ? "" : out}\n`);
};

const from = base();
let changed = null;
if (process.env.E2E_ALL === "1") say("E2E_ALL=1: every test runs.");
else if (!from || /^0+$/.test(from)) say("No commit to compare with: every test runs.");
else {
  try {
    changed = git("diff", "--name-only", `${from}...HEAD`).split("\n").filter(Boolean);
  } catch {
    say(`${from} is not in this checkout: every test runs.`);
  }
}

if (!changed) answer("all");
else {
  const wide = changed.filter((f) => all.some((r) => r.test(f)));
  // A test file changed runs itself.
  const own = changed.map((f) => /^e2e\/tests\/(\w+)\.spec\.ts$/.exec(f)?.[1]).filter(Boolean);
  if (wide.length) {
    say(`Changed since ${from}, used by every screen: ${wide.join(", ")}. Every test runs.`);
    answer("all");
  } else {
    const picked = new Set(core);
    for (const [spec, rs] of Object.entries(rules)) {
      const why = changed.filter((f) => rs.some((r) => r.test(f)));
      if (why.length) {
        picked.add(spec);
        say(`${spec}: ${why.join(", ")}`);
      }
    }
    for (const s of own) if (known.has(s)) picked.add(s);
    say(`Changed since ${from}: ${changed.length} file(s). Running ${picked.size} of ${known.size} test files (always: ${core.join(", ")}).`);
    answer([...picked].sort().map((s) => `tests/${s}.spec.ts`).join(" "));
  }
}
