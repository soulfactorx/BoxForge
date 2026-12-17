import { useEffect, useRef, useState } from "react";
import { call, on, type Container, type Run } from "./bridge";
import { ComposeEditor } from "./ComposeGui";
import { pick } from "./PathPicker";
import { shq } from "./format";
import { Dialog } from "./ui";

interface Draft {
  text: string;
  notes: string[] | null;
}

let serial = 0;

/**
 * A compose file made from containers as they are: saved only, or with the
 * containers moved into the project it makes.
 */
export default function ComposeFrom({ picked, run, showCli, onClose, onDone }: { picked: Container[]; run: Run; showCli: (cmd: string) => void; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState("");
  const [dir, setDir] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState("");
  const [lines, setLines] = useState<string[]>([]);
  const box = useRef<HTMLPreElement>(null);
  const names = picked.map((c) => c.name);

  useEffect(() => {
    showCli(`docker inspect ${names.join(" ")}  # 설정을 읽어 compose.yaml로`);
    call<Draft>(
      "ComposeFromContainers",
      picked.map((c) => c.id),
    ).then(
      (d) => {
        setDraft(d);
        setText(d.text);
      },
      (e) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  const folder = dir.trim().replace(/[\\/]+$/, "");
  const sep = folder.includes("\\") ? "\\" : "/";
  const file = `${folder}${sep}compose.yaml`;
  const project = (folder.split(/[\\/]/).pop() ?? "").toLowerCase();

  const saveOnly = async () => {
    setError("");
    setBusy(true);
    let made = "";
    const ok = await run(`# ${file} 에 compose.yaml 쓰기 (컨테이너는 그대로)`, async () => {
      try {
        made = await call<string>("ComposeCreate", folder, text);
      } catch (e: any) {
        setError(e.message);
        throw e;
      }
    });
    setBusy(false);
    if (ok) setSaved(made);
  };

  const move = async () => {
    setError("");
    setConfirming(false);
    setBusy(true);
    setLines([]);
    const key = `from${++serial}`;
    const off = on("compose", (l: { key: string; line: string }) => {
      if (l.key === key) setLines((o) => o.concat(l.line).slice(-300));
    });
    const old = names.map((n) => `${n}-old`);
    const command = [
      `docker stop ${names.join(" ")}`,
      ...names.map((n, i) => `docker rename ${n} ${old[i]}`),
      `docker compose -f ${shq(file)} up -d`,
      `docker rm ${old.join(" ")}`,
    ].join(" && ");
    const ok = await run(command, async () => {
      try {
        await call<string>("ComposeMove", key, picked.map((c) => c.id), folder, text);
      } catch (e: any) {
        setError(`${e.message}\n\n원래 컨테이너는 그대로 되돌려 두었고, 만들던 compose.yaml은 지웠습니다.`);
        throw e;
      }
    });
    off();
    setBusy(false);
    if (ok) onDone();
  };

  return (
    <Dialog title="컨테이너로 Compose 파일 만들기" onClose={busy ? () => {} : onClose} wide>
      {saved ? (
        <>
          <p className="note" data-testid="compose-from-saved">{`만들었습니다: ${saved}`}</p>
          <p className="muted">
            지금 컨테이너는 그대로 돌고 있습니다. 이 파일로 프로젝트를 올리려면 먼저 이 컨테이너들을 지우세요(이름과 포트가 겹칩니다). Compose 화면의 "Compose 파일 열기"로 올릴 수 있습니다.
          </p>
          <div className="dialog-actions">
            <button type="button" className="primary" onClick={onClose}>
              닫기
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">{`${names.join(", ")}의 지금 설정(이미지, 실행 명령, 포트, 환경 변수, 볼륨 · 폴더, 네트워크, 재시작, 자원 제한 등)을 서비스로 옮겨 적었습니다. 이미지에 이미 정해진 값은 적지 않습니다. 고친 뒤 저장할 수 있습니다.`}</p>
          <label>
            프로젝트 폴더
            <div className="pair">
              <input className="field" aria-label="프로젝트 폴더" placeholder="예: C:\projects\shop 또는 /home/me/shop" value={dir} onChange={(e) => setDir(e.target.value)} />
              <button
                type="button"
                onClick={async () => {
                  const d = await pick("folder", "프로젝트 폴더 고르기", "PickFolder");
                  if (d) setDir(d);
                }}
              >
                찾아보기
              </button>
            </div>
            <span className="help">{project ? `compose.yaml을 이 폴더에 씁니다. 프로젝트 이름은 폴더 이름(${project})이 됩니다.` : "compose.yaml을 쓸 폴더입니다. 없는 폴더면 새로 만듭니다. 폴더 이름이 프로젝트 이름이 됩니다."}</span>
          </label>
          {!draft && !error ? (
            <p className="muted">설정을 읽는 중…</p>
          ) : (
            draft && <ComposeEditor className="editor starter-text" showCli={showCli} label="만들 compose 파일 내용" value={text} onChange={setText} />
          )}
          {draft?.notes && draft.notes.length > 0 && (
            <ul className="warn" data-testid="compose-from-notes">
              {draft.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <ul className="muted plain-list">
            <li>
              <strong>파일만 만들기</strong>: 폴더에 compose.yaml만 씁니다. 지금 컨테이너는 그대로 둡니다.
            </li>
            <li>
              <strong>Compose로 옮기기</strong>: 컨테이너를 멈추고 이 파일로 Compose 프로젝트를 올린 뒤 원래 컨테이너를 지웁니다. 볼륨의 데이터는 그대로 이어 씁니다. 올리지 못하면 원래 컨테이너를 되돌립니다.
            </li>
          </ul>
          {lines.length > 0 && (
            <pre className="log-box" ref={box} data-testid="compose-from-output">
              {lines.join("\n")}
            </pre>
          )}
          {confirming && (
            <div className="confirm-box" role="alert" data-testid="compose-from-confirm">
              <p>{`${names.join(", ")}을(를) 멈추고 지운 뒤, 같은 이름의 Compose 서비스로 다시 만듭니다.`}</p>
              <p>볼륨 · 내 PC 폴더의 데이터는 그대로입니다. 볼륨 밖, 컨테이너 안에 직접 쓴 파일(설치한 프로그램 등)은 새 컨테이너에 없습니다.</p>
              <div className="dialog-actions">
                <button type="button" onClick={() => setConfirming(false)}>
                  취소
                </button>
                <button type="button" className="danger" onClick={move}>
                  옮기기
                </button>
              </div>
            </div>
          )}
          {error && (
            <p className="warn" role="alert" style={{ whiteSpace: "pre-wrap" }}>
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" onClick={onClose} disabled={busy}>
              취소
            </button>
            <button type="button" onClick={saveOnly} disabled={busy || !draft || !folder}>
              파일만 만들기
            </button>
            <button type="button" className="primary" onClick={() => setConfirming(true)} disabled={busy || !draft || !folder || confirming}>
              {busy ? "옮기는 중…" : "Compose로 옮기기…"}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
