import { inWindow } from "./bridge";

// Files and folders dragged from the PC's file manager onto the page.
//
// In the desktop app the window gives their real paths (Wails' file drop):
// the drop goes to the zone under the pointer. In a browser the page reads
// them itself, folders walked, and sends each file to the server.

type Zone = { el: HTMLElement; onPaths: (paths: string[]) => void };
const zones = new Set<Zone>();
let hooked = false;

/** Makes el take files dropped in the desktop app; returns the undo. */
export function dropZone(el: HTMLElement, onPaths: (paths: string[]) => void): () => void {
  const z = { el, onPaths };
  zones.add(z);
  const rt = (window as any).runtime;
  if (inWindow() && !hooked && rt?.OnFileDrop) {
    hooked = true;
    rt.OnFileDrop((x: number, y: number, paths: string[]) => {
      const at = document.elementFromPoint(x, y);
      // the innermost zone under the drop, else the only one there is
      // one out of sight (another tab is shown) takes nothing
      const seen = [...zones].filter((z) => z.el.getClientRects().length > 0);
      const under = seen.filter((z) => at && z.el.contains(at));
      const zone = under.pop() ?? (seen.length === 1 ? seen[0] : undefined);
      zone?.onPaths(paths ?? []);
    }, false);
  }
  return () => {
    zones.delete(z);
  };
}

/** Whether a drag carries files from outside the page. */
export const carriesFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes("Files");

/** A file dropped in a browser, with where it goes under the drop ("folder/sub/file"). */
export interface Dropped {
  file: File;
  as: string;
}

/**
 * The files of a browser drop, folders walked. The entries are taken at
 * once (the browser forgets them after the drop event), then read.
 */
export function droppedFiles(dt: DataTransfer): Promise<Dropped[]> {
  const entries = Array.from(dt.items)
    .map((i) => (i.kind === "file" ? (i as any).webkitGetAsEntry?.() : null))
    .filter(Boolean);
  if (entries.length === 0) return Promise.resolve(Array.from(dt.files).map((f) => ({ file: f, as: f.name })));
  const out: Dropped[] = [];
  const walk = async (entry: any, at: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, fail) => entry.file(ok, fail));
      out.push({ file, as: at });
      return;
    }
    const reader = entry.createReader();
    // readEntries gives a part of the folder each time, until none is left
    for (;;) {
      const part: any[] = await new Promise((ok, fail) => reader.readEntries(ok, fail));
      if (part.length === 0) break;
      for (const e of part) await walk(e, `${at}/${e.name}`);
    }
  };
  return (async () => {
    for (const e of entries) await walk(e, e.name);
    return out;
  })();
}
