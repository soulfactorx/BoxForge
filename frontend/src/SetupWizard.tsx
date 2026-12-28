import { useEffect, useRef, useState } from "react";
import { call, on } from "./bridge";
import { bytes } from "./format";
import { Dialog, Progress } from "./ui";

interface Step {
  id: string;
  title: string;
  state: "todo" | "active" | "done" | "error";
  detail: string;
}

export interface SetupStatus {
  supported: boolean;
  reason: string;
  installed: boolean;
  running: boolean;
  needsRestart: boolean;
  error: string;
  steps: Step[];
  done: number;
  total: number;
  log: string[] | null;
  flavors: { id: string; label: string; note: string }[] | null;
  needsRelogin?: boolean;
  /** Which installation this is: into WSL (Windows), or on Linux or macOS itself. */
  kind?: "wsl" | "linux" | "macos";
  /** The engine to use once it is in. */
  engine?: string;
}

const mark: Record<Step["state"], string> = { todo: "○", active: "", done: "✔", error: "✖" };

/** Installs a Docker Engine for BoxForge: WSL, a Linux of its own, Docker's packages. */
export default function SetupWizard({ onClose, onInstalled }: { onClose: () => void; onInstalled: () => void }) {
  const [st, setSt] = useState<SetupStatus | null>(null);
  const [switching, setSwitching] = useState("");
  const [flavor, setFlavor] = useState("");
  const [source, setSource] = useState("");
  const told = useRef(false);

  useEffect(() => {
    const off = on("setup", setSt);
    call<SetupStatus>("SetupStatus").then(setSt, () => {});
    return off;
  }, []);

  // The first choice in the list is the suggested one.
  useEffect(() => {
    if (!flavor && st?.flavors?.length) setFlavor(st.flavors[0].id);
  }, [st?.flavors]);

  // Once it is in, BoxForge moves over to the new engine by itself.
  useEffect(() => {
    if (!st?.installed || st.running || told.current) return;
    told.current = true;
    setSwitching("새 엔진에 연결하는 중…");
    call("UseEngine", st.engine || "wsl:BoxForge").then(
      () => {
        setSwitching("");
        onInstalled();
      },
      (e) => setSwitching(`설치는 끝났지만 연결하지 못했습니다: ${e.message}`),
    );
  }, [st?.installed, st?.running]);

  const start = async () => {
    const net = await call<{ proxy: string }>("Network").catch(() => ({ proxy: "" }));
    call("SetupStart", { flavor, source, proxy: net.proxy });
  };
  const downloading = st?.running && st.steps.find((s) => s.id === "download")?.state === "active";
  return (
    <Dialog title="Docker Engine 설치" onClose={st?.running ? undefined : onClose} wide>
      {st?.kind === "linux" ? (
        <p className="muted">
          이 PC에 Docker Engine을 설치합니다(무료: Docker Engine · Compose · Buildx). 배포판의 패키지 관리자로 설치하고, 지금과 부팅할 때마다 켜지게 하며, 이 계정이
          쓸 수 있게 docker 그룹에 넣습니다. 관리자 비밀번호를 한 번 묻습니다.
        </p>
      ) : st?.kind === "macos" ? (
        <p className="muted">
          macOS에는 컨테이너를 직접 돌리는 엔진이 없어서, 작은 Linux 가상 머신 안에 Docker를 넣어 주는 Colima(무료)를 Homebrew로 설치하고 켭니다. 디스크 약 2GB와
          인터넷 연결이 필요합니다.
        </p>
      ) : (
        <p className="muted">
          이 PC에 BoxForge 전용 Docker Engine을 설치합니다. 설치하는 것은 모두 무료이고(WSL 2, 고른 Linux, Docker Engine · Compose · Buildx), 이미 쓰고
          있는 WSL 배포판이나 다른 엔진은 건드리지 않습니다. 디스크 약 2GB와 인터넷 연결이 필요합니다.
        </p>
      )}
      {st?.needsRelogin && !st.running && (
        <p className="note-box">
          설치는 끝났습니다. 이 계정이 docker 그룹에 들어간 것은 다음 로그인부터 적용되므로, <strong>한 번 로그아웃했다가 다시 로그인</strong>한 뒤 BoxForge를 열면
          연결됩니다.
        </p>
      )}
      {st && !st.supported && <p className="warn">{st.reason}</p>}
      {st?.supported && (
        <ol className="setup-steps">
          {st.steps.map((s) => (
            <li key={s.id} className={s.state} data-testid={`setup-${s.id}`}>
              <span className="setup-mark">{s.state === "active" ? <span className="spinner" /> : mark[s.state]}</span>
              <span>
                <strong>{s.title}</strong>
                {s.detail && <span className="sub">{s.detail}</span>}
                {s.id === "download" && downloading && (
                  <span className="setup-progress">
                    <Progress percent={st.total > 0 ? Math.floor((st.done * 100) / st.total) : -1} />
                    <span className="sub">
                      {bytes(st.done)}
                      {st.total > 0 && ` / ${bytes(st.total)}`}
                    </span>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {st?.supported && (st.kind ?? "wsl") === "wsl" && !st.running && !st.installed && st.steps.find((s) => s.id === "distro")?.state !== "done" && (
        <fieldset className="flavors">
          <legend>어떤 Linux에 설치할까요?</legend>
          {st.flavors?.map((f) => (
            <label key={f.id} className={"engine-option" + (flavor === f.id ? " on" : "")} data-testid={`flavor-${f.id}`}>
              <input type="radio" name="flavor" checked={flavor === f.id} onChange={() => setFlavor(f.id)} />
              <span>
                <strong>{f.label}</strong>
                <span className="sub">{f.note}</span>
                {f.id === "custom" && flavor === "custom" && (
                  <input
                    className="field"
                    aria-label="루트 파일시스템의 경로나 주소"
                    placeholder="예: C:\Downloads\debian-rootfs.tar.gz 또는 https://…"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  />
                )}
              </span>
            </label>
          ))}
          <p className="help">
            Docker는 Fedora, Arch 같은 다른 배포판에서도 돌아가지만, BoxForge가 설치까지 해 주는 것은 위 배포판입니다. 다른 배포판에 직접 Docker를
            설치했다면 엔진 선택 창에서 "WSL: … 안의 엔진"으로 고르면 됩니다.
          </p>
        </fieldset>
      )}
      {st?.needsRestart && (
        <p className="note-box" role="status">
          WSL을 설치했습니다. <strong>Windows를 다시 시작</strong>한 뒤 BoxForge를 열고 이 창에서 "설치 계속"을 누르면 이어서 진행합니다.
        </p>
      )}
      {st?.error && (
        <p className="warn" role="alert">
          {st.error}
        </p>
      )}
      {st?.error && !st.running && /HTTPS 인증서를 믿지 못했습니다|certificate|x509/i.test(st.error + (st.log ?? []).join("\n")) && (
        <CompanyCert onAdded={() => void start()} />
      )}
      {switching && <p className="muted">{switching}</p>}
      {st?.log && st.log.length > 0 && (
        <details className="setup-log">
          <summary>자세한 진행 내용 ({st.log.length}줄)</summary>
          <pre className="log-box">{st.log.join("\n")}</pre>
        </details>
      )}
      <div className="dialog-actions">
        {st?.running ? (
          <button type="button" onClick={() => call("SetupCancel")}>취소</button>
        ) : (
          <button type="button" onClick={onClose}>닫기</button>
        )}
        {st?.supported && !st.installed && !st.needsRelogin && (
          <button type="button" className="primary" disabled={st.running || ((st.kind ?? "wsl") === "wsl" && (!flavor || (flavor === "custom" && !source.trim())))} onClick={start}>
            {st.running ? "설치하는 중…" : st.error || st.needsRestart ? "설치 계속" : "설치 시작"}
          </button>
        )}
      </div>
    </Dialog>
  );
}

interface Found {
  pem: string;
  name: string;
  issuer: string;
  expires: string;
  host: string;
  public: boolean;
}

/** On a company network that looks into HTTPS: the company's certificate,
 * found as this PC trusts it, put into the new Linux once the user says so. */
function CompanyCert({ onAdded }: { onAdded: () => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call<Found>("FindCompanyCertificate").then(setFound, (e) => setError(e.message));
  }, []);
  const add = async (how: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await how();
      onAdded();
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };
  const pick = async () => {
    const file = await call<string>("PickCertificate");
    if (!file) throw new Error("파일을 고르지 않았습니다");
    await call("TrustCertificate", file);
  };
  return (
    <section className="note-box" data-testid="company-cert">
      <p>
        <strong>회사 인증서가 필요해 보입니다.</strong> 회사 네트워크가 HTTPS를 자체 인증서로 들여다보면, 새로 만든 Linux는 그 인증서를 몰라 내려받기를 거절합니다.
        Windows는 회사가 넣어 둔 인증서를 이미 믿고 있으니, 그것을 Linux에도 넣으면 됩니다.
      </p>
      {!found && !error && <p className="muted">이 PC가 믿는 인증서를 찾는 중…</p>}
      {found && !found.public && (
        <p>
          이 PC가 <code>{found.host}</code>의 답을 믿은 인증서: <strong>{found.name}</strong>
          {found.issuer && found.issuer !== found.name ? ` (발급: ${found.issuer})` : ""} · {new Date(found.expires).toLocaleDateString()}까지
        </p>
      )}
      {found?.public && (
        <p className="muted">
          이 PC에서는 <code>{found.host}</code>가 공개 인증서({found.name})로 답했습니다. 회사 인증서를 거치지 않으니 여기서 찾을 수 없습니다. IT 부서에서 받은 회사 루트
          인증서 파일이 있으면 그것을 넣으세요.
        </p>
      )}
      {error && <p className="warn">{error}</p>}
      <p className="muted">넣은 인증서는 설정 → 회사 네트워크 → 사내 인증서에 남고, 엔진 · Kubernetes 클러스터 · AI 에이전트 상자도 믿게 됩니다.</p>
      <div className="actions">
        {found && !found.public && (
          <button type="button" className="primary" disabled={busy} onClick={() => add(() => call("TrustCertificateText", found.pem))}>
            이 인증서를 믿고 설치 계속
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => add(pick)}>
          인증서 파일로 넣고 설치 계속…
        </button>
      </div>
    </section>
  );
}
