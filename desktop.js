// The page's side of the desktop app: what frontend/src/bridge.ts and
// drops.ts find in the window (window.go, window.runtime), over Wails 3's
// own runtime. Put in the page by assets.go, before the page's own code;
// a browser on the web server never gets it.
import { Browser, Call, Clipboard, Events } from "/wails/runtime.js";

const app = "github.com/soulfactorx/boxforge/internal/app.App.";
// Containers' own windows, and what ends with the window it was opened in
// (windows.go).
const windows = "main.windows.";
const held = ["TermOpen", "StartLogs", "StartStats"];
window.go = {
  app: { App: new Proxy({}, { get: (_, method) => (...args) => Call.ByName((held.includes(method) ? windows : app) + String(method), ...args) }) },
};
window.boxforgeWindows = {
  open: (id, name, tab, dir = "", file = "") => Call.ByName(windows + "Open", id, name, tab, dir, file),
  showing: (id, name) => Call.ByName(windows + "Showing", id, name),
  main: () => Call.ByName(windows + "Main"),
};

let dropped = null;
window.runtime = {
  EventsOn: (name, cb) => Events.On(name, (e) => cb(e.data)),
  BrowserOpenURL: (url) => void Browser.OpenURL(url).catch(() => {}),
  ClipboardGetText: () => Clipboard.Text(),
  // Files may be dropped anywhere: drops.ts finds what is under them.
  OnFileDrop: (cb) => {
    document.documentElement.setAttribute("data-file-drop-target", "");
    dropped = cb;
  },
};
// Called by the window that took the drop (main.go).
window.boxforgeDropped = (x, y, paths) => dropped?.(x, y, paths);

// A link to the web opens in the user's browser, not in a bare window.
const open = window.open.bind(window);
window.open = (url, ...rest) => {
  if (!/^https?:/i.test(String(url ?? ""))) return open(url, ...rest);
  window.runtime.BrowserOpenURL(String(url));
  return null;
};
