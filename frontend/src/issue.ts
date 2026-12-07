// What an issue report says of the place clicked, and how it is written:
// enough for someone (or Claude) to find the code and reproduce it, with
// what may be secret taken out. The issue is public.

export interface Spot {
  /** The page's id (containers, images, …) and its menu name. */
  page: string;
  pageName: string;
  /** What was clicked: its role and name as a reader of the screen hears it. */
  element: string;
  /** data-testid of the element and its parents, outermost first. */
  testids: string[];
  /** The nearest heading above it, and the window (dialog) it is in. */
  heading: string;
  dialog: string;
  /** The text of the place, trimmed. */
  text: string;
  /** Its HTML, trimmed, without what fields hold. */
  html: string;
  /** Text selected on the screen, if any. */
  selected: string;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + " …" : s);
const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

/** The element a report is about: the clicked one, or the nearest that says what it is. */
function meaningful(el: Element): Element {
  let e: Element | null = el;
  for (let i = 0; e && i < 6; i++, e = e.parentElement) {
    if (e.matches("button, a, input, select, textarea, [role], [data-testid], tr, li, label, h1, h2, h3, h4, code, pre")) return e;
  }
  return el;
}

function describe(e: Element): string {
  const tag = e.tagName.toLowerCase();
  const role = e.getAttribute("role") || (tag === "button" ? "button" : tag === "a" ? "link" : tag);
  const name = e.getAttribute("aria-label") || e.getAttribute("title") || (e as HTMLElement).innerText || "";
  return `${role}${name ? ` "${clip(squeeze(name), 80)}"` : ""}`;
}

export function spotOf(target: Element, page: string, pageName: string): Spot {
  const e = meaningful(target);
  const testids: string[] = [];
  for (let p: Element | null = e; p; p = p.parentElement) {
    const id = p.getAttribute("data-testid");
    if (id) testids.unshift(id);
  }
  // The nearest heading: in the same panel or window, else above it.
  let heading = "";
  for (let p: Element | null = e; p && !heading; p = p.parentElement) {
    const h = p.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > .panel-head h2, :scope > header h2");
    if (h) heading = squeeze((h as HTMLElement).innerText || "");
  }
  const dlg = e.closest("[role=dialog]");
  // The place: the element, or a row/panel around it when it says little.
  const area = (e.closest("tr, li, .panel, [role=dialog], .detail, section") as HTMLElement | null) ?? (e as HTMLElement);
  const copy = area.cloneNode(true) as HTMLElement;
  // What fields hold is the user's: names only.
  copy.querySelectorAll("input, textarea").forEach((f) => {
    f.removeAttribute("value");
    if (f.tagName === "TEXTAREA") f.textContent = "";
  });
  copy.querySelectorAll("svg").forEach((s) => s.replaceWith(document.createComment("svg")));
  return {
    page,
    pageName,
    element: describe(e),
    testids,
    heading: clip(heading, 120),
    dialog: dlg ? dlg.getAttribute("aria-label") || "" : "",
    text: clip(squeeze(area.innerText || ""), 600),
    html: clip(copy.outerHTML.replace(/\s+/g, " "), 2000),
    selected: clip(squeeze(String(window.getSelection() ?? "")), 500),
  };
}

/** Takes out what may be secret: values of keys, tokens and passwords, credentials in addresses. */
export function redact(s: string): string {
  return (
    s
      // KEY=value, --password value, "token": "…"
      .replace(/\b([A-Za-z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIAL|AUTH)[A-Za-z0-9_.-]*)(\s*[=:]\s*|"\s*:\s*")("?)[^\s"',;&|]+/gi, "$1$2$3***")
      .replace(/(--(?:password|token|secret|api-key|key)[ =])\S+/gi, "$1***")
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, "$1 ***")
      // Known shapes of keys, wherever they are.
      .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,})/g, "***")
      // user:password@host
      .replace(/\/\/([^/\s:@]+):([^/\s@]+)@/g, "//$1:***@")
      // -----BEGIN … KEY----- blocks
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "-----(private key removed)-----")
  );
}

export interface Report {
  kind: "bug" | "idea";
  what: string;
  expected: string;
  spot: Spot;
  commands: string[];
  error: string;
  env: Record<string, string>;
  withCommands: boolean;
  withHtml: boolean;
  /** How many images go with it (pasted under its own heading). */
  images?: number;
}

/** The issue's body: markdown, sections a reader (or Claude) can go by. */
export function reportBody(r: Report): string {
  const s = r.spot;
  const lines: string[] = [];
  lines.push(r.kind === "bug" ? "## 무엇이 잘못됐나요" : "## 무엇을 바라나요", "", r.what.trim() || "(적지 않음)", "");
  if (r.kind === "bug") lines.push("## 기대한 동작", "", r.expected.trim() || "(적지 않음)", "");
  lines.push("## 누른 곳", "");
  lines.push(`- 화면: ${s.pageName} (\`${s.page}\`)`);
  if (s.dialog) lines.push(`- 창: ${s.dialog}`);
  if (s.heading) lines.push(`- 가까운 제목: ${s.heading}`);
  lines.push(`- 요소: ${s.element}`);
  if (s.testids.length) lines.push(`- data-testid: ${s.testids.map((t) => "`" + t + "`").join(" › ")}`);
  if (s.selected) lines.push(`- 선택한 글: ${s.selected}`);
  lines.push("", "<details><summary>그 자리의 글</summary>", "", "```text", s.text, "```", "</details>", "");
  if (r.withHtml) lines.push("<details><summary>그 자리의 HTML (일부)</summary>", "", "```html", s.html, "```", "</details>", "");
  if (r.images) lines.push("## 스크린샷", "", `<!-- 이미지 ${r.images}개: 이 줄 아래에 붙여넣으세요(Ctrl+V · ⌘V) -->`, "");
  if (r.error) lines.push("## 마지막 오류", "", "```text", r.error, "```", "");
  if (r.withCommands && r.commands.length) lines.push("## 최근 명령 (하단 표시줄 기록, 오래된 것부터)", "", "```sh", ...r.commands, "```", "");
  lines.push("## 환경", "");
  for (const [k, v] of Object.entries(r.env)) if (v) lines.push(`- ${k}: ${v}`);
  lines.push("", "<!-- boxforge-issue v1: BoxForge 앱의 이슈 등록으로 만든 이슈. 처리 방법은 docs/ISSUES.md -->");
  return redact(lines.join("\n"));
}

export function reportTitle(kind: "bug" | "idea", s: Spot, what: string): string {
  const first = squeeze(what).slice(0, 60);
  return `[${kind === "bug" ? "버그" : "개선"}] ${s.pageName}${s.heading ? " · " + clip(s.heading, 30) : ""}${first ? ": " + first : ""}`;
}

// GitHub's new-issue page takes the title and body in its address; an
// address much over 8,000 characters is refused, so a long body goes by
// the clipboard instead.
export const URL_LIMIT = 7500;

export function issueURL(repo: string, kind: "bug" | "idea", title: string, body: string): { url: string; whole: boolean } {
  const base = `https://github.com/${repo}/issues/new?labels=${kind === "bug" ? "bug" : "enhancement"}&title=${encodeURIComponent(redact(title))}&body=`;
  const full = base + encodeURIComponent(body);
  if (full.length <= URL_LIMIT) return { url: full, whole: true };
  const note = "(보고서가 길어 클립보드에 복사했습니다. 이 줄을 지우고 붙여넣으세요: Ctrl+V)";
  return { url: base + encodeURIComponent(note), whole: false };
}
