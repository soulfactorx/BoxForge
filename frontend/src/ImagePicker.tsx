import { useEffect, useMemo, useState } from "react";
import { call, type Image } from "./bridge";
import { Dialog } from "./ui";

/**
 * Finding an image to start from or to run, wherever it is: a short list
 * of the usual ones (scratch too, for a Dockerfile), Docker Hub, this PC,
 * the public registries of the clouds, and a company's or one's own
 * registry. Every place ends in a list of the image's tags to pick from.
 */

interface Found {
  name: string;
  about: string;
  stars: number;
  official: boolean;
}

interface HubTag {
  name: string;
  size: number;
  updated: number;
  archs: string[];
  fits: boolean;
}

interface Known {
  ref: string;
  about: string;
}

interface Group {
  title: string;
  items: Known[];
}

const scratch: Group = {
  title: "특별한 시작점",
  items: [
    { ref: "scratch", about: "완전히 빈 이미지입니다. 셸도 파일도 없어, Go · Rust처럼 혼자 도는 실행 파일 하나만 넣을 때 씁니다. 가장 작고 안전합니다." },
    { ref: "gcr.io/distroless/static-debian12", about: "distroless: 셸 · 패키지 관리자 없이 실행에 꼭 필요한 것만 든 이미지입니다(Google). 혼자 도는 실행 파일용." },
    { ref: "gcr.io/distroless/java21-debian12", about: "distroless Java: Java 실행 환경만 든 작은 이미지입니다. jar 하나를 돌릴 때." },
  ],
};

const groups: Group[] = [
  {
    title: "가벼운 리눅스",
    items: [
      { ref: "alpine:3", about: "약 8MB의 아주 작은 리눅스입니다. apk로 프로그램을 설치합니다. 처음 시작하기 좋습니다." },
      { ref: "debian:stable-slim", about: "작게 줄인 데비안입니다. apt-get으로 설치하며, 대부분의 프로그램이 문제없이 돕니다." },
      { ref: "ubuntu:24.04", about: "우분투 24.04 LTS입니다. 익숙한 환경이 필요할 때." },
      { ref: "busybox:stable", about: "기본 명령만 든 약 4MB 이미지입니다. 간단한 시험용." },
    ],
  },
  {
    title: "언어 실행 환경",
    items: [
      { ref: "node:22-alpine", about: "Node.js 22(LTS) + npm, 작은 alpine 기반." },
      { ref: "python:3.12-slim", about: "Python 3.12 + pip, 작은 데비안 기반." },
      { ref: "eclipse-temurin:21-jre", about: "Java 21 실행 환경(JRE). 만들어 둔 jar를 돌릴 때." },
      { ref: "eclipse-temurin:21-jdk", about: "Java 21 개발 도구(JDK). 이미지 안에서 컴파일할 때." },
      { ref: "golang:1.23", about: "Go 1.23 컴파일러. 보통 빌드 단계에 쓰고 실행은 작은 이미지로 옮깁니다." },
      { ref: "mcr.microsoft.com/dotnet/aspnet:8.0", about: ".NET 8 ASP.NET 실행 환경(Microsoft 레지스트리)." },
      { ref: "php:8.3-apache", about: "PHP 8.3 + Apache 웹 서버." },
      { ref: "ruby:3.3-slim", about: "Ruby 3.3, 작은 데비안 기반." },
      { ref: "rust:1", about: "Rust 컴파일러. 빌드 단계용." },
    ],
  },
  {
    title: "빌드 도구",
    items: [
      { ref: "maven:3-eclipse-temurin-21", about: "Maven + Java 21. pom.xml 프로젝트를 이미지 안에서 빌드할 때." },
      { ref: "gradle:8-jdk21", about: "Gradle + Java 21. build.gradle 프로젝트를 빌드할 때." },
      { ref: "node:22", about: "Node.js 22 전체판. 네이티브 모듈을 빌드해야 할 때." },
    ],
  },
  {
    title: "웹 서버",
    items: [
      { ref: "nginx:alpine", about: "nginx 웹 서버. HTML · CSS 같은 정적 파일을 보여 주거나 앞단 중계에." },
      { ref: "httpd:2.4", about: "Apache 웹 서버." },
      { ref: "caddy:2", about: "Caddy 웹 서버. HTTPS 인증서를 저절로 받습니다." },
    ],
  },
  {
    title: "데이터베이스 · 서비스",
    items: [
      { ref: "postgres:16", about: "PostgreSQL 16 데이터베이스." },
      { ref: "mysql:8.4", about: "MySQL 8.4 데이터베이스." },
      { ref: "mariadb:11", about: "MariaDB 11 데이터베이스(MySQL과 호환)." },
      { ref: "redis:7", about: "Redis 7: 빠른 메모리 저장소 · 캐시." },
      { ref: "mongo:7", about: "MongoDB 7 문서 데이터베이스." },
      { ref: "rabbitmq:3-management", about: "RabbitMQ 메시지 큐 + 관리 화면." },
    ],
  },
];

interface Place {
  server: string;
  title: string;
  about: string;
  items: Known[];
}

/** Registries on the internet that anyone can pull from. */
const places: Place[] = [
  {
    server: "ghcr.io",
    title: "GitHub (ghcr.io)",
    about: "GitHub 패키지의 이미지입니다. 주소는 ghcr.io/조직/이미지 꼴입니다.",
    items: [
      { ref: "ghcr.io/linuxserver/code-server", about: "브라우저에서 쓰는 VS Code" },
      { ref: "ghcr.io/open-webui/open-webui", about: "AI 채팅 웹 화면" },
    ],
  },
  {
    server: "quay.io",
    title: "Red Hat Quay (quay.io)",
    about: "Red Hat이 운영하는 공개 레지스트리입니다.",
    items: [
      { ref: "quay.io/keycloak/keycloak", about: "로그인 · 계정 관리 서버" },
      { ref: "quay.io/prometheus/prometheus", about: "모니터링 수집기" },
    ],
  },
  {
    server: "mcr.microsoft.com",
    title: "Microsoft (mcr.microsoft.com)",
    about: ".NET · SQL Server 등 Microsoft의 공식 이미지입니다.",
    items: [
      { ref: "mcr.microsoft.com/dotnet/aspnet", about: ".NET 웹 실행 환경" },
      { ref: "mcr.microsoft.com/dotnet/sdk", about: ".NET 빌드 도구" },
      { ref: "mcr.microsoft.com/mssql/server", about: "SQL Server" },
    ],
  },
  {
    server: "public.ecr.aws",
    title: "AWS ECR Public (public.ecr.aws)",
    about: "AWS의 공개 레지스트리입니다. docker/library 아래에 Docker Hub 공식 이미지의 사본이 있어 받기 횟수 제한을 피할 수 있습니다.",
    items: [
      { ref: "public.ecr.aws/docker/library/node", about: "Node.js 공식 이미지 사본" },
      { ref: "public.ecr.aws/docker/library/python", about: "Python 공식 이미지 사본" },
      { ref: "public.ecr.aws/lambda/python", about: "AWS Lambda용 Python" },
    ],
  },
  {
    server: "gcr.io",
    title: "Google (gcr.io · mirror.gcr.io)",
    about: "Google의 레지스트리입니다. mirror.gcr.io/library 아래에 Docker Hub 공식 이미지의 사본이 있습니다.",
    items: [
      { ref: "mirror.gcr.io/library/alpine", about: "alpine 공식 이미지 사본" },
      { ref: "gcr.io/distroless/static-debian12", about: "셸 없는 최소 이미지" },
    ],
  },
  {
    server: "registry.k8s.io",
    title: "Kubernetes (registry.k8s.io)",
    about: "Kubernetes 프로젝트의 이미지입니다.",
    items: [{ ref: "registry.k8s.io/pause", about: "가장 작은 대기용 이미지" }],
  },
];

type Source = "usual" | "hub" | "local" | "public" | "private";

const sources: { id: Source; title: string }[] = [
  { id: "usual", title: "자주 쓰는 이미지" },
  { id: "hub", title: "Docker Hub" },
  { id: "local", title: "내 PC" },
  { id: "public", title: "퍼블릭 · 클라우드" },
  { id: "private", title: "사내 · 개인 레지스트리" },
];

/** An image name without its tag or digest. */
export const bare = (ref: string) => {
  const at = ref.indexOf("@");
  const r = at >= 0 ? ref.slice(0, at) : ref;
  const c = r.lastIndexOf(":");
  return c > r.lastIndexOf("/") ? r.slice(0, c) : r;
};

/** Whether an image lives on Docker Hub ("nginx", "bitnami/redis"). */
const onHub = (name: string) => {
  const first = name.split("/")[0];
  return !(name.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost")) || first === "docker.io";
};

function ago(sec: number): string {
  const d = Math.floor((Date.now() / 1000 - sec) / 86400);
  return d < 1 ? "오늘" : d < 31 ? `${d}일 전` : d < 365 ? `${Math.floor(d / 30)}달 전` : `${Math.floor(d / 365)}년 전`;
}

/** One image's tags, wherever it is, to pick one from. */
function Tags({ name, showCli, onPick, onBack }: { name: string; showCli: (cmd: string) => void; onPick: (ref: string) => void; onBack: () => void }) {
  const hub = onHub(name);
  const [tags, setTags] = useState<HubTag[] | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async (f: string) => {
    setBusy(true);
    setError("");
    try {
      if (hub) {
        const short = name.replace(/^docker\.io\//, "");
        showCli(
          `curl -s "https://hub.docker.com/v2/repositories/${short.includes("/") ? short : "library/" + short}/tags?page_size=50&ordering=last_updated${f ? "&name=" + f : ""}"  # docker 명령에는 태그 목록이 없어 레지스트리에 직접 묻습니다`,
        );
        const got = await call<{ tags: HubTag[] }>("ImageTags", name, f, 1);
        setTags(got.tags);
      } else {
        const server = name.split("/")[0];
        showCli(`curl -s "https://${server}/v2/${name.slice(server.length + 1)}/tags/list"  # docker 명령에는 태그 목록이 없어 레지스트리에 직접 묻습니다`);
        const got = await call<string[]>("RegistryTags", name);
        setTags(got.map((t) => ({ name: t, size: 0, updated: 0, archs: [], fits: true })));
      }
    } catch (e: any) {
      setError(e.message);
      setTags([]);
    }
    setBusy(false);
  };
  useEffect(() => {
    load("");
  }, [name]);
  const shown = (tags ?? []).filter((t) => hub || !filter.trim() || t.name.includes(filter.trim())).slice(0, 300);
  return (
    <div className="ip-tags" data-testid="ip-tags">
      <div className="ip-tags-head">
        <button type="button" className="link" onClick={onBack}>
          ← 목록으로
        </button>
        <strong>{`${name} 의 태그(버전)`}</strong>
      </div>
      <form
        className="pair"
        onSubmit={(e) => {
          e.preventDefault();
          if (hub) load(filter);
        }}
      >
        <input className="field" aria-label="태그 거르기" placeholder="예: alpine, 1.27 (비우면 모두)" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {hub && (
          <button type="submit" disabled={busy}>
            {busy ? "불러오는 중…" : "거르기"}
          </button>
        )}
      </form>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <p className="muted">
        {busy ? "태그를 불러오는 중…" : hub ? "최근에 바뀐 태그부터 보입니다." : "높은 버전부터 보입니다."}{" "}
        <button type="button" className="link" onClick={() => onPick(name)}>
          태그 없이 쓰기(latest)
        </button>
      </p>
      {tags && shown.length === 0 && !busy && !error && <p className="muted">맞는 태그가 없습니다.</p>}
      <ul className="hub-list" data-testid="ip-tag-list">
        {shown.map((t) => (
          <li key={t.name}>
            <button type="button" onClick={() => onPick(`${name}:${t.name}`)}>
              <span className="hub-name">
                <code>{t.name}</code>
                {!t.fits && <span className="badge warn">이 엔진에서 돌지 않음</span>}
                {t.updated > 0 && <span className="muted">{ago(t.updated)}</span>}
              </span>
              {t.archs.length > 0 && <span className="sub">{t.archs.join(" · ")}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Item({ k, onClick }: { k: Known; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick}>
        <span className="hub-name">
          <code>{k.ref}</code>
        </span>
        <span className="sub">{k.about}</span>
      </button>
    </li>
  );
}

export function ImagePicker(props: {
  value: string;
  /** "base" for a Dockerfile's FROM (scratch too), "service" for an image to run. */
  purpose: "base" | "service";
  showCli: (cmd: string) => void;
  onPick: (ref: string) => void;
  onClose: () => void;
}) {
  const { showCli } = props;
  const [source, setSource] = useState<Source>("usual");
  const [repo, setRepo] = useState<string | null>(null);
  const [typed, setTyped] = useState(props.value);
  // Docker Hub
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  // This PC
  const [local, setLocal] = useState<Image[] | null>(null);
  const [localQ, setLocalQ] = useState("");
  // Public registries
  const [address, setAddress] = useState("");
  // A private registry
  const [server, setServer] = useState("");
  const [signedIn, setSignedIn] = useState<string[]>([]);
  const [repos, setRepos] = useState<string[] | null>(null);
  const [repoQ, setRepoQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const pick = (ref: string) => {
    props.onPick(ref);
    props.onClose();
  };
  // A name with a tag is taken as it is; one without opens its tags.
  const choose = (ref: string) => {
    if (ref === "scratch" || /:[^/]+$/.test(ref) || ref.includes("@")) pick(ref);
    else setRepo(ref);
  };

  useEffect(() => {
    setError("");
    if (source === "local" && local === null) {
      showCli("docker images");
      call<Image[]>("Images").then(setLocal, (e) => setError(e.message));
    }
    if (source === "private" && !signedIn.length) {
      call<string[]>("Registries").then(
        (l) => {
          const own = (l ?? []).filter((s) => !/docker\.io|docker\.com/.test(s)).map((s) => s.replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
          setSignedIn(own);
          if (own.length && !server) setServer(own[0]);
        },
        () => {},
      );
    }
  }, [source]);

  const searchHub = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setError("");
    showCli(`docker search ${q.trim()}`);
    try {
      setFound(await call<Found[]>("SearchImages", q));
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };

  const listRepos = async () => {
    const s = server
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "");
    if (!s) return;
    setBusy(true);
    setError("");
    setRepos(null);
    showCli(`curl -s "https://${s}/v2/_catalog"  # 레지스트리에 든 이미지 목록 (로그인은 docker login ${s} 의 것을 씀)`);
    try {
      setRepos(await call<string[]>("RegistryRepos", s, ""));
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };

  const localTags = useMemo(() => {
    const all = (local ?? []).flatMap((i) => i.tags.filter((t) => t && !t.includes("<none>")).map((t) => ({ tag: t, size: i.size, created: i.created })));
    const f = localQ.trim().toLowerCase();
    return all.filter((x) => !f || x.tag.toLowerCase().includes(f)).sort((a, b) => a.tag.localeCompare(b.tag));
  }, [local, localQ]);

  const usual = props.purpose === "base" ? [scratch, ...groups] : [groups[4], ...groups.slice(0, 4), { ...scratch, items: scratch.items.slice(1) }];

  return (
    <Dialog title={props.purpose === "base" ? "기반 이미지 고르기" : "이미지 고르기"} onClose={props.onClose} wide resizable loose>
      <form
        className="pair ip-typed"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) pick(typed.trim());
        }}
      >
        <input
          className="field"
          aria-label="이미지 직접 적기"
          placeholder="이미지 주소를 알면 바로 적습니다. 예: nginx:1.27, ghcr.io/org/app:1.0"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <button type="submit" className="primary" disabled={!typed.trim()}>
          이대로 쓰기
        </button>
      </form>
      <div className="df-tabs ip-sources" role="tablist" aria-label="이미지가 있는 곳">
        {sources.map((s) => (
          <button
            type="button"
            role="tab"
            key={s.id}
            aria-selected={source === s.id}
            className={source === s.id ? "on" : ""}
            onClick={() => {
              setSource(s.id);
              setRepo(null);
            }}
          >
            {s.title}
          </button>
        ))}
      </div>
      <div className="ip-body">
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
        {repo !== null ? (
          <Tags name={repo} showCli={showCli} onPick={pick} onBack={() => setRepo(null)} />
        ) : source === "usual" ? (
          <>
            <p className="muted">많이 쓰는 이미지입니다. 누르면 바로 들어갑니다(버전이 적힌 것). 다른 버전은 위 칸에 직접 적거나 "Docker Hub"에서 찾으세요.</p>
            {usual.map((g) => (
              <section key={g.title} className="ip-group">
                <h4>{g.title}</h4>
                <ul className="hub-list">
                  {g.items.map((k) => (
                    <Item key={k.ref} k={k} onClick={() => choose(k.ref)} />
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : source === "hub" ? (
          <>
            <form
              className="pair"
              onSubmit={(e) => {
                e.preventDefault();
                searchHub();
              }}
            >
              <input autoFocus className="field" aria-label="Docker Hub에서 찾을 이름" placeholder="예: nginx, postgres, node" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="primary" type="submit" disabled={busy || !q.trim()}>
                {busy ? "찾는 중…" : "찾기"}
              </button>
            </form>
            {found && found.length === 0 && <p className="muted">찾은 것이 없습니다.</p>}
            {found && found.length > 0 && (
              <ul className="hub-list" data-testid="ip-hub-list">
                {found.map((f) => (
                  <li key={f.name}>
                    <button type="button" onClick={() => setRepo(f.name)}>
                      <span className="hub-name">
                        {f.name}
                        {f.official && <span className="badge">공식</span>}
                        <span className="muted">★ {f.stars.toLocaleString()}</span>
                      </span>
                      <span className="sub">{f.about || "설명 없음"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted footnote">"공식"은 Docker가 관리하는 이미지입니다. 그 밖의 것은 누구나 올릴 수 있으니 만든 곳을 확인하고 쓰세요. 검색어는 Docker Hub로 보내집니다.</p>
          </>
        ) : source === "local" ? (
          <>
            <input className="field" aria-label="내 PC 이미지 거르기" placeholder="이름으로 거르기" value={localQ} onChange={(e) => setLocalQ(e.target.value)} />
            <p className="muted">이 PC(지금 엔진)에 이미 있는 이미지입니다. 받지 않고 바로 씁니다. 직접 빌드한 이미지도 여기 있습니다.</p>
            {local === null ? (
              <p className="muted">읽는 중…</p>
            ) : localTags.length === 0 ? (
              <p className="muted">맞는 이미지가 없습니다.</p>
            ) : (
              <ul className="hub-list" data-testid="ip-local-list">
                {localTags.map((x) => (
                  <li key={x.tag}>
                    <button type="button" onClick={() => pick(x.tag)}>
                      <span className="hub-name">
                        <code>{x.tag}</code>
                        <span className="muted">{`${(x.size / 1e6).toFixed(0)}MB`}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : source === "public" ? (
          <>
            <form
              className="pair"
              onSubmit={(e) => {
                e.preventDefault();
                if (address.trim()) setRepo(bare(address.trim()));
              }}
            >
              <input
                className="field"
                aria-label="레지스트리 이미지 주소"
                placeholder="예: ghcr.io/조직/이미지, quay.io/keycloak/keycloak"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
              <button type="submit" disabled={!address.trim()}>
                태그 보기
              </button>
            </form>
            <p className="muted">이 레지스트리들은 이미지 목록을 내주지 않아, 이미지 주소를 알아야 합니다. 주소를 적거나 아래 예에서 고르면 태그(버전)를 볼 수 있습니다.</p>
            {places.map((p) => (
              <section key={p.server} className="ip-group">
                <h4>{p.title}</h4>
                <p className="help">{p.about}</p>
                <ul className="hub-list">
                  {p.items.map((k) => (
                    <Item key={k.ref} k={k} onClick={() => setRepo(k.ref)} />
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : (
          <>
            <form
              className="pair"
              onSubmit={(e) => {
                e.preventDefault();
                listRepos();
              }}
            >
              <input
                className="field"
                list="ip-signed-in"
                aria-label="레지스트리 주소"
                placeholder="예: registry.mycompany.com, 192.168.0.10:5000, localhost:5000"
                value={server}
                onChange={(e) => setServer(e.target.value)}
              />
              <datalist id="ip-signed-in">
                {signedIn.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <button type="submit" className="primary" disabled={busy || !server.trim()}>
                {busy ? "불러오는 중…" : "이미지 목록 보기"}
              </button>
            </form>
            <p className="muted">
              {signedIn.length
                ? `로그인해 둔 레지스트리: ${signedIn.join(", ")}. 로그인 정보는 docker login 의 것을 씁니다.`
                : "로그인이 필요한 레지스트리는 먼저 설정 → 레지스트리(또는 docker login)로 로그인하세요."}{" "}
              Harbor · Nexus · GitLab · 직접 띄운 registry 등 Docker 레지스트리라면 됩니다.
            </p>
            {repos && (
              <>
                <input className="field" aria-label="레지스트리 이미지 거르기" placeholder="이름으로 거르기" value={repoQ} onChange={(e) => setRepoQ(e.target.value)} />
                {repos.length === 0 && <p className="muted">이 레지스트리에 이미지가 없습니다.</p>}
                <ul className="hub-list" data-testid="ip-repo-list">
                  {repos
                    .filter((r) => !repoQ.trim() || r.toLowerCase().includes(repoQ.trim().toLowerCase()))
                    .map((r) => (
                      <li key={r}>
                        <button
                          type="button"
                          onClick={() =>
                            setRepo(
                              `${server
                                .trim()
                                .replace(/^https?:\/\//, "")
                                .replace(/\/+$/, "")}/${r}`,
                            )
                          }
                        >
                          <span className="hub-name">
                            <code>{r}</code>
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={props.onClose}>
          닫기
        </button>
      </div>
    </Dialog>
  );
}
