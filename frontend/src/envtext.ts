// Reading environment variables out of whatever text they were found in:
// an env file, a compose or Kubernetes file, a docker run line, a
// Dockerfile, JSON, shell or Windows commands, copied from the web with
// its comments and quotes.
import { words } from "./format";

import type { Pair } from "./recipes";

export interface EnvText {
  rows: Pair[];
  /** Lines nothing was made of. */
  skipped: string[];
  /** Names whose value still has a ${…} nobody filled in. */
  open: string[];
}

interface Found {
  a: string;
  b: string;
  /** Taken as it is: no ${…} in it is looked at. */
  literal?: boolean;
  /** From YAML, where $$ stands for $. */
  yaml?: boolean;
  /** Only named: its value comes from where it is run. */
  bare?: boolean;
}

const NAME = /^[A-Za-z_][\w.-]*$/;
const cut = (s: string): Found | null => {
  const at = s.indexOf("=");
  const a = (at < 0 ? s : s.slice(0, at)).trim();
  return NAME.test(a) ? { a, b: at < 0 ? "" : s.slice(at + 1), literal: true, bare: at < 0 } : null;
};

/** What copying from a page puts in: hidden marks, wide spaces, typographic quotes. */
const tidy = (text: string) =>
  text
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u00a0\u3000]/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[“”]/g, '"')
    .replace(/‘([^’\n]*)’/g, "'$1'");

function fromJSON(text: string): Found[] | null {
  let top: unknown;
  try {
    top = JSON.parse(text);
  } catch {
    return null;
  }
  const out: Found[] = [];
  const plain = (v: unknown) => v === null || typeof v !== "object";
  const say = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const collect = (o: any) => {
    if (Array.isArray(o))
      for (const x of o) {
        const f = typeof x === "string" ? cut(x) : x && typeof x.name === "string" && plain(x.value) ? { a: x.name, b: say(x.value), literal: true } : null;
        if (f) out.push(f);
      }
    else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) if (plain(v)) out.push({ a: k, b: say(v), literal: true });
  };
  let inside = false;
  const look = (o: any) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o))
      if (/^env(ironment)?$/i.test(k) && v && typeof v === "object") {
        inside = true;
        collect(v);
      } else look(v);
  };
  look(top);
  if (!inside) collect(top);
  return out;
}

/** The -e and --env of a docker run line (or of a part of one). */
function fromFlags(text: string): Found[] {
  const w = words(text.replace(/[ \t]*[\\`^][ \t]*\n/g, " "));
  const out: Found[] = [];
  for (let i = 0; i < w.length; i++) {
    const v = w[i] === "-e" || w[i] === "--env" ? w[++i] : /^--env=/.test(w[i]) ? w[i].slice(6) : /^-e[A-Za-z_]\w*=/.test(w[i]) ? w[i].slice(2) : undefined;
    const f = v !== undefined && cut(v);
    if (f) out.push({ ...f, literal: false });
  }
  return out;
}

const indent = (l: string) => l.length - l.trimStart().length;

/** The lines under the keys named (environment:), when the text has such; else null. */
function blocks(lines: string[], key: string): string[] | null {
  const head = new RegExp(`^\\s*(- )?(${key})\\s*:\\s*(#.*)?$`);
  const out: string[] = [];
  let any = false;
  for (let i = 0; i < lines.length; i++) {
    if (!head.test(lines[i])) continue;
    any = true;
    const at = indent(lines[i].replace(/^(\s*)- /, "$1  "));
    for (; i + 1 < lines.length; i++) {
      const l = lines[i + 1];
      if (l.trim() && !(indent(l) > at || (indent(l) === at && /^\s*-\s/.test(l)))) break;
      out.push(l);
    }
  }
  return any ? out : null;
}

function fromLines(all: string[]): { found: Found[]; skipped: string[] } {
  const whole = all.join("\n");
  const block = blocks(all, "environment|env") ?? (/^kind:\s*(ConfigMap|Secret)\b/m.test(whole) ? blocks(all, "stringData") ?? blocks(all, "data") : null);
  // A whole compose or Kubernetes file that sets none: its other keys are not variables.
  if (!block && /^(services|apiVersion)\s*:/m.test(whole)) return { found: [], skipped: [] };
  const lines = block ?? all;
  const found: Found[] = [];
  const skipped: string[] = [];
  // Sentences look like "Name: words" too: beside lines that are not
  // settings, a name before a colon has to look like one.
  const doubtful: { f: Found; line: string }[] = [];
  let prose = false;

  for (let i = 0; i < lines.length; i++) {
    const whole = lines[i];
    let l = whole.trim();
    if (!l || /^(#|\/\/|```|---$|[{}[\]],?$)/.test(l)) continue;
    const bullet = /^[-*•·]\s+/.exec(l);
    if (bullet) l = l.slice(bullet[0].length).trim();

    // Kubernetes: "- name: X", its "value: …" on the next line.
    const named = bullet && /^name\s*:\s*["']?([^"'\s]+)["']?\s*$/.exec(l);
    const next = lines[i + 1]?.trim() ?? "";
    if (named && /^value(From)?\s*:/.test(next)) {
      const v = /^value\s*:\s*(.*)$/.exec(next);
      i++;
      if (v) {
        const got = value(v[1], lines, i, true);
        i = got.at;
        found.push({ a: named[1], b: got.text, literal: true });
      } else {
        skipped.push(`${named[1]} (${next})`);
        while (i + 1 < lines.length && lines[i + 1].trim() && indent(lines[i + 1]) > indent(whole)) i++;
      }
      continue;
    }

    // Shells: "$ export A=1", "set A=1", "$env:A = '1'".
    l = l.replace(/^\$\s+/, "").replace(/^PS [^>]*>\s*/, "");
    const cmd = /^set\s+(?:"([^=]+=.*)"|(\w[^=]*=.*))$/i.exec(l);
    if (cmd) {
      const f = cut(cmd[1] ?? cmd[2]);
      if (f) {
        found.push(f);
        continue;
      }
    }
    l = l.replace(/^\$env:/i, "").replace(/^setenv\s+(\w+)\s+/, "$1=");

    // A Dockerfile's ENV, and export: several on a line, lines joined by "\".
    const many = /^(ENV|export|declare -x)\s+(.*)$/.exec(l);
    if (many) {
      let rest = many[2];
      while (/\\\s*$/.test(rest) && i + 1 < lines.length) rest = rest.replace(/\\\s*$/, " ") + lines[++i].trim();
      const w = words(rest.replace(/\s+#\s.*$/, ""));
      const old = many[1] === "ENV" && w.length > 1 && !w[0].includes("=") && NAME.test(w[0]);
      const each = old ? [{ a: w[0], b: w.slice(1).join(" ") }] : w.map((x) => (x.includes("=") ? cut(x) : null));
      if (each.length && each.every(Boolean)) {
        // In '…' a shell leaves ${…} alone.
        found.push(...(each as Found[]).map((f) => ({ ...f, literal: rest.includes("'") })));
        continue;
      }
      if (many[1] === "ENV" || !rest.includes("=")) {
        skipped.push(whole.trim());
        prose = true;
        continue;
      }
      l = rest;
    }

    // "KEY=value" quoted as one: a list in YAML or JSON.
    const one = /^(["'])([A-Za-z_][\w.-]*=.*)\1,?\s*(#.*)?$/.exec(l);
    if (one && !one[2].slice(0, one[2].indexOf("=")).includes(one[1])) {
      const f = cut(one[2])!;
      found.push({ ...f, literal: false, yaml: !!bullet });
      continue;
    }

    const kv = /^(["'`]?)([A-Za-z_][\w.-]*)\1\s*([=:])(.*)$/.exec(l);
    if (kv && (kv[3] === "=" || kv[1] || /^(\s|$)/.test(kv[4]))) {
      const colon = kv[3] === ":";
      if (colon && /^\s*[{[]\s*$/.test(kv[4])) continue; // the start of what is inside
      const got = value(kv[4], lines, i, colon, colon && !!kv[1], indent(whole));
      i = got.at;
      const f: Found = { a: kv[2], b: got.text, literal: got.literal, yaml: colon || !!bullet };
      if (colon && !block && !kv[1] && !/^[^a-z]+$|[._]/.test(kv[2])) doubtful.push({ f, line: whole.trim() });
      found.push(f);
      continue;
    }
    if (block && bullet && NAME.test(l)) {
      found.push({ a: l, b: "", bare: true });
      continue;
    }

    // A table of two columns.
    const cells = /^\|?\s*`?([A-Z][A-Z0-9_]*)`?\s*(?:\t+|\|)\s*`?([^|`\t]*?)`?\s*\|?$/.exec(whole.trim());
    if (cells) {
      found.push({ a: cells[1], b: cells[2], literal: true });
      continue;
    }
    if (/^\|?[\s|:-]+\|?$/.test(l)) continue; // a table's rule
    skipped.push(whole.trim());
    prose = true;
  }
  if (!prose || !doubtful.length) return { found, skipped };
  const out = new Set(doubtful.map((d) => d.f));
  return { found: found.filter((f) => !out.has(f)), skipped: [...skipped, ...doubtful.map((d) => d.line)] };
}

/** A value as written after "=" or ":", its quotes and comment taken off; it may go on over the next lines. */
function value(raw: string, lines: string[], at: number, yaml: boolean, comma = false, from = 0): { text: string; at: number; literal?: boolean } {
  const s = raw.trim();
  const q = s[0];
  if (q === '"' || q === "'") {
    let text = s.slice(1);
    for (let i = at; ; ) {
      const end = closing(text, q);
      if (end >= 0) {
        if (!/^\s*[,;]?\s*(#.*)?$/.test(text.slice(end + 1).split("\n")[0])) break; // "a" and more: not a quoted value
        const inner = text.slice(0, end);
        if (q === "'") return { text: yaml ? inner.replace(/''/g, "'") : inner, at: i, literal: !yaml };
        return { text: /^[A-Za-z]:\\/.test(inner) ? inner : inner.replace(/\\([nrt"\\$])/g, (_, c) => ({ n: "\n", r: "\r", t: "\t" })[c as string] ?? c), at: i };
      }
      if (++i >= lines.length || i > at + 200) break;
      text += "\n" + lines[i];
    }
  }
  const fold = yaml && /^([|>])([+-]?)$/.exec(s);
  if (fold) {
    const part: string[] = [];
    while (at + 1 < lines.length && (!lines[at + 1].trim() || indent(lines[at + 1]) > from)) part.push(lines[++at]);
    while (part.length && !part[part.length - 1].trim()) part.pop();
    const left = Math.min(...part.filter((l) => l.trim()).map(indent));
    return { text: part.map((l) => l.slice(left)).join(fold[1] === "|" ? "\n" : " ") + (fold[2] === "-" ? "" : "\n"), at };
  }
  let text = raw.replace(/\s+#.*$/, "").trim();
  if (comma) text = text.replace(/,$/, "");
  return { text: yaml && /^(~|null)$/.test(text) ? "" : text, at };
}

function closing(text: string, q: string): number {
  for (let i = 0; i < text.length; i++) {
    if (q === '"' && text[i] === "\\") i++;
    else if (text[i] === q) {
      if (q === "'" && text[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}

/**
 * Reads the variables in a text. A ${NAME:-default} in a value becomes
 * what it stands for, as Compose would make it: a container is given
 * values, nobody fills them in later. In a compose file they are left
 * (keepVars): Compose does.
 */
export function parseEnv(input: string, keepVars = false): EnvText {
  const text = tidy(input);
  let found: Found[] = [];
  let skipped: string[] = [];
  const json = /^\s*[{[]/.test(text) ? fromJSON(text) : null;
  if (json) found = json;
  else if (/^\s*(-e|--env)[\s=]/m.test(text) || /\b(docker|podman|nerdctl)\s+(container\s+)?(run|create|exec)\b/.test(text)) found = fromFlags(text);
  if (!json && !found.length) ({ found, skipped } = fromLines(text.split("\n")));

  if (/^kind:\s*Secret\b/m.test(text) && !/^stringData\s*:/m.test(text)) found = found.map((f) => ({ ...f, b: unbase64(f.b), literal: true }));

  const by = new Map<string, Found>();
  for (const f of found) by.set(f.a, f); // said twice: the last one counts
  const open: string[] = [];
  if (keepVars) {
    // In a compose file a lone $ is written $$, and a value stays on its line here.
    const rows: Pair[] = [];
    for (const f of by.values())
      if (f.b.includes("\n")) skipped.push(`${f.a} (…)`);
      else rows.push({ a: f.a, b: f.yaml ? f.b : f.b.replace(/\$(?!\{)/g, "$$$$"), ...(f.bare && { bare: true }) });
    return { rows, skipped, open };
  }
  const rows = [...by.values()].map((f) => {
    if (f.literal) return { a: f.a, b: f.b };
    let left = false;
    const b = f.b.replace(/\$\$|\$\{([A-Za-z_]\w*)(?:(:?[-?])([^}]*))?\}/g, (all, name, op, dflt) => {
      if (all === "$$") return f.yaml ? "$" : all;
      const known = by.get(name);
      if (known && known !== f && !/\$\{/.test(known.b) && (known.b || !op?.startsWith(":"))) return known.b;
      if (op?.endsWith("-")) return dflt;
      left = true;
      return all;
    });
    if (left) open.push(f.a);
    return { a: f.a, b };
  });
  return { rows, skipped, open };
}

function unbase64(s: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  } catch {
    return s;
  }
}

/** Compose's lines (NAME=value, or NAME alone: taken from where it is run) as rows, and back. */
export const toRows = (lines: string[]): Pair[] =>
  lines.map((l) => {
    const at = l.indexOf("=");
    return at < 0 ? { a: l, b: "", bare: true } : { a: l.slice(0, at), b: l.slice(at + 1) };
  });
export const toLines = (rows: Pair[]) => rows.map((r) => (r.bare ? r.a : `${r.a}=${r.b}`));

/** Rows with others put in: a name already there takes the new value, in its place. */
export function mergeRows(rows: Pair[], add: Pair[]): Pair[] {
  const out = rows.filter((r) => r.a.trim() || r.b).map((r) => ({ ...r }));
  for (const p of add) {
    const have = out.find((r) => r.a.trim() === p.a);
    if (have) Object.assign(have, { b: p.b, bare: p.bare });
    else out.push({ ...p });
  }
  return out;
}

/** A text file's text: UTF-8, or what Windows also writes (UTF-16, the Korean code page). */
export async function readText(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("euc-kr").decode(bytes);
  }
}
