// Reporting a bug or an idea from wherever it is seen: right-click any
// place of the screen, and an issue is written with what was clicked, the
// recent commands and the last error, for the user to read over and send
// to GitHub (their own sign-in, in the browser). The issue is public:
// values of keys, tokens and passwords are taken out, and nothing is sent
// unread.
import { useEffect, useRef, useState } from "react";
import { call, inWindow, openURL } from "./bridge";
import { asPng, base64, copyImage, imagesIn, makeShot, shootScreen, type Shot } from "./shot";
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
  const [open, setOpen] = useState<{ kind: "bug" | "idea"; spot: Spot; screen: Promise<Blob> } | null>(null);
  // The screen as it is when the report is asked for (the menu left out).
  const report = (kind: "bug" | "idea", spot: Spot) => {
    const screen = shootScreen();
    screen.catch(() => {});
    setOpen({ kind, spot, screen });
    setMenu(null);
  };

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
          <button type="button" role="menuitem" onClick={() => report("bug", menu.spot)}>
            여기 버그 신고…
          </button>
          <button type="button" role="menuitem" onClick={() => report("idea", menu.spot)}>
            여기 개선 제안…
          </button>
        </div>
      )}
      {open && <IssueDialog {...props} kind={open.kind} spot={open.spot} screen={open.screen} onClose={() => setOpen(null)} />}
    </>
  );
}

function IssueDialog(props: Props & { kind: "bug" | "idea"; spot: Spot; screen: Promise<Blob>; onClose: () => void }) {
  const [kind, setKind] = useState(props.kind);
  const [what, setWhat] = useState("");
  const [expected, setExpected] = useState("");
  const [withCommands, setWithCommands] = useState(true);
  const [withHtml, setWithHtml] = useState(true);
  const [info, setInfo] = useState<Info | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [sent, setSent] = useState("");
  // The address, to open by hand in another browser: shown once asked for.
  const [address, setAddress] = useState("");
  const [shots, setShots] = useState<Shot[]>([]);
  const [shooting, setShooting] = useState(true);
  const [shotNote, setShotNote] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    call<Info>("IssueInfo").then(setInfo, () => {});
    let gone = false;
    props.screen.then(
      (b) => !gone && setShots((l) => [makeShot("screen", b), ...l]),
      (e) => !gone && setShotNote(`화면을 찍지 못했습니다: ${e?.message ?? e}. 직접 찍은 스크린샷을 붙여넣거나 끌어다 놓으세요.`),
    ).finally(() => !gone && setShooting(false));
    return () => {
      gone = true;
    };
  }, []);
  const add = async (files: File[]) => {
    for (const f of files) {
      try {
        const png = await asPng(f);
        setShots((l) => [...l, makeShot(f.name || "image.png", png)]);
      } catch {
        setShotNote(`${f.name}: 이미지로 읽지 못했습니다.`);
      }
    }
  };
  const copyShot = (s: Shot, n: number) =>
    copyImage(s.blob).then(
      () => setShotNote(`이미지 ${n}을(를) 클립보드에 복사했습니다. GitHub 본문의 "스크린샷" 아래에 붙여넣으세요(Ctrl+V · ⌘V).`),
      (e) => setShotNote(`이미지를 복사하지 못했습니다(${e.message}). "파일로 저장"한 뒤 GitHub 본문에 끌어다 놓으세요.`),
    );
  const saveShot = async (s: Shot, n: number) => {
    if (inWindow()) {
      try {
        const where = await call<string>("SaveIssueImage", await base64(s.blob));
        setShotNote(`저장했습니다: ${where} — 이 파일을 GitHub 본문에 끌어다 놓으세요.`);
      } catch (e: any) {
        setShotNote(`저장하지 못했습니다: ${e.message}`);
      }
      return;
    }
    const a = document.createElement("a");
    a.href = s.url;
    a.download = `boxforge-issue-${n}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setShotNote(`내려받았습니다: boxforge-issue-${n}.png — 이 파일을 GitHub 본문에 끌어다 놓으세요.`);
  };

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
    reportBody({ kind, what, expected, spot: props.spot, commands: props.history.slice(-15), error: props.error, env, withCommands, withHtml, images: shots.length });
  const shownTitle = title ?? reportTitle(kind, props.spot, what);
  const repo = info?.repo ?? "soulfactorx/BoxForge";

  // For a browser not signed in to GitHub, or another browser: the address
  // to paste there, the report in it (as much as fits).
  const copyAddress = async () => {
    const { url, whole } = issueURL(repo, kind, shownTitle, body);
    setAddress(url);
    props.showCli(`# GitHub 이슈 쓰기 주소 복사: https://github.com/${repo}/issues/new (${kind === "bug" ? "bug" : "enhancement"})`);
    const ok = await (navigator.clipboard?.writeText(url).then(() => true, () => false) ?? Promise.resolve(false));
    const images = shots.length ? " 이미지는 아래의 \"복사\"나 \"파일로 저장\"으로 본문의 \"스크린샷\" 아래에 넣으세요." : "";
    const how = ok ? "이슈 쓰기 주소를 클립보드에 복사했습니다." : "아래 주소를 골라 복사하세요.";
    setSent(
      whole
        ? `${how} 쓰려는 브라우저의 주소 칸에 붙여넣어 여세요. 제목과 내용이 채워진 GitHub 이슈 쓰기 화면이 열립니다. 로그인하라고 나오면 로그인하세요: 로그인한 뒤 그 화면으로 돌아옵니다.${images} 확인하고 "Create"를 누르세요.`
        : `${how} 보고서가 길어 주소에 내용을 다 담지 못했습니다. 주소를 브라우저에서 연 뒤, 이 창의 "내용만 복사"로 내용을 복사해 본문 칸의 안내 줄 대신 붙여넣으세요.${images} 확인하고 "Create"를 누르세요.`,
    );
  };

  const send = async () => {
    const { url, whole } = issueURL(repo, kind, shownTitle, body);
    // The clipboard first, while it is still the click: the body when it
    // didn't fit in the address, else the first image.
    const image = whole && shots.length > 0;
    const copied = image ? copyImage(shots[0].blob).then(() => true, () => false) : navigator.clipboard?.writeText(body).then(() => true, () => false);
    props.showCli(`# GitHub 이슈 등록: https://github.com/${repo}/issues/new (${kind === "bug" ? "bug" : "enhancement"})`);
    openURL(url);
    const ok = await copied;
    setShotNote("");
    const more = shots.length > 1 ? " 나머지 이미지는 아래의 \"복사\" 버튼으로 하나씩 복사해 붙여넣으세요." : "";
    setSent(
      !whole
        ? `브라우저에 GitHub 이슈 쓰기 화면을 열었습니다. 보고서가 길어 본문은 클립보드에 복사했으니, 본문 칸의 안내 줄을 지우고 붙여넣은(Ctrl+V · ⌘V) 뒤 "Create"를 누르세요.${shots.length ? " 그다음 아래의 \"복사\" 버튼으로 이미지를 하나씩 복사해 붙여넣으세요." : ""}`
        : image && ok
          ? `브라우저에 GitHub 이슈 쓰기 화면을 열었습니다. 내용이 채워져 있습니다. 첫 번째 이미지를 클립보드에 복사했으니 본문의 "스크린샷" 아래에 붙여넣으세요(Ctrl+V · ⌘V).${more} 확인하고 "Create"를 누르세요. (GitHub에 로그인돼 있어야 합니다.)`
          : image
            ? `브라우저에 GitHub 이슈 쓰기 화면을 열었습니다. 내용이 채워져 있습니다. 이미지는 아래의 "복사"나 "파일로 저장"으로 본문의 "스크린샷" 아래에 넣으세요. 확인하고 "Create"를 누르세요.`
            : "브라우저에 GitHub 이슈 쓰기 화면을 열었습니다. 내용이 채워져 있으니 확인하고 \"Create\"를 누르세요. (GitHub에 로그인돼 있어야 합니다. 내용은 클립보드에도 복사했습니다.)",
    );
  };

  return (
    <Dialog title={kind === "bug" ? "버그 신고" : "개선 제안"} onClose={props.onClose} wide>
      <div
        data-issue
        data-testid="issue-dialog"
        onPaste={(e) => {
          const files = imagesIn(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            add(files);
          }
        }}
        onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
        onDrop={(e) => {
          const files = imagesIn(e.dataTransfer);
          if (files.length) {
            e.preventDefault();
            add(files);
          }
        }}
      >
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
        <div className="issue-field" data-testid="issue-images">
          <span>스크린샷 · 이미지</span>
          <div className="issue-shots">
            {shooting && <span className="muted">화면을 찍는 중…</span>}
            {shots.map((s, i) => (
              <figure key={s.id} className="issue-shot" data-testid={`issue-image-${i}`}>
                <a href={s.url} target="_blank" rel="noreferrer" onClick={(e) => (e.preventDefault(), window.open(s.url, "_blank"))}>
                  <img src={s.url} alt={s.name === "screen" ? "지금 화면" : s.name} />
                </a>
                <figcaption>
                  {i + 1}. {s.name === "screen" ? "지금 화면" : s.name}
                </figcaption>
                <div className="issue-shot-actions">
                  <button type="button" onClick={() => copyShot(s, i + 1)}>
                    복사
                  </button>
                  <button type="button" onClick={() => saveShot(s, i + 1)}>
                    파일로 저장
                  </button>
                  <button type="button" onClick={() => setShots((l) => l.filter((x) => x.id !== s.id))}>
                    빼기
                  </button>
                </div>
              </figure>
            ))}
          </div>
          <div className="issue-shot-bar">
            <button type="button" onClick={() => picker.current?.click()}>
              이미지 추가…
            </button>
            <span className="muted">직접 찍은 스크린샷은 이 창에 붙여넣거나(Ctrl+V · ⌘V) 끌어다 놓아도 됩니다. 이미지는 화면에 보이는 그대로 올라가니(가리지 않음), 남기기 싫은 것이 보이면 빼세요.</span>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              aria-label="넣을 이미지"
              data-testid="issue-image-input"
              onChange={(e) => (add(Array.from(e.target.files ?? [])), (e.target.value = ""))}
            />
          </div>
          {shotNote && (
            <p className="note" role="status" data-testid="issue-image-note">
              {shotNote}
            </p>
          )}
        </div>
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
        {address && (
          <label className="issue-field">
            <span>이슈 쓰기 주소</span>
            <input className="field mono" readOnly value={address} aria-label="이슈 쓰기 주소" data-testid="issue-url" onFocus={(e) => e.target.select()} />
          </label>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={props.onClose}>
            닫기
          </button>
          <button type="button" onClick={() => navigator.clipboard?.writeText(body).then(() => setSent("내용을 클립보드에 복사했습니다."), () => {})}>
            내용만 복사
          </button>
          <button type="button" disabled={!what.trim() && edited === null} onClick={copyAddress} title="GitHub에 로그인하지 않은 브라우저나 다른 브라우저에서 열 때">
            주소 복사
          </button>
          <button type="button" className="primary" disabled={!what.trim() && edited === null} onClick={send}>
            GitHub에 이슈 쓰기
          </button>
        </div>
      </div>
    </Dialog>
  );
}
