import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Container, Run } from "./bridge";
import Terminal from "./Terminal";

/**
 * The shells opened from containers' detail, kept open while the detail
 * changes tab, shows another container or closes: each lives in a node of
 * its own, moved into the terminal tab while it shows and kept aside (hidden)
 * otherwise, so what runs in it carries on.
 */
export interface ContainerTerm {
  key: number;
  /** The container's id and name. */
  id: string;
  name: string;
  /** Its number among the container's terminals, for its label. */
  n: number;
  ended?: boolean;
}

const nodes = new Map<number, HTMLDivElement>();
let parking: HTMLDivElement | null = null;
const park = () => {
  if (!parking) {
    parking = document.createElement("div");
    parking.hidden = true;
    document.body.appendChild(parking);
  }
  return parking;
};
const nodeOf = (key: number) => {
  let n = nodes.get(key);
  if (!n) {
    n = document.createElement("div");
    n.className = "term-pane";
    n.dataset.testid = "term-pane";
    nodes.set(key, n);
  }
  return n;
};
let last = 0;

/** All the open terminals, rendered once: where they show is up to TermsTab. */
export function TermHost({ terms, setTerms, showCli, run }: { terms: ContainerTerm[]; setTerms: (f: (t: ContainerTerm[]) => ContainerTerm[]) => void; showCli: (cmd: string) => void; run: Run }) {
  // A closed one's node goes too.
  useEffect(() => {
    for (const [k, n] of nodes)
      if (!terms.some((t) => t.key === k)) {
        n.remove();
        nodes.delete(k);
      }
  }, [terms]);
  return (
    <>
      {terms.map((t) =>
        createPortal(
          <Terminal
            id={t.id}
            name={t.name}
            showCli={showCli}
            run={run}
            again='닫고 "새 터미널"로 다시 여세요.'
            onEnd={() => setTerms((all) => all.map((x) => (x.key === t.key ? { ...x, ended: true } : x)))}
          />,
          nodeOf(t.key),
          String(t.key),
        ),
      )}
    </>
  );
}

interface Props {
  c: Container;
  terms: ContainerTerm[];
  setTerms: (f: (t: ContainerTerm[]) => ContainerTerm[]) => void;
  active: number;
  setActive: (key: number) => void;
  showCli: (cmd: string) => void;
  /** Shows another container's terminals. */
  onGo?: (id: string) => void;
  /** In a container's own window: closing it closes them. */
  whole?: boolean;
}

/** The terminal tab of a container's detail: its terminals as tabs, opened, picked and closed. */
export function TermsTab({ c, terms, setTerms, active, setActive, showCli, onGo, whole }: Props) {
  const slot = useRef<HTMLDivElement>(null);
  const mine = terms.filter((t) => t.id === c.id);
  const shown = mine.find((t) => t.key === active) ?? mine[mine.length - 1];
  const others = [...new Map(terms.filter((t) => t.id !== c.id).map((t) => [t.id, { id: t.id, name: t.name, n: terms.filter((x) => x.id === t.id).length }])).values()];

  const add = () => {
    const key = ++last;
    // In place before it opens, so it opens at its size.
    const node = nodeOf(key);
    slot.current?.appendChild(node);
    setTerms((all) => [...all, { key, id: c.id, name: c.name, n: Math.max(0, ...all.filter((t) => t.id === c.id).map((t) => t.n)) + 1 }]);
    setActive(key);
  };
  const close = (keys: number[]) => setTerms((all) => all.filter((t) => !keys.includes(t.key)));

  // The first time the tab opens for a container, a terminal opens with it.
  useEffect(() => {
    if (!terms.some((t) => t.id === c.id)) add();
  }, []);

  // This container's terminals in the tab, the picked one showing.
  useEffect(() => {
    const box = slot.current;
    if (!box) return;
    for (const t of mine) {
      const n = nodeOf(t.key);
      if (n.parentElement !== box) box.appendChild(n);
      n.hidden = t.key !== shown?.key;
    }
    if (shown) {
      showCli(`docker exec -it ${c.name} sh`);
      requestAnimationFrame(() => nodeOf(shown.key).querySelector("textarea")?.focus());
    }
  }, [mine.map((t) => t.key).join(), shown?.key]);

  // Leaving the tab: aside, still open.
  useEffect(() => {
    const box = slot.current;
    return () => {
      for (const n of [...(box?.children ?? [])]) park().appendChild(n);
    };
  }, []);

  return (
    <div className="term ctr-terms">
      <div className="term-tabs" data-testid="term-tabs">
        <div className="term-tab-list" role="tablist" aria-label="열린 터미널">
          {mine.map((t) => {
            const label = `터미널 ${t.n}`;
            return (
              <span key={t.key} className={"term-tab" + (t.key === shown?.key ? " on" : "") + (t.ended ? " ended" : "")}>
                <button type="button" role="tab" aria-selected={t.key === shown?.key} title={t.ended ? "끝난 터미널" : undefined} onClick={() => setActive(t.key)}>
                  {label}
                </button>
                <button type="button" className="term-tab-close" aria-label={`${label} 닫기`} title="닫기 (그 안에서 돌던 것도 끕니다)" onClick={() => close([t.key])}>
                  ×
                </button>
              </span>
            );
          })}
        </div>
        <button type="button" className="link" onClick={add}>
          + 새 터미널
        </button>
        {mine.length > 1 && (
          <button type="button" className="link" onClick={() => close(mine.map((t) => t.key))}>
            모두 닫기
          </button>
        )}
      </div>
      {others.length > 0 && (
        <p className="help" data-testid="other-terms">
          다른 컨테이너에 열린 터미널:{" "}
          {others.map((o) => (
            <span key={o.id}>
              <button type="button" className="link" onClick={() => onGo?.(o.id)}>
                {`${o.name} (${o.n})`}
              </button>{" "}
              <button type="button" className="link" aria-label={`${o.name}의 터미널 모두 닫기`} title="그 컨테이너의 터미널을 모두 닫기" onClick={() => setTerms((all) => all.filter((t) => t.id !== o.id))}>
                ×
              </button>{" "}
            </span>
          ))}
        </p>
      )}
      {!mine.length && <p className="empty">열린 터미널이 없습니다. "새 터미널"로 여세요.</p>}
      <div ref={slot} className="term-slot" />
      {mine.length > 0 && <p className="help">{whole ? "다른 탭으로 가도 터미널은 열린 채로 남습니다. 이 창을 닫으면 함께 닫힙니다." : "다른 탭으로 가거나 이 창을 닫아도 터미널은 열린 채로 남습니다. 닫으려면 탭의 ×를 누르세요."}</p>}
    </div>
  );
}
