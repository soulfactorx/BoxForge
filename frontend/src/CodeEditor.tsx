import { forwardRef, useMemo, useRef, type ReactNode, type TextareaHTMLAttributes } from "react";

/**
 * A text box for YAML (Compose files, Kubernetes objects) with its parts in
 * colour. The text is still a plain textarea, written in as before; the
 * colours are a copy drawn under it, kept at the same place as it scrolls.
 */
export const CodeEditor = forwardRef<HTMLTextAreaElement, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & { value: string; onChange: (text: string) => void }>(
  function CodeEditor({ value, onChange, className, onScroll, ...rest }, ref) {
    const under = useRef<HTMLPreElement>(null);
    const coloured = useMemo(() => highlightYaml(value), [value]);
    return (
      <div className="code-edit">
        <pre className={"code-under " + (className ?? "")} ref={under} aria-hidden="true">
          {coloured}
          {"\n\n"}
        </pre>
        <textarea
          {...rest}
          ref={ref}
          className={className}
          wrap="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => {
            if (under.current) {
              under.current.scrollTop = e.currentTarget.scrollTop;
              under.current.scrollLeft = e.currentTarget.scrollLeft;
            }
            onScroll?.(e);
          }}
        />
      </div>
    );
  },
);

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
  if (cls) out.push(<span key={key} className={cls}>{t}</span>);
  else {
    // Plain words; the ${…} Compose fills in stand out.
    t.split(/(\$\{[^}]*\}|\$[A-Za-z_]\w*)/).forEach((part, i) => {
      if (!part) return;
      out.push(part.startsWith("$") ? <span key={key + i} className="y-var">{part}</span> : <span key={key + i} className="y-val">{part}</span>);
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
    if (/^["']/.test(part)) out.push(<span key={k} className="y-str">{part}</span>);
    else if (/^([[\]{},]|:\s)$/.test(part)) out.push(<span key={k} className="y-punct">{part}</span>);
    else {
      const w = part.trim();
      if (!w) out.push(part);
      else {
        const lead = part.slice(0, part.indexOf(w[0]));
        out.push(lead, <span key={k} className={literal.test(w) ? "y-lit" : "y-val"}>{w}</span>, part.slice(lead.length + w.length));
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
        out.push(<span key={n} className="y-str">{line}</span>);
        return;
      }
      block = -1;
    }
    const k = `${n}-`;
    const c = commentAt(line);
    const body = c >= 0 ? line.slice(0, c) : line;
    const comment = c >= 0 ? line.slice(c) : "";
    if (/^(---|\.\.\.)\s*$/.test(body)) out.push(<span key={k + "d"} className="y-punct">{body}</span>);
    else {
      // "  - key: value", "key: value", "- value"
      const m = /^(\s*)((?:-\s+)*)((?:"[^"]*"|'[^']*'|[^\s#'"\-][^:#]*?|-[^\s:#][^:#]*?)\s*)(:)(\s.*|$)/.exec(body);
      if (m) {
        const [, sp, dash, key, colon, rest] = m;
        out.push(sp);
        if (dash) out.push(<span key={k + "-"} className="y-punct">{dash}</span>);
        out.push(<span key={k + "k"} className="y-key">{key}</span>);
        out.push(<span key={k + ":"} className="y-punct">{colon}</span>);
        out.push(...valueParts(rest, k + "v"));
        if (/^\s*[|>][-+]?\d*\s*$/.test(rest)) block = indent + dash.length;
      } else {
        const d = /^(\s*)((?:-\s+|-$)+)(.*)$/.exec(body);
        if (d) {
          out.push(d[1], <span key={k + "-"} className="y-punct">{d[2]}</span>, ...valueParts(d[3], k + "v"));
          if (/^\s*[|>][-+]?\d*\s*$/.test(d[3])) block = indent;
        } else out.push(...valueParts(body, k + "v"));
      }
    }
    if (comment) out.push(<span key={k + "#"} className="y-com">{comment}</span>);
  });
  return out;
}
