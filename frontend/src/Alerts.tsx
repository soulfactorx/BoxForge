import { useEffect, useRef, useState } from "react";
import { call, on, type Container } from "./bridge";
import { Icon } from "./ui";

interface Alert {
  key: string;
  id: string;
  name: string;
  text: string;
  /** Ended as it should, by itself: a note, not a warning. */
  ok?: boolean;
}

/** Whether alerts are on (the setting "notify.fail", on unless turned off). */
let enabled = true;
export function setAlerts(on: boolean) {
  enabled = on;
}

/** Asks the system to show notifications too (a browser asks the user). */
export async function allowSystem(): Promise<string> {
  if (!("Notification" in window)) return "unsupported";
  if (Notification.permission === "default") return await Notification.requestPermission();
  return Notification.permission;
}

/**
 * Watches the containers and says so when one fails or turns unhealthy:
 * a note in the corner of the window, and a system notification when
 * those are allowed. A container that the user stopped is not a failure.
 */
export default function Alerts({ containers, engine, onOpen }: { containers: Container[]; engine: string; onOpen: (id: string, tab?: "overview" | "logs") => void }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const last = useRef<{ engine: string; seen: Map<string, Container> } | null>(null);

  useEffect(() => {
    call<string>("Setting", "notify.fail").then(
      (v) => (enabled = v !== "off"),
      () => {},
    );
  }, []);

  // Containers already told about lately (by the engine's report or the list), not told twice.
  const told = useRef(new Map<string, number>());
  const fresh = (id: string) => {
    const at = told.current.get(id);
    if (at && Date.now() - at < 60_000) return false;
    told.current.set(id, Date.now());
    return true;
  };
  const tell = (list: Alert[]) => {
    if (list.length === 0) return;
    setAlerts((a) => [...a, ...list].slice(-4));
    // A note that all went well goes by itself.
    for (const f of list.filter((f) => f.ok)) setTimeout(() => setAlerts((all) => all.filter((x) => x.key !== f.key)), 10_000);
    if ("Notification" in window && Notification.permission === "granted") {
      // The system's own notifications are for what went wrong.
      for (const f of list.filter((f) => !f.ok)) {
        try {
          const n = new Notification(`BoxForge: ${f.name}`, {
            body: f.text,
            tag: f.key,
          });
          n.onclick = () => {
            window.focus();
            onOpen(f.id);
          };
        } catch {
          // no system notifications here (a desktop window may not have them)
        }
      }
    }
  };
  const failNote = (id: string, name: string, code: number): Alert => ({
    key: id + "f" + Date.now(),
    id,
    name,
    text: `실패로 멈췄습니다 (종료 코드 ${code})`,
  });
  const okNote = (id: string, name: string): Alert => ({
    key: id + "o" + Date.now(),
    id,
    name,
    text: "정상적으로 끝났습니다 (종료 코드 0)",
    ok: true,
  });

  // As the engine reports it: also a container run with --rm, gone before
  // the list could show how it ended.
  useEffect(
    () =>
      on("ended", (e: { id: string; name: string; code: number; failed: boolean; asked: boolean }) => {
        if (!enabled || e.asked) return;
        if (e.failed && fresh(e.id)) tell([failNote(e.id, e.name, e.code)]);
        else if (e.code === 0 && fresh(e.id)) tell([okNote(e.id, e.name)]);
      }),
    [],
  );

  // As the list shows it, for engines that don't report it.
  useEffect(() => {
    const now = new Map(containers.map((c) => [c.id, c]));
    const before = last.current;
    last.current = { engine, seen: now };
    // The first list of an engine is how things are, not what happened.
    if (!before || before.engine !== engine || before.seen.size === 0 || !enabled) return;
    const list: Alert[] = [];
    for (const c of containers) {
      const was = before.seen.get(c.id);
      if (!was || c.system) continue;
      if (c.failed && !was.failed && was.state === "running") fresh(c.id) && list.push(failNote(c.id, c.name, c.exitCode));
      // Ended by itself with 0: its program finished its work (a job, a test run).
      else if (was.state === "running" && (c.state === "exited" || c.state === "dead") && c.exitKnown && c.exitCode === 0 && !c.asked) fresh(c.id) && list.push(okNote(c.id, c.name));
      else if (c.health === "unhealthy" && was.health !== "unhealthy")
        list.push({
          key: c.id + "h" + Date.now(),
          id: c.id,
          name: c.name,
          text: "상태 검사가 이상을 알립니다",
        });
    }
    tell(list);
  }, [containers, engine]);

  if (alerts.length === 0) return null;
  return (
    <div className="alerts" role="status" data-testid="alerts">
      {alerts.map((a) => {
        // Run with --rm: gone once it ended, nothing to open.
        const gone = !containers.some((c) => c.id === a.id);
        return (
          <div key={a.key} className={"alert" + (a.ok ? " ok" : "")} data-kind={a.ok ? "ok" : "fail"}>
            <button
              type="button"
              className="alert-body"
              disabled={gone}
              onClick={() => {
                onOpen(a.id, a.ok ? "logs" : "overview");
                setAlerts((all) => all.filter((x) => x.key !== a.key));
              }}
            >
              <strong>{a.name}</strong>
              <span>{a.text}</span>
              <span className="sub">{gone ? "끝나면 지워지게 실행한 컨테이너(--rm)라 목록에서 사라졌습니다" : a.ok ? "눌러서 기록 보기" : "눌러서 이유 보기"}</span>
            </button>
            <button type="button" className="icon-btn" aria-label="알림 닫기" onClick={() => setAlerts((all) => all.filter((x) => x.key !== a.key))}>
              <Icon name="close" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
