// Pictures for a bug report: the app's own screen, as it was when the
// report was asked for, and images the user adds. GitHub's new-issue page
// takes no file in its address, so they go by the clipboard (pasted into
// the issue) or as files (dragged onto it).
import { domToBlob } from "modern-screenshot";

export interface Shot {
  id: number;
  /** "screen" for the app's own screen, else the file's name. */
  name: string;
  blob: Blob;
  url: string;
}

let next = 1;
export function makeShot(name: string, blob: Blob): Shot {
  return { id: next++, name, blob, url: URL.createObjectURL(blob) };
}

/** The window as it is, without the report's own menu and window. */
export async function shootScreen(): Promise<Blob> {
  const blob = await domToBlob(document.body, {
    type: "image/png",
    scale: 1,
    width: window.innerWidth,
    height: window.innerHeight,
    backgroundColor: getComputedStyle(document.body).backgroundColor || "#fff",
    filter: (node) =>
      !(node instanceof Element) || !(node.matches("[data-issue]") || (node.classList.contains("overlay") && !!node.querySelector("[data-issue]"))),
  });
  if (!blob) throw new Error("no image");
  return blob;
}

/** Any image as PNG: the one kind every clipboard takes. */
export async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("not an image"))), "image/png"));
}

/** Puts an image on the clipboard; must be called right from a click. */
export function copyImage(blob: Blob): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return Promise.reject(new Error("이 창은 이미지를 클립보드에 넣지 못합니다"));
  return navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The image files among what was pasted or dropped. */
export function imagesIn(data: DataTransfer | null): File[] {
  return Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
}
