import { useEffect, useState } from "react";
import { call, type Run, type Volume } from "./bridge";
import { Dialog, Progress } from "./ui";

interface Owner {
  uid: number;
  gid: number;
}
interface Info extends Owner {
  /** What lies right in the volume's top folder, by owner. */
  inside: (Owner & { count: number })[];
  /** As whom the running containers that mount it run. */
  runs: (Owner & { name: string })[];
}

const said = (o: Owner) => `${o.uid}:${o.gid}${o.uid === 0 ? " (root)" : ""}`;
const digits = (s: string) => s.replace(/\D/g, "").slice(0, 10);

/** Shows whose a volume is and gives it to another user. */
export default function VolumeOwner(props: { v: Volume; label: string; users: string[]; run: Run; showCli: (cmd: string) => void; onClose: () => void; onDone: (owner: string) => void }) {
  const { v, label, users, run, showCli, onClose, onDone } = props;
  const [info, setInfo] = useState<Info | null>(null);
  const [step, setStep] = useState("소유자를 읽는 중…");
  const [error, setError] = useState("");
  const [uid, setUid] = useState("");
  const [gid, setGid] = useState("");
  const [all, setAll] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    (async () => {
      if (await call<boolean>("VolumeHelperMissing").catch(() => false)) {
        if (gone) return;
        setStep("볼륨 안을 읽을 작은 도우미 이미지(busybox)를 받는 중…");
        showCli("docker pull busybox");
        // Without it another image is tried.
        await call("PullVolumeHelper").catch(() => {});
      }
      if (gone) return;
      setStep("소유자를 읽는 중…");
      showCli(`docker run --rm -v ${v.name}:/v:ro alpine ls -lan /v`);
      const i = await call<Info>("VolumeOwner", v.name);
      if (gone) return;
      setInfo(i);
      setUid(String(i.uid));
      setGid(String(i.gid));
    })().catch((e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
    };
  }, [v.name]);

  const to = uid && `${Number(uid)}:${Number(gid || uid)}`;
  const change = async () => {
    if (!to || busy) return;
    setError("");
    setBusy(true);
    let failed = "";
    const ok = await run(`docker run --rm -v ${v.name}:/v alpine chown -h ${all ? "-R " : ""}${to} /v`, () =>
      call("VolumeSetOwner", v.name, Number(uid), Number(gid || uid), all).catch((e: Error) => {
        failed = e.message;
        throw e;
      }),
    );
    setBusy(false);
    if (ok) onDone(to);
    else if (failed) setError(failed);
  };

  // To pick from: the users of the containers that use it, then root.
  const picks: (Owner & { text: string })[] = [
    ...(info?.runs ?? []).map((r) => ({ uid: r.uid, gid: r.gid, text: `${r.name} · ${said(r)}` })),
    { uid: 0, gid: 0, text: "root · 0:0" },
  ];
  return (
    <Dialog title="볼륨 소유자" onClose={busy ? undefined : onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          change();
        }}
      >
        {info ? (
          <>
            <p data-testid="owner-now">
              {`${label} 볼륨의 지금 소유자:`} <strong>{said(info)}</strong>
              <br />
              <span className="muted">
                {info.inside.length === 0
                  ? "비어 있는 볼륨입니다."
                  : `바로 안에 든 파일 · 폴더의 소유자: ${info.inside.map((o) => `${said(o)} × ${o.count}`).join(", ")}`}
              </span>
            </p>
            <p className="muted">앞은 사용자 번호, 뒤는 그룹 번호입니다. 소유자는 볼륨에 번호로 저장되어, 어느 컨테이너에 연결해도 같습니다.</p>
            <div className="owner-row">
              <label>
                사용자 번호(UID)
                <input autoFocus className="field" inputMode="numeric" value={uid} disabled={busy} onChange={(e) => setUid(digits(e.target.value))} />
              </label>
              <label>
                그룹 번호(GID)
                <input className="field" inputMode="numeric" placeholder={uid} value={gid} disabled={busy} onChange={(e) => setGid(digits(e.target.value))} />
              </label>
            </div>
            <div className="owner-picks" data-testid="owner-picks">
              <span className="muted">{info.runs.length > 0 ? "이 볼륨을 쓰는 컨테이너가 지금 도는 번호로 채우기:" : "채우기:"}</span>
              {picks.map((p) => (
                <button
                  key={p.text}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setUid(String(p.uid));
                    setGid(String(p.gid));
                  }}
                >
                  {p.text}
                </button>
              ))}
            </div>
            <label className="check">
              <input type="checkbox" checked={all} disabled={busy} onChange={(e) => setAll(e.target.checked)} />
              안에 든 파일 · 폴더도 모두 바꾸기
            </label>
            {all && info.inside.length > 0 && <p className="muted">지금 파일마다 소유자가 다르면 모두 같아지며, 앱이 예전 소유자로 되돌려 주지는 못합니다.</p>}
            {info.inside.length === 0 && (
              <p className="warn">빈 볼륨은 컨테이너에 연결할 때 이미지에 같은 경로의 폴더가 있으면 그 폴더의 소유자로 다시 바뀝니다. 파일을 넣은 뒤 바꾸면 유지됩니다.</p>
            )}
            {users.length > 0 && (
              <p className="warn" data-testid="owner-users">
                {`이 볼륨을 쓰는 컨테이너: ${users.join(", ")}. 그 컨테이너가 다른 번호로 돌면 파일을 읽거나 쓰지 못할 수 있습니다.`}
              </p>
            )}
          </>
        ) : (
          !error && (
            <div className="pull-progress">
              <span>{step}</span>
              <Progress percent={-1} />
            </div>
          )
        )}
        {busy && (
          <div className="pull-progress">
            <span>소유자를 바꾸는 중… 파일이 많으면 시간이 걸립니다.</span>
            <Progress percent={-1} />
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose} disabled={busy}>
            닫기
          </button>
          <button className="primary" type="submit" disabled={!info || !to || busy}>
            {busy ? "바꾸는 중…" : "소유자 바꾸기"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
