import { useEffect, useRef, useState } from "react";
import { call, inWindow, mainWindow, on, showingContainer, STREAM_OPEN, type Container, type EngineStatus, type Image, type Network, viewer } from "./bridge";
import { CommandBar, useCommands } from "./Commands";
import { settingsOf } from "./Containers";
import { TermHost, type ContainerTerm } from "./ContainerTerms";
import Detail, { type Tab } from "./Detail";
import IssueReport from "./IssueReport";
import PathPicker from "./PathPicker";
import type { RunInit } from "./recipes";
import RunDialog from "./RunDialog";
import { stateLabel } from "./format";

/** The container this page is the window of, as its address says; null for the main page. */
export function windowOf(): { id: string; name: string; tab: Tab; dir: string; file: string } | null {
  const q = new URLSearchParams(location.search);
  const id = q.get("container");
  return id ? { id, name: q.get("name") ?? "", tab: (q.get("tab") || "overview") as Tab, dir: q.get("dir") ?? "", file: q.get("file") ?? "" } : null;
}

/**
 * One container's detail in a window of its own ("새 창으로 열기"), beside
 * the main window and others like it. It stays with the container through
 * being made again: that has another id and the same name.
 */
export default function ContainerWindow({ first }: { first: NonNullable<ReturnType<typeof windowOf>> }) {
  const [at, setAt] = useState<{ id: string; tab: Tab }>(first);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [containers, setContainers] = useState<Container[] | null>(null);
  const [images, setImages] = useState<Image[]>([]);
  const [networks, setNetworks] = useState<Network[]>([]);
  const [terms, setTerms] = useState<ContainerTerm[]>([]);
  const [editing, setEditing] = useState<RunInit | null>(null);
  // In a browser, nothing is asked for until its answers can arrive: a
  // log's or a terminal's first lines would be lost.
  const [listening, setListening] = useState(inWindow());
  const commands = useCommands(engine?.info?.runtime);
  const { showCli, run, setError } = commands;

  useEffect(() => {
    const load = () => {
      call<EngineStatus>("Engine").then(setEngine).catch(() => {});
      call<Container[]>("Containers").then((l) => setContainers(l ?? [])).catch(() => {});
      call<Image[]>("Images").then((l) => setImages(l ?? [])).catch(() => {});
      call<Network[]>("Networks").then((l) => setNetworks(l ?? [])).catch(() => {});
    };
    const off = [
      on("engine", setEngine),
      on("containers", (l) => setContainers(l ?? [])),
      on("images", (l) => setImages(l ?? [])),
      on("networks", (l) => setNetworks(l ?? [])),
      on(STREAM_OPEN, () => {
        setListening(true);
        load();
      }),
    ];
    load();
    return () => off.forEach((f) => f());
  }, []);

  // The look chosen in the main window, taken again on coming to this one.
  useEffect(() => {
    const look = () =>
      call<string>("Setting", "theme").then((t) => {
        if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
        else delete document.documentElement.dataset.theme;
      }, () => {});
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);

  const c = containers?.find((x) => x.id === at.id);
  // The names it has had, the newest last: made again, the old one is set
  // aside under another name first, and the new one takes its own.
  // None while one just gone to isn't in the list yet.
  const names = useRef([first.name]);
  const goTo = (id: string, tab: Tab) => {
    if (id !== at.id) names.current = [];
    setAt({ id, tab });
  };
  useEffect(() => {
    if (c && names.current[names.current.length - 1] !== c.name) names.current = [...names.current.filter((n) => n !== c.name), c.name];
  }, [c?.name]);
  // The engine it is on: the same name on another engine is not the same container.
  const engineOf = useRef("");
  useEffect(() => {
    if (c && !engineOf.current) call<string>("EngineLabel").then((l) => (engineOf.current = l), () => {});
  }, [!c]);
  useEffect(() => {
    if (c || !containers?.length || !names.current.length) return;
    const next = [...names.current].reverse().map((n) => containers.find((x) => x.name === n)).find(Boolean);
    if (!next) return;
    let stale = false;
    call<string>("EngineLabel").then((l) => !stale && (!engineOf.current || l === engineOf.current) && setAt((a) => ({ ...a, id: next.id })), () => {});
    return () => {
      stale = true;
    };
  }, [containers, c]);

  useEffect(() => {
    const name = c?.name ?? names.current[names.current.length - 1];
    if (!name) return;
    document.title = `${name} — BoxForge`;
    showingContainer(at.id, name);
  }, [at.id, c?.name]);

  useEffect(() => {
    if (containers) setTerms((all) => (all.every((t) => containers.some((x) => x.id === t.id && x.state === "running")) ? all : all.filter((t) => containers.some((x) => x.id === t.id && x.state === "running"))));
  }, [containers]);

  const toMain = mainWindow();
  return (
    <div className="solo" data-testid="container-window">
      {engine && !engine.connected && (
        <div className="banner" role="alert">
          <span>
            <strong>엔진에 연결할 수 없습니다.</strong> 다시 연결을 시도하고 있습니다.
          </span>
        </div>
      )}
      {c && listening ? (
        <Detail
          whole
          c={c}
          filesFirst={at.id === first.id ? first : undefined}
          tab={at.tab}
          onTab={(tab) => setAt((a) => ({ ...a, tab }))}
          showCli={showCli}
          run={run}
          onEdit={viewer() ? undefined : () => settingsOf(c).then(setEditing, (e) => setError(e.message))}
          terms={terms}
          setTerms={setTerms}
          onGo={(id) => goTo(id, "terminal")}
          tools={
            <>
              <span className="nowrap" data-testid="window-state">
                <span className={"dot " + (c.state === "running" ? "ok" : c.failed ? "bad" : "")} /> {stateLabel[c.state] ?? c.state}
              </span>
              {toMain && (
                <button type="button" onClick={toMain}>
                  전체 목록
                </button>
              )}
            </>
          }
        />
      ) : (
        <div className="solo-none">
          {containers && listening && engine?.connected && names.current.length > 0 ? (
            <p data-testid="window-gone">
              <strong>{names.current[names.current.length - 1]}</strong> 컨테이너가 없습니다. 삭제됐거나 다른 엔진에 있습니다. 같은 이름으로 다시 만들면 여기에 다시 나옵니다.
            </p>
          ) : (
            <p className="muted">불러오는 중…</p>
          )}
          {toMain && (
            <button type="button" onClick={toMain}>
              전체 목록
            </button>
          )}
        </div>
      )}
      <TermHost terms={terms} setTerms={setTerms} showCli={showCli} run={run} />
      <PathPicker />
      {editing && (
        <RunDialog
          init={editing}
          images={images}
          networks={networks}
          run={run}
          onClose={() => setEditing(null)}
          onStarted={(id) => {
            setEditing(null);
            if (id) goTo(id, "logs");
          }}
        />
      )}
      <IssueReport
        page="container-window"
        pageName="컨테이너 창"
        history={commands.history.map((h) => h.cmd)}
        error={commands.error}
        engine={engine?.connected && engine.info ? engine.info : null}
        showCli={showCli}
      />
      <CommandBar {...commands} />
    </div>
  );
}
