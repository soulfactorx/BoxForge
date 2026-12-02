// Reporting a bug or an idea from wherever it is seen: right-click any
// place of the screen, and an issue is written with what was clicked, the
// recent commands and the last error, for the user to read over and send
// to GitHub (their own sign-in, in the browser). The issue is public:
// values of keys, tokens and passwords are taken out, and nothing is sent
// unread.
import { useEffect, useState } from "react";
import { call, openURL } from "./bridge";
import { Dialog } from "./ui";
import { issueURL, reportBody, reportTitle, spotOf, type Spot } from "./issue";

interface Info {
  version: string;
  os: string;
  arch: string;
  mode: string;
  engine: string;
  repo: string;
}

interface Props {
  page: string;
  pageName: string;
  /** The bottom bar's commands, oldest first. */
  history: string[];
  error: string;
  engine: { runtime: string; name: string; version: string } | null;
  showCli: (command: string) => void;
}

// Where the screen's own right-click is kept: what is typed in, terminals,
// and places with a menu of their own (they cancel the event first).
const ownMenu = "input, textarea, select, [contenteditable], .xterm, [data-own-menu]";

export default function IssueReport(props: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number; spot: Spot } | null>(null);
  const [open, setOpen] = useState<{ kind: "bug" | "idea"; spot: Spot } | null>(null);

  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (e.defaultPrevented || !t || !(t instanceof Element) || t.closest(ownMenu) || t.closest("[data-issue]")) return;
      e.preventDefault();
      const spot = spotOf(t, props.page, props.pageName);
      // Kept inside the window.
      setMenu({ x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 140), spot });
    };
    const close = () => setMenu(null);
    document.addEventListener("contextmenu", onMenu);
    document.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("contextmenu", onMenu);
      document.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      document.removeEventListener("keydown", key);
    };
  }, [props.page, props.pageName]);

  return (
    <>
      {menu && (
        <div className="menu issue-menu" role="menu" data-issue data-testid="issue-menu" style={{ position: "fixed", left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          {menu.spot.selected && (
            <button type="button" role="menuitem" onClick={() => (navigator.clipboard?.writeText(menu.spot.selected).catch(() => {}), setMenu(null))}>
              복사
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => (setOpen({ kind: "bug", spot: menu.spot }), setMenu(null))}>
            여기 버그 신고…
          </button>
          <button type="button" role="menuitem" onClick={() => (setOpen({ kind: "idea", spot: menu.spot }), setMenu(null))}>
            여기 개선 제안…
          </button>
        </div>
      )}
      {open && <IssueDialog {...props} kind={open.kind} spot={open.spot} onClose={() => setOpen(null)} />}
    </>
  );
}

function IssueDialog(props: Props & { kind: "bug" | "idea"; spot: Spot; onClose: () => void }) {
  const [kind, setKind] = useState(props.kind);
  const [what, setWhat] = useState("");
  const [expected, setExpected] = useState("");
  const [withCommands, setWithCommands] = useState(true);
  const [withHtml, setWithHtml] = useState(true);
  const [info, setInfo] = useState<Info | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [sent, setSent] = useState("");
  useEffect(() => {
    call<Info>("IssueInfo").then(setInfo, () => {});
  }, []);

  const env: Record<string, string> = {
    BoxForge: info ? `${info.version} (${info.mode === "server" ? "웹 서버" : "데스크톱 앱"})` : "",
    "OS": info ? `${info.os}/${info.arch}` : "",
    "엔진": props.engine ? `${props.engine.name || props.engine.runtime} ${props.engine.version} · 연결 방식 ${info?.engine ?? ""}` : "연결 안 됨",
    "브라우저": navigator.userAgent,
    "화면 크기": `${window.innerWidth}×${window.innerHeight}`,
    "언어": navigator.language,
  };
  const body =
    edited ??
    reportBody({ kind, what, expected, spot: props.spot, commands: props.history.slice(-15), error: props.error, env, withCommands, withHtml });
  const shownTitle = title ?? reportTitle(kind, props.spot, what);
  const repo = info?.repo ?? "soulfactorx/BoxForge";

  const send = async () => {
    const { url, whole } = issueURL(repo, kind, shownTitle, body);
    await navigator.clipboard?.writeText(body).catch(() => {});
    props.showCli(`# GitHub 이슈 등록: https://github.com/${repo}/issues/new (${kind === "bug" ? "bug" : "enhancement"})`);
    openURL(url);
    setSent(
      whole
        ? "브라우저에 GitHub 이슈 쓰기 화면을 열었습니다. 내용이 채워져 있으니 확인하고 \"Create\"를 누르세요. (GitHub에 로그인돼 있어야 합니다. 내용은 클립보드에도 복사했습니다.)"
        : "브라우저에 GitHub 이슈 쓰기 화면을 열었습니다. 보고서가 길어 본문은 클립보드에 복사했으니, 본문 칸의 안내 줄을 지우고 붙여넣은(Ctrl+V) 뒤 \"Create\"를 누르세요.",
    );
  };

  return (
    <Dialog title={kind === "bug" ? "버그 신고" : "개선 제안"} onClose={props.onClose} wide>
      <div data-issue data-testid="issue-dialog">
        <div className="issue-kind" role="radiogroup" aria-label="종류">
          <label>
            <input type="radio" name="issue-kind" checked={kind === "bug"} onChange={() => (setKind("bug"), setEdited(null))} /> 버그
          </label>
          <label>
            <input type="radio" name="issue-kind" checked={kind === "idea"} onChange={() => (setKind("idea"), setEdited(null))} /> 개선 제안
          </label>
        </div>
        <p className="muted">
          누른 곳: <strong>{props.spot.pageName}</strong>
          {props.spot.heading && ` · ${props.spot.heading}`} · {props.spot.element}
        </p>
        <label className="issue-field">
          <span>{kind === "bug" ? "무엇이 잘못됐나요?" : "무엇을 바라나요?"}</span>
          <textarea
            className="field"
            rows={4}
            value={what}
            autoFocus
            onChange={(e) => (setWhat(e.target.value), setEdited(null))}
            placeholder={kind === "bug" ? "예: 멈추기를 눌렀는데 컨테이너가 계속 실행 중으로 보입니다" : "예: 이 목록에서 이름으로 정렬하고 싶습니다"}
          />
        </label>
        {kind === "bug" && (
          <label className="issue-field">
            <span>어떻게 되기를 기대했나요?</span>
            <textarea className="field" rows={2} value={expected} onChange={(e) => (setExpected(e.target.value), setEdited(null))} />
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={withCommands} onChange={(e) => (setWithCommands(e.target.checked), setEdited(null))} /> 최근 명령 {Math.min(props.history.length, 15)}개 넣기
        </label>
        <label className="check">
          <input type="checkbox" checked={withHtml} onChange={(e) => (setWithHtml(e.target.checked), setEdited(null))} /> 누른 곳의 화면 구조(HTML) 넣기
        </label>
        <label className="issue-field">
          <span>제목</span>
          <input className="field" value={shownTitle} onChange={(e) => setTitle(e.target.value)} aria-label="이슈 제목" />
        </label>
        <label className="issue-field">
          <span>보낼 내용 (고칠 수 있습니다)</span>
          <textarea rows={12} className="field mono" value={body} onChange={(e) => setEdited(e.target.value)} aria-label="보낼 내용" data-testid="issue-body" />
        </label>
        <p className="warn">
          이슈는 공개 저장소(github.com/{repo})에 올라가 누구나 볼 수 있습니다. 키 · 토큰 · 비밀번호 값은 가렸지만, 회사 이름 · 경로 · 컨테이너 이름 등 남기기 싫은 것이 있으면 위에서 지우세요.
        </p>
        {sent && (
          <p className="note-box" role="status" data-testid="issue-sent">
            {sent}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={props.onClose}>
            닫기
          </button>
          <button type="button" onClick={() => navigator.clipboard?.writeText(body).then(() => setSent("내용을 클립보드에 복사했습니다."), () => {})}>
            내용만 복사
          </button>
          <button type="button" className="primary" disabled={!what.trim() && edited === null} onClick={send}>
            GitHub에 이슈 쓰기
          </button>
        </div>
      </div>
    </Dialog>
  );
}
