import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CodeEditor, highlightDockerfile } from "./CodeEditor";
import { ImagePicker } from "./ImagePicker";

/**
 * A Dockerfile made of cards: one per instruction, with plain fields and a
 * line on what it does. The text stays the source: the cards are read from
 * it, and what is changed on a card is written back as Dockerfile lines.
 * A card that was not touched gives back its lines exactly as they were, so
 * looking at a Dockerfile here never rewrites it.
 */

export type Kind =
  | "FROM"
  | "WORKDIR"
  | "COPY"
  | "ADD"
  | "RUN"
  | "ENV"
  | "ARG"
  | "EXPOSE"
  | "USER"
  | "VOLUME"
  | "CMD"
  | "ENTRYPOINT"
  | "LABEL"
  | "HEALTHCHECK"
  | "STOPSIGNAL"
  | "SHELL"
  | "ONBUILD"
  | "OTHER";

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

const known = ["FROM", "WORKDIR", "COPY", "ADD", "RUN", "ENV", "ARG", "EXPOSE", "USER", "VOLUME", "CMD", "ENTRYPOINT", "LABEL", "HEALTHCHECK", "STOPSIGNAL", "SHELL", "ONBUILD"];
const anyInstruction = /^\s*([A-Za-z]+)(\s+|$)/;

/**
 * Whether a command needs a shell to mean what it says: &&, |, ;, > and the
 * like, $VAR, * (outside quotes), or a shell's own command first (cd,
 * export…). Written as a list it would run none of that: "cd" is no program.
 */
export function needsShell(s: string): boolean {
  // Already a shell's: sh -c "…" is left to it.
  if (/^\s*(\/(usr\/)?bin\/)?(sh|bash|ash|dash|zsh)(\s|$)/.test(s)) return false;
  if (/^\s*(cd|export|source|\.|set|unset|exec|if|for|while)(\s|$)/.test(s)) return true;
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = "";
      else if (quote === '"' && (ch === "$" || ch === "`")) return true;
      else if (ch === "\\" && quote === '"') i++;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "\\") i++;
    else if ("&|;<>$`*?~(){}".includes(ch)) return true;
  }
  return false;
}

/** The list form of a command: words as they are, or handed to sh -c when it needs a shell. */
function execList(s: string): string {
  const list = needsShell(s) ? ["sh", "-c", s.trim()] : words(s);
  return `[${list.map((x) => JSON.stringify(x)).join(", ")}]`;
}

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
    case "STOPSIGNAL":
      return { value: a };
    case "ONBUILD":
      return raw.includes("\n") ? null : { value: a };
    case "LABEL":
      if (!w.length || w.some((x) => !x.includes("="))) return null;
      return { pairs: w.map((x) => x.replace(/=(.*)$/, (_m, v) => "=" + (/[\s"]/.test(v) ? JSON.stringify(v) : v))).join("\n") };
    case "SHELL":
      try {
        const list = JSON.parse(a);
        if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) return null;
        return { cmd: list.map(quoteWord).join(" ") };
      } catch {
        return null;
      }
    case "HEALTHCHECK": {
      if (/^none$/i.test(a)) return { cmd: "", form: "shell", interval: "", timeout: "", retries: "", start: "", none: "1" };
      const m = /^((?:--[a-z-]+=\S+\s+)*)CMD\s+([\s\S]*)$/i.exec(a);
      if (!m) return null;
      const opt = (k: string) => new RegExp(`--${k}=(\\S+)`).exec(m[1])?.[1] ?? "";
      const given = m[1].match(/--[a-z-]+=/g) ?? [];
      if (given.some((o) => !["--interval=", "--timeout=", "--retries=", "--start-period="].includes(o))) return null;
      let cmd = m[2].trim();
      let form = "shell";
      if (cmd.startsWith("[")) {
        try {
          const list = JSON.parse(cmd);
          if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) return null;
          if (list[0] === "CMD-SHELL" && list.length === 2) cmd = list[1];
          else {
            cmd = (list[0] === "CMD" ? list.slice(1) : list).map(quoteWord).join(" ");
            form = "json";
          }
        } catch {
          return null;
        }
      }
      return { cmd, form, interval: opt("interval"), timeout: opt("timeout"), retries: opt("retries"), start: opt("start-period"), none: "" };
    }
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
    case "STOPSIGNAL":
    case "ONBUILD":
      return `${s.kind} ${t("value")}`;
    case "SHELL":
      return `SHELL [${words(t("cmd"))
        .map((x) => JSON.stringify(x))
        .join(", ")}]`;
    case "HEALTHCHECK": {
      if (f.none) return "HEALTHCHECK NONE";
      const opts = [
        t("interval") && `--interval=${t("interval")}`,
        t("timeout") && `--timeout=${t("timeout")}`,
        t("start") && `--start-period=${t("start")}`,
        t("retries") && `--retries=${t("retries")}`,
      ].filter(Boolean);
      // The list is the program and its words: Docker puts "CMD" before it.
      const cmd = f.form === "json" ? execList(t("cmd")) : t("cmd");
      return ["HEALTHCHECK", ...opts, "CMD", cmd].join(" ");
    }
    case "VOLUME":
      return `VOLUME ${JSON.stringify(words(t("value")))}`;
    case "COPY":
    case "ADD":
      return [s.kind, t("opts"), t("src"), t("dest")].filter(Boolean).join(" ");
    case "RUN":
      return `RUN ${(f.cmd ?? "").replace(/^\s+/, "")}`;
    case "ENV":
    case "LABEL": {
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
      return `${s.kind} ` + pairs.join(" \\\n    ");
    }
    case "ARG":
      return `ARG ${t("name")}${t("value") || f.hasValue ? `=${quoteWord(t("value"))}` : ""}`;
    case "CMD":
    case "ENTRYPOINT":
      return f.form === "shell"
        ? `${s.kind} ${t("cmd")}`
        : `${s.kind} ${execList(t("cmd"))}`;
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

interface Example {
  label: string;
  f: Record<string, string>;
}

interface KindInfo {
  title: string;
  about: string;
  /** When it is the step to reach for. */
  when: string;
  /** Shown before "more" is opened. */
  core?: boolean;
  fresh: Record<string, string>;
  examples: Example[];
}

/** What each card is called and says, what a new one starts with, and examples. */
export const kinds: Record<Kind, KindInfo> = {
  FROM: {
    title: "기반 이미지",
    about: "무엇에서 시작할지 고릅니다. 다른 사람이 만들어 둔 이미지 위에 내 것을 얹습니다.",
    when: "모든 Dockerfile의 첫 단계입니다. 여러 단계 빌드에서는 빌드용 · 실행용으로 두 번 이상 씁니다.",
    core: true,
    fresh: { image: "alpine:3", as: "", opts: "" },
    examples: [
      { label: "작은 리눅스", f: { image: "alpine:3", as: "", opts: "" } },
      { label: "Node.js", f: { image: "node:22-alpine", as: "", opts: "" } },
      { label: "빌드용 단계", f: { image: "maven:3-eclipse-temurin-21", as: "build", opts: "" } },
      { label: "빈 이미지", f: { image: "scratch", as: "", opts: "" } },
    ],
  },
  WORKDIR: {
    title: "작업 폴더",
    about: "이미지 안에서 다음 단계들이 일할 폴더입니다. 없으면 만들어집니다.",
    when: "파일을 넣거나 명령을 실행하기 전에, 그 일이 일어날 폴더를 정할 때. cd 대신 씁니다.",
    core: true,
    fresh: { value: "/app" },
    examples: [{ label: "/app", f: { value: "/app" } }],
  },
  COPY: {
    title: "파일 넣기",
    about: "빌드할 폴더의 파일을 이미지 안으로 복사합니다.",
    when: "내 프로그램의 파일 · 설정 파일을 이미지에 넣을 때. 앞 단계(--from)에서 만든 결과물을 가져올 때도.",
    core: true,
    fresh: { src: ".", dest: ".", opts: "" },
    examples: [
      { label: "폴더 전체", f: { src: ".", dest: ".", opts: "" } },
      { label: "패키지 목록 먼저", f: { src: "package*.json", dest: "./", opts: "" } },
      { label: "앞 단계의 결과물", f: { src: "/src/target/*.jar", dest: "app.jar", opts: "--from=build" } },
    ],
  },
  RUN: {
    title: "명령 실행",
    about: "이미지를 만드는 동안 한 번 실행합니다(프로그램 설치 등). 그 결과가 이미지에 남습니다.",
    when: "패키지 설치, 의존성 받기, 컴파일처럼 이미지를 만들 때 한 번 해 두면 되는 일.",
    core: true,
    fresh: { cmd: "" },
    examples: [
      { label: "alpine에 설치", f: { cmd: "apk add --no-cache curl" } },
      { label: "debian/ubuntu에 설치", f: { cmd: "apt-get update && apt-get install -y --no-install-recommends curl \\\n    && rm -rf /var/lib/apt/lists/*" } },
      { label: "npm 의존성", f: { cmd: "npm ci --omit=dev" } },
      { label: "pip 의존성", f: { cmd: "pip install --no-cache-dir -r requirements.txt" } },
    ],
  },
  ENV: {
    title: "환경 변수",
    about: "프로그램이 읽는 설정 값입니다. 이미지와 그 컨테이너에 남습니다.",
    when: "포트 · 시간대 · 실행 모드처럼 프로그램이 늘 쓰는 설정을 줄 때. 비밀번호는 넣지 마세요(이미지에 남습니다).",
    core: true,
    fresh: { pairs: "" },
    examples: [
      { label: "실행 모드", f: { pairs: "NODE_ENV=production" } },
      { label: "한국 시간대", f: { pairs: "TZ=Asia/Seoul" } },
      { label: "Python 출력 바로", f: { pairs: "PYTHONUNBUFFERED=1" } },
    ],
  },
  EXPOSE: {
    title: "포트 알리기",
    about: '프로그램이 듣는 포트를 적어 둡니다. PC와 실제로 잇는 것은 실행할 때의 "포트" 칸입니다.',
    when: "웹 서버처럼 접속을 받는 프로그램일 때. 쓰는 사람이 어느 포트를 이어야 할지 알게 됩니다.",
    core: true,
    fresh: { value: "8080" },
    examples: [
      { label: "웹 8080", f: { value: "8080" } },
      { label: "웹 80", f: { value: "80" } },
      { label: "UDP", f: { value: "53/udp" } },
    ],
  },
  CMD: {
    title: "시작 명령",
    about: "컨테이너가 시작할 때 실행할 명령입니다. 실행할 때 다른 명령으로 바꿀 수 있습니다.",
    when: "보통 마지막 단계. 컨테이너가 켜지면 무엇을 돌릴지 정합니다.",
    core: true,
    fresh: { cmd: "", form: "json" },
    examples: [
      { label: "Java", f: { cmd: "java -jar app.jar", form: "json" } },
      { label: "Node.js", f: { cmd: "node server.js", form: "json" } },
      { label: "Python", f: { cmd: "python app.py", form: "json" } },
      { label: "nginx", f: { cmd: 'nginx -g "daemon off;"', form: "json" } },
    ],
  },
  ARG: {
    title: "빌드 인자",
    about: '빌드하는 동안만 쓰는 값입니다. 빌드 화면의 "빌드 인자"로 바꿀 수 있습니다.',
    when: "버전처럼 빌드할 때마다 바꾸고 싶은 값. FROM보다 앞에 두면 기반 이미지의 버전도 바꿀 수 있습니다.",
    fresh: { name: "", value: "", hasValue: "" },
    examples: [{ label: "버전", f: { name: "VERSION", value: "1.0", hasValue: "1" } }],
  },
  USER: {
    title: "실행 사용자",
    about: "다음 단계와 컨테이너를 이 사용자로 실행합니다. root가 아니면 더 안전합니다.",
    when: "설치를 마친 뒤, 프로그램을 관리자(root)가 아닌 사용자로 돌리고 싶을 때.",
    fresh: { value: "" },
    examples: [
      { label: "node 이미지의 사용자", f: { value: "node" } },
      { label: "번호로", f: { value: "1000:1000" } },
    ],
  },
  VOLUME: {
    title: "데이터 폴더",
    about: "지워지면 안 되는 데이터가 쌓이는 이미지 안의 폴더입니다. 실행할 때 볼륨이 이어집니다.",
    when: "데이터베이스 파일 · 업로드 파일처럼 컨테이너를 지워도 남아야 하는 것이 쌓이는 곳을 알릴 때.",
    fresh: { value: "/data" },
    examples: [{ label: "/data", f: { value: "/data" } }],
  },
  ENTRYPOINT: {
    title: "시작 프로그램",
    about: "컨테이너가 시작할 때 늘 실행하는 프로그램입니다. 함께 있는 시작 명령(CMD)은 이 프로그램에 붙는 인자가 됩니다.",
    when: "이미지를 명령어 하나처럼 쓰게 할 때(docker run 이미지 --help). 시작 전 준비 스크립트를 돌릴 때.",
    fresh: { cmd: "", form: "json" },
    examples: [
      { label: "준비 스크립트", f: { cmd: "/docker-entrypoint.sh", form: "json" } },
      { label: "도구처럼", f: { cmd: "curl", form: "json" } },
    ],
  },
  ADD: {
    title: "파일 넣기 (ADD)",
    about: "COPY와 같고, 압축 파일을 풀어 넣거나 인터넷 주소에서 받아 넣을 수도 있습니다.",
    when: "tar 압축 파일을 이미지 안에 풀어 넣을 때, 주소에서 파일을 받을 때. 그 밖에는 COPY를 쓰세요.",
    fresh: { src: "", dest: ".", opts: "" },
    examples: [
      { label: "압축 풀어 넣기", f: { src: "app.tar.gz", dest: "/opt/app/", opts: "" } },
      { label: "주소에서 받기", f: { src: "https://example.com/tool.sh", dest: "/usr/local/bin/tool.sh", opts: "--chmod=755" } },
    ],
  },
  LABEL: {
    title: "라벨",
    about: "이미지에 붙이는 이름표입니다(만든 사람, 버전, 소스 주소). 실행에는 영향이 없습니다.",
    when: "이미지를 누가 · 언제 · 어디서 만들었는지 적어 둘 때. 이미지 화면과 docker inspect에서 보입니다.",
    fresh: { pairs: "" },
    examples: [
      { label: "버전 · 설명", f: { pairs: 'org.opencontainers.image.version=1.0\norg.opencontainers.image.description="내 앱"' } },
      { label: "소스 주소", f: { pairs: "org.opencontainers.image.source=https://github.com/me/app" } },
    ],
  },
  HEALTHCHECK: {
    title: "상태 검사",
    about: "컨테이너가 제대로 일하는지 주기적으로 확인하는 명령입니다. 실패하면 상태가 unhealthy가 됩니다.",
    when: "켜져 있어도 응답이 멈출 수 있는 웹 서버 · DB. Compose의 depends_on이 healthy를 기다릴 때도 씁니다.",
    fresh: { cmd: "", form: "shell", interval: "30s", timeout: "", retries: "3", start: "", none: "" },
    examples: [
      { label: "웹 주소 확인", f: { cmd: "curl -f http://localhost:8080/ || exit 1", form: "shell", interval: "30s", timeout: "5s", retries: "3", start: "10s", none: "" } },
      { label: "wget으로(alpine)", f: { cmd: "wget -q --spider http://localhost/ || exit 1", form: "shell", interval: "30s", timeout: "", retries: "3", start: "", none: "" } },
      { label: "포트 열림 확인(bash)", f: { cmd: 'bash -c "exec 3<>/dev/tcp/127.0.0.1/8080"', form: "json", interval: "10s", timeout: "5s", retries: "3", start: "30s", none: "" } },
      { label: "기반 이미지 것 끄기", f: { cmd: "", form: "shell", interval: "", timeout: "", retries: "", start: "", none: "1" } },
    ],
  },
  STOPSIGNAL: {
    title: "멈춤 신호",
    about: "docker stop이 프로그램에 보내는 신호입니다. 기본은 SIGTERM입니다.",
    when: "프로그램이 다른 신호로 깔끔하게 끝날 때(nginx는 SIGQUIT).",
    fresh: { value: "SIGTERM" },
    examples: [{ label: "nginx", f: { value: "SIGQUIT" } }],
  },
  SHELL: {
    title: "셸 바꾸기",
    about: "다음 RUN 명령을 돌릴 셸입니다. 기본은 /bin/sh -c 입니다.",
    when: "bash의 기능(pipefail 등)이 필요할 때.",
    fresh: { cmd: "/bin/bash -o pipefail -c" },
    examples: [{ label: "bash + pipefail", f: { cmd: "/bin/bash -o pipefail -c" } }],
  },
  ONBUILD: {
    title: "나중 빌드",
    about: "이 이미지를 기반으로 다른 이미지를 만들 때 그쪽에서 실행될 단계입니다.",
    when: "여러 프로젝트가 같이 쓰는 기반 이미지를 만들 때만 씁니다.",
    fresh: { value: "" },
    examples: [{ label: "소스 넣기", f: { value: "COPY . /app" } }],
  },
  OTHER: {
    title: "기타 명령",
    about: "쉬운 편집에서 따로 다루지 않는 줄입니다. 글 그대로 고칩니다.",
    when: "Dockerfile 문법을 알고 직접 줄을 적고 싶을 때.",
    fresh: { text: "" },
    examples: [],
  },
};

const order: Kind[] = ["FROM", "WORKDIR", "COPY", "RUN", "ENV", "EXPOSE", "CMD", "ARG", "USER", "VOLUME", "ENTRYPOINT", "ADD", "LABEL", "HEALTHCHECK", "STOPSIGNAL", "SHELL", "ONBUILD", "OTHER"];

const images = [
  "alpine:3",
  "debian:stable-slim",
  "ubuntu:24.04",
  "node:22-alpine",
  "python:3.12-slim",
  "eclipse-temurin:21-jre",
  "maven:3-eclipse-temurin-21",
  "golang:1.23",
  "nginx:alpine",
  "scratch",
];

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
    case "SHELL":
      return blank("cmd") ? "명령을 적으세요." : "";
    case "HEALTHCHECK":
      return !f.none && blank("cmd") ? "확인할 명령을 적으세요." : "";
    case "ENV":
    case "LABEL":
      return blank("pairs") ? "이름=값을 한 줄에 하나씩 적으세요." : "";
    case "ARG":
      return blank("name") ? "인자 이름을 적으세요." : "";
    case "WORKDIR":
    case "EXPOSE":
    case "USER":
    case "VOLUME":
    case "STOPSIGNAL":
    case "ONBUILD":
      return blank("value") ? "비어 있습니다." : "";
  }
  return "";
}

/** One field: its name on the left, the same width on every card, the box on the right. */
function Field(props: { label: string; help?: string; value: string; onChange: (v: string) => void; placeholder?: string; multi?: boolean; rows?: number; list?: string; side?: ReactNode }) {
  const box = props.multi ? (
    <textarea
      aria-label={props.label}
      rows={Math.min(8, Math.max(props.rows ?? 2, props.value.split("\n").length))}
      spellCheck={false}
      value={props.value}
      placeholder={props.placeholder}
      onChange={(e) => props.onChange(e.target.value)}
    />
  ) : (
    <input aria-label={props.label} spellCheck={false} value={props.value} placeholder={props.placeholder} list={props.list} onChange={(e) => props.onChange(e.target.value)} />
  );
  return (
    <div className="df-field">
      <span className="df-label">{props.label}</span>
      <div className="df-input">
        {props.side ? (
          <div className="df-pair">
            {box}
            {props.side}
          </div>
        ) : (
          box
        )}
        {props.help && <span className="help">{props.help}</span>}
      </div>
    </div>
  );
}

function Fields({ s, set, onFind }: { s: DStep; set: (k: string, v: string) => void; onFind: () => void }) {
  const f = s.f;
  const v = (k: string) => f[k] ?? "";
  switch (s.kind) {
    case "FROM":
      return (
        <>
          <Field
            label="이미지"
            value={v("image")}
            onChange={(x) => set("image", x)}
            list="df-images"
            placeholder="예: node:22-alpine"
            help="이미지 이름:버전. 찾기로 Docker Hub · 내 PC · 레지스트리에서 고를 수 있습니다."
            side={
              <button type="button" onClick={onFind}>
                찾기
              </button>
            }
          />
          <Field
            label="단계 이름 (선택)"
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
    case "STOPSIGNAL":
      return <Field label="신호" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: SIGQUIT" />;
    case "ONBUILD":
      return <Field label="나중에 실행할 단계" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: COPY . /app" />;
    case "SHELL":
      return <Field label="셸과 인자" value={v("cmd")} onChange={(x) => set("cmd", x)} placeholder="예: /bin/bash -o pipefail -c" />;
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
    case "LABEL":
      return <Field label="이름=값" multi value={v("pairs")} onChange={(x) => set("pairs", x)} placeholder={"예: org.opencontainers.image.version=1.0"} help="한 줄에 하나씩 적습니다." />;
    case "ARG":
      return (
        <>
          <Field label="인자 이름" value={v("name")} onChange={(x) => set("name", x)} placeholder="예: VERSION" />
          <Field label="기본값 (선택)" value={v("value")} onChange={(x) => set("value", x)} placeholder="예: 1.0" />
        </>
      );
    case "HEALTHCHECK":
      return (
        <>
          <div className="df-field">
            <span className="df-label">검사</span>
            <div className="df-input">
              <label className="df-check">
                <input type="checkbox" checked={!!f.none} onChange={(e) => set("none", e.target.checked ? "1" : "")} />
                기반 이미지의 상태 검사를 끄기(NONE)
              </label>
              <span className="help">
                기반 이미지(FROM에 적은 이미지)에 상태 검사가 이미 들어 있으면 이 이미지도 그것을 물려받습니다. 그 검사가 맞지 않을 때(예: 다른 포트를 확인함) 켜서 끕니다. 아래에 검사를 새로 적으면 물려받은 것 대신 그것을 쓰므로 켤 필요가 없습니다.
              </span>
            </div>
          </div>
          {!f.none && (
            <>
              <Field label="확인할 명령" value={v("cmd")} onChange={(x) => set("cmd", x)} placeholder="예: curl -f http://localhost:8080/ || exit 1" help="0으로 끝나면 정상, 아니면 실패입니다." />
              <Field label="간격" value={v("interval")} onChange={(x) => set("interval", x)} placeholder="예: 30s (기본 30s)" />
              <Field label="시간 제한" value={v("timeout")} onChange={(x) => set("timeout", x)} placeholder="예: 5s (기본 30s)" />
              <Field label="재시도" value={v("retries")} onChange={(x) => set("retries", x)} placeholder="예: 3 (이만큼 연달아 실패하면 unhealthy)" />
              <Field label="시작 대기" value={v("start")} onChange={(x) => set("start", x)} placeholder="예: 10s (켜지는 동안의 실패는 세지 않음)" />
            </>
          )}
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
          help={
            f.form === "shell"
              ? "셸로 실행합니다(이 Dockerfile에 적힌 방식)."
              : needsShell(v("cmd"))
                ? "&& · | · ; · > · $변수 · cd처럼 셸이 풀어 주는 글이 있어 sh -c로 실행합니다(이미지에 sh가 있어야 합니다). 폴더를 옮기려는 것이면 cd 대신 \"작업 폴더(WORKDIR)\" 단계를 앞에 두는 것이 더 깔끔합니다."
                : '빈칸으로 나눈 낱말이 그대로 프로그램과 인자가 됩니다. 빈칸이 든 낱말은 "따옴표"로 묶습니다. &&나 cd처럼 셸이 필요한 글을 쓰면 sh -c로 실행합니다.'
          }
        />
      );
  }
  return <Field label="Dockerfile 줄" multi value={v("text")} onChange={(x) => set("text", x)} placeholder="예: LABEL maintainer=me" />;
}

/** The steps one can add: the usual ones first, the rest a click away, all searchable, each with what it is for and examples. */
function Catalog({ onAdd }: { onAdd: (kind: Kind, f?: Record<string, string>) => void }) {
  const [q, setQ] = useState("");
  const [more, setMore] = useState(false);
  const want = q.trim().toLowerCase();
  const match = (k: Kind) => {
    if (!want) return true;
    const i = kinds[k];
    return [k, i.title, i.about, i.when, ...i.examples.map((e) => e.label)].some((t) => t.toLowerCase().includes(want));
  };
  const shown = order.filter((k) => match(k) && (want || more || kinds[k].core));
  const hidden = order.filter((k) => !kinds[k].core).length;
  return (
    <div className="df-catalog" role="region" aria-label="더할 단계">
      <input className="field" aria-label="단계 찾기" placeholder="찾기: 키워드나 하려는 일 (예: 설치, 포트, HEALTHCHECK, 사용자)" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {!want && <p className="muted sub">{more ? "모든 키워드입니다." : "자주 쓰는 핵심 키워드입니다."}</p>}
      {shown.length === 0 && <p className="muted">맞는 단계가 없습니다. "기타 명령"으로 직접 적을 수 있습니다.</p>}
      <div className="df-kinds">
        {shown.map((k) => {
          const info = kinds[k];
          return (
            <div key={k} className="df-kind" data-testid={`kind-${k}`}>
              <div className="df-kind-head">
                <strong>{info.title}</strong>
                {k !== "OTHER" && <code className="df-ins">{k}</code>}
                <span className="spacer" />
                <button type="button" className="primary" aria-label={`${info.title} 더하기`} onClick={() => onAdd(k)}>
                  더하기
                </button>
              </div>
              <p className="sub">{info.about}</p>
              <p className="sub df-when">
                <strong>이럴 때:</strong> {info.when}
              </p>
              {info.examples.length > 0 && (
                <div className="df-examples">
                  <span className="sub">예시 (눌러서 더하기)</span>
                  {info.examples.map((e) => (
                    <button type="button" key={e.label} className="df-example" title={lineOf({ id: 0, lead: [], note: "", kind: k, raw: "", f: e.f, edited: true })} onClick={() => onAdd(k, e.f)}>
                      <span className="df-ex-label">{e.label}</span>
                      <code>{lineOf({ id: 0, lead: [], note: "", kind: k, raw: "", f: e.f, edited: true }).split("\n")[0]}</code>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!want && (
        <button type="button" className="link" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "핵심 키워드만 보기" : `더 많은 키워드 보기 (${hidden}개 더)`}
        </button>
      )}
    </div>
  );
}

/** The cards. */
export function DockerfileGui({ text, onChange, showCli }: { text: string; onChange: (text: string) => void; showCli: (cmd: string) => void }) {
  const [p, setP] = useState<Parsed>(() => parseDockerfile(text));
  const [adding, setAdding] = useState(false);
  const [finding, setFinding] = useState<number | null>(null);
  const mine = useRef(text);
  // Before the next key is heard: run later, it would take the text of one key
  // ago for a change from outside, and undo the newer one.
  useLayoutEffect(() => {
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
  const add = (kind: Kind, f?: Record<string, string>) => {
    setAdding(false);
    const s: DStep = { id: ++ids, lead: p.steps.length ? [""] : [], note: "", kind, raw: "", f: { ...kinds[kind].fresh, ...f }, edited: true };
    const steps = p.steps.slice();
    // New steps go before the start command, which belongs last; a base image or an argument for it goes first when there is none.
    let at = steps.length;
    if (kind === "FROM" && !steps.some((x) => x.kind === "FROM")) at = steps.findIndex((x) => x.kind !== "ARG") < 0 ? steps.length : steps.findIndex((x) => x.kind !== "ARG");
    else if (kind !== "CMD" && kind !== "ENTRYPOINT") while (at > 0 && (steps[at - 1].kind === "CMD" || steps[at - 1].kind === "ENTRYPOINT")) at--;
    steps.splice(at, 0, s);
    put({ ...p, steps });
    setTimeout(() => document.querySelector<HTMLElement>(`[data-step="${s.id}"] input, [data-step="${s.id}"] textarea`)?.focus(), 30);
  };
  const warns = problems(p);

  return (
    <div className="df-gui" data-testid="df-gui" onKeyDown={enterStays}>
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
                <Fields s={s} set={(k, v) => change(s.id, (x) => ({ ...x, f: { ...x.f, [k]: v }, edited: true }))} onFind={() => setFinding(s.id)} />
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
          {adding ? "단계 목록 닫기" : "+ 단계 더하기"}
        </button>
        {adding && <Catalog onAdd={add} />}
      </div>
      {finding !== null && (
        <ImagePicker
          purpose="base"
          value={p.steps.find((x) => x.id === finding)?.f.image ?? ""}
          showCli={showCli}
          onPick={(ref) => change(finding, (x) => ({ ...x, f: { ...x.f, image: ref }, edited: true }))}
          onClose={() => setFinding(null)}
        />
      )}
    </div>
  );
}

const modeKey = "bf.dockerfileMode";

/** A Dockerfile editor: the cards, or the text, switched by a tab. */
export function DockerfileEditor({ label, value, onChange, showCli }: { label: string; value: string; onChange: (text: string) => void; showCli: (cmd: string) => void }) {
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
      {mode === "gui" ? <DockerfileGui text={value} onChange={onChange} showCli={showCli} /> : <CodeEditor lang="dockerfile" className="editor" aria-label={label} value={value} onChange={onChange} />}
    </div>
  );
}

/** Enter in a card's box stays there: inside a form it would submit the whole form. */
function enterStays(e: React.KeyboardEvent) {
  const t = e.target as HTMLElement;
  // A form of the cards' own (the image picker's search) still takes it.
  const form = t.closest("form");
  if (e.key === "Enter" && t.tagName === "INPUT" && !(form && e.currentTarget.contains(form))) e.preventDefault();
}
