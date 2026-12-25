import { useEffect, useRef, useState } from "react";
import { call, type Run, inWindow, upload, viewer } from "./bridge";
import { carriesFiles, dropZone, droppedFiles, type Dropped } from "./drops";
import { ago, bytes, shq } from "./format";
import { Dialog, Icon, IconButton, Note } from "./ui";
import Drawer from "./Drawer";
import TextFile from "./TextFile";

interface Entry {
  name: string;
  kind: "dir" | "file" | "link" | "other";
  size: number;
  modified: number;
  /** A link's: where it points, as written in it, and what is there (dir, file, none; unset when not known). */
  target?: string;
  targetKind?: "dir" | "file" | "none";
}

interface Preview {
  text: string;
  binary: boolean;
  truncated: boolean;
  size: number;
}

// A file written on Windows ends its lines with "\r\n"; the text box keeps
// "\n" alone. Shown and edited with "\n", written back as it was.
const lf = (text: string) => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);
const asBefore = (text: string, before: string) => (before.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text);

const join = (dir: string, name: string) => (dir === "/" ? "/" + name : dir + "/" + name);
/**
 * Where a link written as target, in the folder dir, leads: a clean path, or
 * null when that is not inside what is looked into. In a volume, a path from
 * / is where the containers that use it see it, not a place in the volume.
 */
function linkPath(dir: string, target: string, volume: boolean): string | null {
  if (target.startsWith("/") && volume) return null;
  const out: string[] = [];
  for (const part of (target.startsWith("/") ? target : dir + "/" + target).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) {
        if (volume) return null;
        continue; // above / is / again
      }
      out.pop();
    } else out.push(part);
  }
  return "/" + out.join("/");
}

const kindLabel: Record<string, string> = { dir: "폴더", file: "파일", link: "바로가기", other: "특수 파일" };

/** Where a files view is: its folder, the file open in it, and whether that has edits not saved. */
export interface FilesPlace {
  dir: string;
  file: string;
  changed: boolean;
}

/** Looks inside a volume or a container: folders to walk, files to read, edit, save, delete or put in. */
interface Props {
  /** What is looked into: a volume (by name) or a container (by ID). */
  kind?: "Volume" | "Container";
  name: string;
  label: string;
  run: Run;
  showCli: (cmd: string) => void;
  onClose?: () => void;
  /** Shown inside another panel instead of as a panel of its own. */
  embedded?: boolean;
  /** Embedded and out of sight for now, kept as it is. */
  away?: boolean;
  /** Where it starts, instead of the top folder. */
  first?: { dir: string; file: string };
  /** Told where it is, and null when it goes. */
  onPlace?: (place: FilesPlace | null) => void;
}

export default function VolumeBrowser({ kind = "Volume", name, label, run, showCli, onClose, embedded, away = false, first, onPlace }: Props) {
  // What BoxForge does to look inside a volume: a throwaway container with
  // it attached read-only (any small image does; alpine stands for it). A
  // container is asked directly.
  const root = kind === "Volume" ? "/v" : "";
  const inside = (tail: string) => (kind === "Volume" ? `docker run --rm -v ${name}:/v:ro alpine ${tail}` : `docker exec ${label} ${tail}`);
  const [dir, setDir] = useState(first?.dir || "/");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<{ path: string; preview: Preview | null } | null>(null);
  const [saved, setSaved] = useState("");
  const [round, setRound] = useState(0);
  const [uploading, setUploading] = useState("");
  // The text of the open file being edited; null while it is only read.
  const [draft, setDraft] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [edited, setEdited] = useState("");
  // What is about to be deleted, asked first.
  const [removing, setRemoving] = useState<{ path: string; kind: Entry["kind"] } | null>(null);
  const [removed, setRemoved] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  // Files dragged in from the PC go into the folder shown, as if chosen.
  const dropArea = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const takesDrops = !viewer();
  const dropPaths = useRef<(paths: string[]) => void>(() => {});
  const folderPicker = useRef<HTMLInputElement>(null);

  // Files and folders of this PC (desktop: the system's window) or of this
  // device (browser: each file sent to the server first) go into the
  // folder shown, folders with all that is in them.
  const putMany = async (items: { file: string; as: string }[], shown: string[]) => {
    const where = dir === "/" ? "/" : dir;
    const command =
      kind === "Container"
        ? shown.map((s) => `docker cp ${shq(s)} ${label}:${where}`).join(" && ")
        : `tar -cf - ${shown.map(shq).join(" ")} | docker run --rm -i -v ${name}:/v alpine tar -x -C ${shq("/v" + (dir === "/" ? "" : dir))}`;
    setSaved("");
    let n = 0;
    if (await run(command, async () => (n = await call<number>(`${kind}UploadMany`, name, dir, items)))) {
      setSaved(`올렸습니다: ${shown.length === 1 ? shown[0] : `${shown[0]} 외 ${shown.length - 1}개`} → ${where} (파일 ${n}개)`);
      setRound((r) => r + 1);
    }
  };
  const chooseUpload = async (folder: boolean) => {
    if (!inWindow()) return (folder ? folderPicker : picker).current?.click();
    const paths = folder
      ? [await call<string>("PickUploadFolder").catch(() => "")].filter(Boolean)
      : await call<string[]>("PickUploadFiles").catch(() => [] as string[]);
    if (paths.length === 0) return;
    setUploading("올리는 중…");
    await putMany(
      paths.map((p) => ({ file: p, as: "" })),
      paths,
    );
    setUploading("");
  };
  const sendUpload = (list: FileList | null) =>
    sendFiles(Array.from(list ?? []).map((f) => ({ file: f, as: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name })));
  const sendFiles = async (files: Dropped[]) => {
    if (files.length === 0) return;
    const items: { file: string; as: string }[] = [];
    try {
      for (const f of files) {
        setUploading(`보내는 중… ${items.length + 1}/${files.length}`);
        items.push({ file: await upload(f.file), as: f.as });
      }
      setUploading("올리는 중…");
      // A folder is shown by its name, files by theirs.
      const tops = [...new Set(items.map((i) => i.as.split("/")[0]))];
      await putMany(items, tops);
    } catch (e: any) {
      setError(e.message);
    }
    setUploading("");
    if (picker.current) picker.current.value = "";
    if (folderPicker.current) folderPicker.current.value = "";
  };

  dropPaths.current = (paths) => {
    setDragging(false);
    if (open || uploading || paths.length === 0) return;
    setUploading("올리는 중…");
    putMany(
      paths.map((p) => ({ file: p, as: "" })),
      paths,
    ).finally(() => setUploading(""));
  };
  useEffect(() => (takesDrops && dropArea.current ? dropZone(dropArea.current, (p) => dropPaths.current(p)) : undefined), [takesDrops]);
  const dragProps = takesDrops
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (!carriesFiles(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = open ? "none" : "copy";
          if (!open) setDragging(true);
        },
        onDragLeave: (e: React.DragEvent) => {
          if (!dropArea.current?.contains(e.relatedTarget as Node)) setDragging(false);
        },
        onDrop: (e: React.DragEvent) => {
          if (!carriesFiles(e.dataTransfer)) return;
          e.preventDefault();
          setDragging(false);
          // The desktop app's window gives the paths itself (dropZone).
          if (inWindow() || open || uploading) return;
          droppedFiles(e.dataTransfer).then(sendFiles, (err) => setError(String(err?.message ?? err)));
        },
      }
    : {};

  // A look inside a volume is made from a small image with a shell. With
  // none on the engine, busybox is fetched first, once, and said so: made
  // from another image (a database's) the list may not come at all.
  const [helper, setHelper] = useState<{ text: string; busy: boolean } | null>(null);
  const helperAsked = useRef<Promise<void> | null>(null);
  const helperReady = () => {
    if (kind !== "Volume" || viewer()) return Promise.resolve();
    helperAsked.current ??= (async () => {
      if (!(await call<boolean>("VolumeHelperMissing").catch(() => false))) return;
      setHelper({ busy: true, text: "볼륨 안을 보려면 작은 도우미 이미지(busybox, 약 2MB)가 필요한데 이 엔진에 없어서 받고 있습니다. 처음 한 번만 받습니다." });
      showCli("docker pull busybox");
      try {
        const ref = await call<string>("PullVolumeHelper");
        setHelper({ busy: false, text: `도우미 이미지 ${ref}를 받았습니다. 이제 볼륨 안을 바로 읽습니다.` });
      } catch (e: any) {
        setHelper({
          busy: false,
          text: `도우미 이미지(busybox)를 받지 못했습니다: ${e.message}\n다른 이미지로 읽어 보지만, 큰 볼륨은 오래 걸리거나 끝나지 않을 수 있습니다. 인터넷 연결을 확인하거나 이미지 화면에서 busybox나 alpine을 받아 두세요.`,
        });
      }
    })();
    return helperAsked.current;
  };

  // Back in sight, what is shown is read again quietly: it may have changed
  // meanwhile (in the terminal, by the program). Not under someone's edits.
  const listed = useRef("");
  const now = useRef({ open, draft });
  now.current = { open, draft };
  const wasAway = useRef(false);
  useEffect(() => {
    const back = wasAway.current && !away;
    wasAway.current = away;
    if (!back) return;
    setRound((n) => n + 1);
    const path = open?.preview && draft === null ? open.path : "";
    if (!path) return;
    showCli(inside(`cat ${shq(root + path)}`));
    call<Preview>(`${kind}Preview`, name, path).then(
      (preview) => now.current.draft === null && setOpen((cur) => (cur?.path === path ? { path, preview } : cur)),
      () => {}, // gone, or not to be read now: what was read stays
    );
  }, [away]);

  useEffect(() => {
    let stale = false;
    if (listed.current !== dir) setEntries(null);
    listed.current = dir;
    setError("");
    helperReady()
      .then(() => {
        if (stale) throw new Error("stale");
        if (!now.current.open) showCli(inside(`ls -la ${shq(root + (dir === "/" ? "" : dir) || "/")}`));
        return call<Entry[]>(`${kind}Files`, name, dir);
      })
      .then(
      (l) => !stale && setEntries(l ?? []),
      (e) =>
        !stale &&
        e.message !== "stale" &&
        setError(
          /deadline exceeded|did not come in time/i.test(e.message)
            ? `${e.message}\n\n→ 제때 목록을 받지 못했습니다. 보통은 작은 도우미 컨테이너가 바로 목록을 읽는데, 그게 안 되면 폴더 안의 모든 파일을 통째로 받아 보는 느린 방법을 쓰고, 큰 볼륨은 시간 안에 끝나지 않습니다. busybox나 alpine 이미지를 받아 두면(docker pull busybox) 그 이미지로 빠르게 읽습니다.`
            : e.message,
        ),
    );
    return () => {
      stale = true;
    };
  }, [name, dir, round]);

  const show = async (path: string) => {
    setDraft(null);
    setEdited("");
    setRemoved("");
    setOpen({ path, preview: null });
    setSaved("");
    showCli(inside(`cat ${shq(root + path)}`));
    try {
      const preview = await call<Preview>(`${kind}Preview`, name, path);
      setOpen((cur) => (cur?.path === path ? { path, preview } : cur));
    } catch (e: any) {
      setOpen(null);
      setError(e.message);
    }
  };

  useEffect(() => {
    if (first?.file) show(first.file);
  }, []);
  const changed = draft !== null && draft !== lf(open?.preview?.text ?? "");
  useEffect(() => {
    onPlace?.({ dir, file: open?.path ?? "", changed });
  }, [dir, open?.path, changed]);
  useEffect(
    () => () => {
      onPlace?.(null);
    },
    [],
  );

  const save = async (path: string) => {
    let where = "";
    setSaved("");
    const leaf = path.split("/").pop() ?? "";
    const dir_ = "/v" + path.slice(0, path.length - leaf.length - 1);
    const command =
      kind === "Volume" && path === "/"
        ? inside(`tar -cf - -C /v .`) + ` > ~/Downloads/${name}.tar`
        : kind === "Volume"
          ? inside(`tar -cf - -C ${shq(dir_ || "/v")} ${shq(leaf)}`) + ` | tar -xf - -C ~/Downloads`
          : `docker cp ${label}:${shq(path)} ~/Downloads/`;
    if (await run(command, async () => (where = await call<string>(`${kind}Save`, name, path)))) {
      setSaved(where);
    }
  };

  // The edited text replaces the file. Its permissions and owner stay; if
  // the file was changed meanwhile (by its program), nothing is written.
  const write = async () => {
    if (!open?.preview || draft === null) return;
    const path = open.path;
    const leaf = path.split("/").pop() ?? "";
    const command =
      kind === "Container"
        ? `docker cp ./${shq(leaf)} ${label}:${shq(path)}`
        : `docker run --rm -i -v ${name}:/v alpine sh -c ${shq(`cat > ${shq("/v" + path)}`)} < ./${shq(leaf)}`;
    setSaved("");
    setEdited("");
    setWriting(true);
    const ok = await run(command, () => call(`${kind}Write`, name, path, open.preview!.text, asBefore(draft, open.preview!.text)));
    setWriting(false);
    if (ok) {
      const text = asBefore(draft, open.preview.text);
      setDraft(null);
      setOpen({ path, preview: { ...open.preview, text, size: new TextEncoder().encode(text).length } });
      setEdited(path);
    }
  };
  // A file or a folder with all in it goes; it can't be brought back.
  const remove = async (path: string) => {
    setRemoving(null);
    setSaved("");
    setEdited("");
    setRemoved("");
    const command =
      kind === "Container" ? `docker exec ${label} rm -rf -- ${shq(path)}` : `docker run --rm -v ${name}:/v alpine rm -rf -- ${shq("/v" + path)}`;
    if (await run(command, () => call(`${kind}Delete`, name, path))) {
      setRemoved(path);
      setOpen(null);
      setDraft(null);
      setRound((n) => n + 1);
    }
  };

  // Back to the list: read again if a file was changed (its size, its time).
  const backTo = (path: string) => {
    setOpen(null);
    setDraft(null);
    setDir(path);
    if (edited) {
      setEdited("");
      setRound((n) => n + 1);
    }
  };
  const editable = open?.preview && !open.preview.binary && !open.preview.truncated && !viewer();

  // "/a/b" → [["/", label], ["/a", "a"], ["/a/b", "b"]]
  const crumbs: [string, string][] = [["/", label]];
  dir.split("/").filter(Boolean).reduce((at, part) => {
    const next = join(at, part);
    crumbs.push([next, part]);
    return next;
  }, "/");

  const body = (
    <div ref={dropArea} className={"drop-area" + (dragging ? " dragging" : "")} data-testid="drop-area" {...dragProps}>
      {dragging && <div className="drop-hint">{`여기에 놓으면 ${dir}에 올립니다 (파일 · 폴더)`}</div>}
        <nav className="crumbs" aria-label="현재 위치">
          {crumbs.map(([path, text], i) => (
            <span key={path}>
              {i > 0 && <span className="muted"> / </span>}
              {i === crumbs.length - 1 && !open ? (
                <strong>{text}</strong>
              ) : (
                <button
                  className="link"
                  onClick={() => backTo(path)}
                >
                  {text}
                </button>
              )}
            </span>
          ))}
          {open && (
            <span>
              <span className="muted"> / </span>
              <strong>{open.path.split("/").pop()}</strong>
            </span>
          )}
        </nav>
        {helper && (
          <p className={helper.busy ? "note" : "muted"} data-testid="volume-helper">
            {helper.busy && <span className="spinner" />}
            {helper.text}
          </p>
        )}
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
        {removed && <Note testid="file-note" onClose={() => setRemoved("")}>{`지웠습니다: ${removed}`}</Note>}
        {edited && <Note testid="file-note" onClose={() => setEdited("")}>{`고친 내용을 저장했습니다: ${edited}`}</Note>}
        {saved && <Note testid="file-note" onClose={() => setSaved("")}>{saved.startsWith("올렸습니다") ? saved : `저장했습니다: ${saved}`}</Note>}
        {!open && !viewer() && (
          <div className="upload-bar">
            <button type="button" onClick={() => chooseUpload(false)} disabled={!!uploading}>
              <Icon name="plus" /> 파일 올리기
            </button>
            <button type="button" onClick={() => chooseUpload(true)} disabled={!!uploading}>
              <Icon name="folder" /> 폴더 올리기
            </button>
            {kind === "Volume" && dir === "/" && (
              <button type="button" onClick={() => save("/")}>
                <Icon name="download" /> 통째로 내려받기
              </button>
            )}
            <span className="muted">{uploading || "지금 보고 있는 폴더에 넣습니다. 파일은 여러 개를 함께 고를 수 있고, 폴더는 안의 하위 폴더까지 통째로 올라갑니다. 내 PC의 파일 · 폴더를 여기로 끌어다 놓아도 됩니다. 같은 이름의 파일이 있으면 바뀝니다."}</span>
            <input ref={picker} type="file" multiple hidden aria-label="올릴 파일" data-testid="upload-input" onChange={(e) => sendUpload(e.target.files)} />
            <input
              ref={folderPicker}
              type="file"
              hidden
              aria-label="올릴 폴더"
              data-testid="upload-folder-input"
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              onChange={(e) => sendUpload(e.target.files)}
            />
          </div>
        )}

        {open && draft !== null ? (
          <div
            className="file-edit"
            data-testid="file-edit"
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                if (!writing) write();
              }
            }}
          >
            <TextFile path={open.path} label="파일 내용" value={draft} onChange={setDraft} autoFocus />
            <p className="muted">
              {kind === "Container"
                ? "컨테이너 안의 파일을 바로 고칩니다. 볼륨이나 내 PC 폴더에 있는 파일이 아니면, 이 컨테이너를 지우거나 \"설정 바꿔 다시 만들기\"를 하면 고친 내용이 사라집니다. 실행 중인 프로그램은 다시 시작해야 바뀐 내용을 읽는 경우가 많습니다."
                : "볼륨 안의 파일을 바로 고칩니다. 이 볼륨을 쓰는 컨테이너는 다시 시작해야 바뀐 내용을 읽는 경우가 많습니다."}
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setDraft(null)} disabled={writing}>
                취소
              </button>
              <button type="button" className="primary" onClick={write} disabled={writing || draft === lf(open.preview?.text ?? "")}>
                {writing ? "저장하는 중…" : "저장 (Ctrl+S)"}
              </button>
            </div>
          </div>
        ) : open ? (
          <div className="file-view">
            <div className="logs-bar">
              <button type="button" onClick={() => backTo(dir)}>목록으로</button>
              {editable && (
                <button type="button" onClick={() => setDraft(lf(open.preview!.text))}>
                  고치기
                </button>
              )}
              <button type="button" onClick={() => save(open.path)}>내 PC로 저장</button>
              {!viewer() && (
                <button type="button" className="danger" onClick={() => setRemoving({ path: open.path, kind: "file" })}>
                  지우기
                </button>
              )}
              {open.preview && <span className="muted">{bytes(open.preview.size)}</span>}
            </div>
            {!open.preview ? (
              <p className="muted">읽는 중…</p>
            ) : open.preview.binary ? (
              <p className="muted">글자로 된 파일이 아니라 여기서 보여줄 수 없습니다. 내 PC로 저장해서 여세요.</p>
            ) : (
              <>
                {open.preview.text ? (
                  <TextFile key={open.path} path={open.path} label="파일 내용 (읽기 전용)" testid="file-text" value={lf(open.preview.text)} />
                ) : (
                  <p className="muted" data-testid="file-text">
                    빈 파일입니다.
                  </p>
                )}
                {open.preview.truncated && <p className="muted">파일이 커서 앞부분만 보여줍니다. 전체는 내 PC로 저장해서 보세요.</p>}
              </>
            )}
          </div>
        ) : entries === null && !error ? (
          <p className="muted">읽는 중…</p>
        ) : entries && entries.length === 0 ? (
          <p className="muted">{dir === "/" && kind === "Volume" ? "비어 있는 볼륨입니다." : "비어 있는 폴더입니다."}</p>
        ) : (
          entries && (
            <table className="grid files">
              <thead>
                <tr>
                  <th>이름</th>
                  <th className="num">크기</th>
                  <th>바뀐 때</th>
                  <th className="actions">작업</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.name} data-testid={`file-${e.name}`}>
                    <td>
                      <span className="file-name" title={kindLabel[e.kind]}>
                        <Icon name={e.kind === "dir" || (e.targetKind === "dir" && !(kind === "Volume" && e.target?.startsWith("/"))) ? "folder" : "file"} />
                        {e.kind === "dir" ? (
                          <button className="link name" onClick={() => setDir(join(dir, e.name))}>
                            {e.name}
                          </button>
                        ) : e.kind === "file" ? (
                          <button className="link name" onClick={() => show(join(dir, e.name))}>
                            {e.name}
                          </button>
                        ) : e.kind === "link" && e.target ? (
                          <LinkName e={e} dir={dir} volume={kind === "Volume"} onDir={setDir} onFile={show} />
                        ) : (
                          <span>
                            {e.name} <span className="muted">({kindLabel[e.kind]})</span>
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="num nowrap">{e.kind === "file" ? bytes(e.size) : <span className="muted">—</span>}</td>
                    <td className="muted nowrap">{ago(e.modified)}</td>
                    <td className="actions">
                      {(e.kind === "dir" || e.kind === "file") && (
                        <IconButton icon="download" label={e.kind === "dir" ? "폴더를 tar 파일로 내 PC에 저장" : "내 PC로 저장"} onClick={() => save(join(dir, e.name))} />
                      )}
                      {!viewer() && <IconButton icon="trash" tone="danger" label="지우기" onClick={() => setRemoving({ path: join(dir, e.name), kind: e.kind })} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
        <p className="muted footnote">
          {viewer() ? "읽기 전용입니다. 여기서는 파일을 바꾸거나 지울 수 없습니다." : "글자로 된 파일은 열어서 \"고치기\"로 바꿀 수 있습니다."}
        </p>
        {removing && (
          <Dialog title={`${removing.path.split("/").pop()} 지우기`} onClose={() => setRemoving(null)}>
            <p>
              {removing.kind === "dir"
                ? `폴더 ${removing.path}와 그 안의 모든 파일 · 폴더가 지워지고 되돌릴 수 없습니다.`
                : removing.kind === "link"
                  ? `바로가기 ${removing.path}가 지워집니다(가리키는 파일은 남습니다). 되돌릴 수 없습니다.`
                  : `${removing.path}가 지워지고 되돌릴 수 없습니다.`}
            </p>
            <p className="muted">
              {kind === "Container"
                ? "컨테이너의 프로그램이 쓰는 파일을 지우면 프로그램이 멈추거나 오류가 날 수 있습니다. 멈춘 컨테이너에서는 지울 수 없습니다."
                : "이 볼륨을 쓰는 컨테이너의 프로그램이 그 파일을 쓰고 있으면 오류가 날 수 있습니다."}
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setRemoving(null)}>
                취소
              </button>
              <button type="button" className="danger" onClick={() => remove(removing.path)}>
                지우기
              </button>
            </div>
          </Dialog>
        )}
    </div>
  );
  if (embedded) {
    return (
      <div className="file-browser" data-testid="file-browser" style={away ? { display: "none" } : undefined}>
        {body}
      </div>
    );
  }
  return (
    <Drawer testid="volume-browser" title={`${label} 볼륨의 내용`} onClose={() => onClose?.()}>
      <div className="drawer-body">{body}</div>
    </Drawer>
  );
}

/** A link: its name, where it points, and, when that can be gone to, a button that goes. */
function LinkName({ e, dir, volume, onDir, onFile }: { e: Entry; dir: string; volume: boolean; onDir: (p: string) => void; onFile: (p: string) => void }) {
  const to = linkPath(dir, e.target!, volume);
  const why =
    to === null
      ? volume && e.target!.startsWith("/")
        ? "이 볼륨을 쓰는 컨테이너 안의 경로라 여기서는 따라갈 수 없습니다"
        : "이 볼륨 밖을 가리켜 따라갈 수 없습니다"
      : e.targetKind === "none"
        ? "가리키는 것이 없습니다(깨진 바로가기)"
        : "";
  const go = () => (e.targetKind === "file" ? onFile(to!) : onDir(to!));
  return (
    <span className="link-entry">
      {why ? (
        <span>{e.name}</span>
      ) : (
        <button className="link name" onClick={go} title={e.targetKind === "file" ? `${to} 파일 열기` : `${to} 폴더로 가기`}>
          {e.name}
        </button>
      )}{" "}
      <span className="muted link-target" data-testid="link-target" title={why || undefined}>
        {`(바로가기 → ${e.target})`}
        {why && (
          <>
            {" · "}
            <span>{why}</span>
          </>
        )}
      </span>
    </span>
  );
}
