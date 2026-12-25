// The one place that knows how the page reaches the Go side: Wails' bindings
// inside the desktop app, or the dev server's HTTP API in a browser.

export interface Port {
  ip: string;
  private: number;
  public: number;
  proto: string;
}

export interface Container {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  failed: boolean;
  /** healthy, unhealthy, starting; "" when the image has no health check. */
  health?: string;
  exitCode: number;
  /** Whether exitCode is known (else 0 stands for "unknown"). */
  exitKnown?: boolean;
  /** It stopped because it was asked to (the app or `docker stop`). */
  asked?: boolean;
  system: boolean;
  imageId: string;
  created: number;
  ports: Port[];
  project: string;
  service: string;
  volumes: string[];
  networks: { network: string; ip: string }[];
  labels: Record<string, string> | null;
}

export interface Volume {
  name: string;
  driver: string;
  created: number;
  project: string;
}

export interface Network {
  id: string;
  name: string;
  driver: string;
  subnet: string;
  gateway: string;
  internal: boolean;
  builtin: boolean;
  created: number;
  project: string;
}

export interface Size {
  rw: number;
  rootFs: number;
}

export interface Image {
  id: string;
  tags: string[];
  size: number;
  /** How much of size is layers other images use too (kept once on disk). */
  shared?: number;
  created: number;
  inUse: number;
}

export interface RunSpec {
  image: string;
  name: string;
  ports: { host: number; container: number; proto: string }[];
  mounts: { source: string; target: string }[];
  env: string[];
  restart: string;
  command: string[];
  interactive?: boolean;
  network?: string;
  /** More docker run options as typed (--memory 2g …). */
  options?: string[];
  /** Remade by the command with these options alone for what it keeps. */
  exact?: boolean;
  /** Stay up when the program ends, to look inside. */
  keepUp?: boolean;
  entrypoint?: string[];
}

export interface PullState {
  ref: string;
  status: string;
  percent: number;
  done: boolean;
  error: string;
}

export interface LogChunk {
  id: string;
  text: string;
  end: boolean;
  error: string;
  ticket?: string;
}

/** Runs one engine call for the user, showing the docker command it stands for. Resolves false when it failed. */
export type Run = (command: string, action: () => Promise<unknown>) => Promise<boolean>;

export interface EngineInfo {
  runtime: string;
  name: string;
  version: string;
  os: string;
  arch: string;
  cpus: number;
  memTotal: number;
  containers: number;
  running: number;
  images: number;
}

export interface EngineStatus {
  connected: boolean;
  error: string;
  info: EngineInfo | null;
}

type Listener = (data: any) => void;

const w = window as any;
const bound = () => w.go?.app?.App;

/** Calls a method as the page goes away (closed, reloaded): sent even so, its answer not waited for. */
export function callOnLeave(method: string, ...args: unknown[]) {
  const b = bound();
  if (b) return void Promise.resolve(b[method](...args)).catch(() => {});
  fetch(`/api/call/${method}`, { method: "POST", body: JSON.stringify(args), keepalive: true, headers: pageHeaders }).catch(() => {});
}

/** Calls a method of the Go App. Rejects with an Error carrying the engine's message. */
export async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const b = bound();
  if (b) {
    try {
      return await b[method](...args);
    } catch (e: any) {
      throw new Error(e?.message ?? String(e));
    }
  }
  const res = await fetch(`/api/call/${method}`, { method: "POST", body: JSON.stringify(args), headers: pageHeaders });
  if (res.status === 401) {
    window.dispatchEvent(new Event("boxforge-signed-out"));
    throw new Error("로그인이 필요합니다.");
  }
  const body = await res.json();
  if (body.error === "viewer") throw new Error("보기 전용으로 로그인했습니다. 바꾸는 일은 관리용 비밀번호로 로그인해야 할 수 있습니다.");
  if (body.error) throw new Error(body.error);
  // A file the server wrote for this browser: fetched at once, and what
  // the caller is told is its name, not a path on the server.
  if (method.endsWith("Save") && typeof body.result === "string" && fetchable(body.result)) return download(body.result) as T;
  return body.result as T;
}

/**
 * This page's own id, given with its requests and its event stream: what it
 * opens (a terminal) is ended by the server when the page is gone, if the
 * page's own last request to end it doesn't arrive.
 */
export const pageId: string = (() => {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
})();
const pageHeaders = { "X-BoxForge-Page": pageId };

const listeners = new Map<string, Set<Listener>>();
let source: EventSource | null = null;

/** Event sent to listeners whenever the browser's event stream (re)opens: reload then. */
export const STREAM_OPEN = "stream-open";

function dispatch(event: string, data: unknown) {
  listeners.get(event)?.forEach((l) => l(data));
}

/** Subscribes to an event from the Go side. Returns the unsubscribe function. */
export function on(event: string, cb: Listener): () => void {
  if (w.runtime?.EventsOn) return w.runtime.EventsOn(event, cb);
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(cb);
  if (!source) {
    source = new EventSource(`/api/events?page=${encodeURIComponent(pageId)}`);
    source.onopen = () => dispatch(STREAM_OPEN, null);
    source.onmessage = (m) => {
      const { event, data } = JSON.parse(m.data);
      dispatch(event, data);
    };
  }
  return () => listeners.get(event)?.delete(cb);
}

/**
 * Has the engine send a container's logs or figures until the returned
 * function is called or the page goes. Each has its own ticket: calls
 * may arrive out of turn, and the same container may be looked at in
 * another window, so what is not for this ticket is left out. When the
 * browser's event stream was cut and is back it starts over (again).
 */
export function stream(kind: "Logs" | "Stats", id: string, event: string, cb: Listener, failed?: (e: Error) => void, again?: () => void): () => void {
  let ticket = "";
  const start = () => {
    ticket = Math.random().toString(36).slice(2) + Date.now().toString(36);
    call("Start" + kind, id, ticket).catch((e) => failed?.(e));
  };
  const stop = () => call("Stop" + kind, ticket).catch(() => {});
  const leave = () => callOnLeave("Stop" + kind, ticket);
  const off = [
    on(event, (data) => data.ticket === ticket && cb(data)),
    on(STREAM_OPEN, () => {
      stop();
      again?.();
      start();
    }),
  ];
  window.addEventListener("pagehide", leave);
  start();
  return () => {
    window.removeEventListener("pagehide", leave);
    off.forEach((f) => f());
    stop();
  };
}

/** Opens a URL in the user's browser. */
export function openURL(url: string) {
  url = openable(url);
  if (w.runtime?.BrowserOpenURL) w.runtime.BrowserOpenURL(url);
  else window.open(url, "_blank", "noopener");
}

/**
 * The desktop app drops, without a word, a URL with any of ;|`$\<>*{}[]()~!
 * or a space in it (it reads them as a shell's). encodeURIComponent leaves
 * ()!~*' as they are, so a report with "(" in it opened nothing; after the
 * host they are written the %XX way, which means the same.
 */
export function openable(url: string): string {
  const at = url.indexOf("/", url.indexOf("//") + 2);
  if (at < 0) return url;
  return url.slice(0, at) + url.slice(at).replace(/[;|`$\\<>*{}[\]()~!' \t\n\r]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

/** Whether the page is in the desktop app's window (not a browser). */
export const inWindow = () => !!bound();

// A browser keeps at most six connections to an address without HTTP/2
// (one without HTTPS), and each window holds one open: more windows than
// this would leave none to work with, in all of them.
const maxWindows = 3;
const opened = new Set<Window>();
const oldHTTP = () => {
  const p = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol ?? "";
  return p.startsWith("http/1");
};
const windowName = (id: string) => "boxforge-" + id.slice(0, 12);

/**
 * Shows a container in a window of its own, or brings up the one it has:
 * a window of the desktop app, or of the browser. Fails with what to do
 * when the browser won't.
 */
export async function openContainerWindow(id: string, name: string, tab = "overview", files?: { dir: string; file: string } | null): Promise<void> {
  const { dir = "", file = "" } = files ?? {};
  if (w.boxforgeWindows) return w.boxforgeWindows.open(id, name, tab, dir, file);
  for (const o of opened) if (o.closed) opened.delete(o);
  const has = [...opened].find((o) => o.name === windowName(id));
  if (has) return has.focus();
  if (oldHTTP() && opened.size >= maxWindows)
    throw new Error(`암호화하지 않은 주소(http)로 연 BoxForge에서는 새 창을 ${maxWindows}개까지만 열 수 있습니다. 브라우저가 한 주소에 연결을 여섯 개까지만 허용하기 때문입니다. 열어 둔 창을 닫거나 https 주소로 여세요.`);
  // By its name alone first: one opened before this page was loaded again
  // is found, and not started over.
  const win = window.open("", windowName(id), "popup,width=860,height=680");
  if (!win) throw new Error("브라우저가 새 창을 막았습니다. 주소창의 팝업 차단 표시를 눌러 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.");
  if (win.location.href === "about:blank") win.location.href = `/?${new URLSearchParams({ container: id, name, tab, dir, file })}`;
  opened.add(win);
  win.focus();
}

/** Says which container this window shows now, so that asking for it again finds this window. */
export function showingContainer(id: string, name: string) {
  if (w.boxforgeWindows) w.boxforgeWindows.showing(id, name).catch(() => {});
  else window.name = windowName(id);
}

/** Brings the main window up, where a page can (the desktop app). */
export const mainWindow = (): (() => void) | null => (w.boxforgeWindows ? () => void w.boxforgeWindows.main() : null);

// What the web server said about itself: whether it is the one for use
// from other machines, and where it writes files for the browser to fetch.
let server: { remote?: boolean; outbox?: string; viewer?: boolean } = {};
export const setServer = (s: { remote?: boolean; outbox?: string; viewer?: boolean }) => {
  server = s ?? {};
};

/** Whether this sign-in may only look (the web server's second password). */
export const viewer = () => !!server.viewer;

/** Whether BoxForge is being used from a browser, on a server elsewhere. */
export const remote = () => !!server.remote;

const fetchable = (path: string) => !!server.outbox && (path.startsWith(server.outbox + "/") || path.startsWith(server.outbox + "\\"));

/** Has the browser fetch a file the server wrote for it; returns its name. */
export function download(path: string): string {
  const name = path.split(/[\\/]/).pop()!;
  const a = document.createElement("a");
  a.href = `/api/outbox/${encodeURIComponent(name)}`;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return `${name} (브라우저가 내려받음)`;
}

/** Sends a file to the server; returns where the server put it. */
export async function upload(file: File): Promise<string> {
  const res = await fetch("/api/upload", { method: "POST", body: file, headers: { "X-File-Name": encodeURIComponent(file.name) } });
  const body = await res.json();
  if (body.error) throw new Error(body.error);
  return body.result as string;
}

/** Ends the sign-in. */
export async function signOut() {
  await fetch("/api/logout", { method: "POST" });
  location.reload();
}
