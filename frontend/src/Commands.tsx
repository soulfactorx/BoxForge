import { useCallback, useRef, useState } from "react";
import { call, type Run } from "./bridge";
import { friendly } from "./format";

/**
 * What a window has done, as docker commands: the newest shows in its
 * status bar, all of them in the history panel; with the last error.
 */
export function useCommands(runtime: string | undefined) {
  const [history, setHistory] = useState<{ cmd: string; at: number }[]>([]);
  const [error, setError] = useState("");
  // With containerd on its own the command is nerdctl, which takes the
  // docker command's words.
  const tool = useRef("docker");
  tool.current = runtime === "containerd" ? "nerdctl" : runtime === "podman" ? "podman" : "docker";
  const showCli = useCallback((shown: string) => {
    const command = tool.current === "docker" ? shown : shown.replace(/(^|[|;&(]\s*)docker /g, `$1${tool.current} `);
    setHistory((h) => (h.length && h[h.length - 1].cmd === command ? h : h.concat({ cmd: command, at: Date.now() }).slice(-200)));
  }, []);

  // Runs one engine call, showing the docker command it stands for, and the
  // engine's own message if it fails.
  const run: Run = useCallback(
    async (command: string, action: () => Promise<unknown>) => {
      showCli(command);
      setError("");
      try {
        await action();
        return true;
      } catch (e: any) {
        setError(friendly(e.message));
        return false;
      } finally {
        // The lists follow the engine's own change reports; some engines
        // miss one, so after anything done here they are read again.
        call("Refresh").catch(() => {});
      }
    },
    [showCli],
  );
  return { history, showCli, run, error, setError };
}

type Props = Pick<ReturnType<typeof useCommands>, "history" | "error" | "setError">;

/** The status bar at the bottom of a window, and the history opened from it. */
export function CommandBar({ history, error, setError }: Props) {
  const [showHistory, setShowHistory] = useState(false);
  // The entry last copied, by its time: the same command run again is another.
  const [copied, setCopied] = useState(0);
  const copy = (h: { cmd: string; at: number }) => navigator.clipboard?.writeText(h.cmd).then(() => setCopied(h.at), () => {});
  const last = history[history.length - 1];
  return (
    <>
      {showHistory && (
        <aside className="drawer history" data-testid="history">
          <header>
            <h2>명령 기록</h2>
            <button onClick={() => setShowHistory(false)}>닫기</button>
          </header>
          <div className="drawer-body">
            <p className="muted">BoxForge에서 한 일을 터미널에서 하려면 치는 명령입니다. 최근 것이 위에 있습니다.</p>
            <ol className="history-list">
              {history
                .slice()
                .reverse()
                .map((h) => (
                  <li key={h.at + h.cmd}>
                    <span className="muted nowrap">{new Date(h.at).toLocaleTimeString()}</span>
                    <code>{h.cmd}</code>
                    <button className="link" onClick={() => copy(h)}>
                      {copied === h.at ? "복사됨" : "복사"}
                    </button>
                  </li>
                ))}
            </ol>
          </div>
        </aside>
      )}
      <footer className="statusbar">
        {error ? (
          <span className="status-error" role="alert" data-testid="error">
            {error}
            <button className="link" onClick={() => setError("")}>
              닫기
            </button>
          </span>
        ) : last ? (
          <span className="cli" data-testid="cli">
            <span className="muted">같은 일을 하는 명령</span>
            <code>{last.cmd}</code>
            <button className="link" onClick={() => copy(last)}>
              {copied === last.at ? "복사됨" : "복사"}
            </button>
            <button className="link" onClick={() => setShowHistory(!showHistory)} data-testid="history-toggle">
              기록 {history.length}
            </button>
          </span>
        ) : (
          <span className="muted">작업을 하면 같은 일을 하는 docker 명령이 여기에 표시됩니다.</span>
        )}
      </footer>
    </>
  );
}
