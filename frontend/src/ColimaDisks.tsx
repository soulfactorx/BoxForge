// colima's virtual disks (macOS, or Linux with colima): the engine runs in
// a virtual machine whose disk files grow as images and containers are
// written; what is deleted inside stays taken on the Mac until the machine
// is told which blocks are free (fstrim). The files are sparse, so that
// gives the space back, with the machine still running.
import { useEffect, useState } from "react";
import { call, on, type Run } from "./bridge";
import { bytes } from "./format";
import { Dialog, Note } from "./ui";

interface Disk {
  profile: string;
  status: string;
  running: boolean;
  dir: string;
  files: string[];
  bytes: number;
  max: number;
}
interface State {
  installed: boolean;
  disks: Disk[];
  error?: string;
}
interface Result {
  before: number;
  after: number;
  trim: string;
  trimmed: boolean;
}

export default function ColimaDisks({ run }: { run: Run }) {
  const [state, setState] = useState<State | null>(null);
  const disks = state?.disks ?? [];
  const [asking, setAsking] = useState<Disk | null>(null);
  const [growing, setGrowing] = useState<{ disk: Disk; gb: string } | null>(null);
  const [grown, setGrown] = useState("");
  const [busy, setBusy] = useState("");
  const [step, setStep] = useState("");
  const [done, setDone] = useState<{ profile: string; r: Result } | null>(null);
  const load = () => call<State>("ColimaDisks").then(setState, () => {});
  useEffect(() => {
    load();
    return on("disk-compact", (text: string) => setStep(text));
  }, []);
  if (!state?.installed || (disks.length === 0 && !state.error)) return null;

  const compact = async (d: Disk) => {
    setAsking(null);
    setBusy(d.profile);
    setStep("");
    setDone(null);
    let result: Result | null = null;
    await run(`colima ssh -p ${d.profile} -- sudo fstrim -av`, () => call<Result>("CompactColimaDisk", d.profile).then((r) => (result = r)));
    setBusy("");
    setStep("");
    if (result) setDone({ profile: d.profile, r: result });
    load();
  };

  const grow = async (d: Disk, gb: number) => {
    setGrowing(null);
    setBusy(d.profile);
    setStep("");
    setDone(null);
    setGrown("");
    const command = (d.running ? `colima stop -p ${d.profile} && ` : "") + `colima start -p ${d.profile} --disk ${gb}`;
    const ok = await run(command, () => call("ResizeColimaDisk", d.profile, gb));
    setBusy("");
    setStep("");
    if (ok) setGrown(`${d.profile}의 디스크 최대 크기를 ${gb} GB로 늘렸습니다.`);
    load();
  };

  return (
    <div className="panel" data-testid="colima-disks">
      <h2>colima 가상 디스크</h2>
      <p className="muted">
        colima는 작은 Linux 가상 머신 안에서 엔진을 돌리고, 그 디스크는 Mac의 파일입니다. 안에서 이미지나 컨테이너를 지워도 이 파일은 바로 줄지 않습니다. "줄이기"는 지운 만큼을 Mac으로
        돌려줍니다. 먼저 안 쓰는 이미지 · 컨테이너를 정리하면 더 많이 줄어듭니다.
      </p>
      {state.error && (
        <p className="warn" role="alert">{`colima에게 가상 머신 목록을 받지 못했습니다: ${state.error}`}</p>
      )}
      {grown && (
        <Note onClose={() => setGrown("")} testid="colima-grown">
          {grown}
        </Note>
      )}
      {done && <Outcome profile={done.profile} r={done.r} onClose={() => setDone(null)} />}
      {busy && (
        <p className="note" role="status" data-testid="colima-compacting">
          <span className="spinner" /> {step || `${busy}의 디스크를 줄이는 중…`}
        </p>
      )}
      <table className="grid">
        <thead>
          <tr>
            <th>프로필</th>
            <th>폴더</th>
            <th>차지하는 크기 / 최대</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {disks.map((d) => (
            <tr key={d.profile} data-testid={`colima-disk-${d.profile}`}>
              <td>
                {d.profile} <span className="muted">({d.running ? "켜짐" : "꺼짐"})</span>
              </td>
              <td>
                <code className="path" title={d.files.join("\n")}>
                  {d.dir}
                </code>
              </td>
              <td>
                {bytes(d.bytes)} {d.max > 0 && <span className="muted">{`/ 최대 ${bytes(d.max)}`}</span>}
              </td>
              <td className="row-actions">
                <button type="button" disabled={!!busy || !d.running} title={d.running ? "" : `켜져 있어야 줄일 수 있습니다: colima start -p ${d.profile}`} onClick={() => setAsking(d)}>
                  줄이기
                </button>
                <button type="button" disabled={!!busy} onClick={() => setGrowing({ disk: d, gb: String(Math.ceil(d.max / 2 ** 30) + 20) })}>
                  최대 크기 바꾸기
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {disks.some((d) => !d.running) && <p className="help">꺼진 프로필은 켜져 있어야 줄일 수 있습니다(터미널에서 colima start -p 프로필이름).</p>}
      {growing && (
        <Dialog title={`colima ${growing.disk.profile}의 디스크 최대 크기`} onClose={() => setGrowing(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const gb = Number(growing.gb);
              if (gb * 2 ** 30 > growing.disk.max) grow(growing.disk, gb);
            }}
          >
            <p>{`지금 최대 ${bytes(growing.disk.max)}입니다. 가상 머신 안에서 이미지 · 컨테이너 · 볼륨이 쓸 수 있는 크기의 한도입니다. Mac의 공간은 실제로 쓴 만큼만 차지합니다.`}</p>
            <label>
              새 최대 크기 (GB){" "}
              <input inputMode="numeric" autoFocus aria-label="새 최대 크기 (GB)" value={growing.gb} onChange={(e) => setGrowing({ ...growing, gb: e.target.value.replace(/\D/g, "") })} />
            </label>
            <p className="help">colima는 디스크를 늘릴 수만 있고 줄일 수는 없습니다. 쓰지 않는 자리를 Mac에 돌려주려면 "줄이기"를 쓰세요.</p>
            {growing.disk.running && (
              <p className="warn">가상 머신을 멈췄다가 새 크기로 다시 켭니다. 그동안 이 엔진의 컨테이너가 모두 멈추고, 다시 시작 정책이 있는 컨테이너만 엔진과 함께 다시 켜집니다. 1~2분 걸립니다.</p>
            )}
            <div className="dialog-actions">
              <button type="button" onClick={() => setGrowing(null)}>
                취소
              </button>
              <button type="submit" className="primary" disabled={!(Number(growing.gb) * 2 ** 30 > growing.disk.max)}>
                {growing.disk.running ? "멈추고 늘리기" : "늘리고 켜기"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {asking && (
        <Dialog title={`colima ${asking.profile}의 가상 디스크 줄이기`} onClose={() => setAsking(null)}>
          <p>{`지금 ${bytes(asking.bytes)}을 차지하는 ${asking.dir} 의 디스크를 줄입니다. 파일 안의 데이터는 지우지 않고, 가상 머신과 컨테이너도 멈추지 않습니다.`}</p>
          <p>가상 머신 안에서 지운 파일의 자리를 비우면(fstrim) Mac이 그만큼을 파일에서 돌려받습니다.</p>
          <p className="help">안 쓰는 이미지 · 컨테이너 · 빌드 캐시를 먼저 지우면 더 많이 줄어듭니다: 홈 화면의 "디스크 정리"에서 무엇이 지워지는지 보고 지울 수 있습니다.</p>
          <div className="dialog-actions">
            <button type="button" onClick={() => setAsking(null)}>
              취소
            </button>
            <button type="button" className="primary" onClick={() => compact(asking)}>
              줄이기
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** What shrinking did, and when nothing came back, why. */
function Outcome({ profile, r, onClose }: { profile: string; r: Result; onClose: () => void }) {
  const freed = r.before - r.after;
  return (
    <Note onClose={onClose} testid="colima-compact-result">
      <strong>{freed > 0 ? `${profile}의 디스크: ${bytes(r.before)} → ${bytes(r.after)} (${bytes(freed)} 줄었습니다)` : `${profile}의 디스크가 줄지 않았습니다 (${bytes(r.before)})`}</strong>
      {r.trim && <span className="block muted">{`fstrim: ${r.trim}`}</span>}
      {freed <= 0 && (
        <span className="block muted">
          가상 머신 안에 지운 자리가 거의 없었거나, 이 colima가 지운 자리를 Mac에 돌려주지 않는 설정입니다. 컨테이너 · 이미지 · 볼륨이 남아 있으면 공간을 그대로 차지합니다: 먼저 정리(지우기)한 뒤
          다시 줄여 보세요.
        </span>
      )}
    </Note>
  );
}
