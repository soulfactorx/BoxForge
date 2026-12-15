import { CodeEditor } from "./CodeEditor";
import { DockerfileEditor } from "./DockerfileGui";
import { pick } from "./PathPicker";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, on, type Run } from "./bridge";
import { BuildFolderInfo, buildHint, fitting, ignoreStarter, nameFromFolder, starters } from "./dockerfiles";
import { shq } from "./format";
import { Dialog, Note } from "./ui";

interface Step {
  id: string;
  name: string;
  status: "running" | "done" | "cached" | "error";
  time: string;
  logs: string[];
}

/**
 * Reads BuildKit's plain progress: every line starts "#<n> " and belongs to
 * step n. The first such line names the step; "DONE 0.3s", "CACHED" and
 * "ERROR: …" end it; "0.123 text" is the step's own output.
 */
export function parseSteps(lines: string[]): Step[] {
  const steps = new Map<string, Step>();
  for (const line of lines) {
    const m = /^#(\d+) (.*)$/.exec(line);
    if (!m) continue;
    const [, id, rest] = m;
    // "#0 building with … instance" is the tool announcing itself, not a step.
    if (id === "0") continue;
    let s = steps.get(id);
    if (!s) {
      s = { id, name: rest, status: "running", time: "", logs: [] };
      steps.set(id, s);
      continue;
    }
    const done = /^DONE (\S+)/.exec(rest);
    if (done) {
      s.status = "done";
      s.time = done[1];
    } else if (rest === "CACHED") {
      s.status = "cached";
    } else if (rest.startsWith("ERROR")) {
      s.status = "error";
      s.logs.push(rest);
    } else if (rest !== s.name && rest !== "...") {
      s.logs.push(rest.replace(/^\d+\.\d+ /, ""));
    }
  }
  return [...steps.values()];
}

interface Current {
  key: string;
  tag: string;
  lines: string[];
  state: "running" | "ok" | "failed";
  error: string;
  seconds: number;
}

interface Preset {
  name: string;
  context: string;
  dockerfile: string;
  tag: string;
  args: string;
}

interface Past {
  tag: string;
  context: string;
  ok: boolean;
  seconds: number;
  at: number;
}

const stepLabel: Record<Step["status"], string> = { running: "진행 중", done: "완료", cached: "캐시 사용", error: "실패" };
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem("boxforge.build") ?? "{}");
  } catch {
    return {};
  }
})();

export default function Builds({ run, onRun, showCli }: { run: Run; onRun: (image: string) => void; showCli: (cmd: string) => void }) {
  const [cli, setCli] = useState<string | null>(null);
  const [missing, setMissing] = useState("");
  const [context, setContext] = useState<string>(saved.context ?? "");
  const [dockerfile, setDockerfile] = useState<string>(saved.dockerfile ?? "");
  const [tag, setTag] = useState<string>(saved.tag ?? "");
  const [args, setArgs] = useState<string>(saved.args ?? "");
  const [noCache, setNoCache] = useState(false);
  const [pull, setPull] = useState(false);
  const [current, setCurrent] = useState<Current | null>(null);
  const [past, setPast] = useState<Past[]>([]);
  const [raw, setRaw] = useState(false);
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ text: string; original: string; isNew: boolean } | null>(null);
  const [info, setInfo] = useState<BuildFolderInfo | null>(null);
  const [looked, setLooked] = useState(0);
  const [ignoring, setIgnoring] = useState<{ text: string; original: string; isNew: boolean } | null>(null);
  const [making, setMaking] = useState<{ kind: string; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [pruning, setPruning] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [preset, setPreset] = useState("");
  const [naming, setNaming] = useState<string | null>(null);
  const serial = useRef(0);
  const result = useRef<HTMLDivElement>(null);

  useEffect(() => {
    call<string>("DockerCLI").then(setCli, (e) => setMissing(e.message));
    call<string>("Setting", "build.presets").then(
      (raw) => {
        try {
          setPresets(JSON.parse(raw || "[]"));
        } catch {
          // An unreadable list is the same as none.
        }
      },
      () => {},
    );
  }, []);

  const keep = (list: Preset[]) => {
    setPresets(list);
    call("SetSetting", "build.presets", JSON.stringify(list)).catch(() => {});
  };

  const fill = (p: { context: string; dockerfile: string; tag: string; args: string }) => {
    setContext(p.context);
    setDockerfile(p.dockerfile);
    setTag(p.tag);
    setArgs(p.args);
    setNoCache(false);
    setPull(false);
  };

  // A clean slate: the form emptied and the last build's output put away.
  const startNew = () => {
    fill({ context: "", dockerfile: "", tag: "", args: "" });
    setPreset("");
    setCurrent(null);
    setNote("");
  };

  const choose = (name: string) => {
    setPreset(name);
    const p = presets.find((x) => x.name === name);
    if (p) {
      fill(p);
      setCurrent(null);
      setNote("");
    }
  };

  const savePreset = () => {
    const name = (naming ?? "").trim();
    setNaming(null);
    if (!name) return;
    keep([...presets.filter((p) => p.name !== name), { name, context, dockerfile, tag, args }].sort((a, b) => a.name.localeCompare(b.name)));
    setPreset(name);
    setNote(`"${name}" 설정을 저장했습니다. 다음에 목록에서 고르면 그대로 채워집니다.`);
  };

  const dropPreset = () => {
    keep(presets.filter((p) => p.name !== preset));
    setNote(`"${preset}" 설정을 지웠습니다. 폴더와 이미지는 그대로입니다.`);
    setPreset("");
  };

  useEffect(() => {
    try {
      localStorage.setItem("boxforge.build", JSON.stringify({ context, dockerfile, tag, args }));
    } catch {
      // Remembering the form is a convenience only.
    }
  }, [context, dockerfile, tag, args]);

  // What the folder holds: whether its Dockerfile is there, and what kind of project it is.
  useEffect(() => {
    const dir = context.trim();
    if (!dir) return setInfo(null);
    const t = setTimeout(() => {
      call<BuildFolderInfo>("BuildFolder", dir, dockerfile.trim()).then(setInfo, () => setInfo(null));
    }, 250);
    return () => clearTimeout(t);
  }, [context, dockerfile, looked]);

  const badName = tag.trim() !== "" && !/^[a-z0-9]([a-z0-9._\/-]*[a-z0-9])?(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?$/.test(tag.trim().replace(/^[^/]+\.[^/]+(:\d+)?\//, ""));
  const noDockerfile = !!info?.folder && !info.hasDockerfile;
  const noFolder = context.trim() !== "" && info !== null && !info.folder;
  const blocked = !context.trim() ? "먼저 ① 폴더를 고르세요." : noFolder ? "① 폴더를 찾지 못했습니다." : noDockerfile ? "② Dockerfile이 아직 없습니다." : badName ? "③ 이미지 이름을 고치세요." : "";

  const argList = args
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes("="));
  const command = [
    "docker build",
    tag.trim() && `-t ${shq(tag.trim())}`,
    dockerfile.trim() && `-f ${shq(dockerfile.trim())}`,
    ...argList.map((a) => `--build-arg ${shq(a)}`),
    noCache && "--no-cache",
    pull && "--pull",
    shq(context.trim() || "폴더"),
  ]
    .filter(Boolean)
    .join(" ");

  const steps = useMemo(() => parseSteps(current?.lines ?? []), [current?.lines]);
  const building = current?.state === "running";

  const build = async () => {
    if (!context.trim() || building || blocked) return;
    const key = `b${++serial.current}`;
    const started = Date.now();
    const name = tag.trim();
    setNote("");
    setOpenStep(null);
    setCurrent({ key, tag: name, lines: [], state: "running", error: "", seconds: 0 });
    // The progress shows below the form: bring it into sight.
    setTimeout(() => result.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    const off = on("build", (l: { key: string; line: string }) => {
      if (l.key === key) setCurrent((c) => (c && c.key === key ? { ...c, lines: c.lines.concat(l.line).slice(-5000) } : c));
    });
    let error = "";
    const ok = await run(command, async () => {
      try {
        await call("Build", { key, context: context.trim(), dockerfile: dockerfile.trim(), tag: name, args: argList, noCache, pull });
      } catch (e: any) {
        error = e.message;
        throw e;
      }
    });
    off();
    const seconds = Math.round((Date.now() - started) / 1000);
    setCurrent((c) => (c && c.key === key ? { ...c, state: ok ? "ok" : "failed", error, seconds } : c));
    setLooked((n) => n + 1);
    setPast((p) => [{ tag: name || "(이름 없음)", context: context.trim(), ok, seconds, at: Date.now() }, ...p].slice(0, 20));
  };

  const browse = async () => {
    const dir = await pick("folder", "빌드할 폴더 고르기", "PickFolder");
    if (dir) setContext(dir);
  };

  const edit = async () => {
    setNote("");
    try {
      const text = await call<string>("Dockerfile", context, dockerfile);
      setEditor({ text, original: text, isNew: false });
    } catch {
      // None yet: start one, which Save creates.
      const text = 'FROM alpine:3\n\n# 이미지에 넣을 파일과 실행할 명령을 적습니다.\nCMD ["echo", "hello"]\n';
      setEditor({ text, original: "", isNew: true });
    }
  };

  const save = async () => {
    if (!editor) return;
    const text = editor.text;
    setEditor(null);
    if (await run(`# ${dockerfile.trim() || "Dockerfile"} 저장`, () => call("SaveDockerfile", context, dockerfile, text))) {
      setNote("Dockerfile을 저장했습니다.");
      setLooked((n) => n + 1);
    }
  };

  // The folder's .dockerignore: what the build leaves out.
  const editIgnore = async () => {
    setNote("");
    try {
      const text = await call<string>("DockerIgnore", context);
      if (text || info?.ignore) setIgnoring({ text, original: text, isNew: false });
      else setIgnoring({ text: ignoreStarter(info), original: "", isNew: true });
    } catch (e: any) {
      setNote(e.message);
    }
  };

  const saveIgnore = async () => {
    if (!ignoring) return;
    const { text, isNew } = ignoring;
    setIgnoring(null);
    if (await run(`# .dockerignore ${isNew ? "만들기" : "저장"}`, () => call("SaveDockerIgnore", context, text))) {
      setNote(isNew ? ".dockerignore를 만들었습니다. 다음 빌드부터 적힌 파일은 Docker에 보내지 않습니다." : ".dockerignore를 저장했습니다.");
      setLooked((n) => n + 1);
    }
  };

  const startMaking = () => {
    const s0 = fitting(info);
    setMaking({ kind: s0.kind, text: s0.text(info ?? ({} as BuildFolderInfo)) });
  };

  const make = async () => {
    if (!making) return;
    const text = making.text;
    setMaking(null);
    if (await run(`# ${dockerfile.trim() || "Dockerfile"} 만들기`, () => call("SaveDockerfile", context, dockerfile, text))) {
      setNote('Dockerfile을 만들었습니다. 필요하면 "보기·편집"으로 고친 뒤 ③ 이름을 정하고 빌드하세요.');
      setLooked((n) => n + 1);
      if (!tag.trim()) setTag(nameFromFolder(context));
    }
  };

  const prune = async () => {
    setPruning(false);
    let summary = "";
    if (await run("docker builder prune -f", async () => (summary = await call<string>("PruneBuildCache")))) {
      setNote(`빌드 캐시를 지웠습니다. ${summary}`);
    }
  };

  return (
    <section>
      <header className="page-head">
        <h1>빌드</h1>
        {cli && <span className="muted">docker {cli}</span>}
        <span className="spacer" />
        <button disabled={!cli || building} onClick={() => setPruning(true)}>
          빌드 캐시 지우기
        </button>
      </header>
      <p className="lead">
        빌드는 내 폴더의 파일과 <code>Dockerfile</code>(만드는 순서를 적은 파일)로 이미지를 만드는 일입니다. 만든 이미지는 이미지 화면에 나타나고, 바로 컨테이너로 실행할 수 있습니다.
      </p>
      {missing && (
        <div className="banner" role="alert">
          <strong>이 PC에서 docker 명령을 찾지 못했습니다.</strong> 빌드는 docker 명령으로 하므로 지금은 할 수 없습니다.
        </div>
      )}
      {note && <Note onClose={() => setNote("")}>{note}</Note>}

      <form
        className="run-form build-form"
        onSubmit={(e) => {
          e.preventDefault();
          build();
        }}
      >
        <div className="preset-bar">
          <select aria-label="저장한 빌드 설정" value={preset} onChange={(e) => choose(e.target.value)}>
            <option value="">{presets.length ? "저장한 설정 고르기…" : "저장한 설정이 없습니다"}</option>
            {presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!context.trim() || building}
            title="지금 적은 폴더 · 이름 · 인자를 이름을 붙여 저장합니다"
            onClick={() => setNaming(preset || tag.trim().split(":")[0] || context.trim().split(/[\\/]/).filter(Boolean).pop() || "")}
          >
            설정 저장
          </button>
          {preset && (
            <button type="button" disabled={building} onClick={dropPreset}>
              저장한 설정 지우기
            </button>
          )}
          <span className="spacer" />
          <button type="button" disabled={building} title="입력한 내용과 아래 결과를 모두 비웁니다" onClick={startNew}>
            새 빌드
          </button>
        </div>

        <ol className="build-steps">
          <li className={"bstep" + (info?.folder ? " done" : "")} data-testid="bstep-folder">
            <span className="bnum">1</span>
            <div className="bbody">
              <h3>폴더 고르기</h3>
              <p className="help">이미지로 만들 프로그램의 파일이 든 폴더입니다. 빌드는 이 폴더 안의 파일만 쓸 수 있습니다.</p>
              <div className="pair">
                <input placeholder="예: C:\projects\myapp" aria-label="빌드할 폴더" value={context} onChange={(e) => setContext(e.target.value)} />
                <button type="button" onClick={browse}>
                  찾아보기
                </button>
              </div>
              {noFolder && <p className="warn">이 경로에서 폴더를 찾지 못했습니다. 경로를 확인하거나 "찾아보기"로 고르세요.</p>}
              {info?.folder && (
                <p className="muted folder-files" data-testid="folder-files">
                  {info.files?.length ? `안에 든 것: ${info.files.join(", ")}${info.more ? ` 외 ${info.more}개` : ""}` : "빈 폴더입니다."}
                </p>
              )}
            </div>
          </li>

          <li className={"bstep" + (info?.hasDockerfile ? " done" : noDockerfile ? " todo" : "")} data-testid="bstep-dockerfile">
            <span className="bnum">2</span>
            <div className="bbody">
              <h3>Dockerfile 준비</h3>
              <p className="help">Dockerfile은 이미지를 만드는 순서를 적은 글 파일입니다: 무엇에서 시작해(FROM) 어떤 파일을 넣고(COPY) 무엇을 설치해(RUN) 시작할 때 무엇을 실행할지(CMD).</p>
              {!info?.folder ? (
                <p className="muted">먼저 ① 폴더를 고르세요.</p>
              ) : info.hasDockerfile ? (
                <div className="bstate ok" data-testid="dockerfile-ok">
                  <span>
                    <strong>Dockerfile이 있습니다.</strong>
                    <span className="sub">{info.dockerfile}</span>
                  </span>
                  <button type="button" onClick={edit}>
                    보기·편집
                  </button>
                </div>
              ) : (
                <div className="bstate missing" data-testid="dockerfile-missing">
                  <span>
                    <strong>이 폴더에는 Dockerfile이 없습니다.</strong>
                    <span className="sub">
                      {info.kind
                        ? `폴더를 살펴보니 ${fitting(info).title} 프로젝트로 보입니다. 그에 맞는 Dockerfile을 만들어 드립니다.`
                        : "프로젝트 종류에 맞는 예시를 골라 Dockerfile을 만들 수 있습니다."}
                    </span>
                  </span>
                  <button type="button" className="primary" onClick={startMaking}>
                    Dockerfile 만들기
                  </button>
                </div>
              )}
              {info?.folder && (
                <div className={"bstate ignore" + (info.ignore ? " ok" : "")} data-testid={info.ignore ? "dockerignore-ok" : "dockerignore-missing"}>
                  <span>
                    <strong>{info.ignore ? ".dockerignore가 있습니다." : ".dockerignore가 없습니다(선택)."}</strong>
                    <span className="sub">
                      {info.ignore
                        ? "빌드할 때 여기 적힌 파일과 폴더는 Docker에 보내지 않습니다."
                        : "빌드할 때 보내지 않을 파일(.git, node_modules, 비밀 값 등)을 적어 두면 빌드가 빨라지고 이미지에 엉뚱한 파일이 들어가지 않습니다."}
                    </span>
                  </span>
                  <button type="button" onClick={editIgnore}>
                    {info.ignore ? "보기·편집" : ".dockerignore 만들기"}
                  </button>
                </div>
              )}
              <details className="bmore" open={!!dockerfile.trim()}>
                <summary>이름이 다른 Dockerfile 쓰기</summary>
                <input placeholder="비워 두면 폴더 안의 Dockerfile (예: docker/Dockerfile.prod)" aria-label="Dockerfile 경로" value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} />
              </details>
            </div>
          </li>

          <li className={"bstep" + (tag.trim() && !badName ? " done" : "")} data-testid="bstep-name">
            <span className="bnum">3</span>
            <div className="bbody">
              <h3>이미지 이름 정하기</h3>
              <p className="help">만든 이미지를 부를 이름입니다. "이름:버전" 꼴로, 영어 소문자 · 숫자 · - · _ 를 씁니다(예: myapp:1.0). 비우면 이름 없는 이미지가 됩니다.</p>
              <div className="pair">
                <input placeholder={nameFromFolder(context) || "예: myapp:1.0"} aria-label="이미지 이름" value={tag} onChange={(e) => setTag(e.target.value)} />
                {!tag.trim() && nameFromFolder(context) && (
                  <button type="button" onClick={() => setTag(nameFromFolder(context))}>
                    {`${nameFromFolder(context)} 쓰기`}
                  </button>
                )}
              </div>
              {badName && <p className="warn">이미지 이름에는 영어 소문자 · 숫자 · - · _ · . 만 쓸 수 있습니다. 대문자나 빈칸은 안 됩니다.</p>}
            </div>
          </li>

          <li className={"bstep" + (current?.state === "ok" ? " done" : "")} data-testid="bstep-build">
            <span className="bnum">4</span>
            <div className="bbody">
              <h3>빌드</h3>
              <p className="help">Dockerfile의 순서대로 이미지를 만듭니다. 처음에는 기반 이미지를 받느라 몇 분 걸릴 수 있고, 다음부터는 바뀐 단계만 다시 해서 빠릅니다.</p>
              <details>
                <summary>더 많은 설정</summary>
                <label>
                  빌드 인자
                  <textarea rows={3} placeholder={"한 줄에 하나씩, 이름=값\n예: VERSION=1.2.3"} aria-label="빌드 인자" value={args} onChange={(e) => setArgs(e.target.value)} />
                  <span className="help">Dockerfile의 ARG에 넘기는 값입니다.</span>
                </label>
                <label className="check">
                  <input type="checkbox" checked={noCache} onChange={(e) => setNoCache(e.target.checked)} />
                  캐시를 쓰지 않고 모든 단계를 다시 실행
                </label>
                <label className="check">
                  <input type="checkbox" checked={pull} onChange={(e) => setPull(e.target.checked)} />
                  기반 이미지의 새 버전이 있는지 확인
                </label>
              </details>
              <div className="cli-preview">
                <span className="muted">같은 일을 하는 명령</span>
                <code data-testid="build-cli">{command}</code>
              </div>
              <div className="dialog-actions">
                {blocked && !building && (
                  <span className="muted" data-testid="build-blocked">
                    {blocked}
                  </span>
                )}
                {building && (
                  <button type="button" onClick={() => current && call("CancelBuild", current.key)}>
                    취소
                  </button>
                )}
                <button className="primary" type="submit" disabled={!cli || !!blocked || building}>
                  {building ? "빌드하는 중…" : "빌드"}
                </button>
              </div>
            </div>
          </li>
        </ol>
      </form>

      {current && (
        <div className="console" data-testid="build-result" ref={result}>
          <div className="console-head">
            <strong>
              {current.state === "running" && "빌드하는 중…"}
              {current.state === "ok" && `빌드 성공 · ${current.seconds}초`}
              {current.state === "failed" && `빌드 실패 · ${current.seconds}초`}
            </strong>
            <span>
              <button className="link" onClick={() => setRaw(!raw)}>
                {raw ? "단계로 보기" : "전체 출력 보기"}
              </button>
              {!building && (
                <button className="link" onClick={() => setCurrent(null)}>
                  결과 지우기
                </button>
              )}
            </span>
          </div>
          {current.state === "failed" && (
            <div className="note-box build-fail" role="alert">
              {buildHint(current.error, current.lines) && <strong data-testid="build-hint">{buildHint(current.error, current.lines)}</strong>}
              <span className="sub">{current.error}</span>
            </div>
          )}
          {current.state === "ok" && (
            <div className="note-box build-next" data-testid="build-next">
              <span>
                <strong>{current.tag ? `이미지 ${current.tag}을(를) 만들었습니다.` : "이름 없는 이미지를 만들었습니다."}</strong>
                <span className="sub">
                  다음 단계: 이 이미지로 컨테이너를 실행하세요. 프로그램이 웹 서버라면 실행 창의 "포트" 칸에서 Dockerfile의 EXPOSE 포트를 PC의 포트에 이어 주면 브라우저로 열 수 있습니다. 만든 이미지는
                  이미지 화면에도 있습니다.
                </span>
              </span>
              {current.tag && (
                <button type="button" className="primary" onClick={() => onRun(current.tag)}>
                  컨테이너로 실행
                </button>
              )}
            </div>
          )}
          {raw || steps.length === 0 ? (
            <pre className="log-box">{current.lines.length ? current.lines.join("\n") : "…"}</pre>
          ) : (
            <ol className="steps">
              {steps.map((s) => (
                <li key={s.id} className={"step " + s.status} data-testid={`step-${s.id}`}>
                  <button className="step-head" aria-expanded={openStep === s.id} disabled={s.logs.length === 0} onClick={() => setOpenStep(openStep === s.id ? null : s.id)}>
                    <span className="dot" />
                    <span className={"step-name" + (s.name.startsWith("[internal]") ? " muted" : "")}>{s.name}</span>
                    <span className="muted step-meta">
                      {stepLabel[s.status]}
                      {s.time && ` · ${s.time}`}
                      {s.logs.length > 0 && ` · 출력 ${s.logs.length}줄`}
                    </span>
                  </button>
                  {(openStep === s.id || s.status === "error") && s.logs.length > 0 && <pre className="log-box">{s.logs.join("\n")}</pre>}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {past.length > 0 && (
        <>
          <h2 className="section">이번에 한 빌드</h2>
          <table className="grid">
            <tbody>
              {past.map((b) => (
                <tr key={b.at}>
                  <td>
                    <span className={"state " + (b.ok ? "running" : "failed")}>
                      <span className="dot" />
                      {b.ok ? "성공" : "실패"}
                    </span>
                  </td>
                  <td>
                    <strong>{b.tag}</strong>
                    <span className="sub">{b.context}</span>
                  </td>
                  <td className="muted nowrap">{b.seconds}초</td>
                  <td className="muted nowrap">{new Date(b.at).toLocaleTimeString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {editor && (
        <Dialog title={editor.isNew ? "새 Dockerfile" : dockerfile.trim() || "Dockerfile"} onClose={() => setEditor(null)} wide resizable>
          {editor.isNew && <p className="muted">이 폴더에는 아직 Dockerfile이 없습니다. 아래는 시작용 예시이고, 저장하면 파일이 만들어집니다.</p>}
          <DockerfileEditor showCli={showCli} label="Dockerfile 내용" value={editor.text} onChange={(text) => setEditor({ ...editor, text })} />
          <div className="dialog-actions">
            <button onClick={() => setEditor(null)}>닫기</button>
            <button className="primary" disabled={editor.text === editor.original} onClick={save}>
              저장
            </button>
          </div>
        </Dialog>
      )}

      {ignoring && (
        <Dialog title={ignoring.isNew ? "새 .dockerignore" : ".dockerignore"} onClose={() => setIgnoring(null)} wide resizable>
          <p className="muted">
            {ignoring.isNew
              ? "이 폴더에는 아직 .dockerignore가 없습니다. 아래는 프로젝트에 맞춘 예시이고, 만들면 파일이 생깁니다. 필요 없는 줄은 지우고 더할 것은 적으세요."
              : '한 줄에 하나씩, 빌드할 때 보내지 않을 파일이나 폴더를 적습니다. # 로 시작하면 설명, 앞에 ! 를 붙이면 "그래도 넣기"입니다.'}
          </p>
          <CodeEditor lang="ignore" className="editor" aria-label=".dockerignore 내용" value={ignoring.text} onChange={(text) => setIgnoring({ ...ignoring, text })} />
          <p className="muted sub">{`저장할 곳: ${context.trim().replace(/[\\/]+$/, "")}${context.includes("\\") ? "\\" : "/"}.dockerignore`}</p>
          <div className="dialog-actions">
            <button type="button" onClick={() => setIgnoring(null)}>
              닫기
            </button>
            <button type="button" className="primary" disabled={!ignoring.isNew && ignoring.text === ignoring.original} onClick={saveIgnore}>
              {ignoring.isNew ? "만들기" : "저장"}
            </button>
          </div>
        </Dialog>
      )}

      {making && (
        <Dialog title="Dockerfile 만들기" onClose={() => setMaking(null)} wide resizable>
          <p className="muted">프로젝트 종류를 고르면 그에 맞는 Dockerfile 예시가 채워집니다. 줄마다 설명이 있으니 읽어 보고 필요하면 고친 뒤 만드세요.</p>
          <div className="starter-list" role="radiogroup" aria-label="프로젝트 종류">
            {starters.map((st) => (
              <button
                type="button"
                key={st.kind || "plain"}
                role="radio"
                aria-checked={making.kind === st.kind}
                className={"starter" + (making.kind === st.kind ? " on" : "")}
                onClick={() => setMaking({ kind: st.kind, text: st.text(info ?? ({} as BuildFolderInfo)) })}
              >
                <strong>
                  {st.title}
                  {info?.kind === st.kind && st.kind && <span className="pill tag-inline">추천</span>}
                </strong>
                <span className="sub">{st.about}</span>
              </button>
            ))}
          </div>
          <DockerfileEditor showCli={showCli} label="새 Dockerfile 내용" value={making.text} onChange={(text) => setMaking({ ...making, text })} />
          <p className="muted sub">{`저장할 곳: ${info?.dockerfile ?? ""}`}</p>
          <div className="dialog-actions">
            <button type="button" onClick={() => setMaking(null)}>
              취소
            </button>
            <button type="button" className="primary" disabled={!making.text.trim()} onClick={make}>
              만들기
            </button>
          </div>
        </Dialog>
      )}

      {naming !== null && (
        <Dialog title="빌드 설정 저장" onClose={() => setNaming(null)}>
          <p>지금 적은 폴더, 이미지 이름, Dockerfile, 빌드 인자를 저장합니다. 같은 이름이 있으면 덮어씁니다.</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              savePreset();
            }}
          >
            <input autoFocus className="field" aria-label="설정 이름" placeholder="예: myapp" value={naming} onChange={(e) => setNaming(e.target.value)} />
            <div className="dialog-actions">
              <button type="button" onClick={() => setNaming(null)}>
                취소
              </button>
              <button className="primary" type="submit" disabled={!naming.trim()}>
                저장
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {pruning && (
        <Dialog title="빌드 캐시 지우기" onClose={() => setPruning(false)}>
          <p>빌드를 빠르게 하려고 저장해 둔 중간 결과를 지웁니다. 디스크 공간이 늘지만, 다음 빌드는 처음부터 다시 하므로 오래 걸립니다. 이미 만든 이미지는 그대로입니다.</p>
          <div className="dialog-actions">
            <button onClick={() => setPruning(false)}>취소</button>
            <button className="danger solid" onClick={prune}>
              지우기
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
