import { forwardRef, useLayoutEffect, useMemo, useRef, type ReactNode, type TextareaHTMLAttributes } from "react";
import { highlightHtml, hljsHas } from "./syntax";

/** A found piece of the text: where it starts and ends. */
export type Mark = [number, number];

// Past this, colouring each key stroke would be felt: the text stays plain.
const colourLimit = 300 << 10;

/**
 * A text box for YAML (Compose files, Kubernetes objects) or a Dockerfile
 * with its parts in colour. The text is still a plain textarea, written in
 * as before; the colours are a copy drawn under it, kept at the same place
 * as it scrolls.
 */
export const CodeEditor = forwardRef<
  HTMLTextAreaElement,
  Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
    value: string;
    onChange: (text: string) => void;
    /** yaml, dockerfile, ignore, a language of syntax.ts, or "" for plain text. */
    lang?: string;
    /** Pieces found by a search, the current one apart. */
    marks?: Mark[];
    current?: number;
    testid?: string;
  }
>(function CodeEditor({ value: given, onChange, className, onScroll, lang = "yaml", marks, current = -1, testid, ...rest }, ref) {
  // A textarea keeps a line's end as "\n" alone; a "\r" left in the copy
  // under it would be one more line there, and all below drawn off its place.
  const value = useMemo(() => (given.includes("\r") ? given.replace(/\r\n?/g, "\n") : given), [given]);
  const under = useRef<HTMLPreElement>(null);
  const over = useRef<HTMLPreElement>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const coloured = useMemo((): { nodes?: ReactNode; html?: string } => {
    if (value.length > colourLimit) return { nodes: value };
    if (lang === "dockerfile") return { nodes: highlightDockerfile(value) };
    if (lang === "ignore") return { nodes: highlightIgnore(value) };
    if (lang === "yaml") return { nodes: highlightYaml(value) };
    if (hljsHas(lang)) {
      try {
        return { html: highlightHtml(value, lang) };
      } catch {
        return { nodes: value };
      }
    }
    return { nodes: value };
  }, [value, lang]);
  // The found pieces, drawn as clear text with a background, between the
  // colours and the textarea.
  const found = useMemo(() => {
    if (!marks || marks.length === 0) return null;
    const out: ReactNode[] = [];
    let at = 0;
    marks.forEach(([s, e], i) => {
      out.push(value.slice(at, s));
      out.push(
        <mark key={i} className={i === current ? "cur" : undefined}>
          {value.slice(s, e)}
        </mark>,
      );
      at = e;
    });
    out.push(value.slice(at));
    return out;
  }, [marks, current, value]);
  // Drawn anew, the found pieces start where the text is scrolled to.
  useLayoutEffect(() => {
    if (over.current && box.current) {
      over.current.scrollTop = box.current.scrollTop;
      over.current.scrollLeft = box.current.scrollLeft;
    }
  }, [found]);
  return (
    <div className="code-edit" data-testid={testid}>
      {/* Its own class only: the textarea's (a dialog's, a list's) may lay it out otherwise. */}
      {coloured.html !== undefined ? (
        <pre className="code-under hljs-text" ref={under} aria-hidden="true" dangerouslySetInnerHTML={{ __html: coloured.html + "\n\n" }} />
      ) : (
        <pre className="code-under" ref={under} aria-hidden="true">
          {coloured.nodes}
          {"\n\n"}
        </pre>
      )}
      {found && (
        <pre className="code-under code-marks" ref={over} aria-hidden="true">
          {found}
          {"\n\n"}
        </pre>
      )}
      <textarea
        {...rest}
        ref={(el) => {
          box.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        className={className}
        wrap="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          for (const p of [under.current, over.current]) {
            if (p) {
              p.scrollTop = e.currentTarget.scrollTop;
              p.scrollLeft = e.currentTarget.scrollLeft;
            }
          }
          onScroll?.(e);
        }}
      />
    </div>
  );
});

const literal = /^(true|false|yes|no|on|off|null|~|-?\d[\d_]*(\.\d+)?([eE][-+]?\d+)?|0x[\da-fA-F]+|0o[0-7]+)$/i;

/** Where a comment starts in a line: a # at its start or after a space, outside quotes; -1 when none. */
function commentAt(line: string): number {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote && !(quote === '"' && line[i - 1] === "\\")) quote = "";
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:\-\[{,]/.test(line[i - 1])) quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return i;
  }
  return -1;
}

/** A value: quoted strings, numbers and words like true, ${VARIABLES}, anchors. */
function valueParts(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const t = text.trim();
  if (!t) return [text];
  const lead = text.slice(0, text.indexOf(t[0]));
  const tail = text.slice(lead.length + t.length);
  out.push(lead);
  // A flow list or map (command: ["java", "-cp", …]), or a line that goes on with one: each part in its own colour.
  if (/^[[{]/.test(t) || (/^["']/.test(t) && !/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/.test(t))) {
    out.push(...flowParts(t, key));
    out.push(tail);
    return out;
  }
  let cls = "";
  if (/^["']/.test(t)) cls = "y-str";
  else if (literal.test(t)) cls = "y-lit";
  else if (/^[&*!]\S*$/.test(t)) cls = "y-anchor";
  else if (/^[|>][-+]?\d*$/.test(t)) cls = "y-punct";
  if (cls)
    out.push(
      <span key={key} className={cls}>
        {t}
      </span>,
    );
  else {
    // Plain words; the ${…} Compose fills in stand out.
    t.split(/(\$\{[^}]*\}|\$[A-Za-z_]\w*)/).forEach((part, i) => {
      if (!part) return;
      out.push(
        part.startsWith("$") ? (
          <span key={key + i} className="y-var">
            {part}
          </span>
        ) : (
          <span key={key + i} className="y-val">
            {part}
          </span>
        ),
      );
    });
  }
  out.push(tail);
  return out;
}

/** The parts of a flow collection: strings, the brackets and commas, numbers and words. */
function flowParts(t: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  t.split(/("(?:[^"\\]|\\.)*"?|'(?:[^']|'')*'?|[[\]{},]|:\s)/).forEach((part, i) => {
    if (!part) return;
    const k = `${key}f${i}`;
    if (/^["']/.test(part))
      out.push(
        <span key={k} className="y-str">
          {part}
        </span>,
      );
    else if (/^([[\]{},]|:\s)$/.test(part))
      out.push(
        <span key={k} className="y-punct">
          {part}
        </span>,
      );
    else {
      const w = part.trim();
      if (!w) out.push(part);
      else {
        const lead = part.slice(0, part.indexOf(w[0]));
        out.push(
          lead,
          <span key={k} className={literal.test(w) ? "y-lit" : "y-val"}>
            {w}
          </span>,
          part.slice(lead.length + w.length),
        );
      }
    }
  });
  return out;
}

/** YAML as React nodes with a class for each kind of part. */
export function highlightYaml(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let block = -1; // the indent a block scalar (|, >) is deeper than; -1 when in none
  text.split("\n").forEach((line, n) => {
    if (n > 0) out.push("\n");
    const indent = line.length - line.trimStart().length;
    if (block >= 0) {
      if (line.trim() === "" || indent > block) {
        out.push(
          <span key={n} className="y-str">
            {line}
          </span>,
        );
        return;
      }
      block = -1;
    }
    const k = `${n}-`;
    const c = commentAt(line);
    const body = c >= 0 ? line.slice(0, c) : line;
    const comment = c >= 0 ? line.slice(c) : "";
    if (/^(---|\.\.\.)\s*$/.test(body))
      out.push(
        <span key={k + "d"} className="y-punct">
          {body}
        </span>,
      );
    else {
      // "  - key: value", "key: value", "- value"
      const m = /^(\s*)((?:-\s+)*)((?:"[^"]*"|'[^']*'|[^\s#'"\-][^:#]*?|-[^\s:#][^:#]*?)\s*)(:)(\s.*|$)/.exec(body);
      if (m) {
        const [, sp, dash, key, colon, rest] = m;
        out.push(sp);
        if (dash)
          out.push(
            <span key={k + "-"} className="y-punct">
              {dash}
            </span>,
          );
        out.push(
          <span key={k + "k"} className="y-key">
            {key}
          </span>,
        );
        out.push(
          <span key={k + ":"} className="y-punct">
            {colon}
          </span>,
        );
        out.push(...valueParts(rest, k + "v"));
        if (/^\s*[|>][-+]?\d*\s*$/.test(rest)) block = indent + dash.length;
      } else {
        const d = /^(\s*)((?:-\s+|-$)+)(.*)$/.exec(body);
        if (d) {
          out.push(
            d[1],
            <span key={k + "-"} className="y-punct">
              {d[2]}
            </span>,
            ...valueParts(d[3], k + "v"),
          );
          if (/^\s*[|>][-+]?\d*\s*$/.test(d[3])) block = indent;
        } else out.push(...valueParts(body, k + "v"));
      }
    }
    if (comment)
      out.push(
        <span key={k + "#"} className="y-com">
          {comment}
        </span>,
      );
  });
  return out;
}

// The instructions of a Dockerfile (MAINTAINER is old, still read).
const instruction = /^(\s*)(FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL|MAINTAINER)(?=\s|$)/i;

/** What follows an instruction: flags, strings, $VARIABLES, numbers, "AS name", &&, a closing \\. */
function dockerArgs(text: string, key: string, first: string): ReactNode[] {
  const out: ReactNode[] = [];
  // The JSON form: CMD ["java", "-jar", "app.jar"]
  const t = text.trim();
  if (/^\[/.test(t) && /\]\s*\\?$/.test(t)) {
    const lead = text.slice(0, text.indexOf("["));
    return [lead, ...flowParts(text.slice(lead.length), key)];
  }
  text.split(/("(?:[^"\\]|\\.)*"?|'[^']*'?|\$\{[^}]*\}|\$[A-Za-z_]\w*|--[\w-]+(?:=\S*)?|&&|\|\||\\$|\s+)/).forEach((part, i) => {
    if (!part) return;
    const k = `${key}a${i}`;
    if (/^\s+$/.test(part)) out.push(part);
    else if (/^["']/.test(part))
      out.push(
        <span key={k} className="y-str">
          {part}
        </span>,
      );
    else if (part.startsWith("$"))
      out.push(
        <span key={k} className="y-var">
          {part}
        </span>,
      );
    else if (part.startsWith("--"))
      out.push(
        <span key={k} className="y-anchor">
          {part}
        </span>,
      );
    else if (/^(&&|\|\||\\)$/.test(part))
      out.push(
        <span key={k} className="y-punct">
          {part}
        </span>,
      );
    else if (first === "FROM" && /^as$/i.test(part))
      out.push(
        <span key={k} className="y-key">
          {part}
        </span>,
      );
    else if (/^\d+(\/(tcp|udp))?$/.test(part))
      out.push(
        <span key={k} className="y-lit">
          {part}
        </span>,
      );
    else out.push(part);
  });
  return out;
}

/** A Dockerfile as React nodes: instructions, comments, and what each says. */
export function highlightDockerfile(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let goesOn = false; // the line before ended with \: this one is more of it
  let first = "";
  text.split("\n").forEach((line, n) => {
    if (n > 0) out.push("\n");
    const k = `${n}-`;
    // Comments: whole lines (also between the lines of a long RUN).
    if (/^\s*#/.test(line)) {
      out.push(
        <span key={k + "#"} className="y-com">
          {line}
        </span>,
      );
      return;
    }
    const m = goesOn ? null : instruction.exec(line);
    if (m) {
      first = m[2].toUpperCase();
      out.push(
        m[1],
        <span key={k + "i"} className="d-ins">
          {m[2]}
        </span>,
        ...dockerArgs(line.slice(m[0].length), k, first),
      );
    } else out.push(...dockerArgs(line, k, first));
    if (line.trim()) goesOn = /\\\s*$/.test(line);
  });
  return out;
}

/** A .dockerignore as React nodes: comments, "!" (keep after all), wildcards. */
export function highlightIgnore(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  text.split("\n").forEach((line, n) => {
    if (n > 0) out.push("\n");
    const k = `${n}-`;
    if (/^\s*#/.test(line)) {
      out.push(
        <span key={k + "#"} className="y-com">
          {line}
        </span>,
      );
      return;
    }
    const m = /^(\s*)(!?)(.*)$/.exec(line)!;
    out.push(m[1]);
    if (m[2])
      out.push(
        <span key={k + "!"} className="y-punct">
          !
        </span>,
      );
    m[3].split(/(\*\*|\*|\?)/).forEach((part, i) => {
      if (!part) return;
      out.push(
        /^(\*\*|\*|\?)$/.test(part) ? (
          <span key={k + i} className="y-anchor">
            {part}
          </span>
        ) : (
          part
        ),
      );
    });
  });
  return out;
}
