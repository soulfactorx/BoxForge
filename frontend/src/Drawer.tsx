import { useEffect, useState, type ReactNode } from "react";
import { IconButton } from "./ui";

// The width of the detail panels, dragged by their left edge: one for all
// of them (containers, images, volumes), kept for next time.
const WIDE = 620;
const MIN_W = 420;
const roomFor = () => Math.max(MIN_W, window.innerWidth - 160);
const savedWidth = () => {
  try {
    const v = Number(localStorage.getItem("bf.detailWidth"));
    return v >= MIN_W ? v : WIDE;
  } catch {
    return WIDE;
  }
};

interface Props {
  /** Its data-testid; its edge's is this and "-resize". */
  testid: string;
  title: ReactNode;
  /** Buttons before "크게 보기" and "닫기". */
  tools?: ReactNode;
  onClose?: () => void;
  /** It is all its window shows: no edge to drag, nothing to close. */
  whole?: boolean;
  children: ReactNode;
}

/**
 * A detail panel on the right of the window: its width dragged by its
 * left edge (or the arrow keys there), or over the whole window and back
 * with the same button or Shift+Esc.
 */
export default function Drawer({ testid, title, tools, onClose, whole, children }: Props) {
  const [width, setWidthNow] = useState(savedWidth);
  const setWidth = (w: number) => {
    const v = Math.round(Math.min(roomFor(), Math.max(MIN_W, w)));
    setWidthNow(v);
    try {
      localStorage.setItem("bf.detailWidth", String(v));
    } catch {
      /* for this time only */
    }
  };
  const [big, setBig] = useState(false);
  useEffect(() => {
    if (!big) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && e.shiftKey && setBig(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [big]);
  // A smaller window gives it less room.
  const [, redraw] = useState(0);
  useEffect(() => {
    const again = () => redraw((n) => n + 1);
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, []);
  const drag = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setWidth(window.innerWidth - m.clientX);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing-x");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    document.body.classList.add("resizing-x");
  };
  const shown = Math.min(width, roomFor());
  return (
    <aside className={"drawer" + (whole ? " whole" : big ? " big" : "")} data-testid={testid} style={big || whole ? undefined : { width: shown }}>
      {!big && !whole && (
        <div
          className="drawer-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="상세 창 폭"
          aria-valuenow={shown}
          aria-valuemin={MIN_W}
          aria-valuemax={roomFor()}
          tabIndex={0}
          title="끌어서 폭 조절 (두 번 누르면 원래 폭)"
          data-testid={testid + "-resize"}
          onPointerDown={drag}
          onDoubleClick={() => setWidth(WIDE)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") (e.preventDefault(), setWidth(width + 40));
            if (e.key === "ArrowRight") (e.preventDefault(), setWidth(width - 40));
          }}
        />
      )}
      <header>
        <h2>{title}</h2>
        <span className="drawer-tools">
          {tools}
          {!whole && (
            <span className="drawer-size">
              <IconButton icon={big ? "shrink" : "expand"} label={big ? "원래 크기로 (Shift+Esc)" : "크게 보기"} onClick={() => setBig(!big)} />
            </span>
          )}
          {onClose && <IconButton icon="close" label="닫기" onClick={onClose} />}
        </span>
      </header>
      {children}
    </aside>
  );
}
