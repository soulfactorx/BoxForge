import { useEffect, useRef, useState } from "react";
import { call, download, on, remote, upload, type Container, type Run } from "./bridge";
import { explain } from "./EngineCopy";
import { Dialog } from "./ui";

interface Info {
  app: string;
  created: number;
  runtime: string;
  containers: { name: string; image: string; volumes: string[] }[];
  volumes: string[];
  folders?: { path: string; compose?: boolean }[];
}

let serial = 0;

/** The lines of a transfer in progress, fed by "transfer" events. */
function useSteps(key: string) {
  const [steps, setSteps] = useState<string[]>([]);
  useEffect(
    () =>
      on("transfer", (t: { key: string; text: string }) => {
        if (t.key !== key) return;
        // A line that only counts up replaces the one before it.
        setSteps((s) => (s.length && s[s.length - 1].split(" · ")[0] === t.text.split(" · ")[0] ? [...s.slice(0, -1), t.text] : [...s, t.text]));
      }),
    [key],
  );
  return [steps, setSteps] as const;
}

function Steps({ steps, busy }: { steps: string[]; busy: boolean }) {
  if (steps.length === 0) return null;
  return (
    <ol className="transfer" data-testid="transfer">
      {steps.map((s, i) => (
        <li key={i} className={busy && i === steps.length - 1 ? "now" : ""}>
          {busy && i === steps.length - 1 ? <span className="spinner" /> : <span className="setup-mark">✔</span>}
          {s}
        </li>
      ))}
    </ol>
  );
}

/** Notes of an import, as sentences. */
export function importNotes(notes: string[]) {
  return explain(notes).map((n) => {
    if (n.startsWith("volume-kept:")) return `볼륨 "${n.slice(12)}"은(는) 이미 있어서 그대로 두었습니다. 파일의 데이터로 바꾸려면 그 볼륨을 지운 뒤 다시 가져오세요.`;
    if (n === "start-stopped") return "시작을 그만두었습니다. 가져온 컨테이너는 멈춘 채로 있습니다. 고칠 것을 고친 뒤 Compose 화면이나 컨테이너 목록에서 시작하세요.";
    if (n.startsWith("wait-failed:")) {
      const [name, ...why] = n.slice(12).split("=");
      return `"${name}"이(가) 준비(healthy)되지 않아 기다리지 않고 다음 것을 시작했습니다: ${why.join("=")}. 그 컨테이너의 로그를 보세요.`;
    }
    if (n.startsWith("start-failed:")) {
      const [name, ...why] = n.slice(13).split("=");
      return `컨테이너 "${name}"을(를) 시작하지 못했습니다: ${why.join("=")}`;
    }
    if (n.startsWith("start-manual:")) return `컨테이너 "${n.slice(13)}"은(는) 수동으로만 켜는 서비스라 켜지 않았습니다. 필요할 때 시작을 누르세요.`;
    if (n.startsWith("container-kept:")) return `컨테이너 "${n.slice(15)}"은(는) 같은 이름이 이미 있어서 만들지 않았습니다.`;
    return n;
  });
}

interface ExportProps {
  containers: Container[];
  picked: string[];
  run: Run;
  onClose: () => void;
  onDone: (file: string) => void;
}

/** Chooses containers and writes them, with their images and data, to one file. */
export function ExportDialog({ containers, picked, run, onClose, onDone }: ExportProps) {
  const [ids, setIds] = useState<string[]>(picked);
  const [changes, setChanges] = useState(true);
  const [volumes, setVolumes] = useState(true);
  const [folders, setFolders] = useState(true);
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = useRef(`b${++serial}`).current;
  const [steps, setSteps] = useSteps(key);
  const chosen = containers.filter((c) => ids.includes(c.id));
  const base = chosen.length === 1 ? chosen[0].name : chosen[0]?.project || "boxforge";

  // Where to write: proposed, but not written into the field. An answer
  // that comes late would land in the middle of what is being typed there;
  // the field left empty takes it.
  const [suggested, setSuggested] = useState("");
  useEffect(() => {
    call<string>("PickExportFileDefault", base).then(setSuggested, () => {});
  }, [base]);
  const where = file.trim() || suggested;
  const browse = async () => {
    try {
      const f = await call<string>("PickExportFile", base);
      if (f) setFile(f);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const go = async () => {
    setBusy(true);
    setError("");
    setSteps([]);
    let failed = "";
    const names = chosen.map((c) => c.name).join(" ");
    // From a browser elsewhere the file is made on the server, named after
    // what was chosen, and fetched from there.
    const target = remote() ? await call<string>("PickExportFileDefault", base) : where;
    const ok = await run(`# ${names} 를 파일 하나로: docker commit → docker save, 볼륨은 tar 로 → ${remote() ? base + ".boxforge" : target}`, async () => {
      try {
        await call("ExportBundle", key, ids, target, { changes, volumes, folders });
      } catch (e: any) {
        failed = e.message;
        throw e;
      }
    });
    setBusy(false);
    const made = target.endsWith(".boxforge") ? target : target + ".boxforge";
    if (ok) onDone(remote() ? download(made) : made);
    else setError(failed);
  };

  const projects = [...new Set(containers.map((c) => c.project).filter(Boolean))];
  return (
    <Dialog title="파일로 내보내기" onClose={busy ? undefined : onClose} wide>
      <p>고른 컨테이너를 이미지 · 데이터와 함께 파일 하나(.boxforge)에 담습니다. 다른 PC의 BoxForge에서 "가져오기"로 열면 같은 컨테이너가 만들어집니다.</p>
      <fieldset className="plain" disabled={busy}>
        <legend>내보낼 컨테이너</legend>
        {projects.length > 0 && (
          <div className="recipe-chips">
            <span className="muted">프로젝트 통째로</span>
            {projects.map((p) => (
              <button key={p} type="button" className="chip" onClick={() => setIds(containers.filter((c) => c.project === p).map((c) => c.id))}>
                {p}
              </button>
            ))}
          </div>
        )}
        <div className="pick-list" data-testid="export-list">
          {containers.map((c) => (
            <label key={c.id} className="check">
              <input type="checkbox" checked={ids.includes(c.id)} onChange={(e) => setIds(e.target.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id))} />
              <span>
                {c.name} <span className="muted">{c.image}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="check option">
        <input type="checkbox" checked={changes} disabled={busy} onChange={(e) => setChanges(e.target.checked)} />
        <span>
          컨테이너 안에서 바뀐 파일 포함
          <span className="sub">끄면 원래 이미지만 담습니다. 받는 쪽은 처음 만든 상태로 시작합니다.</span>
        </span>
      </label>
      <label className="check option">
        <input type="checkbox" checked={volumes} disabled={busy} onChange={(e) => setVolumes(e.target.checked)} />
        <span>
          볼륨의 데이터 포함
          <span className="sub">데이터베이스 내용처럼 볼륨에 든 것입니다. 비밀번호 같은 민감한 값이 들어 있을 수 있으니 파일을 건넬 때 주의하세요.</span>
        </span>
      </label>
      <label className="check option">
        <input type="checkbox" checked={folders} disabled={busy} onChange={(e) => setFolders(e.target.checked)} />
        <span>
          연결한 폴더와 Compose 파일 포함
          <span className="sub">
            Compose의 ./config 처럼 컨테이너가 엔진의 컴퓨터에서 연결해 쓰는 폴더 · 파일과, 프로젝트의 compose.yaml · .env입니다. 가져오는 쪽에서 같은 경로에 되살려, 설정 그대로 돌고 Compose 화면에서도 다룰 수 있습니다.
          </span>
        </span>
      </label>
      <label className="file-line" hidden={remote()}>
        저장할 파일
        <div className="pair">
          <input className="field" aria-label="저장할 파일" value={file} placeholder={suggested} disabled={busy} onChange={(e) => setFile(e.target.value)} />
          <button type="button" disabled={busy} onClick={browse}>
            찾아보기
          </button>
        </div>
        {!file.trim() && suggested && <span className="help">비워 두면 흐리게 보이는 곳에 저장합니다.</span>}
      </label>
      <p className="muted footnote">환경변수(비밀번호 포함)와 포트 · 네트워크 설정(고정 IP, MAC 주소)도 함께 담깁니다.{folders ? "" : " 연결한 폴더는 경로만 담기고 내용은 담기지 않습니다."}</p>
      {volumes && chosen.some((c) => c.state === "running" && c.volumes.length > 0) && (
        <p className="note-box" data-testid="export-running">
          실행 중인 상태로도 내보낼 수 있습니다. 다만 데이터베이스처럼 볼륨에 계속 쓰는 앱은 담는 도중에 바뀐 내용이 어긋날 수 있으니, 그런 프로젝트는 멈춘 뒤 내보내는 편이 안전합니다.
        </p>
      )}
      <Steps steps={steps} busy={busy} />
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button onClick={onClose} disabled={busy}>
          취소
        </button>
        <button className="primary" disabled={busy || ids.length === 0 || (!remote() && !where)} onClick={go}>
          {busy ? "내보내는 중…" : "내보내기"}
        </button>
      </div>
    </Dialog>
  );
}

interface ImportProps {
  run: Run;
  onClose: () => void;
  /** started: what was started when that was asked for; "stopped" when it was called off; null when not asked. */
  onDone: (names: string[], notes: string[], started: { ok: string[]; failed: string[] } | "stopped" | null) => void;
}

/** Opens a bundle file, shows what it holds, and makes it here. */
export function ImportDialog({ run, onClose, onDone }: ImportProps) {
  const [file, setFile] = useState("");
  const [info, setInfo] = useState<Info | null>(null);
  const [start, setStart] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = useRef(`b${++serial}`).current;
  const [steps, setSteps] = useSteps(key);

  const look = async (f: string) => {
    setInfo(null);
    setError("");
    if (!f.trim()) return;
    try {
      setInfo(await call<Info>("InspectBundle", f));
    } catch (e: any) {
      const m: string = e.message;
      setError(
        m.includes("newer BoxForge")
          ? "더 새로운 BoxForge가 만든 파일입니다. BoxForge를 업데이트한 뒤 다시 시도하세요."
          : m.includes("not a BoxForge bundle")
            ? "BoxForge에서 내보낸 파일(.boxforge)이 아니거나 손상된 파일입니다."
            : m,
      );
    }
  };
  const browse = async () => {
    try {
      const f = await call<string>("PickImportFile");
      if (f) {
        setFile(f);
        look(f);
      }
    } catch (e: any) {
      setError(e.message);
    }
  };
  // The desktop app opens its file dialog at once; a browser has none.
  useEffect(() => {
    if (!remote()) browse();
  }, []);
  // From a browser elsewhere the file is on this device: it is sent first.
  const [sending, setSending] = useState(false);
  const send = async (f: File | undefined) => {
    if (!f) return;
    setSending(true);
    setError("");
    setInfo(null);
    try {
      const path = await upload(f);
      setFile(path);
      await look(path);
    } catch (e: any) {
      setError(e.message);
    }
    setSending(false);
  };

  const go = async () => {
    if (!info) return;
    setBusy(true);
    setStopping(false);
    setError("");
    setSteps([]);
    let failed = "";
    let notes: string[] = [];
    const ok = await run(`# ${file} 에서: docker load, 볼륨 데이터 풀기, 폴더 되살리기, docker create${start ? ", docker start (depends_on 순서)" : ""}`, async () => {
      try {
        notes = (await call<string[]>("ImportBundle", key, file, start)) ?? [];
      } catch (e: any) {
        failed = e.message;
        throw e;
      }
    });
    setBusy(false);
    const names = info.containers.map((c) => c.name);
    // Started, unless called off: all but those that failed to start.
    const unstarted = notes.filter((n) => n.startsWith("start-failed:")).map((n) => n.slice(13).split("=")[0]);
    const started = !start ? null : notes.includes("start-stopped") ? "stopped" : { ok: names.filter((n) => !unstarted.includes(n) && !notes.includes("start-manual:" + n)), failed: unstarted };
    if (ok) onDone(names, importNotes(notes), started);
    else setError(failed);
  };

  return (
    <Dialog title="파일에서 가져오기" onClose={busy ? undefined : onClose} wide>
      <p>BoxForge에서 내보낸 파일(.boxforge)을 열어, 담긴 컨테이너를 지금 엔진에 만듭니다. "가져온 뒤 바로 시작"을 켜지 않으면 멈춘 상태로 만들어지니, 확인한 뒤 시작하면 됩니다.</p>
      {remote() && (
        <label className="file-line">
          가져올 파일
          <input type="file" accept=".boxforge" aria-label="가져올 파일 고르기" disabled={busy || sending} onChange={(e) => send(e.target.files?.[0])} />
          {sending && <span className="muted">서버로 보내는 중… 큰 파일은 시간이 걸립니다.</span>}
        </label>
      )}
      <form
        className="pair"
        hidden={remote()}
        onSubmit={(e) => {
          e.preventDefault();
          look(file);
        }}
      >
        <input className="field" aria-label="가져올 파일" placeholder="예: C:\Users\me\Downloads\myapp.boxforge" value={file} disabled={busy} onChange={(e) => setFile(e.target.value)} />
        <button type="button" disabled={busy} onClick={browse}>
          찾아보기
        </button>
        <button type="submit" disabled={busy || !file.trim()}>
          열기
        </button>
      </form>
      {info && (
        <div className="note-box bundle-info" data-testid="bundle-info">
          <strong>이 파일에 담긴 것</strong>
          <ul>
            {info.containers.map((c) => (
              <li key={c.name}>
                컨테이너 <strong>{c.name}</strong> <span className="muted">{c.image}</span>
                {c.volumes.length > 0 && <span className="muted"> · 볼륨 {c.volumes.join(", ")}</span>}
              </li>
            ))}
          </ul>
          {(info.folders ?? []).length > 0 && (
            <>
              <strong>같은 경로에 되살릴 폴더 · 파일</strong>
              <ul data-testid="bundle-folders">
                {info.folders!.map((f) => (
                  <li key={f.path}>
                    <code>{f.path}</code> {f.compose && <span className="muted">(Compose 파일)</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <span className="sub">
            {new Date(info.created * 1000).toLocaleString()} · BoxForge {info.app} · {info.runtime === "containerd" ? "containerd" : "Docker"}에서 내보냄
          </span>
        </div>
      )}
      {info && (
        <label className="check option">
          <input type="checkbox" checked={start} disabled={busy} onChange={(e) => setStart(e.target.checked)} />
          <span>
            가져온 뒤 바로 시작
            <span className="sub">Compose 프로젝트는 depends_on 순서대로 시작합니다. 원래 엔진(예: Kiri)에서 같은 포트로 아직 돌고 있으면 포트가 겹쳐 시작하지 못하니, 그쪽을 먼저 멈추세요.</span>
          </span>
        </label>
      )}
      {info && <p className="muted footnote">같은 이름의 컨테이너나 볼륨이 이미 있으면 건드리지 않고 건너뜁니다. 같은 경로에 내용이 이미 있는 폴더도 그대로 둡니다. 모르는 사람이 준 파일은 가져오지 마세요: 컨테이너는 내 PC의 폴더와 포트를 쓸 수 있습니다.</p>}
      <Steps steps={steps} busy={busy} />
      {busy && start && (
        <div className="row-actions" data-testid="stop-start">
          <button type="button" disabled={stopping} onClick={() => (setStopping(true), call("StopImportStart", key).catch(() => {}))}>
            {stopping ? "그만두는 중…" : "시작 그만두기"}
          </button>
          <span className="help">가져온 것은 그대로 두고, 아직 시작하지 않은 것은 시작하지 않으며, 이미 시작한 컨테이너는 멈춥니다. Compose 파일을 먼저 고친 뒤 시작하려면 누르세요.</span>
        </div>
      )}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button onClick={onClose} disabled={busy}>
          취소
        </button>
        <button className="primary" disabled={busy || !info} onClick={go}>
          {busy ? "가져오는 중…" : "가져오기"}
        </button>
      </div>
    </Dialog>
  );
}
