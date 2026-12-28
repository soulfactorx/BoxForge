import { useEffect, useRef, useState } from "react";
import { call, on, type Container, type Run } from "./bridge";
import { ComposeEditor, type Outline, type Svc } from "./ComposeGui";
import { pick } from "./PathPicker";
import { shq } from "./format";
import { clashes, published, type Published } from "./portClash";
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

  // Ports that would make bringing it up fail: asked for by two services, or
  // held by something other than the containers being moved (those let go).
  const [ports, setPorts] = useState<{ twice: ReturnType<typeof clashes>; held: Published[]; manual: string[] }>({ twice: [], held: [], manual: [] });
  const own = new Set(picked.filter((c) => c.state === "running").flatMap((c) => c.ports.map((p) => p.public)));
  const look = async (t: string) => {
    const { services } = await call<Outline>("ComposeOutlineOf", t);
    const all = published(services);
    const others = [...new Set(all.filter((p) => p.proto === "tcp" && !own.has(p.port)).map((p) => p.port))];
    const busyPorts = others.length ? ((await call<number[]>("PortsInUse", others)) ?? []) : [];
    return { all, manual: services.filter((s) => s.manual && !s.locked.includes("profiles")).map((s) => s.name), twice: clashes(all), held: all.filter((p) => p.proto === "tcp" && busyPorts.includes(p.port)) };
  };
  useEffect(() => {
    if (!text) return;
    let stale = false;
    const timer = setTimeout(
      () =>
        look(text).then(
          (l) => !stale && setPorts(l),
          () => !stale && setPorts({ twice: [], held: [], manual: [] }), // not readable just now: the editor says so
        ),
      300,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [text]);
  // Of services that ask for one port, the one whose container has it now
  // comes up by itself (else the first), the others only by hand.
  const takeTurns = async () => {
    try {
      const { twice } = await look(text);
      const { services } = await call<Outline>("ComposeOutlineOf", text);
      const off = new Set<string>();
      for (const c of twice) {
        const left = c.of.filter((p) => !off.has(p.service));
        const keep = left.find((p) => has(p, services)) ?? left[0];
        left.forEach((p) => p.service !== keep.service && off.add(p.service));
      }
      let next = text;
      for (const name of off) next = await call<string>("ComposeEdit", next, { ...(await call<Svc>("ComposeService", next, name)), op: "set", manual: true });
      setText(next);
    } catch (e: any) {
      setError(e.message);
    }
  };
  /** Whether the service's own container has the port now. */
  const has = (p: Published, services: Svc[]) =>
    picked.some((c) => c.state === "running" && c.ports.some((x) => x.public === p.port) && services.find((s) => s.name === p.service)?.containerName === c.name);
  // Or that one keeps it, and the others go to the next free number.
  const freePorts = async () => {
    try {
      const { all, twice, held } = await look(text);
      const { services } = await call<Outline>("ComposeOutlineOf", text);
      const move = new Set(held);
      for (const c of twice) {
        const keep = c.of.find((p) => has(p, services)) ?? c.of[0];
        c.of.forEach((p) => p !== keep && move.add(p));
      }
      const used = new Set(all.map((p) => p.port));
      let next = text;
      for (const p of move) {
        const s = services.find((x) => x.name === p.service);
        if (!s || p.range || s.locked.includes("ports")) continue;
        const tries = Array.from({ length: 50 }, (_, i) => p.port + 1 + i).filter((n) => n <= 65535 && !used.has(n));
        const busyPorts = (await call<number[]>("PortsInUse", tries)) ?? [];
        const free = tries.find((n) => !busyPorts.includes(n));
        if (!free) continue;
        used.add(free);
        s.ports = s.ports.map((t, i) => (i === p.index ? t.trim().replace(/^((?:\[[^\]]*\]|[\d.]+):)?\d+(?=:)/, `$1${free}`) : t));
        next = await call<string>("ComposeEdit", next, { ...s, op: "set" });
      }
      setText(next);
    } catch (e: any) {
      setError(e.message);
    }
  };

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
      ...(ports.manual.length ? [`docker compose -f ${shq(file)} create ${ports.manual.join(" ")}`] : []),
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
    <Dialog title="컨테이너로 Compose 파일 만들기" onClose={busy ? undefined : onClose} wide resizable={!saved} loose={!!saved}>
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
          {ports.twice.length + ports.held.length > 0 && !busy && (
            <div className="confirm-box" role="alert" data-testid="compose-from-ports">
              {ports.twice.map((c) => (
                <p key={`${c.port}/${c.proto}`}>{`내 PC의 ${c.port}번 포트를 ${[...new Set(c.of.map((p) => p.service))].join(", ")}이(가) 함께 쓰려고 합니다. 한 포트는 한 컨테이너만 쓸 수 있어서, 이대로 옮기면 실패합니다.`}</p>
              ))}
              {ports.held.length > 0 && <p>{`내 PC의 ${[...new Set(ports.held.map((p) => p.port))].join(", ")}번 포트는 고르지 않은 컨테이너나 다른 프로그램이 쓰고 있어서, 이대로 옮기면 실패할 수 있습니다.`}</p>}
              <p className="help">포트를 바꾸면 그 포트로 접속하던 프로그램도 새 번호로 고쳐야 합니다. 필요 없는 포트면 위 카드에서 빼도 됩니다.</p>
              {ports.twice.length > 0 && <p className="help">번갈아 쓰는 컨테이너라면 하나만 저절로 켜고 나머지는 수동으로만 켜게 하세요. 포트 번호를 그대로 둘 수 있습니다.</p>}
              <div className="pair">
                {ports.twice.length > 0 && (
                  <button type="button" onClick={takeTurns}>
                    하나만 켜고 나머지는 수동으로
                  </button>
                )}
                <button type="button" onClick={freePorts}>
                  비어 있는 포트로 바꾸기
                </button>
              </div>
            </div>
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
                <button type="button" className="danger" onClick={move} disabled={ports.twice.length > 0}>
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
          <div className="dialog-actions stay">
            <button type="button" onClick={onClose} disabled={busy}>
              취소
            </button>
            <button type="button" onClick={saveOnly} disabled={busy || !draft || !folder}>
              파일만 만들기
            </button>
            <button type="button" className="primary" onClick={() => setConfirming(true)} disabled={busy || !draft || !folder || confirming || ports.twice.length > 0}>
              {busy ? "옮기는 중…" : "Compose로 옮기기…"}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
