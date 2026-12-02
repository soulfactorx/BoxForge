// The docker command of Windows on BoxForge's engine: a named pipe that
// only this user can open, a Docker context "boxforge" that points at it,
// and the docker command itself (Docker CLI, Compose, Buildx) where the PC
// has none. Kiri's and other contexts stay as they are: which one the
// docker command uses is chosen here or with `docker context use`.
import { useEffect, useState } from "react";
import { call, on, type Run } from "./bridge";
import { Dialog, Note } from "./ui";

interface Context {
  name: string;
  host: string;
  current: boolean;
  gone: boolean;
}
interface Status {
  supported: boolean;
  engine: boolean;
  on: boolean;
  serving: boolean;
  problem: string;
  lastError: string;
  pipe: string;
  host: string;
  context: boolean;
  current: string;
  contexts: Context[];
  cli: string;
  ours: boolean;
  binDir: string;
  versions: string;
  files: string[];
}

export default function DockerCLI({ run }: { run: Run }) {
  const [s, setS] = useState<Status | null>(null);
  const [step, setStep] = useState("");
  const [installing, setInstalling] = useState(false);
  const [asking, setAsking] = useState<"" | "uninstall" | string>("");
  const [note, setNote] = useState("");
  const load = () => call<Status>("DockerCLIStatus").then(setS, () => {});
  useEffect(() => {
    load();
    // A docker command run in a terminal may have failed meanwhile.
    const t = setInterval(load, 5000);
    const off = on("docker-cli", (text: string) => setStep(text));
    return () => {
      clearInterval(t);
      off();
    };
  }, []);
  if (!s?.supported) return null;

  const turn = async (want: boolean) => {
    setNote("");
    const cmd = want ? `docker context create boxforge --docker host=${s.host}` : "docker context rm boxforge";
    if (await run(cmd, () => call("SetDockerCLI", want))) {
      if (want) setNote('켰습니다. docker 명령에서 BoxForge 엔진을 쓰려면 아래에서 "기본으로 쓰기"를 누르거나, 명령마다 --context boxforge 를 붙이세요.');
    }
    load();
  };
  const use = async (name: string) => {
    await run(`docker context use ${name}`, () => call("UseDockerContext", name));
    load();
  };
  const remove = async (name: string) => {
    setAsking("");
    await run(`docker context rm ${name}`, () => call("RemoveDockerContext", name));
    load();
  };
  const install = async () => {
    setInstalling(true);
    setStep("");
    setNote("");
    const ok = await run(`# docker 명령 설치: ${s.versions} → ${s.binDir} (사용자 PATH에 추가)`, () => call("InstallDockerCLI"));
    setInstalling(false);
    setStep("");
    if (ok) setNote("설치했습니다. 이미 열려 있던 터미널은 닫고 새로 열어야 docker 명령을 찾습니다.");
    load();
  };
  const uninstall = async () => {
    setAsking("");
    await run(`# BoxForge가 설치한 docker 명령 제거: ${s.binDir}`, () => call("UninstallDockerCLI"));
    load();
  };

  const others = s.contexts.filter((c) => c.name !== "boxforge");
  return (
    <div className="panel" data-testid="docker-cli">
      <h2>Windows 터미널에서 docker 명령</h2>
      <p className="muted">
        PowerShell · 명령 프롬프트에서 docker 명령으로 BoxForge 엔진을 쓰게 합니다. Kiri · Docker Desktop처럼 Docker context로 연결하므로 다른 엔진과 함께 쓸 수 있고, 어느 엔진을 쓸지는 context로
        고릅니다. BoxForge가 켜져 있는(트레이 포함) 동안 쓸 수 있습니다.
      </p>
      <label className="setting">
        <span>
          <strong>docker 명령에 BoxForge 엔진 연결</strong>
          <span className="sub">
            {s.on && s.serving
              ? `켜짐 · 파이프 ${s.pipe} · context "boxforge"${s.context ? "" : " (없음: 껐다 켜면 다시 만듭니다)"}`
              : s.on
                ? `켜져 있지만 파이프가 열리지 않았습니다${s.problem ? `: ${s.problem}` : ""}`
                : '이 PC의 사용자만 열 수 있는 파이프를 열고, 그것을 가리키는 context "boxforge"를 만듭니다. 네트워크 포트는 열지 않습니다.'}
            {!s.engine && " BoxForge 엔진을 먼저 설치해야 합니다."}
          </span>
          {s.on && s.lastError && (
            <span className="sub warn" data-testid="docker-cli-error">
              최근 docker 명령이 엔진에 닿지 못했습니다: {s.lastError}
            </span>
          )}
        </span>
        <input type="checkbox" className="switch" aria-label="docker 명령에 BoxForge 엔진 연결" checked={s.on} disabled={!s.engine && !s.on} onChange={(e) => turn(e.target.checked)} />
      </label>

      <div className="setting">
        <span>
          <strong>docker 명령이 쓰는 엔진 (context)</strong>
          <span className="sub">
            지금: <code data-testid="docker-context-current">{s.current}</code>. 한 터미널에서만 바꾸려면 <code>$env:DOCKER_CONTEXT="boxforge"</code>, 한 명령만은{" "}
            <code>docker --context boxforge ps</code>.
          </span>
          <ul className="plain ctx-list" data-testid="docker-contexts">
            {s.contexts.map((c) => (
              <li key={c.name}>
                <code>{c.name}</code>
                {c.current && <span className="badge">사용 중</span>}
                {c.name === "boxforge" && <span className="muted"> · BoxForge 엔진</span>}
                {c.gone && <span className="warn"> · 엔진이 없음(프로그램이 지워졌거나 꺼져 있음)</span>}
                {!c.current && (c.name !== "boxforge" || s.serving) && (
                  <button type="button" className="link" onClick={() => use(c.name)}>
                    {c.name === "boxforge" ? "기본으로 쓰기" : "이것으로 쓰기"}
                  </button>
                )}
                {c.gone && c.name !== "default" && c.name !== "boxforge" && (
                  <button type="button" className="link" onClick={() => setAsking(c.name)}>
                    지우기
                  </button>
                )}
              </li>
            ))}
          </ul>
        </span>
      </div>

      <div className="setting">
        <span>
          <strong>docker 명령</strong>
          <span className="sub" data-testid="docker-cli-path">
            {s.cli
              ? `${s.cli}${s.ours ? " (BoxForge가 설치함)" : others.some((c) => c.name === "kiri") && /kiri/i.test(s.cli) ? " (Kiri가 설치함: 그대로 함께 씁니다)" : ""}`
              : `이 PC에 docker 명령이 없습니다. 설치하면 ${s.versions}을(를) ${s.binDir}에 넣고 사용자 PATH에 더합니다(관리자 권한 필요 없음, 모두 무료).`}
          </span>
          {installing && <span className="sub">{step || "준비 중…"}</span>}
        </span>
        <span className="setting-actions">
          {!s.cli && (
            <button type="button" onClick={install} disabled={installing}>
              {installing ? "설치하는 중…" : "docker 명령 설치"}
            </button>
          )}
          {s.ours && (
            <button type="button" onClick={() => setAsking("uninstall")} disabled={installing}>
              제거
            </button>
          )}
        </span>
      </div>
      {note && <Note onClose={() => setNote("")}>{note}</Note>}

      {asking === "uninstall" && (
        <Dialog title="docker 명령 제거" onClose={() => setAsking("")}>
          <p>BoxForge가 설치한 docker 명령을 지우고 사용자 PATH에서 뺍니다. 컨테이너 · 이미지는 그대로입니다. 지워지는 파일:</p>
          <ul className="plain">
            {s.files.map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button type="button" onClick={() => setAsking("")}>
              취소
            </button>
            <button type="button" className="danger" onClick={uninstall}>
              제거
            </button>
          </div>
        </Dialog>
      )}
      {asking && asking !== "uninstall" && (
        <Dialog title="context 지우기" onClose={() => setAsking("")}>
          <p>
            context <code>{asking}</code>을(를) 지웁니다. 이 context가 가리키던 엔진이 없습니다(그 프로그램이 지워졌거나 꺼져 있음). 엔진 안의 컨테이너 · 이미지는 건드리지 않고, docker 명령의 연결
            정보만 지웁니다. 사용 중이었으면 docker 명령은 기본(default)으로 돌아갑니다.
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={() => setAsking("")}>
              취소
            </button>
            <button type="button" className="danger" onClick={() => remove(asking)}>
              지우기
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
