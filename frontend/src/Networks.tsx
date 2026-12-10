import { useMemo, useState } from "react";
import { call, type Container, type Network, type Run } from "./bridge";
import { ago, isUp } from "./format";
import { BulkBar, Dialog, Icon, IconButton, PickBox, useSelection } from "./ui";

interface Props {
  networks: Network[];
  containers: Container[];
  run: Run;
  onOpen: (containerId: string) => void;
}

const builtinHelp: Record<string, string> = {
  bridge: "따로 정하지 않은 컨테이너가 들어가는 기본 네트워크. 여기서는 이름으로 서로를 찾지 못합니다",
  host: "컨테이너가 내 PC의 네트워크를 그대로 씀",
  none: "네트워크 없음",
};

export default function Networks({ networks, containers, run, onOpen }: Props) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<{ name: string; subnet: string } | null>(null);
  const [removing, setRemoving] = useState<Network | null>(null);
  const [connecting, setConnecting] = useState<{ net: Network; id: string; find: string } | null>(null);
  const [pruning, setPruning] = useState(false);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return networks
      .map((n) => ({
        n,
        members: containers
          .filter((c) => c.networks.some((a) => a.network === n.name))
          .sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name)),
      }))
      .filter(({ n }) => !q || n.name.toLowerCase().includes(q) || n.project.toLowerCase().includes(q))
      .sort((a, b) => Number(a.n.builtin) - Number(b.n.builtin) || a.n.name.localeCompare(b.n.name));
  }, [networks, containers, query]);
  const idle = rows.filter((r) => !r.n.builtin && r.members.length === 0);

  const confirmCreate = async () => {
    if (!creating) return;
    const name = creating.name.trim();
    const subnet = creating.subnet.trim();
    setCreating(null);
    if (name) await run(`docker network create ${subnet ? `--subnet ${subnet} ` : ""}${name}`, () => call("CreateNetwork", name, subnet));
  };

  // The engine's own networks can't be removed: not offered for picking.
  const pickable = rows.filter((r) => !r.n.builtin);
  const pick = useSelection(pickable.map((r) => r.n.id));
  const picked = pickable.filter((r) => pick.has(r.n.id));
  const [bulkRemoving, setBulkRemoving] = useState(false);
  // One at a time, every failure told together at the end.
  const each = async <T,>(list: T[], name: (x: T) => string, work: (x: T) => Promise<unknown>) => {
    const failed: string[] = [];
    for (const x of list) {
      try {
        await work(x);
      } catch (e: any) {
        failed.push(`${name(x)}: ${e.message ?? e}`);
      }
    }
    if (failed.length) throw new Error(failed.join("\n"));
  };
  const confirmBulkRemove = async () => {
    const list = picked.filter((r) => r.members.length === 0).map((r) => r.n);
    setBulkRemoving(false);
    pick.clear();
    if (list.length === 0) return;
    await run(`docker network rm ${list.map((n) => n.name).join(" ")}`, () => each(list, (n) => n.name, (n) => call("RemoveNetwork", n.id)));
  };

  const confirmRemove = async () => {
    if (!removing) return;
    const n = removing;
    setRemoving(null);
    await run(`docker network rm ${n.name}`, () => call("RemoveNetwork", n.id));
  };

  const confirmConnect = async () => {
    if (!connecting) return;
    const { net, id } = connecting;
    const c = containers.find((x) => x.id === id);
    setConnecting(null);
    if (c) await run(`docker network connect ${net.name} ${c.name}`, () => call("ConnectNetwork", net.id, c.id));
  };

  const disconnect = (n: Network, c: Container) =>
    run(`docker network disconnect ${n.name} ${c.name}`, () => call("DisconnectNetwork", n.id, c.id));

  const confirmPrune = async () => {
    setPruning(false);
    await run("docker network prune -f", () => call("PruneNetworks"));
  };

  return (
    <section>
      <header className="page-head">
        <h1>네트워크</h1>
        <input className="search" type="search" placeholder="이름·프로젝트 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
        {idle.length > 0 && <button onClick={() => setPruning(true)}>안 쓰는 네트워크 정리</button>}
        <button className="primary" onClick={() => setCreating({ name: "", subnet: "" })}>
          새 네트워크
        </button>
      </header>
      <p className="lead">
        같은 네트워크에 있는 컨테이너끼리는 컨테이너 이름을 주소로 써서 서로 접속할 수 있습니다. 예를 들어 앱 컨테이너에서
        데이터베이스 주소로 <code>db:5432</code>를 씁니다. 직접 만든 네트워크에서만 이렇게 됩니다.
      </p>

      <BulkBar count={pick.size} onClear={pick.clear}>
        <button type="button" className="danger" onClick={() => setBulkRemoving(true)}>
          삭제
        </button>
      </BulkBar>

      {rows.length === 0 ? (
        <p className="empty">{networks.length === 0 ? "네트워크가 없습니다." : "조건에 맞는 네트워크가 없습니다."}</p>
      ) : (
        <table className="grid networks-grid">
          <thead>
            <tr>
              <th className="pick">
                <PickBox label="보이는 네트워크 모두 고르기" state={pick.state(pickable.map((r) => r.n.id))} disabled={pickable.length === 0} onChange={(on) => pick.setMany(pickable.map((r) => r.n.id), on)} />
              </th>
              <th>이름</th>
              <th>주소 범위</th>
              <th>연결된 컨테이너</th>
              <th>만든 때</th>
              <th className="actions">작업</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ n, members }) => (
              <tr key={n.id} className={pick.has(n.id) ? "picked" : ""} data-testid={`network-${n.name}`}>
                <td className="pick">{!n.builtin && <PickBox label={`${n.name} 고르기`} state={pick.has(n.id)} onChange={() => pick.toggle(n.id)} />}</td>
                <td className="name-cell">
                  <div className="name-wrap">
                    <span className="avatar">
                      <Icon name="network" />
                    </span>
                    <div className="name-text">
                      <span className="name">{n.name}</span>
                      {n.builtin && <span className="pill tag-inline">기본</span>}
                      {n.internal && <span className="pill tag-inline">외부 차단</span>}
                      <span className="sub">{n.builtin ? builtinHelp[n.name] : n.project ? `Compose · ${n.project}` : n.driver}</span>
                    </div>
                  </div>
                </td>
                <td className="nowrap">
                  {n.subnet ? (
                    <>
                      <code>{n.subnet}</code>
                      {n.gateway && <span className="sub">게이트웨이 {n.gateway}</span>}
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>
                  {members.length === 0 ? (
                    <span className="muted">없음</span>
                  ) : (
                    <span className="used">
                      {members.map((c) => {
                        const ip = c.networks.find((a) => a.network === n.name)?.ip;
                        return (
                          <span key={c.id} className="member">
                            <button className="link" title="이 컨테이너의 상세 보기" onClick={() => onOpen(c.id)}>
                              {c.name}
                            </button>
                            {ip && <code className="muted">{ip}</code>}
                            {n.name !== "host" && n.name !== "none" && (
                              <button className="link unlink" title={`${c.name}을(를) 이 네트워크에서 떼기`} aria-label={`${c.name} 연결 끊기`} onClick={() => disconnect(n, c)}>
                                끊기
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </td>
                <td className="muted nowrap">{ago(n.created)}</td>
                <td className="actions">
                  {n.name !== "host" && n.name !== "none" && (
                    <IconButton icon="plus" label="컨테이너 연결" onClick={() => setConnecting({ net: n, id: "", find: "" })} />
                  )}
                  {!n.builtin && <IconButton icon="trash" label="삭제" tone="danger" onClick={() => setRemoving(n)} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {creating && (
        <Dialog title="새 네트워크" onClose={() => setCreating(null)}>
          <p>컨테이너들이 이름으로 서로를 찾을 수 있는 네트워크를 만듭니다.</p>
          <form
            className="run-form"
            onSubmit={(e) => {
              e.preventDefault();
              confirmCreate();
            }}
          >
            <label>
              이름
              <input autoFocus placeholder="예: myapp" value={creating.name} onChange={(e) => setCreating({ ...creating, name: e.target.value })} />
            </label>
            <label>
              주소 범위
              <input placeholder="비워 두면 Docker가 정합니다 (예: 172.30.0.0/16)" value={creating.subnet} onChange={(e) => setCreating({ ...creating, subnet: e.target.value })} />
              <span className="help">대부분 비워 두면 됩니다. 회사 네트워크 주소와 겹칠 때만 직접 정합니다.</span>
            </label>
            <div className="dialog-actions">
              <button type="button" onClick={() => setCreating(null)}>
                취소
              </button>
              <button className="primary" type="submit" disabled={!creating.name.trim()}>
                만들기
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {connecting && (
        <Dialog title="컨테이너 연결" onClose={() => setConnecting(null)}>
          <p>
            <strong>{connecting.net.name}</strong> 네트워크에 컨테이너를 연결합니다. 컨테이너는 여러 네트워크에 동시에 있을 수 있습니다.
          </p>
          {(() => {
            const all = containers.filter((c) => !c.system && !c.networks.some((a) => a.network === connecting.net.name)).sort((a, b) => a.name.localeCompare(b.name));
            const q = connecting.find.trim().toLowerCase();
            const shown = q ? all.filter((c) => [c.name, c.image, c.project, c.service].some((t) => t?.toLowerCase().includes(q))) : all;
            return (
              <div className="connect-pick">
                <input
                  className="field"
                  type="search"
                  autoFocus
                  aria-label="연결할 컨테이너 찾기"
                  placeholder="이름 · 이미지 · Compose 프로젝트로 찾기"
                  value={connecting.find}
                  onChange={(e) => {
                    const find = e.target.value;
                    const t = find.trim().toLowerCase();
                    const still = all.some((c) => c.id === connecting.id && (!t || [c.name, c.image, c.project, c.service].some((x) => x?.toLowerCase().includes(t))));
                    setConnecting({ ...connecting, find, id: still ? connecting.id : "" });
                  }}
                  onKeyDown={(e) => {
                    // Enter takes the only one found.
                    if (e.key === "Enter" && shown.length === 1) {
                      e.preventDefault();
                      setConnecting({ ...connecting, id: shown[0].id });
                    }
                  }}
                />
                <div className="pick-list connect-list" role="listbox" aria-label="연결할 컨테이너">
                  {all.length === 0 ? (
                    <p className="muted">연결할 수 있는 컨테이너가 없습니다. 모두 이미 이 네트워크에 있습니다.</p>
                  ) : shown.length === 0 ? (
                    <p className="muted">{`"${connecting.find.trim()}"에 맞는 컨테이너가 없습니다.`}</p>
                  ) : (
                    shown.map((c) => (
                      <button
                        type="button"
                        key={c.id}
                        role="option"
                        aria-selected={connecting.id === c.id}
                        className={"connect-option" + (connecting.id === c.id ? " on" : "")}
                        onClick={() => setConnecting({ ...connecting, id: c.id })}
                        onDoubleClick={() => setConnecting({ ...connecting, id: c.id })}
                      >
                        <span className={"dot" + (isUp(c) ? " ok" : "")} />
                        <span className="connect-name">
                          <strong>{c.name}</strong>
                          <span className="sub">
                            {c.project ? `Compose · ${c.project} · ` : ""}
                            {c.image}
                          </span>
                        </span>
                        {!isUp(c) && <span className="muted">멈춤</span>}
                      </button>
                    ))
                  )}
                </div>
                <p className="muted sub">{q ? `${all.length}개 중 ${shown.length}개` : `${all.length}개`}</p>
              </div>
            );
          })()}
          <div className="dialog-actions">
            <button onClick={() => setConnecting(null)}>취소</button>
            <button className="primary" disabled={!connecting.id} onClick={confirmConnect}>
              연결
            </button>
          </div>
        </Dialog>
      )}

      {bulkRemoving && (
        <Dialog title={`네트워크 ${picked.length}개 삭제`} onClose={() => setBulkRemoving(false)}>
          <p>고른 네트워크를 삭제합니다.</p>
          <ul className="bulk-list" data-testid="bulk-remove-list">
            {picked.map((r) => (
              <li key={r.n.id}>
                <strong>{r.n.name}</strong>{" "}
                {r.members.length > 0 && <span className="warn">{`· ${r.members.map((c) => c.name).join(", ")}가 연결돼 있어 지우지 않습니다`}</span>}
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button type="button" onClick={() => setBulkRemoving(false)}>
              취소
            </button>
            <button type="button" className="danger solid" disabled={picked.every((r) => r.members.length > 0)} onClick={confirmBulkRemove}>
              {`${picked.filter((r) => r.members.length === 0).length}개 삭제`}
            </button>
          </div>
        </Dialog>
      )}

      {removing && (
        <Dialog title="네트워크 삭제" onClose={() => setRemoving(null)}>
          <p>
            <strong>{removing.name}</strong> 네트워크를 삭제합니다.
          </p>
          {containers.some((c) => c.networks.some((a) => a.network === removing.name)) && (
            <p className="warn">연결된 컨테이너가 있어 엔진이 삭제를 거부할 수 있습니다. 먼저 연결을 끊으세요.</p>
          )}
          <div className="dialog-actions">
            <button onClick={() => setRemoving(null)}>취소</button>
            <button className="danger solid" onClick={confirmRemove}>
              삭제
            </button>
          </div>
        </Dialog>
      )}

      {pruning && (
        <Dialog title="안 쓰는 네트워크 정리" onClose={() => setPruning(false)}>
          <p>컨테이너가 하나도 연결되지 않은 네트워크 {idle.length}개를 삭제합니다.</p>
          <ul className="plain doomed">
            {idle.map(({ n }) => (
              <li key={n.id}>
                <code>{n.name}</code>
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button onClick={() => setPruning(false)}>취소</button>
            <button className="danger solid" onClick={confirmPrune}>
              {idle.length}개 삭제
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
