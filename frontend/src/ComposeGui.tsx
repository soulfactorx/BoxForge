import { forwardRef, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EnvLines } from "./EnvPaste";
import { call } from "./bridge";
import { CodeEditor } from "./CodeEditor";
import { ImagePicker } from "./ImagePicker";

/**
 * A compose file as cards, one per service, with plain fields. The text is
 * the source: the cards are read from it (ComposeOutlineOf), and a change on
 * a card is written into the text by the app (ComposeEdit), which keeps the
 * file's comments and the settings the cards don't show.
 */

export interface Svc {
  op: string;
  name: string;
  image: string;
  ports: string[];
  environment: string[];
  volumes: string[];
  restart: string;
  dependsOn: string[];
  locked: string[];
  build: boolean;
  buildContext?: string;
  command?: string;
  containerName?: string;
  networks?: string[];
  /** Left off when the project is brought up, started by hand (its profile is "manual"). */
  manual?: boolean;
  extra?: string[];
}

export interface Outline {
  services: Svc[];
  volumes: string[];
  networks: string[];
}

const restarts: [string, string][] = [
  ["", "다시 시작하지 않음"],
  ["unless-stopped", "멈추지 않는 한 항상 (추천)"],
  ["always", "항상"],
  ["on-failure", "오류로 끝났을 때만"],
];

function Row(props: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="df-field">
      <span className="df-label">{props.label}</span>
      <div className="df-input">
        {props.children}
        {props.help && <span className="help">{props.help}</span>}
      </div>
    </div>
  );
}

/** A list edited one entry a line, each with its own box. */
function Rows(props: { label: string; help: string; placeholder: string; values: string[]; list?: string; locked: boolean; pair?: string; onChange: (v: string[]) => void }) {
  if (props.locked)
    return (
      <Row label={props.label}>
        <span className="help">{`${props.values.join(", ") || "-"} · 긴 형식으로 적혀 있어 "compose.yaml 글" 탭에서 고칩니다. 다른 칸을 고쳐도 그대로 둡니다.`}</span>
      </Row>
    );
  const vals = props.values;
  const set = (i: number, v: string) => props.onChange(vals.map((x, n) => (n === i ? v : x)));
  return (
    <Row label={props.label} help={props.help}>
      {vals.map((v, i) => {
        const [k, ...rest] = props.pair ? v.split(props.pair) : [v];
        return (
          <div className="df-pair" key={i}>
            {props.pair ? (
              <>
                <input aria-label={`${props.label} ${i + 1} 이름`} placeholder="이름" spellCheck={false} value={k} onChange={(e) => set(i, e.target.value + props.pair + rest.join(props.pair))} />
                <span className="cg-eq">{props.pair}</span>
                <input aria-label={`${props.label} ${i + 1} 값`} placeholder="값" spellCheck={false} value={rest.join(props.pair)} onChange={(e) => set(i, k + props.pair + e.target.value)} />
              </>
            ) : (
              <input aria-label={`${props.label} ${i + 1}`} placeholder={props.placeholder} list={props.list} spellCheck={false} value={v} onChange={(e) => set(i, e.target.value)} />
            )}
            <button type="button" className="df-btn" aria-label={`${props.label} ${i + 1} 빼기`} title="빼기" onClick={() => props.onChange(vals.filter((_, n) => n !== i))}>
              ✕
            </button>
          </div>
        );
      })}
      <div>
        <button type="button" className="link" onClick={() => props.onChange([...vals, props.pair ? props.pair : ""])}>
          {`+ ${props.label} 추가`}
        </button>
      </div>
      {props.pair === "=" && <EnvLines values={vals} onChange={props.onChange} />}
    </Row>
  );
}

function Card(props: { s: Svc; others: Svc[]; outline: Outline; error: string; open: boolean; onToggle: () => void; onChange: (s: Svc) => void; onRemove: () => void; onFind: () => void }) {
  const { s } = props;
  const [confirming, setConfirming] = useState(false);
  const locked = (k: string) => s.locked.includes(k);
  const from = s.image || (s.buildContext ? `빌드: ${s.buildContext}` : "");
  const ports = s.ports.filter(Boolean);
  const set = (k: keyof Svc, v: unknown) => props.onChange({ ...s, [k]: v });
  return (
    <li className="df-step cg-svc" data-testid="cg-svc" aria-label={`${s.name} 서비스`}>
      <div className="df-head">
        <button type="button" className="link cg-toggle" aria-expanded={props.open} onClick={props.onToggle}>
          <span aria-hidden="true">{props.open ? "▾" : "▸"}</span> <strong>{s.name}</strong>
        </button>
        <span className="spacer" />
        {confirming ? (
          <>
            <span className="warn sub">파일에서 이 서비스를 뺍니다(적용하면 컨테이너도 사라집니다).</span>
            <button type="button" className="danger" onClick={props.onRemove}>
              빼기
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              취소
            </button>
          </>
        ) : (
          <button type="button" className="df-btn" aria-label={`${s.name} 서비스 빼기`} title="이 서비스 빼기" onClick={() => setConfirming(true)}>
            ✕
          </button>
        )}
      </div>
      {(from || s.manual || ports.length > 0) && (
        <div className="cg-sum muted sub">
          {from && <code>{from}</code>}
          {s.manual && <span className="cg-manual">수동으로만 켜기</span>}
          {ports.length > 0 && <span>{`포트 ${ports.join(", ")}`}</span>}
        </div>
      )}
      {props.open && (
        <div className="df-fields">
          <Row
            label="이미지"
            help={s.build || s.buildContext ? "빌드할 폴더가 있으면 그 결과에 이 이름을 붙입니다. 비워도 됩니다." : "실행할 이미지:버전. 찾기로 Docker Hub · 내 PC · 레지스트리에서 고를 수 있습니다."}
          >
            <div className="df-pair">
              <input aria-label="이미지" placeholder="예: postgres:16" spellCheck={false} value={s.image} onChange={(e) => set("image", e.target.value)} />
              <button type="button" onClick={props.onFind}>
                찾기
              </button>
            </div>
          </Row>
          <Row label="빌드할 폴더 (선택)" help="이미지를 받지 않고 이 폴더의 Dockerfile로 만들 때. compose 파일 기준 경로입니다.">
            <input aria-label="빌드할 폴더" placeholder="예: ./web" spellCheck={false} value={s.buildContext ?? ""} onChange={(e) => set("buildContext", e.target.value)} />
          </Row>
          <Row label="실행 명령 (선택)" help={locked("command") ? '긴 형식이라 "compose.yaml 글" 탭에서 고칩니다.' : "비우면 이미지의 시작 명령을 씁니다."}>
            <input aria-label="실행 명령" disabled={locked("command")} placeholder="예: npm run start" spellCheck={false} value={s.command ?? ""} onChange={(e) => set("command", e.target.value)} />
          </Row>
          <Rows
            label="포트"
            help="내 PC 포트:컨테이너 포트. 브라우저에서 localhost:내 PC 포트로 엽니다."
            placeholder="예: 8080:80"
            values={s.ports}
            locked={locked("ports")}
            onChange={(v) => set("ports", v)}
          />
          <Rows
            label="환경 변수"
            help="프로그램이 읽는 설정 값입니다(예: 비밀번호, 모드)."
            placeholder=""
            pair="="
            values={s.environment}
            locked={locked("environment")}
            onChange={(v) => set("environment", v)}
          />
          <Rows
            label="저장 공간"
            help="볼륨 이름:컨테이너 안 경로, 또는 ./폴더:컨테이너 안 경로. 새 볼륨 이름은 파일 맨 아래 volumes에 저절로 적힙니다."
            placeholder="예: data:/var/lib/postgresql/data"
            list="cg-volumes"
            values={s.volumes}
            locked={locked("volumes")}
            onChange={(v) => set("volumes", v)}
          />
          <Rows
            label="네트워크"
            help="같은 네트워크의 서비스끼리 이름으로 접속합니다. 비우면 프로젝트 기본 네트워크입니다."
            placeholder="예: back"
            list="cg-networks"
            values={s.networks ?? []}
            locked={locked("networks")}
            onChange={(v) => set("networks", v)}
          />
          <Row label="꺼졌을 때">
            <select aria-label="꺼졌을 때" value={s.restart} onChange={(e) => set("restart", e.target.value)}>
              {restarts.map(([v, t]) => (
                <option key={v} value={v}>
                  {t}
                </option>
              ))}
              {s.restart && !restarts.some(([v]) => v === s.restart) && <option value={s.restart}>{s.restart}</option>}
            </select>
          </Row>
          <Row label="켜는 방식" help={locked("profiles") ? '다른 이름의 profiles가 적혀 있어 "compose.yaml 글" 탭에서 고칩니다.' : "번갈아 쓰거나 가끔만 쓰는 서비스에 고릅니다. 프로젝트를 올리면 컨테이너를 만들어만 두고, 필요할 때 목록에서 시작을 누르면 켜집니다. 같은 포트를 쓰는 서비스는 한쪽을 멈춘 뒤 켜세요."}>
            <div className="cg-checks one">
              <label>
                <input type="checkbox" disabled={locked("profiles")} checked={!!s.manual} onChange={(e) => set("manual", e.target.checked)} />
                <span>수동으로만 켜기 (올릴 때 켜지 않음)</span>
              </label>
            </div>
          </Row>
          {props.others.length > 0 && (
            <Row label="먼저 켤 서비스" help={locked("depends_on") ? '긴 형식이라 "compose.yaml 글" 탭에서 고칩니다.' : "이 서비스보다 먼저 켜져 있어야 하는 서비스입니다(예: 앱보다 DB 먼저)."}>
              <div className="cg-checks">
                {props.others.map(({ name: o, manual }) => (
                  <label key={o} title={manual && !s.manual ? "수동으로만 켜는 서비스라 먼저 켤 서비스로 고를 수 없습니다." : undefined}>
                    <input
                      type="checkbox"
                      disabled={locked("depends_on") || (manual && !s.manual)}
                      checked={s.dependsOn.includes(o)}
                      onChange={(e) => set("dependsOn", e.target.checked ? [...s.dependsOn, o] : s.dependsOn.filter((d) => d !== o))}
                    />
                    <span>{o}</span>
                  </label>
                ))}
              </div>
            </Row>
          )}
          <Row label="컨테이너 이름 (선택)" help="비우면 프로젝트 이름-서비스-번호로 붙습니다. 정하면 같은 이름을 두 번 쓸 수 없습니다.">
            <input aria-label="컨테이너 이름" placeholder="예: shop-db" spellCheck={false} value={s.containerName ?? ""} onChange={(e) => set("containerName", e.target.value)} />
          </Row>
          {(s.extra ?? []).length > 0 && (
            <Row label="다른 설정">
              <span className="help">{`${(s.extra ?? []).join(", ")} · 여기서는 보이지 않는 설정입니다. 그대로 두며, "compose.yaml 글" 탭에서 고칠 수 있습니다.`}</span>
            </Row>
          )}
        </div>
      )}
      {props.error && (
        <p className="warn" role="alert">
          {props.error}
        </p>
      )}
    </li>
  );
}

/** The cards. */
export function ComposeGui({ text, onChange, showCli }: { text: string; onChange: (text: string) => void; showCli: (cmd: string) => void }) {
  const [outline, setOutline] = useState<Outline | null>(null);
  const [problem, setProblem] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [finding, setFinding] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ name: string; image: string; build: string; error: string } | null>(null);
  const mine = useRef<string | null>(null);
  const latest = useRef(text);
  const serial = useRef(0);
  latest.current = text;

  // Read again when the text changed from elsewhere (the text tab, a starter).
  // At once: later, a newer change of the cards' own could be undone.
  useLayoutEffect(() => {
    if (text === mine.current) return;
    mine.current = text;
    call<Outline>("ComposeOutlineOf", text).then(
      (o) => {
        setProblem("");
        setOutline(o);
        // Services seen for the first time open when there are few of them.
        setOpen((before) => ({ ...Object.fromEntries(o.services.map((s, i) => [s.name, o.services.length <= 3 || i === 0])), ...before }));
      },
      (e) => setProblem(e.message),
    );
  }, [text]);

  const write = async (edit: Svc, key: string) => {
    const n = ++serial.current;
    try {
      const t = await call<string>("ComposeEdit", latest.current, edit);
      if (n !== serial.current) return t;
      mine.current = t;
      onChange(t);
      setErrors((e) => ({ ...e, [key]: "" }));
      // Volumes and networks a service now uses are declared at the top.
      call<Outline>("ComposeOutlineOf", t).then(
        (o) => setOutline((cur) => (cur ? { ...cur, volumes: o.volumes, networks: o.networks } : cur)),
        () => {},
      );
      return t;
    } catch (e: any) {
      setErrors((x) => ({ ...x, [key]: e.message }));
      return null;
    }
  };

  const change = (s: Svc) => {
    if (!outline) return;
    const turned = outline.services.find((x) => x.name === s.name)?.manual !== s.manual;
    setOutline({ ...outline, services: outline.services.map((x) => (x.name === s.name ? s : x)) });
    // Rows still being filled in are not written yet.
    write({ ...s, op: "set", environment: s.environment.filter((v) => v.split("=")[0].trim()), networks: (s.networks ?? []).filter((v) => v.trim()) }, s.name).then((t) => {
      // One that comes up by itself no longer waits for one that doesn't: read what became of the others.
      if (turned && t !== null)
        call<Outline>("ComposeOutlineOf", t).then(
          (o) => t === latest.current && setOutline(o),
          () => {},
        );
    });
  };

  const remove = async (s: Svc) => {
    if (!outline) return;
    const t = await write({ ...s, op: "remove" }, s.name);
    if (t !== null) setOutline({ ...outline, services: outline.services.filter((x) => x.name !== s.name).map((x) => ({ ...x, dependsOn: x.dependsOn.filter((d) => d !== s.name) })) });
  };

  const add = async () => {
    if (!adding || !outline) return;
    const name = adding.name.trim();
    const s: Svc = {
      op: "add",
      name,
      image: adding.image.trim(),
      ports: [],
      environment: [],
      volumes: [],
      restart: "unless-stopped",
      dependsOn: [],
      locked: [],
      build: !!adding.build.trim(),
      buildContext: adding.build.trim() || undefined,
    };
    try {
      const t = await call<string>("ComposeEdit", latest.current, s);
      mine.current = t;
      onChange(t);
      setOutline({ ...outline, services: [...outline.services, { ...s, op: "set", buildContext: adding.build.trim(), command: "", containerName: "", networks: [] }] });
      setOpen((o) => ({ ...o, [name]: true }));
      setAdding(null);
    } catch (e: any) {
      setAdding({ ...adding, error: e.message });
    }
  };

  if (problem)
    return (
      <div className="df-gui" data-testid="cg" onKeyDown={enterStays}>
        <p className="warn" role="alert">{`글이 compose 파일로 읽히지 않아 카드로 보여 줄 수 없습니다: ${problem}. "compose.yaml 글" 탭에서 고치세요.`}</p>
      </div>
    );
  if (!outline) return <p className="muted">읽는 중…</p>;
  const names = outline.services.map((s) => s.name);
  const usedVolumes = [...new Set([...outline.volumes, ...outline.services.flatMap((s) => s.volumes.map((v) => v.split(":")[0]).filter((v) => /^[A-Za-z0-9][\w.-]*$/.test(v)))])];
  const usedNetworks = [...new Set([...outline.networks, ...outline.services.flatMap((s) => s.networks ?? [])])];

  return (
    <div className="df-gui" data-testid="cg" onKeyDown={enterStays}>
      <datalist id="cg-volumes">
        {usedVolumes.map((v) => (
          <option key={v} value={`${v}:`} />
        ))}
      </datalist>
      <datalist id="cg-networks">
        {usedNetworks.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      {outline.services.length === 0 && <p className="muted">아직 서비스가 없습니다. 아래 "서비스 추가"로 시작하세요.</p>}
      <ol className="df-steps">
        {outline.services.map((s) => (
          <Card
            key={s.name}
            s={s}
            outline={outline}
            others={outline.services.filter((o) => o.name !== s.name)}
            error={errors[s.name] ?? ""}
            open={!!open[s.name]}
            onToggle={() => setOpen({ ...open, [s.name]: !open[s.name] })}
            onChange={change}
            onRemove={() => remove(s)}
            onFind={() => setFinding(s.name)}
          />
        ))}
      </ol>
      {(outline.volumes.length > 0 || outline.networks.length > 0) && (
        <p className="muted sub cg-top">
          {outline.volumes.length > 0 && `볼륨: ${outline.volumes.join(", ")}`}
          {outline.volumes.length > 0 && outline.networks.length > 0 && " · "}
          {outline.networks.length > 0 && `네트워크: ${outline.networks.join(", ")}`}
        </p>
      )}
      <div className="df-add">
        {adding ? (
          <div className="df-step cg-add" role="group" aria-label="새 서비스">
            <div className="df-fields">
              <Row label="서비스 이름" help="다른 서비스가 이 이름으로 접속합니다(예: db:5432). 영문 · 숫자 · 점 · 밑줄 · 하이픈.">
                <input autoFocus aria-label="새 서비스 이름" placeholder="예: db" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value, error: "" })} />
              </Row>
              <Row label="이미지">
                <div className="df-pair">
                  <input aria-label="새 서비스 이미지" placeholder="예: postgres:16" value={adding.image} onChange={(e) => setAdding({ ...adding, image: e.target.value, error: "" })} />
                  <button type="button" onClick={() => setFinding("\u0000new")}>
                    찾기
                  </button>
                </div>
              </Row>
              <Row label="또는 빌드할 폴더" help="이미지 대신 이 폴더의 Dockerfile로 만들 때.">
                <input aria-label="새 서비스 빌드할 폴더" placeholder="예: ./api" value={adding.build} onChange={(e) => setAdding({ ...adding, build: e.target.value, error: "" })} />
              </Row>
            </div>
            {adding.error && (
              <p className="warn" role="alert">
                {adding.error}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" onClick={() => setAdding(null)}>
                취소
              </button>
              <button type="button" className="primary" disabled={!adding.name.trim() || (!adding.image.trim() && !adding.build.trim()) || names.includes(adding.name.trim())} onClick={add}>
                추가
              </button>
            </div>
            {names.includes(adding.name.trim()) && <p className="warn">같은 이름의 서비스가 이미 있습니다.</p>}
          </div>
        ) : (
          <button type="button" className="primary" onClick={() => setAdding({ name: "", image: "", build: "", error: "" })}>
            + 서비스 추가
          </button>
        )}
      </div>
      {finding !== null && (
        <ImagePicker
          purpose="service"
          value={finding === "\u0000new" ? (adding?.image ?? "") : (outline.services.find((s) => s.name === finding)?.image ?? "")}
          showCli={showCli}
          onPick={(ref) => {
            if (finding === "\u0000new") setAdding((a) => (a ? { ...a, image: ref, error: "" } : a));
            else {
              const s = outline.services.find((x) => x.name === finding);
              if (s) change({ ...s, image: ref });
            }
          }}
          onClose={() => setFinding(null)}
        />
      )}
    </div>
  );
}

const modeKey = "bf.composeMode";

/** A compose file editor: the cards, or the text, switched by a tab. */
export const ComposeEditor = forwardRef<
  HTMLTextAreaElement,
  { label: string; value: string; onChange: (text: string) => void; showCli: (cmd: string) => void; initial?: "gui" | "text"; style?: React.CSSProperties; className?: string }
>(function ComposeEditor({ label, value, onChange, showCli, initial = "gui", style, className }, ref) {
  const [mode, setMode] = useState<"gui" | "text">(() => {
    try {
      const m = localStorage.getItem(modeKey);
      return m === "gui" || m === "text" ? m : initial;
    } catch {
      return initial;
    }
  });
  const pick = (m: "gui" | "text") => {
    setMode(m);
    try {
      localStorage.setItem(modeKey, m);
    } catch {
      // Remembering the tab is a convenience only.
    }
  };
  return (
    <div className="df-edit">
      <div className="df-tabs" role="tablist" aria-label="편집 방식">
        <button type="button" role="tab" aria-selected={mode === "gui"} className={mode === "gui" ? "on" : ""} onClick={() => pick("gui")}>
          쉬운 편집
        </button>
        <button type="button" role="tab" aria-selected={mode === "text"} className={mode === "text" ? "on" : ""} onClick={() => pick("text")}>
          compose.yaml 글
        </button>
        <span className="muted sub">
          {mode === "gui" ? '서비스를 카드로 고칩니다. 바꾼 내용은 "compose.yaml 글"에서 바로 확인할 수 있습니다.' : '글로 직접 고칩니다. 고친 내용은 "쉬운 편집"에도 그대로 보입니다.'}
        </span>
      </div>
      {mode === "gui" ? (
        <ComposeGui text={value} onChange={onChange} showCli={showCli} />
      ) : (
        <CodeEditor ref={ref} className={className ?? "editor"} aria-label={label} value={value} onChange={onChange} style={style} />
      )}
    </div>
  );
});

/** Enter in a card's box stays there: inside a form it would submit the whole form. */
function enterStays(e: React.KeyboardEvent) {
  const t = e.target as HTMLElement;
  // A form of the cards' own (the image picker's search) still takes it.
  const form = t.closest("form");
  if (e.key === "Enter" && t.tagName === "INPUT" && !(form && e.currentTarget.contains(form))) e.preventDefault();
}
