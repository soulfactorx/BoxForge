import { useEffect, useMemo, useRef, useState } from "react";
import { CodeEditor, type Mark } from "./CodeEditor";
import { langName, langOf } from "./syntax";
import { IconButton } from "./ui";

// A text file of a container or a volume, read or edited: coloured by its
// name, with find and (while editing) replace. Ctrl+F finds, Ctrl+H
// replaces, Enter and Shift+Enter go to the next and the one before.

const choices = ["", "yaml", "dockerfile", "json", "bash", "python", "javascript", "typescript", "go", "java", "kotlin", "xml", "css", "scss", "sql", "ini", "properties", "nginx", "markdown", "php", "ruby", "rust", "c", "cpp", "csharp", "lua", "perl", "powershell", "makefile", "groovy", "diff", "ignore"];

// Past this many found pieces, the rest are not marked (a single letter in
// a big file).
const markLimit = 5000;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where the query is in the text, or why it can't be looked for. */
function findAll(text: string, query: string, matchCase: boolean, regex: boolean): { marks: Mark[]; error: string } {
  if (!query) return { marks: [], error: "" };
  let re: RegExp;
  try {
    re = new RegExp(regex ? query : escape(query), matchCase ? "g" : "gi");
  } catch (e: any) {
    return { marks: [], error: "정규식이 맞지 않습니다" };
  }
  const marks: Mark[] = [];
  for (let m = re.exec(text); m && marks.length < markLimit; m = re.exec(text)) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    marks.push([m.index, m.index + m[0].length]);
  }
  return { marks, error: "" };
}

interface Props {
  path: string;
  value: string;
  /** Absent: the file is only read. */
  onChange?: (text: string) => void;
  label: string;
  testid?: string;
  autoFocus?: boolean;
}

export default function TextFile({ path, value, onChange, label, testid, autoFocus }: Props) {
  const editing = !!onChange;
  const auto = langOf(path);
  const [lang, setLang] = useState<string | null>(null); // null: by the name
  const shownLang = lang ?? auto;
  const [finding, setFinding] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [regex, setRegex] = useState(false);
  const [current, setCurrent] = useState(0);
  // Bumped to bring the current piece into view; not on typing, which
  // would pull the caret away.
  const [jump, setJump] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const findBox = useRef<HTMLInputElement>(null);

  const { marks, error } = useMemo(() => (finding ? findAll(value, query, matchCase, regex) : { marks: [] as Mark[], error: "" }), [finding, value, query, matchCase, regex]);
  const cur = marks.length ? Math.min(current, marks.length - 1) : -1;

  // The current piece is brought into view and selected (typing goes on there).
  const show = (i: number) => {
    const t = box.current;
    const m = marks[i];
    if (!t || !m) return;
    const before = value.slice(0, m[0]);
    const line = before.split("\n").length - 1;
    const col = m[0] - (before.lastIndexOf("\n") + 1);
    const cs = getComputedStyle(t);
    const lh = parseFloat(cs.lineHeight) || 19.5;
    const cw = (parseFloat(cs.fontSize) || 13) * 0.6;
    const top = line * lh;
    if (top < t.scrollTop || top > t.scrollTop + t.clientHeight - lh * 2) t.scrollTop = Math.max(0, top - t.clientHeight / 3);
    const left = col * cw;
    if (left < t.scrollLeft || left > t.scrollLeft + t.clientWidth - 80) t.scrollLeft = Math.max(0, left - t.clientWidth / 3);
    t.dispatchEvent(new Event("scroll"));
    t.setSelectionRange(m[0], m[1]);
  };
  useEffect(() => {
    if (cur >= 0) show(cur);
  }, [jump]);

  const go = (step: number) => {
    if (!marks.length) return;
    setCurrent((c) => (Math.min(c, marks.length - 1) + step + marks.length) % marks.length);
    setJump((j) => j + 1);
  };
  const open = (withReplace: boolean) => {
    const t = box.current;
    const picked = t ? value.slice(t.selectionStart, t.selectionEnd) : "";
    if (picked && !picked.includes("\n")) setQuery(picked);
    setFinding(true);
    if (withReplace && editing) setReplacing(true);
    setTimeout(() => findBox.current?.select(), 0);
  };
  const close = () => {
    setFinding(false);
    setReplacing(false);
    box.current?.focus();
  };

  // One piece replaced: the replacement may use $1… with a pattern.
  const one = (piece: string) => (regex ? piece.replace(new RegExp(query, matchCase ? "" : "i"), replacement) : replacement);
  const replaceOne = () => {
    if (!onChange || cur < 0) return;
    const [s, e] = marks[cur];
    onChange(value.slice(0, s) + one(value.slice(s, e)) + value.slice(e));
    setJump((j) => j + 1);
  };
  const replaceAll = () => {
    if (!onChange || !marks.length || error) return;
    const re = new RegExp(regex ? query : escape(query), matchCase ? "g" : "gi");
    onChange(regex ? value.replace(re, replacement) : value.replace(re, () => replacement));
    // The button goes grey with nothing left to find: the text keeps the keys (Ctrl+S).
    box.current?.focus();
  };

  return (
    <div
      className="text-file"
      onKeyDown={(e) => {
        const k = e.key.toLowerCase();
        if ((e.ctrlKey || e.metaKey) && (k === "f" || (k === "h" && editing))) {
          e.preventDefault();
          open(k === "h");
        } else if (e.key === "F3") {
          e.preventDefault();
          if (!finding) open(false);
          else go(e.shiftKey ? -1 : 1);
        }
      }}
    >
      <div className="text-tools">
        <button type="button" onClick={() => open(false)}>
          찾기 (Ctrl+F)
        </button>
        {editing && (
          <button type="button" onClick={() => open(true)}>
            바꾸기 (Ctrl+H)
          </button>
        )}
        <label className="muted text-lang">
          문법 색
          <select aria-label="문법 색" value={lang ?? "auto"} onChange={(e) => setLang(e.target.value === "auto" ? null : e.target.value)}>
            <option value="auto">{`자동: ${auto ? langName(auto) : "없음"}`}</option>
            {choices.map((c) => (
              <option key={c || "none"} value={c}>
                {c ? langName(c) : "없음"}
              </option>
            ))}
          </select>
        </label>
      </div>
      {finding && (
        <div className="find-bar" role="search" data-testid="find-bar">
          <div className="find-row">
            <input
              ref={findBox}
              className="field"
              aria-label="찾을 글"
              placeholder="찾을 글"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setCurrent(0);
                setJump((j) => j + 1);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  go(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  close();
                }
              }}
            />
            <span className="muted find-count" data-testid="find-count">
              {error || (query ? (marks.length ? `${cur + 1} / ${marks.length}${marks.length >= markLimit ? "+" : ""}` : "없음") : "")}
            </span>
            <IconButton icon="back" label="이전 (Shift+Enter)" onClick={() => go(-1)} />
            <IconButton icon="forward" label="다음 (Enter)" onClick={() => go(1)} />
            <label className="find-opt">
              <input
                type="checkbox"
                checked={matchCase}
                onChange={(e) => {
                  setMatchCase(e.target.checked);
                  setJump((j) => j + 1);
                }}
              />{" "}
              대소문자 구분
            </label>
            <label className="find-opt">
              <input
                type="checkbox"
                checked={regex}
                onChange={(e) => {
                  setRegex(e.target.checked);
                  setJump((j) => j + 1);
                }}
              />{" "}
              정규식
            </label>
            <IconButton icon="close" label="찾기 닫기 (Esc)" onClick={close} />
          </div>
          {replacing && editing && (
            <div className="find-row">
              <input
                className="field"
                aria-label="바꿀 글"
                placeholder={regex ? "바꿀 글 ($1 = 첫 괄호)" : "바꿀 글"}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    replaceOne();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                  }
                }}
              />
              <button type="button" onClick={replaceOne} disabled={cur < 0}>
                바꾸기
              </button>
              <button type="button" onClick={replaceAll} disabled={!marks.length}>
                {marks.length ? `모두 바꾸기 (${marks.length})` : "모두 바꾸기"}
              </button>
            </div>
          )}
        </div>
      )}
      <CodeEditor
        ref={box}
        lang={shownLang}
        className="editor"
        aria-label={label}
        testid={testid}
        value={value}
        onChange={onChange ?? (() => {})}
        readOnly={!editing}
        autoFocus={autoFocus}
        marks={marks}
        current={cur}
      />
    </div>
  );
}
