import { useEffect, useRef, useState } from "react";
import { CodeEditor, highlightDockerfile } from "./CodeEditor";

/**
 * A Dockerfile made of cards: one per instruction, with plain fields and a
 * line on what it does. The text stays the source: the cards are read from
 * it, and what is changed on a card is written back as Dockerfile lines.
 * A card that was not touched gives back its lines exactly as they were, so
 * looking at a Dockerfile here never rewrites it.
 */

export type Kind = "FROM" | "WORKDIR" | "COPY" | "ADD" | "RUN" | "ENV" | "ARG" | "EXPOSE" | "USER" | "VOLUME" | "CMD" | "ENTRYPOINT" | "OTHER";

export interface DStep {
  id: number;
  /** Blank lines and comments before the note. */
  lead: string[];
  /** The comment right above the instruction, without "# ". */
  note: string;
  kind: Kind;
  /** The instruction's own lines as they were. */
  raw: string;
  f: Record<string, string>;
  edited: boolean;
}

export interface Parsed {
  steps: DStep[];
  tail: string[];
}

let ids = 0;

const known = ["FROM", "WORKDIR", "COPY", "ADD", "RUN", "ENV", "ARG", "EXPOSE", "USER", "VOLUME", "CMD", "ENTRYPOINT"];
const anyInstruction = /^\s*([A-Za-z]+)(\s+|$)/;

/** Splits words the way a shell would: quotes keep spaces, a backslash keeps the next character. */
export function words(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = "";
      else if (ch === "\\" && quote === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (ch === "\\" && i + 1 < s.length) {
      cur += s[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

const quoteWord = (w: string) => (w === "" || /[\s"'\\$]/.test(w) ? JSON.stringify(w) : w);

/** The instruction's text after its name, its continuation lines joined. */
function argsOf(raw: string): string {
  return raw
    .replace(/^\s*[A-Za-z]+\s*/, "")
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/\\\s*$/, "").trim())
    .join(" ")
    .trim();
}

function fieldsOf(kind: Kind, raw: string): Record<string, string> | null {
  const a = argsOf(raw);
  const w = words(a);
  switch (kind) {
    case "FROM": {
      const opts = w.filter((x) => x.startsWith("--"));
      const rest = w.filter((x) => !x.startsWith("--"));
      if (rest.length !== 1 && !(rest.length === 3 && rest[1].toLowerCase() === "as")) return null;
      return { image: rest[0], as: rest[2] ?? "", opts: opts.join(" ") };
    }
    case "WORKDIR":
    case "USER":
      return { value: a };
    case "COPY":
    case "ADD": {
      if (a.startsWith("[")) return null;
      const opts = w.filter((x) => x.startsWith("--"));
      const rest = w.filter((x) => !x.startsWith("--"));
      if (rest.length < 2) return null;
      return { src: rest.slice(0, -1).map(quoteWord).join(" "), dest: rest[rest.length - 1], opts: opts.join(" ") };
    }
    case "RUN":
      // As written, with its line breaks: long RUNs are easier to read that way.
      return { cmd: raw.replace(/^\s*[A-Za-z]+[ \t]*/, "") };
    case "ENV": {
      if (w.length && !w[0].includes("=")) return { pairs: `${w[0]}=${a.slice(a.indexOf(w[0]) + w[0].length).trim()}` };
      if (w.some((x) => !x.includes("="))) return null;
      return { pairs: w.join("\n") };
    }
    case "ARG": {
      if (w.length !== 1) return null;
      const [name, ...v] = w[0].split("=");
      return { name, value: v.join("="), hasValue: w[0].includes("=") ? "1" : "" };
    }
    case "EXPOSE":
      return { value: w.join(" ") };
    case "VOLUME":
      if (a.startsWith("[")) {
        try {
          return { value: (JSON.parse(a) as string[]).join(" ") };
        } catch {
          return null;
        }
      }
      return { value: w.join(" ") };
    case "CMD":
    case "ENTRYPOINT":
      if (a.startsWith("[")) {
        try {
          const list = JSON.parse(a);
          if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) return null;
          return { cmd: list.map(quoteWord).join(" "), form: "json" };
        } catch {
          return null;
        }
      }
      return { cmd: a, form: "shell" };
  }
  return { text: raw };
}

/** Reads a Dockerfile into steps. */
export function parseDockerfile(text: string): Parsed {
  const lines = text.split("\n");
  const steps: DStep[] = [];
  let lead: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      lead.push(line);
      continue;
    }
    // The instruction and the lines that go on from it (a trailing \).
    const body = [line];
    let last = line;
    while (/\\\s*$/.test(last) && i + 1 < lines.length) {
      const next = lines[++i];
      body.push(next);
      if (next.trim() && !/^\s*#/.test(next)) last = next;
    }
    const raw = body.join("\n");
    const name = (anyInstruction.exec(line)?.[1] ?? "").toUpperCase();
    let kind: Kind = known.includes(name) ? (name as Kind) : "OTHER";
    let f = fieldsOf(kind, raw);
    if (!f) {
      kind = "OTHER";
      f = { text: raw };
    }
    // The comment right above it is its note.
    let n = lead.length;
    while (n > 0 && /^\s*#/.test(lead[n - 1]) && !/^#\s*(syntax|escape|check)\s*=/i.test(lead[n - 1])) n--;
    const note = lead
      .slice(n)
      .map((l) => l.replace(/^\s*# ?/, ""))
      .join("\n");
    steps.push({ id: ++ids, lead: lead.slice(0, n), note, kind, raw, f, edited: false });
    lead = [];
  }
  return { steps, tail: lead };
}

/** The instruction a step's fields make. */
export function lineOf(s: DStep): string {
  const f = s.f;
  const t = (k: string) => (f[k] ?? "").trim();
  switch (s.kind) {
    case "FROM":
      return ["FROM", t("opts"), t("image"), t("as") && `AS ${t("as")}`].filter(Boolean).join(" ");
    case "WORKDIR":
    case "USER":
    case "EXPOSE":
      return `${s.kind} ${t("value")}`;
    case "VOLUME":
      return `VOLUME ${JSON.stringify(words(t("value")))}`;
    case "COPY":
    case "ADD":
      return [s.kind, t("opts"), t("src"), t("dest")].filter(Boolean).join(" ");
    case "RUN":
      return `RUN ${(f.cmd ?? "").replace(/^\s+/, "")}`;
    case "ENV": {
      const pairs = (f.pairs ?? "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const at = l.indexOf("=");
          const k = at < 0 ? l : l.slice(0, at).trim();
          const v = at < 0 ? "" : l.slice(at + 1).trim();
          return `${k}=${/^".*"$/.test(v) ? v : quoteWord(v)}`;
        });
      return "ENV " + pairs.join(" \\\n    ");
    }
    case "ARG":
      return `ARG ${t("name")}${t("value") || f.hasValue ? `=${quoteWord(t("value"))}` : ""}`;
    case "CMD":
    case "ENTRYPOINT":
      return f.form === "shell"
        ? `${s.kind} ${t("cmd")}`
        : `${s.kind} [${words(t("cmd"))
            .map((x) => JSON.stringify(x))
            .join(", ")}]`;
  }
  return f.text ?? "";
}

/** Writes steps back as a Dockerfile; untouched steps keep their own text. */
export function writeDockerfile(p: Parsed): string {
  const out: string[] = [];
  for (const s of p.steps) {
    out.push(...s.lead);
    if (s.note.trim()) out.push(...s.note.split("\n").map((l) => (l.trim() ? `# ${l}` : "#")));
    out.push(s.edited ? lineOf(s) : s.raw);
  }
  out.push(...p.tail);
  return out.join("\n");
}

interface KindInfo {
  title: string;
  about: string;
  fresh: Record<string, string>;
}

/** What each card is called and says, and what a new one starts with. */
export const kinds: Record<Kind, KindInfo> = {
  FROM: { title: "기반 이미지", about: "무엇에서 시작할지 고릅니다. 다른 사람이 만들어 둔 이미지 위에 내 것을 얹습니다.", fresh: { image: "alpine:3", as: "", opts: "" } },
  WORKDIR: { title: "작업 폴더", about: "이미지 안에서 다음 단계들이 일할 폴더입니다. 없으면 만들어집니다.", fresh: { value: "/app" } },
  COPY: { title: "파일 넣기", about: "빌드할 폴더의 파일을 이미지 안으로 복사합니다.", fresh: { src: ".", dest: ".", opts: "" } },
  ADD: { title: "파일 넣기 (ADD)", about: "COPY와 같고, 압축 파일을 풀어 넣거나 인터넷 주소에서 받아 넣을 수도 있습니다.", fresh: { src: "", dest: ".", opts: "" } },
  RUN: { title: "명령 실행", about: "이미지를 만드는 동안 한 번 실행합니다(프로그램 설치 등). 그 결과가 이미지에 남습니다.", fresh: { cmd: "" } },
  ENV: { title: "환경 변수", about: "프로그램이 읽는 설정 값입니다. 이미지와 그 컨테이너에 남습니다.", fresh: { pairs: "" } },
  ARG: { title: "빌드 인자", about: '빌드하는 동안만 쓰는 값입니다. 빌드 화면의 "빌드 인자"로 바꿀 수 있습니다.', fresh: { name: "", value: "", hasValue: "" } },
  EXPOSE: { title: "포트 알리기", about: '프로그램이 듣는 포트를 적어 둡니다. PC와 실제로 잇는 것은 실행할 때의 "포트" 칸입니다.', fresh: { value: "8080" } },
  USER: { title: "실행 사용자", about: "다음 단계와 컨테이너를 이 사용자로 실행합니다. root가 아니면 더 안전합니다.", fresh: { value: "" } },
  VOLUME: { title: "데이터 폴더", about: "지워지면 안 되는 데이터가 쌓이는 이미지 안의 폴더입니다. 실행할 때 볼륨이 이어집니다.", fresh: { value: "/data" } },
  CMD: { title: "시작 명령", about: "컨테이너가 시작할 때 실행할 명령입니다. 실행할 때 다른 명령으로 바꿀 수 있습니다.", fresh: { cmd: "", form: "json" } },
  ENTRYPOINT: { title: "시작 프로그램", about: "컨테이너가 시작할 때 늘 실행하는 프로그램입니다. 함께 있는 시작 명령(CMD)은 이 프로그램에 붙는 인자가 됩니다.", fresh: { cmd: "", form: "json" } },
  OTHER: { title: "기타 명령", about: "쉬운 편집에서 따로 다루지 않는 줄입니다. 글 그대로 고칩니다.", fresh: { text: "" } },
};

const addable: Kind[] = ["FROM", "WORKDIR", "COPY", "RUN", "ENV", "ARG", "EXPOSE", "USER", "VOLUME", "CMD", "ENTRYPOINT", "ADD", "OTHER"];

const images = ["alpine:3", "debian:stable-slim", "ubuntu:24.04", "node:22-alpine", "python:3.12-slim", "eclipse-temurin:21-jre", "maven:3-eclipse-temurin-21", "golang:1.23", "nginx:alpine"];

/** What is missing, said in plain words. */
export function problems(p: Parsed): string[] {
  const out: string[] = [];
  const s = p.steps;
  if (!s.length) return ['아직 단계가 없습니다. 아래에서 "기반 이미지"부터 더하세요.'];
  const first = s.find((x) => x.kind !== "ARG");
  if (first && first.kind !== "FROM") out.push('Dockerfile은 "기반 이미지"(FROM)로 시작해야 합니다. 그 단계를 맨 위로 올리세요.');
  if (!s.some((x) => x.kind === "FROM")) out.push('"기반 이미지"(FROM) 단계가 없습니다.');
  if (!s.some((x) => x.kind === "CMD" || x.kind === "ENTRYPOINT")) out.push('"시작 명령"(CMD)이 없습니다: 기반 이미지의 시작 명령을 그대로 씁니다.');
  return out;
}

function empty(s: DStep): string {
  const f = s.f;
  const blank = (k: string) => !(f[k] ?? "").trim();
  switch (s.kind) {
    case "FROM":
      return blank("image") ? "이미지 이름을 적으세요." : "";
    case "COPY":
    case "ADD":
      return blank("src") || blank("dest") ? "넣을 파일과 이미지 안의 위치를 모두 적으세요." : "";
    case "RUN":
    case "CMD":
    case "ENTRYPOINT":
      return blank("cmd") ? "명령을 적으세요." : "";
    case "ENV":
      return blank("pairs") ? "이름=값을 한 줄에 하나씩 적으세요." : "";
    case "ARG":
      return blank("name") ? "인자 이름을 적으세요." : "";
    case "WORKDIR":
    case "EXPOSE":
    case "USER":
    case "VOLUME":
      return blank("value") ? "비어 있습니다." : "";
  }
  return "";
}

function Field(props: { label: string; help?: string; value: string; onChange: (v: string) => void; placeholder?: string; multi?: boolean; rows?: number; list?: string }) {
  return (
    <label className="df-field">
      <span>{props.label}</span>
      {props.multi ? (
        <textarea
          aria-label={props.label}
          rows={Math.min(8, Math.max(props.rows ?? 2, props.value.split("\n").length))}
          spellCheck={false}
          value={props.value}
          placeholder={props.placeholder}
          onChange={(e) => props.onChange(e.target.value)}
        />
      ) : (
        <input spellCheck={false} aria-label={props.label} value={props.value} placeholder={props.placeholder} list={props.list} onChange={(e) => props.onChange(e.target.value)} />
      )}
      {props.help && <span className="help">{props.help}</span>}
    </label>
  );
}

function Fields({ s, set }: { s: DStep; set: (k: string, v: string) => void }) {
  const f = s.f;
  const v = (k: string) => f[k] ?? "";
  switch (s.kind) {
    case "FROM":
      return (
        <>
          <Field label="이미지" value={v("image")} onChange={(x) => set("image", x)} list="df-images" placeholder="예: node:22-alpine" help="이미지 이름:버전. 고르거나 직접 적습니다." />
          <Field
            label="이 단계의 이름 (선택)"
            value={v("as")}
            onChange={(x) => set("as", x)}
            placeholder="예: build"
            help={'여러 단계로 빌드할 때, 뒤의 "파일 넣기"에서 --from=이름으로 이 단계의 파일을 가져옵니다.'}
          />
        </>
      );
    case "WORKDIR":
      return <Field label="이미지 안의 폴더" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: /app" />;
    case "USER":
      return <Field label="사용자" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: node 또는 1000" help="이미지 안에 있는 사용자여야 합니다." />;
    case "EXPOSE":
      return <Field label="포트" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: 8080 또는 53/udp" help="여러 개는 빈칸으로 나눕니다." />;
    case "VOLUME":
      return <Field label="이미지 안의 폴더" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: /data" help="여러 개는 빈칸으로 나눕니다." />;
    case "COPY":
    case "ADD":
      return (
        <>
          <Field
            label="넣을 파일"
            value={v("src")}
            onChange={(x) => set("src", x)}
            placeholder="예: app.jar 또는 . (폴더 전체)"
            help="빌드할 폴더 기준. 여러 개는 빈칸으로 나눕니다. .dockerignore에 적힌 파일은 빠집니다."
          />
          <Field label="이미지 안의 위치" value={v("dest")} onChange={(x) => set("dest", x)} placeholder="예: /app/ 또는 . (작업 폴더)" />
          <Field
            label="추가 옵션 (선택)"
            value={v("opts")}
            onChange={(x) => set("opts", x)}
            placeholder="예: --from=build --chown=1000:1000"
            help="--from=단계이름은 앞 단계에서 만든 파일을 가져옵니다."
          />
        </>
      );
    case "RUN":
      return (
        <Field
          label="명령"
          multi
          value={v("cmd")}
          onChange={(x) => set("cmd", x)}
          placeholder="예: apk add --no-cache curl"
          help={"여러 명령은 && 로 잇습니다. 줄을 나누려면 줄 끝에 \\ 를 붙입니다."}
        />
      );
    case "ENV":
      return <Field label="이름=값" multi value={v("pairs")} onChange={(x) => set("pairs", x)} placeholder={"예: PORT=8080\nTZ=Asia/Seoul"} help="한 줄에 하나씩 적습니다." />;
    case "ARG":
      return (
        <>
          <Field label="인자 이름" value={v("name")} onChange={(x) => set("name", x)} placeholder="예: VERSION" />
          <Field label="기본값 (선택)" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: 1.0" />
        </>
      );
    case "CMD":
    case "ENTRYPOINT":
      return (
        <Field
          label={s.kind === "CMD" ? "실행할 명령" : "실행할 프로그램"}
          value={v("cmd")}
          onChange={(x) => set("cmd", x)}
          placeholder="예: java -jar app.jar"
          help={f.form === "shell" ? "셸로 실행합니다(이 Dockerfile에 적힌 방식)." : '빈칸으로 나눈 낱말이 그대로 프로그램과 인자가 됩니다. 빈칸이 든 낱말은 "따옴표"로 묶습니다.'}
        />
      );
  }
  return <Field label="Dockerfile 줄" multi value={v("text")} onChange={(x) => set("text", x)} placeholder="예: LABEL maintainer=me" />;
}

/** The cards. */
export function DockerfileGui({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  const [p, setP] = useState<Parsed>(() => parseDockerfile(text));
  const [adding, setAdding] = useState(false);
  const mine = useRef(text);
  useEffect(() => {
    // Changed from outside (the text view, a starter): read it again.
    if (text !== mine.current) {
      mine.current = text;
      setP(parseDockerfile(text));
    }
  }, [text]);

  const put = (next: Parsed) => {
    setP(next);
    const t = writeDockerfile(next);
    mine.current = t;
    onChange(t);
  };
  const change = (id: number, fn: (s: DStep) => DStep) => put({ ...p, steps: p.steps.map((s) => (s.id === id ? fn(s) : s)) });
  const move = (i: number, by: number) => {
    const steps = p.steps.map((x) => ({ ...x }));
    const [s] = steps.splice(i, 1);
    steps.splice(i + by, 0, s);
    // A card moved to the top has no blank line above it; one moved down gets one.
    steps.forEach((x, n) => {
      if (n === 0 && x.lead.length && !x.lead.some((l) => l.trim())) x.lead = [];
      else if (n > 0 && !x.lead.length && (x === s || steps[n - 1] === s)) x.lead = [""];
    });
    put({ ...p, steps });
  };
  const add = (kind: Kind) => {
    setAdding(false);
    const s: DStep = { id: ++ids, lead: p.steps.length ? [""] : [], note: "", kind, raw: "", f: { ...kinds[kind].fresh }, edited: true };
    const steps = p.steps.slice();
    // New steps go before the start command, which belongs last.
    let at = steps.length;
    if (kind !== "CMD" && kind !== "ENTRYPOINT") while (at > 0 && (steps[at - 1].kind === "CMD" || steps[at - 1].kind === "ENTRYPOINT")) at--;
    steps.splice(at, 0, s);
    put({ ...p, steps });
    setTimeout(() => document.querySelector<HTMLElement>(`[data-step="${s.id}"] input, [data-step="${s.id}"] textarea`)?.focus(), 30);
  };
  const warns = problems(p);

  return (
    <div className="df-gui" data-testid="df-gui">
      <datalist id="df-images">
        {images.map((i) => (
          <option key={i} value={i} />
        ))}
      </datalist>
      {warns.length > 0 && (
        <ul className="df-warns" data-testid="df-warns">
          {warns.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <ol className="df-steps">
        {p.steps.map((s, i) => {
          const missing = empty(s);
          return (
            <li key={s.id} className={"df-step k-" + s.kind.toLowerCase()} data-step={s.id} data-testid="df-step" aria-label={`${i + 1}. ${kinds[s.kind].title}`}>
              <div className="df-head">
                <span className="df-num">{i + 1}</span>
                <strong>{kinds[s.kind].title}</strong>
                {s.kind !== "OTHER" && <code className="df-ins">{s.kind}</code>}
                <span className="spacer" />
                <button type="button" className="df-btn" title="위로" aria-label="위로" disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" className="df-btn" title="아래로" aria-label="아래로" disabled={i === p.steps.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button type="button" className="df-btn" title="이 단계 빼기" aria-label="이 단계 빼기" onClick={() => put({ ...p, steps: p.steps.filter((x) => x.id !== s.id) })}>
                  ✕
                </button>
              </div>
              <p className="help">{kinds[s.kind].about}</p>
              <div className="df-fields">
                <Fields s={s} set={(k, v) => change(s.id, (x) => ({ ...x, f: { ...x.f, [k]: v }, edited: true }))} />
                <Field
                  label="메모 (선택)"
                  multi
                  rows={1}
                  value={s.note}
                  onChange={(v) => change(s.id, (x) => ({ ...x, note: v }))}
                  placeholder="이 단계가 하는 일을 적어 두면 Dockerfile에 # 설명으로 남습니다"
                />
              </div>
              {missing && <p className="warn">{missing}</p>}
              <pre className="df-line" aria-label="이 단계의 Dockerfile 줄">
                {highlightDockerfile(s.edited ? lineOf(s) : s.raw)}
              </pre>
            </li>
          );
        })}
      </ol>
      <div className="df-add">
        <button type="button" className={adding ? "" : "primary"} aria-expanded={adding} onClick={() => setAdding(!adding)}>
          {adding ? "닫기" : "+ 단계 더하기"}
        </button>
        {adding && (
          <div className="df-kinds" role="menu" aria-label="더할 단계">
            {addable.map((k) => (
              <button type="button" role="menuitem" key={k} className="starter" onClick={() => add(k)}>
                <strong>
                  {kinds[k].title}
                  {k !== "OTHER" && <code className="df-ins">{k}</code>}
                </strong>
                <span className="sub">{kinds[k].about}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const modeKey = "bf.dockerfileMode";

/** A Dockerfile editor: the cards, or the text, switched by a tab. */
export function DockerfileEditor({ label, value, onChange }: { label: string; value: string; onChange: (text: string) => void }) {
  const [mode, setMode] = useState<"gui" | "text">(() => {
    try {
      return localStorage.getItem(modeKey) === "text" ? "text" : "gui";
    } catch {
      return "gui";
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
          Dockerfile 글
        </button>
        <span className="muted sub">
          {mode === "gui" ? '단계를 카드로 고칩니다. 바꾼 내용은 "Dockerfile 글"에서 바로 확인할 수 있습니다.' : '글로 직접 고칩니다. 고친 내용은 "쉬운 편집"에도 그대로 보입니다.'}
        </span>
      </div>
      {mode === "gui" ? <DockerfileGui text={value} onChange={onChange} /> : <CodeEditor lang="dockerfile" className="editor" aria-label={label} value={value} onChange={onChange} />}
    </div>
  );
}
