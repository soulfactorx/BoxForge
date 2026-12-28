import { useRef, useState } from "react";
import { mergeRows, parseEnv, readText, toLines, toRows } from "./envtext";
import type { Pair } from "./recipes";
import { Pairs } from "./RunDialog";

const sample = `POSTGRES_PASSWORD=secret
POSTGRES_DB=app
TZ=Asia/Seoul`;

interface Props {
  rows: Pair[];
  onChange: (rows: Pair[]) => void;
  /** Leave ${…} as written: Compose fills it in itself. */
  keepVars?: boolean;
  /** The text being put in, when its box is open. */
  text: string | null;
  setText: (t: string | null) => void;
}

/** Many variables put in at once, pasted as they were found or read from an env file. */
export function EnvPaste({ rows, onChange, keepVars, text, setText }: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [from, setFrom] = useState("");
  const [error, setError] = useState("");
  // What it did, and the rows before, to go back to while nothing else changed.
  const [done, setDone] = useState<{ added: number; changed: number; before: Pair[]; after: Pair[] } | null>(null);
  const got = text === null ? null : parseEnv(text, keepVars);
  const has = (name: string) => rows.some((r) => r.a.trim() === name);

  const read = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    // Far past any env file: the wrong file was picked.
    if (f.size > 1 << 20) return setError(`${f.name}: 너무 큰 파일입니다. 환경변수를 적은 글자 파일을 고르세요.`);
    const t = await readText(f);
    if (t.includes("\0")) return setError(`${f.name}: 글자 파일이 아닙니다.`);
    setFrom(f.name);
    setText(t);
  };
  const put = () => {
    if (!got?.rows.length) return;
    const after = mergeRows(rows, got.rows);
    const changed = got.rows.filter((r) => has(r.a)).length;
    setDone({ added: got.rows.length - changed, changed, before: rows, after });
    onChange(after);
    setText(null);
    setFrom("");
  };
  const close = () => {
    setText(null);
    setFrom("");
  };
  return (
    <div className="env-paste">
      <input
        ref={file}
        type="file"
        hidden
        aria-label=".env 파일"
        data-testid="env-file"
        onChange={(e) => {
          read(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {text === null && (
        <div className="env-paste-buttons">
          <button type="button" onClick={() => (setDone(null), setText(""))}>
            여러 개 붙여넣기
          </button>
          <button type="button" onClick={() => (setDone(null), file.current?.click())} title=".env 같은 파일 (docker run --env-file)">
            파일에서 넣기 (.env)
          </button>
        </div>
      )}
      {error && <p className="warn">{error}</p>}
      {done && JSON.stringify(done.after) === JSON.stringify(rows) && (
        <p className="help" role="status" data-testid="env-done">
          {`${done.added}개를 넣었습니다.`} {done.changed > 0 && `이미 있던 ${done.changed}개는 새 값으로 바꿨습니다.`}{" "}
          <button type="button" className="link" onClick={() => (onChange(done.before), setDone(null))}>
            되돌리기
          </button>
        </p>
      )}
      {got && text !== null && (
        <div className="env-paste-box" data-testid="env-paste">
          <p className="help">
            웹이나 문서에서 찾은 내용을 그대로 붙여넣으세요. <code>이름=값</code> 줄, .env 파일, compose · Kubernetes 파일, <code>docker run -e …</code> 명령, Dockerfile의 ENV, JSON에서 환경변수만 골라냅니다. 주석과 따옴표는 알아서 떼어 냅니다.
          </p>
          {from && (
            <p className="help">
              읽은 파일: <code>{from}</code>
            </p>
          )}
          <textarea autoFocus aria-label="붙여넣을 환경변수" rows={7} spellCheck={false} placeholder={sample} value={text} onChange={(e) => setText(e.target.value)} />
          {text.trim() !== "" && (
            <p className={got.rows.length ? "help" : "warn"} data-testid="env-found">
              {got.rows.length ? `환경변수 ${got.rows.length}개를 찾았습니다.` : "환경변수를 찾지 못했습니다. 이름=값 모양으로 적어 주세요."}
            </p>
          )}
          {got.rows.length > 0 && (
            <ul className="plain env env-preview">
              {got.rows.map((r) => (
                <li key={r.a}>
                  <code>{r.a}</code> = <code>{r.b}</code> {has(r.a) && <span className="muted">(이미 있음: 값을 바꿈)</span>}
                </li>
              ))}
            </ul>
          )}
          {got.open.length > 0 && (
            <p className="warn">
              {got.open.join(", ")}: <code>{"${…}"}</code> 자리는 원래 다른 곳에서 채우는 값입니다. 넣은 뒤 실제 값으로 고쳐 주세요.
            </p>
          )}
          {got.skipped.length > 0 && (
            <div className="help" data-testid="env-skipped">
              {`환경변수가 아니어서 건너뛴 줄 ${got.skipped.length}개:`}
              <ul className="plain">
                {got.skipped.slice(0, 5).map((s, i) => (
                  <li key={i}>
                    <code>{s.length > 90 ? s.slice(0, 90) + "…" : s}</code>
                  </li>
                ))}
                {got.skipped.length > 5 && <li>…</li>}
              </ul>
            </div>
          )}
          <div className="dialog-actions">
            <button type="button" onClick={close}>
              붙여넣기 닫기
            </button>
            <button type="button" className="primary" disabled={!got.rows.length} onClick={put}>
              {`${got.rows.length}개 넣기`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Rows of variables, which also take many at once: pasted into a name's box too. */
export function EnvPairs(props: { label: string; help: string; rows: Pair[]; onChange: (rows: Pair[]) => void; a: string; b: string }) {
  const [text, setText] = useState<string | null>(null);
  const paste = (i: number, t: string) => {
    if (!/[\n=]/.test(t.trim())) return false; // a name alone
    const got = parseEnv(t);
    if (!got.rows.length) return false;
    // Something to be seen first: the box shows it.
    if (got.skipped.length || got.open.length) setText(t);
    else {
      const rest = props.rows.filter((r, n) => n !== i || r.b);
      props.onChange(mergeRows(rest, got.rows));
    }
    return true;
  };
  return (
    <Pairs {...props} sep="=" onPasteName={paste}>
      <EnvPaste rows={props.rows} onChange={props.onChange} text={text} setText={setText} />
    </Pairs>
  );
}

/** The same for a compose file's lines, NAME=value each. */
export function EnvLines({ values, onChange }: { values: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState<string | null>(null);
  return <EnvPaste keepVars rows={toRows(values.filter((v) => v.trim()))} onChange={(rows) => onChange(toLines(rows))} text={text} setText={setText} />;
}
