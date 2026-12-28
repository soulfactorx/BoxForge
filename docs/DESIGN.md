# BoxForge 설계 문서

Docker를 쉽게, 눈으로 보면서 다루기 위한 컨테이너 GUI. 데스크톱 앱(Windows · Linux · macOS)과, 같은 화면을 브라우저로 내주는 웹 서버 두 가지 모양으로 나간다.

- 상태: 구현 반영판 (0.17 기준). 처음의 계획서(v0.4)를 실제로 만든 것에 맞춰 다시 쓴 것이다.
- 계획과 달라진 점은 각 절에 적고, 아직 없는 것은 12절에 모았다.

---

## 1. 목표와 우선순위

| 순위 | 목표 | 의미 |
|------|------|------|
| 1 | **쉽다** | Docker 개념을 몰라도 쓸 수 있다. "무엇을 하고 싶은가"로 시작하고, 오류와 이상 상태는 원인과 해결책으로 풀어서 보여준다. |
| 2 | **보인다** | 컨테이너 · 이미지 · Compose · 볼륨 · 네트워크 · 빌드가 목록만이 아니라 그림(관계도 · 구조 · 사용량)으로 보인다. |
| 3 | **이것만 깔면 된다** | BoxForge만 있으면 Docker 엔진 설치(Windows는 WSL 2 포함)부터 첫 컨테이너 실행까지 앱이 한다. Docker Desktop은 쓰지 않는다. |
| 4 | **빠짐없다** | 자주 쓰는 `docker` 작업은 화면에서 된다. 화면에 없는 것은 내장 · 외부 터미널로 받는다. |
| 5 | **넓어진다** | Docker 말고도 Podman, containerd, Kubernetes를 같은 화면으로 다룬다. |

처음에는 혼자 쓰는 도구로 시작했다. 지금은 동료에게 권할 수 있도록 릴리스 · 자동 업데이트 · 사용자 문서를 갖췄다. 여전히 하지 않는 것: 사용자 계정과 권한 구분, 사용 정보 수집(텔레메트리), 유료 코드 서명 · 스토어 배포.

---

## 2. 핵심 설계 결정

| # | 결정 | 이유 |
|---|------|------|
| D1 | **Wails v3 (Go 백엔드 + React/TypeScript 화면), 실행 파일 하나** | 언어가 Go와 TS 둘뿐이고, OS의 웹뷰를 써서 가볍다. 설치 과정 없이 파일 하나를 받아 실행한다. |
| D2 | **화면이 부르는 것은 `internal/app.App`의 메서드뿐** | 데스크톱에서는 Wails 바인딩으로, 웹 서버에서는 HTTP로 같은 메서드를 부른다. 화면 코드는 `bridge.ts` 한 곳에서만 그 차이를 안다. 그래서 웹 서버 모드를 화면 수정 거의 없이 얹을 수 있었다. |
| D3 | **런타임 어댑터** (`engine.Runtime`) | 화면은 공통 모델만 본다. Docker · Podman은 Docker API 어댑터 하나로, containerd는 nerdctl 어댑터로, 테스트는 가짜 엔진으로 끼운다. |
| D4 | **상태는 엔진의 이벤트를 따라간다** | `hub`가 엔진의 이벤트를 구독해 목록을 다시 읽고 화면에 밀어 준다. 화면은 폴링하지 않으며, 터미널에서 `docker`를 직접 쳐도 곧 반영된다. 이벤트를 빠뜨리는 엔진(Kiri 등)을 위해 화면에서 무언가 한 뒤와 20초마다 한 번 더 읽고, 앱 이름 옆의 새로 고침 버튼으로 바로 다시 읽을 수도 있다. |
| D5 | **API 우선, CLI는 보조** | 엔진 API로 되는 것은 API로. Compose · 빌드 · 레지스트리 로그인처럼 클라이언트 쪽 로직이 큰 것만 `docker`(또는 `nerdctl`) 명령을 부른다. |
| D6 | **모든 조작에 같은 일을 하는 명령을 보여준다** | 화면 아래 표시줄과 기록에 `docker …` 명령이 남는다. 쓰다 보면 CLI가 익고, 문제가 생겼을 때 무엇을 했는지 그대로 전할 수 있다. |
| D7 | **Docker Desktop 배제, 무료 구성요소만** | Docker Desktop은 일정 규모 이상 기업에서 유료다. BoxForge는 Docker Engine · CLI · Compose · Buildx(모두 Apache-2.0)만 쓰고 엔진을 직접 설치한다. Docker Desktop의 엔진과 배포판은 찾는 대상에서 뺀다. |
| D8 | **엔진으로 가는 길에 네트워크 포트를 열지 않는다** | WSL 안의 엔진과 다른 PC의 엔진은 도우미 명령(`wsl.exe`, `ssh`)의 표준 입출력을 통로로 쓴다. |
| D9 | **되돌릴 수 없는 일은 무엇이 사라지는지 보여주고 확인받는다** | 삭제 · 정리 · 다시 만들기 모두. |

계획과 달라진 것: 화면 쪽 무거운 라이브러리(React Flow, elkjs, Monaco)는 쓰지 않았다. 관계도와 Compose 구조 그림은 직접 그린 SVG이고, 편집기는 일반 글상자다. 의존성은 React와 xterm.js(터미널), simple-icons(제품 아이콘)뿐이다.

---

## 3. 아키텍처

```
 데스크톱 앱 (main.go, Wails)                웹 서버 (cmd/boxforge-server)
 ┌──────────────────────────┐              ┌───────────────────────────────┐
 │ OS 웹뷰의 화면            │              │ 다른 기기의 브라우저            │
 └──────────┬───────────────┘              └──────────────┬────────────────┘
   Wails 바인딩 · 이벤트                     HTTPS: /api/call · /api/events(SSE)
            │                                 internal/webserver (로그인 · 세션)
            └───────────────┬───────────────────────┘
                            ▼
        internal/app.App   화면에 내놓는 메서드 전부 (얇게)
        ├─ hub             엔진 상태를 따라가며 화면에 푸시
        ├─ engines         엔진 찾기 · 고르기 · 연결 통로
        ├─ provision       Windows에 엔진 설치 · 관리 (WSL 2)
        ├─ clirunner       docker / nerdctl 명령 실행 (Compose · 빌드 · 로그인)
        ├─ update          릴리스에서 새 버전 받아 제자리 교체
        ├─ extterm         OS의 터미널 창 열기
        └─ desktop         Linux 앱 메뉴 등록
                            ▼
        internal/engine.Runtime   공통 모델과 인터페이스
        ├─ docker     Docker Engine API (Docker, Podman, Kiri 등 호환 엔진)
        ├─ nerdctl    containerd 단독: nerdctl 명령으로 구현
        └─ fake       메모리 안의 가짜 엔진 (화면 개발 · 테스트)
```

- **`app`**: 내보낸(대문자) 메서드 하나하나가 화면의 호출 하나다. 컨테이너 · 이미지 · 볼륨 · 네트워크, Compose(`compose.go`), 빌드(`build.go`), Kubernetes(`kube.go`, `forward.go`), 내보내기 · 가져오기(`bundle.go`), 업데이트 · 레지스트리 · 트레이(`product.go`).
- **긴 작업**: 내려받기 · 빌드 · 복사 · 내보내기는 진행을 이벤트(`pull`, `build`, `transfer`, `setup`)로 화면에 보낸다. 별도의 작업 관리자는 두지 않았다.
- **화면** (`frontend/src`): 쪽마다 파일 하나. `App.tsx`가 틀(사이드바 · 상태 표시줄 · 명령 기록)이고, `bridge.ts`가 Go 쪽과의 유일한 접점이다. 스타일은 `style.css` 하나(배치 규칙 + 그 위의 모양 층, 밝은 · 어두운 테마, 좁은 화면 규칙).

---

## 4. 엔진

### 4.1 고를 수 있는 엔진 (`internal/engines`)

| 종류 | 무엇 | 연결 방식 |
|------|------|-----------|
| 기본 | `docker` 명령이 쓰는 엔진 (`DOCKER_HOST`, 현재 context, 표준 소켓) | 소켓 직접 |
| Docker context | PC에 등록된 다른 context (Kiri, colima, Rancher Desktop 등) | 그 context의 주소 |
| WSL 배포판 | 배포판 안의 Docker Engine. Docker가 없고 nerdctl만 있으면 containerd로 | `wsl.exe -d <배포판> -u root -- docker system dial-stdio`의 표준 입출력 |
| 원격(SSH) | 다른 PC · 서버의 Docker Engine (`user@host[:포트]`, 키 로그인) | `ssh … docker system dial-stdio`의 표준 입출력 |
| Podman | Podman의 Docker 호환 API. 소켓이 켜져 있으면 그것을, 없으면 `podman system service`를 BoxForge가 켜서 | 유닉스 소켓 |
| containerd | Docker 없이 containerd만 있는 환경 (Linux · macOS, `nerdctl` 필요) | `nerdctl` 명령 |

고른 엔진은 설정 파일에 기억한다. 엔진 사이에는 이미지 · 볼륨 · 컨테이너를 복사할 수 있다(한쪽에서 읽어 다른 쪽에 넣는다).

TCP를 쓰지 않는 데는 보안 말고 기능상 이유도 있다. WSL의 localhost 중계는 연결의 한쪽 닫기(half-close)를 전하지 못해 `docker run`의 출력이 사라진다.

### 4.2 Windows에 엔진 설치 (`internal/provision`)

Windows에는 Linux 컨테이너를 직접 돌릴 방법이 없으므로 WSL 2 안에 엔진을 둔다. 사용자의 기존 배포판은 건드리지 않고 **BoxForge 전용 배포판**을 만든다.

1. WSL 2 준비: 없으면 설치한다(관리자 승인 한 번, Windows 재시작이 필요할 수 있음).
2. Linux 내려받기: Ubuntu · Debian(Microsoft의 배포 목록에서) 또는 Alpine 가운데 고른다. Docker를 설치할 수 있는 것만 보여준다. 받은 파일은 SHA-256으로 확인한다.
3. `wsl --import BoxForge …`로 전용 배포판을 만든다.
4. 그 안에 Docker Engine을 설치한다(Ubuntu · Debian은 apt, Alpine은 apk).
5. 엔진을 시작하고 연결한다.

설치 화면은 단계 목록과 진행 · 로그를 보여주고, 실패한 단계는 다시 시도할 수 있다. "엔진 제거"는 전용 배포판을 통째로 지운다.

설치 뒤의 관리(설정 화면):

- **앱을 닫아도 엔진 유지**: WSL은 쓰는 프로세스가 없으면 배포판을 내린다. 켜 두면 배포판 안에 지킴이를 두어 컨테이너가 계속 돈다.
- **엔진 자원**: WSL 가상 머신의 메모리 · CPU · 스왑 상한을 `%UserProfile%\.wslconfig`의 `[wsl2]`에 쓴다. 그 세 키만 고치고 나머지 줄과 줄바꿈 방식은 그대로 두며, 원래 파일은 `.wslconfig.boxforge-backup`으로 남긴다. WSL 전체의 설정이라 적용하려면 `wsl --shutdown`으로 모든 배포판을 멈춰야 하므로, "저장만"과 "지금 적용"을 고르게 한다.
- **디스크 자동 줄이기**: WSL의 가상 디스크는 지운 만큼 줄지 않는다. `wsl --manage BoxForge --set-sparse true`(WSL 2.0 이상)로 지운 자리가 Windows로 돌아가게 한다. 디스크 파일의 크기도 보여 준다.
- **WSL 가상 디스크 줄이기**(`provision/wsldisk.go`): 설정 화면이 WSL 배포판마다(BoxForge, Kiri, Docker 등) 가상 디스크 파일과 크기를 보여 준다. 경로는 레지스트리(`HKCU\…\Lxss`의 `BasePath` · `VhdFileName`)에서 읽는다. "줄이기"는 확인을 받은 뒤 배포판 안에서 `fstrim -a`(없으면 건너뜀), `wsl --shutdown`(모든 배포판이 멈춤), 관리자 권한의 PowerShell이 `diskpart`에 `select vdisk` → `attach vdisk readonly` → `compact vdisk` → `detach vdisk`를 콘솔 코드 페이지로 넘긴다(한글이 든 경로도 그대로). Windows가 권한을 묻고, 거절하면 아무것도 하지 않았다고 알린다. `wsl --shutdown` 뒤에는 그 배포판이 `wsl -l --running`에서 사라질 때까지 기다린다(Kiri 앱처럼 곧바로 다시 켜는 프로그램이 있다; 30초 안에 안 멈추면 그 프로그램을 끄라고 알림). 크기는 드라이브에서 실제로 차지하는 크기(`GetCompressedFileSizeW`)다: 자동 줄이기(sparse) 파일은 길이와 다르다. sparse 파일은 diskpart가 압축하지 못하므로 fstrim만으로 돌려준다. 결과에 fstrim이 비운 양(`fstrim -av`, 없으면 busybox의 것), diskpart의 말, 줄지 않은 이유를 보여 준다. 시험에서는 `BOXFORGE_WSL_DISKS`(이름=경로)와 `BOXFORGE_DISKPART`(대역)가 레지스트리와 diskpart를 대신한다.
- **colima 가상 디스크 줄이기**(`provision/colimadisk.go`): macOS(또는 colima가 있는 Linux)에서 설정 화면이 `colima list --json`의 프로필마다 상태, Lima 가상 머신 폴더(`$COLIMA_HOME`, 없으면 `~/.colima` 또는 `~/.config/colima`의 `_lima/colima[-프로필]`), 디스크 파일(`diffdisk` · `basedisk`, 데이터 디스크 `_lima/_disks/<이름>/datadisk`)이 드라이브에서 실제로 차지하는 크기(`Stat_t.Blocks`), colima에 준 최대 크기를 보여 준다. 앱을 Dock에서 열면 PATH에 Homebrew 폴더가 없으므로 `/opt/homebrew/bin` · `/usr/local/bin`도 찾는다. 디스크 파일이 sparse라 압축 단계는 없다: "줄이기"는 확인을 받은 뒤 `colima ssh -p <프로필> -- sudo fstrim -av`로 지운 자리를 비우고, 크기를 다시 재서 전후와 fstrim이 비운 양을 보여 준다. 가상 머신은 멈추지 않으며, 꺼진 프로필은 줄이지 않는다(켜라고 알림). "최대 크기 바꾸기"는 새 크기(GB, 지금보다 커야 함: colima는 늘리기만 한다)를 받아, 켜져 있으면 `colima stop -p <프로필>` 뒤 `colima start -p <프로필> --disk <GB>`로 늘려 켠다(그 엔진의 컨테이너가 멈춤을 확인 창에 알림). colima가 있는데 목록을 받지 못하면 칸을 숨기지 않고 그 오류를 보여 준다. 시험에서는 `BOXFORGE_COLIMA`(대역 colima)와 `COLIMA_HOME`이 대신한다.
- **Dock에서 연 앱의 PATH**(`desktop.FixPath`): macOS에서 Dock(Linux에서는 메뉴)으로 연 앱은 시스템 폴더만 PATH에 가져 Homebrew의 `docker` · `colima` · `limactl`을 찾지 못했다(Compose 화면은 "docker compose 명령을 찾지 못했습니다", colima 칸은 나오지 않음). 시작할 때 로그인 셸(`$SHELL -l -c`, 3초)의 PATH와 흔한 폴더(`/opt/homebrew/bin`, `/usr/local/bin`, `~/.docker/bin` 등, 있는 것만)를 뒤에 더한다. Apple 실리콘의 Homebrew는 compose 플러그인을 docker 명령이 찾지 않는 `/opt/homebrew/lib/docker/cli-plugins`에 두므로, compose가 없다고 나오면 그 폴더에 compose가 있을 때 `~/.docker/config.json`의 `cliPluginsExtraDirs`에 더하고 다시 본다(`dockercli.FindBrewPlugins`, 엔진 설치 직후에도).
- **창과 화면 잇기**(`main.go`, `assets.go`, `desktop.js`): 창은 Wails v3가 만든다. 화면 파일은 웹 서버와 같은 것이고, 창에 내줄 때만 `index.html` 맨 앞에 `desktop.js`를 넣는다. 이것이 `bridge.ts` · `drops.ts`가 찾는 `window.go` · `window.runtime`을 Wails의 런타임(`/wails/runtime.js`) 위에 만든다(그래서 화면 코드는 Wails의 판을 모른다). 끌어 놓은 파일은 창이 경로를 받아 그 창의 화면에만 넘긴다(`ExecJS`: v3.2.0의 `EmitEvent`는 모든 창에 간다). 앱의 일(`app.Start`)은 창이 뜨기 전에 서비스의 시작으로 시작한다. Linux는 `gtk3` 태그로 빌드해 WebKitGTK 4.1을 쓴다: v3의 기본인 WebKitGTK 6.0으로 바꾸면, 그것이 없는 PC에서는 업데이트한 앱이 켜지지 않는다. Wails가 이 태그를 없앤다고 했으므로 Wails를 올릴 때 확인한다.
- **컨테이너 창**(`windows.go`, `ContainerWindow.tsx`): "새 창으로 열기"는 같은 화면을 `/?container=<id>&name=…&tab=…`로 연다. `main.tsx`가 이 주소를 보고 `App` 대신 `ContainerWindow`(상세 `Detail` 하나와 하단 표시줄)를 그린다. 데스크톱은 `windows.Open`이 창을 만들고(이미 있으면 그 창을 앞으로), 브라우저는 `window.open`으로 연다. 옆 상세 창이 같은 컨테이너를 보고 있었으면 그 창은 닫히고 탭과 파일 탭의 자리(`dir` · `file`)를 넘긴다; 저장하지 않은 고친 글이 있으면 먼저 묻는다(`App.tsx`의 `toWindow`). 창은 다시 만들어진 컨테이너를 이름으로 따라간다(엔진이 바뀌었으면 따라가지 않는다). 그 창이 연 터미널 · 로그 · 사용량은 창과 함께 끝난다: 데스크톱은 `TermOpen` · `StartLogs` · `StartStats`를 `windows.go`를 거쳐 부르며 창마다 적어 두고, 웹 서버는 페이지마다 적어 둔다(`Owned`). 로그와 사용량은 보는 곳마다 표(ticket)를 따로 가져서(`streams.go`, `bridge.ts`의 `stream`) 같은 컨테이너를 두 창에서 봐도 서로 끊지 않는다. 기본 창을 닫을 때 앱이 끝날 차례라도 컨테이너 창이 있으면 숨기기만 하고, 마지막 창이 닫힐 때 끝난다. 브라우저는 HTTP/1.1 주소 하나에 연결을 여섯 개까지만 맺고 창마다 이벤트 연결을 하나씩 쓰므로, 그런 주소에서는 3개까지만 연다.
- **macOS의 메뉴 막대 아이콘**(`tray.go`): 트레이는 세 OS 모두 Wails v3의 것이다. 아이콘은 검은 선의 템플릿 이미지(`build/trayicon-template.png`, 밝은 · 어두운 메뉴 막대에 맞춰 macOS가 칠함). 메뉴 막대에는 제목을 쓰지 않고, 누르면 메뉴가 열린다(다른 메뉴 막대 아이콘처럼). 창의 닫기는 창을 숨기고(Dock 아이콘을 누르면 다시 보임), ⌘Q · Dock의 "종료" · 메뉴의 "종료"는 끝낸다. "창을 닫아도 계속 실행"을 끄면 닫기도 끝낸다.
- **트레이의 업데이트**: 트레이 메뉴(`tray.go`)에 "업데이트 확인"이 있다. 누르면 확인 → (새 버전이 있으면) 받아서 제자리에 넣기 → "vX 설치됨 · 눌러서 다시 시작"이 되고, 다시 누르면 새 버전으로 다시 시작한다. 단계는 `tray_update.go`가 정해 시험할 수 있고, 시작할 때 조용히 한 번 확인해 새 버전이 있으면 메뉴 글에 보인다. 화면의 업데이트와 같은 부품(`CheckUpdate` · `ApplyUpdate` · `Restart`)이다. 단계마다(새 버전 있음 · 받는 중 · 설치됨 · 최신 · 실패와 그 이유) 데스크톱 알림(Wails의 `SendNotification`: Windows 알림 · Linux 알림)도 띄운다(창이 닫혀 있고 메뉴가 접혀 있어도 보이게).
- **새 버전 찾기**: GitHub API(`/repos/…/releases/latest`)로 묻고, API가 거절하면(로그인 없이는 주소마다 시간당 60번이라 회사망처럼 여럿이 한 주소를 쓰면 403) 릴리스 페이지에서 찾는다: `github.com/…/releases/latest`가 넘겨주는 `…/releases/tag/vX.Y.Z`에서 버전을, `…/releases/download/vX.Y.Z/<파일>` · `checksums.txt`를 받을 곳으로, 그 버전의 `CHANGELOG.md`(raw.githubusercontent.com)에서 그 절을 바뀐 내용으로.
- **로그인할 때 시작**: 사용자의 시작 프로그램 목록(Windows는 레지스트리의 Run 키, Linux는 `~/.config/autostart`)에 `--hidden`으로 BoxForge를 넣는다. 그렇게 시작하면 창 없이 트레이에서 시작되고 엔진도 연결된다. Linux에서는 로그인할 때 BoxForge가 데스크톱의 트레이(KDE Plasma의 `org.kde.StatusNotifierWatcher`)보다 먼저 뜰 수 있어(systemd로 시작하는 Plasma), 트레이를 30초까지 기다린다. 그래도 없으면 아이콘을 만들어 두고 트레이가 뜨면 거기 올린다(fyne systray가 이름이 생기는 것을 보고 등록, `trayArrives`가 앱에 알려 창을 닫으면 트레이로 가게 됨). 전에는 시작할 때 한 번만 물어, 트레이가 늦게 뜨면 아이콘이 끝내 나오지 않았다. 관리자 권한이 필요 없다. macOS의 로그인할 때 시작은 아직 없다.
- **회사 네트워크**: 프록시 주소와 사내 루트 인증서를 엔진에 넣는다. 프록시는 BoxForge 자신의 내려받기와 새로 만드는 Kubernetes 클러스터에도 쓴다. 인증서는 BoxForge가 사본을 보관했다가 클러스터에도 넣는다(7절). 엔진을 설치할 때도 첫 내려받기 전에 새 Linux에 넣는다(설치 스크립트의 `$2`: `/etc/ssl/certs/ca-certificates.crt`에 덧붙이고 `/usr/local/share/ca-certificates/boxforge-company.crt`로 남겨, Alpine은 `ca-certificates`를 깔고 `update-ca-certificates`, Debian · Ubuntu는 그 패키지가 다시 만들 때 함께 들어감). 넣지 않아 내려받기가 인증서 오류로 실패하면(로그에 `certificate` · `x509`) 설치 창이 회사 인증서를 제안한다: Windows는 회사가 넣어 둔 루트를 이미 믿으므로, 이 PC로 설치가 받는 곳(`dl-cdn.alpinelinux.org`, `download.docker.com`)에 HTTPS로 물어 그 답을 믿은 사슬의 루트(`FindCompanyCertificate`)를 이름 · 발급자 · 만료일로 보이고, 사용자가 "이 인증서를 믿고 설치 계속"을 누를 때만 넣는다(`TrustCertificateText`, 설정의 사내 인증서와 같음). 루트가 잘 알려진 공개 CA면 회사 것이 아니라고 하고 파일로 넣기만 남긴다.
- **엔진 시작 스크립트**(`boxforge-start`, systemd가 없는 배포판): WSL이 배포판을 켤 때(`wsl.conf`의 boot 명령), 설치 · 설정 변경, docker 명령의 파이프가 부른다. 한 번에 하나만 돈다(`flock /run/boxforge-start.lock`; dockerd는 그 잠금을 물려받지 않음): 꺼진 배포판을 docker 명령이 깨우면 boot 명령과 파이프가 동시에 시작해, 뒤의 것이 앞 엔진의 containerd를 죽여 두 엔진이 모두 죽었다. 엔진을 켜기 전에는 끝난 엔진이 남긴 containerd(명령줄에 `containerd.toml`, 또는 `containerd.pid`가 가리키는 containerd)를 멈추고 그 pid 파일을 지운다: 새 dockerd는 pid 파일의 프로세스가 있으면(좀비라도) 그것을 15초 기다리다 "containerd is still running … timeout waiting for containerd to start"로 끝났다. 엔진이 소켓에서 답하면(`docker info`) 잠금을 기다리지 않고 바로 끝난다: 잠금을 쥔 다른 시작이 끝나지 않아도 docker 명령이 막히지 않게. 프로세스 목록에서 dockerd · containerd를 셀 때는 이 배포판의 것(루트가 같은 것, `/proc/<pid>/root`)만 센다: 모든 배포판이 한 Linux에서 돌아, 다른 앱 배포판(Kiri 등)의 dockerd가 보이는 곳에서는 그것을 이 엔진으로 알고 기다리거나 그 containerd를 멈출 수 있었다. 엔진이 도는지는 프로세스 목록(`pgrep`)이 아니라 엔진의 답으로 본다: 사용자 PC에서 엔진과 잠금을 쥔 시작이 이 스크립트에서 보이지 않는 곳에서 돌았다(엔진은 답하는데 dockerd가 목록에 없음). 엔진이 답하는지는 `docker info`를 10초 제한으로 묻고(`timeout`), 기다림은 시계로 1분이다: 연결만 받고 답하지 않는 엔진에 시작이 끝없이 걸려 잠금을 쥐고 있었다. 잠금은 90초까지 기다린다(쥔 시작은 75초 안에 끝난다). 그동안 잠금을 쥔 시작이 엔진을 켜지 않았으면(로그에 `starting dockerd`가 늘지 않고 dockerd가 없음) 그 시작은 멈춘 것으로 보고 잠금 없이 엔진을 켠다: 사용자 PC를 다시 켠 뒤, 보이지 않는 곳의 시작이 잠금을 쥔 채 끝나지 않아 엔진이 아예 켜지지 않았다. 엔진이 켜져 가는 중이면 3으로 끝나고, 파이프의 오류에는 그 이유, 잠금을 연 프로세스(`/proc/*/fd`), 보이는 dockerd, `docker info`의 답(또는 소켓이 없음)이 붙는다. 스크립트는 새 파일에 써서 바꿔 넣어(`mv`), 돌고 있는 사본이 읽던 파일을 덮지 않는다. 시험(`provision/starter_test.go`)은 실제 dockerd처럼 pid 파일을 보는 대역으로 남은 containerd, 좀비 containerd, 동시 시작, 끝나지 않는 다른 시작, 보이지 않는 곳에서 답하는 엔진, 답하지 않는 엔진, 엔진을 켜지 않고 잠금만 쥔 시작, 다른 배포판의 dockerd를 컨테이너 안에서 돌려 본다.
- **경로 변환**: 폴더를 연결하거나 빌드할 때 `C:\…`를 `/mnt/c/…`로 바꾼다. 컨테이너 실행 창의 저장 공간에 적은 `C:\…` 폴더도 같다: Linux의 엔진은 드라이브 뒤의 `:`에서 나눠 "invalid mode"로 거절하므로, docker 엔진은 그때 `/mnt/c/…`로 다시 만들고(Docker Desktop처럼 그대로 받는 엔진은 그대로), WSL 안에서만 도는 nerdctl은 처음부터 바꿔 넘긴다.

- **Windows 터미널의 docker 명령**(`internal/dockercli`, `app/dockerpipe.go`): 설정에서 켜면 명명된 파이프 `\\.\pipe\boxforge`를 연다. 보안 설명자는 `D:P(A;;GA;;;<지금 사용자 SID>)`라 이 사용자만 열 수 있고, 네트워크 포트는 열지 않는다. 파이프로 들어온 연결은 첫 요청이 오면(열었다 닫기만 하는 확인은 엔진에 닿지 않음) BoxForge 자신처럼 `wsl.exe -d BoxForge -u root -- docker system dial-stdio`로 엔진에 잇는다. 그 전에 엔진이 켜져 있는지 보고(꺼져 있으면 켬) 30초 동안은 다시 묻지 않는다(docker 명령 하나가 연결을 여럿 연다). 이때 이 버전의 `boxforge-start`를 배포판에 다시 써 넣고 돌린다(`provision.StartEngine`): 이전 버전이 설치한 배포판도 고친 시작 스크립트를 쓴다. 엔진을 켜지 못했거나 dial-stdio가 아무 답 없이 끝나면 그 이유(시작 스크립트의 종료 코드, `/var/log/dockerd.log`의 끝, dial-stdio의 stderr)를 503 응답으로 돌려줘 docker 명령이 보여 주고, 설정 화면에도 "최근 docker 명령이 엔진에 닿지 못했습니다"로 나온다(0.46.0은 연결마다 `sh -c 'boxforge-start; exec docker system dial-stdio'`를 돌려, 엔진이 안 켜지면 한참 뒤 EOF만 남았다). 요청은 HTTP로 읽어 `POST …/containers/create`만 고친다: `HostConfig.Binds`와 bind 형식 `Mounts`의 `C:\…` · `\\wsl$\…` 경로를 엔진 안 경로(`/mnt/c/…`)로 바꾼다(그래야 `docker run -v C:\work:/w`, Compose의 상대 경로가 그대로 됨). 나머지 요청과 응답, attach · exec처럼 연결을 넘겨받는 요청은 바이트 그대로 나른다. 켜면 Docker context `boxforge`(`npipe:////./pipe/boxforge`)를 `~/.docker/contexts/meta/<sha256(이름)>/meta.json`에 `docker context create`와 같은 형식으로 쓴다. Kiri · Docker Desktop의 context는 건드리지 않아 함께 쓰고, 어느 것을 쓸지는 화면의 "기본으로 쓰기"(`config.json`의 `currentContext`만 바꾸고 나머지는 그대로) · `--context` · `DOCKER_CONTEXT`로 고른다. 끄면 파이프를 닫고 context를 지운다(쓰던 중이면 default로). 엔진과 함께 다닌다: BoxForge 엔진 설치가 성공하면 켜고(파이프 · context), 엔진을 제거하면 끈다(제거 확인 창에 그렇게 적음). BoxForge 밖에서 배포판을 지웠으면(`wsl --unregister`) 다음 시작 때 끈다: 가리킬 곳이 없는 context가 `docker context ls`에 남아 있었다. 엔진이 사라진 다른 context(파이프가 답하지 않음)는 지울 수 있다. 파이프는 BoxForge가 켜져 있는(트레이 포함) 동안 열려 있고, 켜 둔 채 끝냈으면 다음 시작 때 다시 연다. 이 PC에 docker 명령이 없으면 Docker CLI 29.10.1(download.docker.com의 zip에서 docker.exe) · Compose 5.8.1 · Buildx 0.39.1을 버전과 SHA-256을 고정해 받아 `%LOCALAPPDATA%\BoxForge\bin`에 넣고 사용자 PATH(`HKCU\Environment`, 관리자 권한 없음)에 더하고 `WM_SETTINGCHANGE`를 알린다. 플러그인 폴더는 `config.json`의 `cliPluginsExtraDirs`로 알린다. "제거"는 그 폴더와 PATH 항목을 지운다. BoxForge의 기본 엔진이 이 파이프를 가리키면(context `boxforge`를 기본으로 쓸 때) BoxForge 자신은 파이프를 거치지 않고 WSL 엔진에 바로 붙는다. 웹 서버에서는 없다(그 사용자는 다른 PC에 있다). 시험에서는 `BOXFORGE_DOCKER_PIPE`(파이프 대신 Unix 소켓), `BOXFORGE_DOCKER_PIPE_UPSTREAM`(엔진 소켓), `DOCKER_CONFIG`, `BOXFORGE_DOCKER_BIN`, `BOXFORGE_USER_PATH_FILE`이 대신한다. 실제 명명된 파이프 · PATH · 내려받기는 Windows에서만 확인할 수 있다.

계획과 달라진 것: `daemon.json` 편집은 만들지 않았다.

### 4.2.1 Linux · macOS에 엔진 설치 (`provision/native.go`)

- **Linux**: 설치 스크립트 하나를 root로 돌린다. root는 이미 root이거나, 데스크톱의 비밀번호 창인 `pkexec`로 얻는다(둘 다 없으면 터미널 안내로 대신). Debian · Red Hat 계열은 Docker의 공식 설치 스크립트(get.docker.com)를, Alpine은 `apk`, Arch는 `pacman`을 쓴다. 서비스를 켜고 부팅 때 켜지게 하며, 사용자를 `docker` 그룹에 넣는다. 그룹은 다음 로그인부터 적용되므로 그 경우 다시 로그인하라고 알린다.
- **macOS**: 엔진이 macOS에서 직접 돌지 않으므로 Homebrew로 Colima와 docker 명령을 설치하고 `colima start`를 한다. Homebrew가 없으면 설치하지 않고 안내한다. 계획했던 Lima 직접 내려받기 대신 이 방식을 택했다.

### 4.3 containerd (`internal/engine/nerdctl`)

containerd에는 Docker 같은 API가 없고, 이름 · 포트 · 볼륨 · 네트워크를 갖춘 컨테이너를 만들어 주는 것은 nerdctl이다. 그래서 이 어댑터는 모든 일을 `nerdctl` 명령으로 한다. nerdctl의 출력이 Docker의 모양을 따르기 때문에 가능하다.

- **터미널**: nerdctl은 진짜 터미널을 요구한다. 그 기기의 `script` 명령이 빌려주는 터미널에서 돌리고, 크기는 밖에서 `stty`로 맞춘다.
- **변경 알림**: containerd의 이벤트에 어댑터 자신의 알림을 더한다(nerdctl의 볼륨 · 네트워크는 containerd 이벤트에 없다).
- **멈춘 컨테이너의 파일**: `nerdctl export`가 주는 전체 파일 묶음에서 골라 읽는다.
- **nerdctl의 한계를 피하는 곳**: `run -i`는 입력이 끝났음을 컨테이너에 전하지 못하는 일이 잦아, 볼륨에 데이터를 넣을 때는 도우미 컨테이너를 먼저 띄우고 `exec -i`로 넣는다. 이름을 바꾼 컨테이너는 그 이름을 다른 컨테이너가 쓰면 지워지지 않아, "다시 만들기"는 옛 컨테이너를 이미지로 보관 → 삭제 → 새로 만들기 순서로 한다.
- **안 되는 것**: 이미 있는 컨테이너의 네트워크 연결 · 해제(nerdctl에 명령이 없다. "설정 바꿔 다시 만들기"로 대신한다).

---

## 5. 쉽게 만드는 장치

Docker가 어려운 이유는 대개 (a) 용어, (b) 플래그가 많은 `run`, (c) 리소스 사이의 보이지 않는 관계, (d) 불친절한 오류다.

- **홈**: 실행 중인 것 요약, 자주 쓰는 프로그램 바로 실행(PostgreSQL · MySQL · MariaDB · Redis · MongoDB · nginx), 살펴볼 것(실패한 컨테이너와 이유), 디스크 사용량과 정리, 용어 한눈에(맨 위 버튼으로 여는 창). 처음 열리는 창 크기(1280×800, 창틀 안 1264×760)에서 홈은 스크롤 없이 한 화면에 들어오고, 어느 화면도 옆으로 스크롤되지 않으며 사이드 메뉴도 스크롤되지 않는다(`e2e/tests/layout.spec.ts`가 확인). 표의 긴 이름은 줄이거나 줄바꿈하고, 설정 화면은 창 폭을 따라 넓어진다.
- **떠 있는 창**(`ui.tsx`의 `Dialog`): 바깥을 누르거나 Esc를 누르면 닫히되, 무엇이든 입력했거나 폼의 버튼으로 채웠으면 버릴지 먼저 묻는다. 잃을 것이 없는 창(찾기 · 고르기 · 보기 · 결과)은 `loose`로 묻지 않고, 일하는 중에는 `onClose`를 주지 않아 닫히지 않는다. "취소" 버튼은 스스로 누른 것이라 묻지 않는다.
- **실행 창**: `docker run`의 플래그를 칸으로 바꿨다(이미지, 이름, 포트, 저장 공간, 환경변수, 꺼졌을 때, 실행 명령, 네트워크). 이미지가 선언한 포트와 데이터 폴더를 읽어 "그대로 채우기"를 권하고, 비어 있는 필수 값은 짚어 준다. 아래에 같은 일을 하는 `docker run` 명령이 실시간으로 나온다. 환경변수는 한꺼번에도 넣는다(`EnvPaste.tsx`): "여러 개 붙여넣기" · "파일에서 넣기 (.env)" · 이름 칸에 여러 줄 붙여넣기. 글은 `envtext.ts`의 `parseEnv`가 화면에서 읽는다(`.env`, compose의 `environment`, Kubernetes의 `env` · ConfigMap · Secret, `docker run -e`, Dockerfile `ENV`, JSON, `export` · `set` · `$env:`). 넣기 전에 찾은 것 · 이미 있는 이름 · 건너뛴 줄을 보여 주고, `${이름:-기본값}`은 기본값으로 바꾸고 기본값이 없으면 고치라고 알린다. 파일도 `--env-file` 플래그가 아니라 값으로 넣는다: 보고 고칠 수 있고, 브라우저로 쓰는 웹 서버에서도 되고, 다시 만들 때 파일이 없어도 된다(그래서 따옴표도 docker와 달리 떼어 낸다). Compose 폼(`EnvLines`)에서는 `${…}`를 그대로 두고 홀로 있는 `$`는 `$$`로 적는다. `--env-file` 자체는 추가 옵션에 적으면 docker가 읽는다(경로는 `hostPath`로 바꿈). 칸에 없는 플래그는 "추가 옵션"에 명령처럼 적는다(자주 쓰는 것은 눌러서 더하는 칩: --memory · --cpus · --shm-size · --add-host · --hostname · --user · --workdir · --cap-add · --gpus). 추가 옵션이 있으면 엔진 API 대신 그 엔진의 `docker`(nerdctl) 명령으로 `docker run -d …`를 실행해(`runArgs` · `runByCommand`, 폴더는 `hostPath`로 바꿈) 모든 플래그가 통한다. 첫 낱말이 `-`로 시작하지 않으면(이미지를 적은 경우) 실행하지 않는다. "설정 바꿔 다시 만들기"에서도 쓴다: 다시 만들기는 옛 컨테이너의 칸에 없는 설정(호스트 이름 · 사용자 · 작업 폴더 · cap · add-host · DNS · sysctl · shm · init · 장치 · ulimit · 메모리 · CPU)과 네트워크의 별칭 · 고정 IP · MAC을 이어받는데(`keepUnshown` · `rejoin`, API), 그것을 `Kept`(docker 어댑터의 `Keeper`)가 `docker run` 플래그로도 말한다: 네트워크는 `--network name=…,alias=…,ip=…,mac-address=…`(docker 25+)로 하나씩, 이미지가 주는 값과 Docker가 스스로 정하는 값(메모리의 두 배인 swap, 64MB shm)은 뺀다. 창은 `RecreateFlags`로 그것을 추가 옵션 칸에 미리 채운다(네트워크를 거기서 말하면 네트워크 칸은 잠김, `runArgs`도 폼의 --network를 뺌). 칸을 그대로 두면 전처럼 API로 다시 만들고(없어진 네트워크를 다시 만드는 것까지), 고치거나 지우면 `Exact`로 그 칸에 적힌 것만으로 `docker run` 명령을 실행해 고친 대로 · 뺀 대로 만든다(옛 것에서 따로 이어받지 않음). nerdctl은 `Keeper`가 없어 추가 옵션으로 다시 만들면 칸에 없는 설정을 잃는다. Ctrl+K에 붙여넣은 `docker run`은 칸이 없는 플래그와 모드가 붙은 `-v …:ro`를 추가 옵션으로, `--network`는 네트워크로(목록에 없는 host 같은 이름도), `-it`는 터미널 켜 두기로 채운다.
- **멈춘 컨테이너 살펴보기**: (1) 실행 창의 "프로그램이 끝나도 켜 두기"(`KeepUp`)는 이미지의 entrypoint · command(`ImageDefaults`)를 작은 sh 스크립트(`keepUpScript`) 밑에서 돌린다: 프로그램이 끝나면 종료 코드를 로그에 남기고 `sleep`으로 켜진 채 기다리며, docker stop은 프로그램에 전하고 곧바로 끝난다. 라벨 `boxforge.keep-up`으로 표시해 다시 만들 때 체크 상자가 켜지고 감싼 entrypoint는 이어받지 않는다. 화면의 명령은 `KeepUpRun`으로 실제 `--entrypoint /bin/sh … -c <스크립트>`를 보인다. (2) 멈춘 컨테이너의 "살펴보기용으로 켜기"(`LookInside`, 메뉴와 상세의 멈춘 이유 상자)는 컨테이너를 커밋한 이미지(`boxforge-debug/<이름>:<시각>`)로 `<이름>-debug`를 같은 설정 · 폴더 · 볼륨 · 네트워크로 만들되 포트 · 재시작 · Compose 라벨 · 상태 검사는 빼고, 프로그램 대신 원래 시작 명령을 로그에 적고 기다리는 sh를 돌려 터미널을 연다. 지우면 그 이미지도 지운다(`RemoveContainer`). 둘 다 /bin/sh가 없는 이미지에는 안 된다.
- **멈춘 컨테이너의 파일(docker)**: 엔진의 폴더 묶음(archive)은 그 아래 전부를 담아, `/`이면 파일 시스템 전체(JRE 이미지 325MB)를 매번 보냈다. 이제 멈춘 컨테이너를 커밋한 이미지로 `sleep`만 하는 복사본(`boxforge-helper-view-<id>`, 네트워크 없음, `--volumes-from`)을 한 번 만들어(약 1초) 거기서 폴더를 나열한다(폴더마다 약 0.1초). 라벨 `boxforge.viewer`로 목록 · 이미지 목록에서 숨기고, 2분 동안 안 쓰거나 컨테이너가 다시 돌고 멈추면 새로, 컨테이너를 지울 때는 먼저 지운다(볼륨을 잡고 있지 않게). sleep이 없는 이미지는 전처럼 묶음에서 읽는다.
- **셸만 있는 이미지**: alpine · ubuntu처럼 기본 명령이 셸뿐인 이미지는 터미널 없이 실행하면 바로 끝난다. 이런 이미지는 자동으로 터미널을 연 채(`-dit`) 실행하고 이유를 알려 준다.
- **설정 바꿔 다시 만들기**: 포트 · 볼륨 · 환경변수 · 네트워크는 만들 때만 정할 수 있다는 것을 초보자가 가장 자주 모른다. 지금 설정이 채워진 실행 창을 열어 같은 이름으로 다시 만들고, 실패하면 원래 것을 되돌린다.
- **찾기(Ctrl+K)**: 화면 · 컨테이너 · 이미지로 이동. `docker run …` 명령을 붙여넣으면 풀어서 실행 창에 채운다.
- **왜 멈췄나**: 컨테이너 상세가 종료 코드를 말로 풀고(메모리 부족, 명령 없음, 직접 중지 등) 마지막 로그로 이어 준다.
- **같은 일을 하는 명령과 기록**: D6.
- **이슈 등록**(`IssueReport.tsx`, `issue.ts`): 화면 어디에서든 오른쪽 클릭 메뉴의 "여기 버그 신고…" · "여기 개선 제안…". 입력 칸 · 터미널 · 자기 메뉴가 있는 곳(이벤트를 먼저 막는 곳)은 브라우저 · 그 화면의 메뉴 그대로. 누른 곳에서 뜻 있는 요소(버튼 · 줄 · testid 등, 6단계 위까지)를 골라 역할과 이름, `data-testid` 사슬, 가까운 제목, 창 이름, 둘러싼 줄 · 패널 · 창의 글(600자)과 HTML(입력 값 · svg 뺌, 2000자)을 모으고, 하단 표시줄 기록의 마지막 15개 명령, 마지막 오류, 환경(`IssueInfo`: 버전 · OS · 데스크톱/웹 서버 · 엔진 연결 방식, 엔진 이름 · 버전, 브라우저 · 화면 크기 · 언어)과 함께 정해진 절의 마크다운으로 쓴다. 키 · 토큰 · 비밀번호 값, 주소 속 비밀번호, 알려진 모양의 키, 개인 키는 가린다. 사용자가 읽고 고친 뒤 GitHub의 새 이슈 주소(`issues/new?labels=&title=&body=`)를 브라우저로 연다. "주소 복사"는 같은 주소를 열지 않고 클립보드에 넣고 창에도 보인다(GitHub에 로그인하지 않은 브라우저 · 다른 브라우저에서 열도록. 로그인 화면을 거쳐도 GitHub가 그 주소로 돌려보낸다. 너무 길면 안내 줄만 든 주소이고 본문은 "내용만 복사"로 따로): 앱은 토큰을 갖지 않고 올리는 것은 사용자의 계정이다. 주소가 7,500자를 넘으면 본문은 클립보드로 넘긴다. 스크린샷: 메뉴에서 신고를 고르는 순간 앱 화면을 PNG로 찍는다(`shot.ts`, modern-screenshot의 `domToBlob`: DOM을 SVG foreignObject로 그림, 창 크기 그대로, 메뉴와 신고 창은 뺌). 창에 붙여넣은(Ctrl+V · ⌘V) · 끌어다 놓은 · 고른 이미지를 더하고 뺄 수 있고, 모두 PNG로 바꿔 둔다(클립보드가 받는 꼴). 새 이슈 주소는 파일을 실을 수 없으므로, 이미지가 있으면 본문에 "## 스크린샷"과 붙여넣을 자리를 적고, 열 때 클립보드에는 본문 대신 첫 이미지를 넣는다(본문이 주소에 다 들어갈 때; 아니면 본문). 이미지마다 "복사"(`navigator.clipboard.write`의 `image/png`) · "파일로 저장"(데스크톱은 `SaveIssueImage`로 내려받기 폴더에, PNG만 20MB까지; 브라우저는 내려받기)으로 GitHub에 붙여넣거나 끌어다 놓는다. 화면은 가리지 않고 찍히므로 그렇게 알린다. 본문 끝의 `<!-- boxforge-issue v1 -->`와 `docs/ISSUES.md`가 Claude가 처리하는 순서를 정한다.
- **확인 창**: 삭제 · 정리 전에 사라지는 것을 나열한다. 실행 중인 컨테이너가 쓰는 이미지는 지우지 못하게 하고 누가 쓰는지 알려 준다.

---

## 6. 화면

| 화면 | 내용 |
|------|------|
| 홈 | 5절 |
| 컨테이너 | 여러 개 골라 한 번에(시작 · 중지 · 재시작 · 내보내기 · 삭제; 동시에, 순서 없이 — Compose 컨테이너가 섞이면 그렇다고 알림; 이미지 · 볼륨 · 네트워크는 삭제, 지울 수 없는 것은 미리 표시하고 뺌), Compose 프로젝트별 묶음(목록 위쪽에 Compose 프로젝트, 아래쪽에 일반 컨테이너로 나누고 묶음은 색 띠와 "Compose" 표시로 구분, 종류 고르기 모두 · Compose · 일반 컨테이너와 이름 · 이미지 · 프로젝트 · 서비스 검색, 개수는 고른 상태와 검색을 따름; 묶음의 모두 시작 · 중지는 `docker compose start` · `stop`이라 depends_on 순서와 조건을 따름), 상태 필터(전체 · 실행 중 · 중지 · 실패), 상태 검사, 크기, 포트 링크. 실패하면 알림, 스스로 종료 코드 0으로 끝나면 초록색 "정상적으로 끝났습니다" 알림(10초 뒤 사라짐, 누르면 로그). 끝남은 엔진의 `die` 이벤트(종료 코드 포함)로 `hub`가 `ended`를 내보내 알린다: `--rm` 컨테이너는 목록에 끝난 상태가 보이기 전에 지워지기 때문이다(지우는 동안 잠깐 `dead`로, 목록엔 종료 코드가 없음: `dead`는 그 자체로 실패로 치지 않고 Docker에서는 inspect로 코드를 읽는다). 이벤트가 없는 엔진은 목록의 바뀜으로 알리며, 같은 컨테이너는 1분 안에 두 번 알리지 않는다(멈추라고 한 뒤 프로그램이 스스로 고른 0 아닌 코드로 끝난 것은 실패가 아님: `hub`가 엔진의 kill · stop 이벤트와 앱에서 누른 중지 · 재시작 · 강제 종료를 기억해, 다시 시작할 때까지 그 컨테이너를 실패로 표시하지 않음). 시작 · 중지 · 재시작 · 일시정지 · 강제 종료 · 이름 변경 · 삭제, 자원 제한 바꾸기, 설정 바꿔 다시 만들기, 다른 엔진으로 복사, 파일로 내보내기 · 가져오기 |
| 컨테이너 상세 | 앱 전체에 하나 있는 오른쪽 창(어느 화면에서 열어도 그 화면을 떠나지 않음). 오른쪽 창의 틀은 `Drawer.tsx` 하나로 컨테이너 · 이미지 · 볼륨이 함께 쓰고, 폭도 하나를 같이 기억한다. 왼쪽 가장자리를 끌어(또는 키보드 ← →) 폭을 바꾸고 `bf.detailWidth`에 기억, 두 번 누르면 원래 폭(620), 창이 작으면 창 폭 − 160까지만. "크게 보기"는 상태 표시줄 위 창 전체를 덮고 같은 버튼이나 Shift+Esc로 돌아옴. 개요(CPU · 메모리 · 네트워크(초당) 그래프, 멈춘 이유, 상태 검사, 자원 제한, 포트 · 저장 공간 · 네트워크 · 환경변수, 값마다 복사 버튼, 환경변수 "고치기" = 설정 바꿔 다시 만들기), 실시간 로그(수준 골라 보기: 줄의 낱말 error · warn · info · debug와 `level=`, JSON `"level"`로 가름, 보이는 로그 복사), 프로세스(`docker top`, 3초마다), 터미널(앱 안 · 외부. 앱 안 터미널은 탭으로 여럿 열고 닫는다. 열린 터미널은 `App`이 들고(`ContainerTerms.tsx`의 `TermHost`), 각자 제 DOM 노드에 그려져 터미널 탭이 보일 때만 그 탭 안으로 옮겨지고 그 밖에는 숨긴 곳에 놓인다: 다른 탭 · 다른 컨테이너로 가거나 상세 창을 닫아도 셸이 이어진다. 컨테이너가 멈추거나 사라지면 닫는다. 다른 컨테이너에 열린 터미널은 탭 위에 적어 그리로 가거나 닫게 한다. `TermOpen`은 셸에 `BOXFORGE_TERM=<표시>`를 붙여 열고 `TermClose`가 그 표시를 가진 프로세스를 HUP, 2초 뒤 KILL로 끝낸다: `docker exec`는 연결이 닫혀도 셸을 남긴다), 파일(둘러보기 · 미리 보기 · 내려받기 · 올리기 · 고치기: 글자 파일(256KB 이하, 다 보인 것)만 "고치기"로 열어 저장. `ContainerWrite` · `VolumeWrite`(`edit.go`)는 지금 파일을 다시 읽어 연 때의 글과 다르면 쓰지 않고("연 뒤에 바뀜"), 같으면 원래 권한 · 주인을 그대로 둔 tar 한 파일로 그 폴더에 넣는다. 멈춘 컨테이너도 엔진의 파일 복사(`CopyToContainer`)로 쓰고, 목록용 복사본(viewer)은 버려 다시 만든다. 볼륨 밖 컨테이너 파일은 다시 만들면 사라진다고 알림. 지우기: 줄의 휴지통 · 연 파일의 "지우기"로, 무엇이 사라지는지(폴더면 그 안 전부) 보이고 확인받은 뒤 `ContainerDelete`(켜진 컨테이너에서 `rm -rf --`: 엔진의 파일 복사는 더하기만 되어 멈춘 컨테이너는 거절) · `VolumeDelete`(엔진의 `Volumes().Delete`: 볼륨을 쓰기로 붙인 도우미 컨테이너의 `rm -rf --`). 맨 위 폴더는 거절. 읽기 전용 사용자에게는 고치기 · 지우기가 없음), 원본(inspect, 복사) |
| 화면 이동 | 사이드 메뉴 위 줄: 이전 화면 · 다음 화면 · 목록 새로 고침 · 메뉴 접기. 화면을 바꿀 때마다 창의 기록에 넣으므로(`history.pushState`) 버튼 · Alt+← / Alt+→ · ⌘[ ⌘] · 마우스 옆 버튼 · 브라우저의 뒤로 가기가 모두 같은 기록을 따른다. 메뉴 접기는 아이콘만 남기고(이름은 마우스를 올리면) 설정 `side.narrow`에 남는다. 좁은 화면(760px 이하)에서는 메뉴가 위쪽 띠라 새로 고침만 보인다 |
| Compose | Compose 파일의 경로는 컨테이너 라벨(`config_files`)에서 읽는다. Windows에서 WSL을 거쳐 올린 프로젝트(AI 에이전트 상자, WSL 엔진)는 경로가 `/mnt/c/…`로 적혀 있어 `localFile`이 `C:\…`로 바꿔 읽고 쓰며, 엔진에 넘길 때는 `hostPath`가 다시 `/mnt/c/…`로 바꾼다. 새 프로젝트 만들기(폴더 + 시작용 `compose.yaml`), 프로젝트 목록과 올리기 · 내리기. 상세: 구조 그림(서비스 고치기 · 추가 · 삭제, 선을 끌어 잇기 · 선을 눌러 끊기), 서비스별 조작, 파일 편집(`ComposeEditor`: "쉬운 편집" | "compose.yaml 글" 탭, 고른 탭은 `bf.composeMode`, 새 프로젝트 창은 쉬운 편집 · 프로젝트 파일 탭은 글로 시작. 쉬운 편집(`ComposeGui.tsx`)은 `ComposeOutlineOf`로 서비스(파일 순서) · 최상위 볼륨 · 네트워크 이름을 읽어 서비스 카드로 보이고, 바꾸면 그 서비스만 `ComposeEdit`(yaml.v3 Node 편집, 주석 유지)로 고친다. `ServiceEdit`에 더한 칸(`BuildContext` · `Command` · `ContainerName` · `Networks`)은 nil이면 손대지 않는다. build는 mapping이면 context만, command는 원래 목록 꼴이면 목록(흐름 꼴 유지)으로, 긴 형식이라 칸으로 못 읽는 것(목록 아닌 command · mapping 꼴 networks)은 잠그고 글 탭으로 안내. 새 이름 볼륨 · default 아닌 네트워크는 맨 위 `volumes:` · `networks:`에 `{}`로 저절로 선언. 칸에 없는 키는 "다른 설정"으로 이름만 보인다. 글이 원본이고 카드는 글이 밖에서 바뀌면 다시 읽음. YAML 문법 색: `CodeEditor`가 투명한 글자의 textarea 밑에 색을 입힌 사본을 같은 글꼴 · 여백으로 그려 스크롤을 맞춘다. 입력 · 선택 · 붙여넣기는 그대로 textarea. 키 · 값 · 문자열 · 숫자 · 참거짓 · `${변수}` · 주석 · `|` 블록 · 대괄호 · 중괄호 목록(`["a", 1]`, 여러 줄로 이어진 것 포함). 편집기 높이는 창에서 남은 높이(아래 버튼까지 스크롤 없이, 최소 200px). 새 프로젝트 · Kubernetes로 옮길 YAML · YAML 적용에도 씀)과 적용 미리 보기, 통합 로그. 파일 탭은 엔진이 `host.docker.internal`을 스스로 PC로 잇지 않으면(`HostNameGiver`: 일반 Docker. Docker Desktop · Kiri · Podman은 이음) 환경변수의 `host.docker.internal:포트`가 같은 프로젝트에서 그 포트를 연 서비스를 가리킬 때 알린다(`ComposeHints`). "파일에 넣기"(`ComposeAliasHost`)는 그 서비스의 네트워크마다 별칭 `host.docker.internal`을 넣고(없으면 `default`) 모든 서비스의 `extra_hosts`에서 그 이름 줄을 뺀다(별칭보다 앞선다). 주석은 남기고 저장은 사용자가 한다 |
| 관계도 | 포트 · 컨테이너 · 네트워크 · 볼륨을 한 그림으로 |
| 이미지 | 받기(진행 표시), Docker Hub에서 찾기(찾은 이미지를 누르면 태그 고르기: `ImageTags`가 Docker Hub의 `/v2/repositories/<이름>/tags`를 최근 바뀐 순으로 50개씩 묻고 `name`으로 거름, `docker` 명령에는 태그 목록이 없어 하단 표시줄에는 같은 일을 하는 `curl`; 태그마다 기계 종류 · 크기 · 바뀐 때, 엔진의 기계(`Info.Arch`: x86_64 → amd64, aarch64 → arm64)용 이미지가 없으면 "이 엔진에서 돌지 않음"; 고르면 `이름:태그`가 받기 칸에. 테스트는 `BOXFORGE_HUB_SEARCH` · `BOXFORGE_HUB_TAGS`로 대역 서버), 태그, 레지스트리에 올리기, 이미지 상세(이름을 누르면 열림: 레이어 = 만든 순서대로 단계 명령의 종류(FROM · RUN · COPY …)와 더한 크기 막대, 0인 단계 숨기기, 줄을 펼쳐 명령 전체 / 정보 = `docker image inspect`의 실행 설정 · 환경변수 · 라벨, 복사), 삭제, 정리, 사용처, 바로 실행, 다른 엔진으로 복사. 줄에는 실행 · 다시 받기 · 삭제 단추와 … 메뉴(태그 추가 · 다른 엔진으로 복사 · 레이어 · 정보 · 올리기)만 두고, 긴 이름과 사용처는 `/` · `-` 뒤에서 줄바꿈해(`Soft`) 처음 창 크기에서 표가 옆으로 넘치지 않는다 |
| 볼륨 | 만들기, 삭제, 정리, 크기, 글자 파일 보기 · 고치기(`TextFile.tsx`: 파일 이름으로 언어를 골라 색을 입힘 — YAML · Dockerfile · ignore는 `CodeEditor`의 것, 나머지 30가지쯤은 `syntax.ts`가 등록한 highlight.js; 300KB가 넘으면 색 없이. 찾기는 Ctrl+F · 다음 Enter · 대소문자 · 정규식, 고칠 때 바꾸기 Ctrl+H · 모두 바꾸기 · `$1`. 찾은 곳은 글자를 투명하게 한 겹을 더 깔아 배경으로 칠함; 컨테이너의 파일 보기도 같은 것이며, 상세 창의 파일 탭은 한 번 열면 다른 탭에 가도 숨기기만 하고(`away`) 돌아올 때 목록과 읽던 파일만 조용히 다시 읽음 — 고치던 중이면 그대로), 이름 바꾸기(`volume_rename.go`: Docker에 이름 바꾸기가 없어, 쓰던 컨테이너를 멈추고 비켜 둔 뒤 `Archive(old, "/")` → `Restore(new)`로 데이터를 옮기고, 컨테이너 설명의 Binds · Mounts에서 볼륨 이름만 바꿔 `CreateFrom`으로 다시 만든 다음 옛 볼륨을 지운다. 단계마다, 데이터를 옮기는 동안엔 옮긴 바이트(`counting`)와 미리 잰 볼륨 크기를 `volume-rename` 이벤트로 보내 이름 바꾸기 창에 막대로 보인다(크기를 못 재면 움직이는 막대). 실패하면 새 볼륨 · 새 컨테이너를 지우고 되돌린다. Compose 프로젝트의 컨테이너가 쓰는 볼륨과 containerd에서 컨테이너가 쓰는 볼륨은 거절), 소유자 보기 · 바꾸기(`volume_owner.go` · `VolumeOwner.tsx`: 도우미 컨테이너에서 `stat`으로 맨 위 폴더와 바로 안에 든 것의 `uid:gid`를 읽고 `chown -h [-R]`로 바꿈 — 심볼릭 링크는 링크 자체만. 채우기 단추는 그 볼륨을 쓰는 켜진 컨테이너의 `/proc/1/status` 실효 사용자. 빈 볼륨은 연결할 때 엔진이 이미지 폴더의 소유자로 다시 바꾼다고 알림. 보기 전용 사용자에게는 없음), 통째로 내려받기(`VolumeSave(name, "/")` → `이름.tar`), 여러 파일 · 폴더 올리기(`ContainerUploadMany` · `VolumeUploadMany`: 데스크톱은 여러 파일 고르기 · 폴더 고르기 창, 브라우저는 `multiple` · `webkitdirectory`로 파일마다 서버에 보낸 뒤 `webkitRelativePath`를 자리로 줌. 하나의 tar로 묶어 넣고, 위 폴더를 먼저 적으며 `..`는 거절. 끌어다 놓기는 `drops.ts`: 데스크톱은 Wails의 `DragAndDrop.EnableFileDrop`이 준 경로를 놓은 자리의 파일 보기로 보내고, 브라우저는 `webkitGetAsEntry`로 폴더를 돌며 파일마다 보냄), 안의 파일 보기 · 글자 파일 고치기 · 파일 · 폴더 지우기(컨테이너와 같음. 바로가기는 목록 스크립트가 `readlink`와 `[ -d ]`로 가리키는 곳과 그 종류를 함께 적고(`FileEntry.Target` · `TargetKind`; 셸 없이 tar로 읽을 때는 `Linkname`만), 화면은 지금 폴더 기준으로 경로를 풀어 폴더면 들어가고 파일이면 엶. 볼륨에서 `/`로 시작하는 것은 그 볼륨을 쓰는 컨테이너 안의 경로이고 `..`로 볼륨 위로 나가는 것도 따라가지 않으며 이유를 적음) · 내려받기(`saveOut`: 데스크톱 앱은 `SetSavePicker`의 저장 창으로 곳을 고름 — 처음엔 다운로드 폴더, 그다음엔 마지막에 고른 폴더를 제안, 취소하면 아무것도 안 씀, `.boxforge-part`에 쓴 뒤 바꿔 넣어 덮어쓸 때도 반쯤 쓴 파일이 남지 않음. 브라우저(웹 서버)는 브라우저의 내려받기 설정을 따름. 컨테이너의 파일도 같음), 다른 엔진으로 복사 |
| 네트워크 | 만들기, 컨테이너 연결(찾기 칸: 이름 · 이미지 · Compose 프로젝트 · 서비스로 거름, 하나만 남으면 Enter로 고름; 이미 그 네트워크에 있는 것과 시스템 컨테이너는 뺌) · 해제, 삭제, 정리 |
| 빌드 | 폴더와 Dockerfile로 이미지 만들기. 화면은 번호 붙은 네 단계(폴더 · Dockerfile · 이름 · 빌드)이고, 준비된 단계에 ✓, 빌드 단추 옆에 아직 안 된 단계를 적는다. 폴더를 적으면 `BuildFolder`가 이 PC에서 폴더를 읽어(웹 서버에서는 서버의 폴더) 안에 든 것, Dockerfile이 있는지, 프로젝트 종류(pom.xml → Maven, build.gradle → Gradle, package.json → Node.js, requirements.txt · app.py → Python, go.mod → Go, .jar(폴더 · target · build/libs) → jar, index.html → 웹 페이지)를 알려 준다. 없으면 "Dockerfile 만들기"가 그 종류의 시작용 Dockerfile(`dockerfiles.ts`, 주석은 화면 언어로)을 골라 고친 뒤 `SaveDockerfile`로 만든다. 이미지 이름은 폴더 이름에서 제안하고 Docker가 받지 않는 이름은 미리 알린다. 실패는 흔한 원인(Dockerfile 없음, 기반 이미지 못 받음, COPY할 파일 없음, RUN 실패, 이름, 엔진)을 쉬운 말로(`buildHint`), 성공하면 "컨테이너로 실행". 단계별 진행, Dockerfile 편집(`DockerfileEditor`: "쉬운 편집" | "Dockerfile 글" 탭, 고른 탭은 `bf.dockerfileMode`. 쉬운 편집(`DockerfileGui.tsx`)은 글을 단계로 읽는다(`parseDockerfile`: 명령 하나와 `\` 이음 줄이 한 단계, 바로 위 주석은 그 단계의 메모, `# syntax=` 같은 지시어는 메모가 아님). FROM · WORKDIR · COPY · ADD · RUN · ENV · ARG · EXPOSE · USER · VOLUME · CMD · ENTRYPOINT · LABEL · HEALTHCHECK(NONE · 옵션 · CMD 셸/JSON 꼴. JSON 꼴은 프로그램과 낱말만 적는다: Docker가 앞에 CMD를 붙이므로 `["CMD", …]`로 쓰면 "CMD"라는 프로그램을 찾음) · STOPSIGNAL · SHELL · ONBUILD는 칸으로(칸은 `df-field` 격자로 라벨 폭을 맞춰 가지런히), 칸으로 못 읽는 줄(JSON 꼴 COPY 등)은 "기타 명령"으로 글 그대로. 글이 진짜 원본이고, 손대지 않은 단계는 원래 글을 그대로 돌려줘(`writeDockerfile`) 보기만 해서는 파일이 바뀌지 않는다. 고친 단계만 `lineOf`가 다시 쓴다(CMD · ENTRYPOINT는 원래 꼴(JSON · 셸) 유지, 새 것은 JSON). 새 단계는 시작 명령 앞에 들어가고(FROM은 맨 앞), 단계 고르기(`Catalog`)는 핵심 키워드(FROM · WORKDIR · COPY · RUN · ENV · EXPOSE · CMD)를 먼저, 나머지는 "더 많은 키워드 보기"로, 찾기 칸은 키워드 · 제목 · 설명 · 예시 글에서 찾고, 키워드마다 설명 · "이럴 때" · 눌러서 칸이 채워진 채 들어가는 예시. 기반 이미지 "찾기"는 `ImagePicker`(Compose 카드의 이미지도 같음): 직접 적기, 자주 쓰는 이미지(기반 이미지일 때만 scratch · distroless), Docker Hub(`HubSearch` → `ImageTags`), 내 PC(`docker images`), 퍼블릭 · 클라우드(목록을 내주지 않으니 주소를 적어 태그), 사내 · 개인 레지스트리(`RegistryRepos`: `/v2/_catalog`, `RegistryTags`: `/v2/<이름>/tags/list`, latest · 높은 버전 먼저). `registry.go`는 401의 `WWW-Authenticate`(Bearer realm · service · scope 토큰 또는 Basic)를 따르고 로그인 정보는 docker `config.json`의 auths 또는 `docker-credential-<도우미> get`에서 읽는다. 비밀번호는 HTTPS 또는 이 PC(loopback) 주소에만 보내며 http로 내려가는 것도 loopback뿐. 하단 표시줄에는 같은 일을 하는 `curl`. 순서 바꾸기 · 빼기, 빠진 것(FROM, CMD) 알림, 카드마다 만들어질 줄을 보여 준다. 글 편집은 `CodeEditor lang="dockerfile"`: 명령 · 주석 · 문자열 · `$변수` · `--옵션` · `\` 이음 줄을 색으로, 창은 `Dialog resizable`로 모서리를 끌어 크기를 바꾸고 편집 칸이 남는 높이를 채움), `.dockerignore` 편집(② 단계의 선택 줄: `DockerIgnore` · `SaveDockerIgnore`가 폴더의 `.dockerignore`를 읽고 Dockerfile과 같이 옆에 쓴 뒤 바꿔 넣음. 없으면 `ignoreStarter`가 공통(.git · .env · *.log …)에 프로젝트 종류별(node_modules, __pycache__ · .venv, target, .gradle · build, bin) 줄을 더한 예시를 줌, `CodeEditor lang="ignore"`가 주석 · `!` · 와일드카드를 색으로), 설정 저장, 빌드 캐시 정리 |
| Kubernetes | 7절 |
| 설정 | 테마, 트레이, 업데이트, 엔진, 회사 네트워크, 레지스트리 로그인, (웹 서버일 때) 로그아웃 |

틀: 왼쪽 사이드바(메뉴, 엔진 카드: 엔진 이름 · 버전 · 실행 수 · CPU · 메모리 사용), 아래 상태 표시줄(같은 일을 하는 명령, 복사, 기록). 760px보다 좁은 화면에서는 사이드바가 위쪽 줄이 되고, 낮고 넓은 화면(가로로 든 휴대폰)에서는 사이드바를 촘촘하게 줄인다.

**Compose 그림에서 편집**: 파일이 원본이라는 원칙을 지킨다. 양식에서 고친 것은 `yaml.v3`의 노드 수준에서 파일의 글에 반영하고(주석 · 순서 · 양식이 모르는 설정은 그대로), 저장하지 않은 글로 "파일" 탭에 넘겨 손으로 고친 것과 같은 확인(적용하면 일어날 일)을 거친다. 긴 형식으로 적힌 항목은 잠가 두고 건드리지 않는다. 상자 오른쪽의 점을 다른 상자로 끌면 끈 쪽의 `depends_on`에 놓은 쪽을 더하고, 선을 누르면 뺀다. 같은 양식 편집을 거치므로 조건이 붙은 긴 형식(`condition:`)은 남은 항목의 조건을 지킨다. 서로 기다리게 되는 연결(고리)은 받지 않는다.

**Dockerfile 카드의 명령**: CMD · ENTRYPOINT · HEALTHCHECK는 목록(exec) 형식으로 적되, 칸의 글이 셸을 필요로 하면(따옴표 밖의 `&&` · `|` · `;` · `>` · `$` · `*` 등, 큰따옴표 안의 `$`, 첫 낱말이 `cd` · `export` 같은 셸 명령; 첫 낱말이 이미 `sh` · `bash`이면 제외) `["sh", "-c", "글"]`로 적는다(`needsShell`). 목록 형식은 셸 없이 바로 실행하므로 `cd`는 프로그램이 아니라 실패한다.

**이미지 원본을 남기는 경로** (`-v /경로`): 실행 창의 저장 공간 줄에서 왼쪽을 비우면 `MountSpec.Source`가 빈 채로 간다. Docker 엔진은 `Config.Volumes`에 그 경로를 넣어(API의 Binds는 이름 없는 볼륨을 받지 않는다) 이미지의 파일로 채운 이름 없는 볼륨을 만들고, 명령으로 만들 때(추가 옵션 · containerd)는 `-v /경로`를 그대로 쓴다. 붙여 넣은 `docker run` 명령의 `-v /경로`도 이 줄로 읽는다. 설정 바꿔 다시 만들기에서는 그 볼륨이 Docker가 지은 이름으로 보이므로 데이터가 이어진다.

**수동으로만 켜는 서비스**: 카드의 "수동으로만 켜기"는 `profiles: ["manual"]`로 적는다(저절로 켜지는 서비스의 `depends_on`에서는 뺀다: Compose가 거절함). 올리기는 `up -d` 뒤에 그 서비스들만 `create`해 꺼진 컨테이너로 목록에 두고(이름이 `manual`인 profile만; 다른 이름은 건드리지 않음), 내리기 · 멈추기는 파일에 적힌 profile을 하나씩 `--profile 이름`으로 넘겨 함께 다룬다(파일로 내보낸 프로젝트를 가져와 바로 시작할 때도 묶음 안의 compose 파일을 보고 켜지 않는다; `"*"`는 쓰지 않는다: WSL 안에서는 명령이 셸을 거쳐 폴더의 파일 이름으로 풀린다)(`manualServices`, `ComposeAction`). "Compose로 옮기기" 전에는 `portClash.ts`가 서비스끼리 겹치는 포트를, `PortsInUse`가 다른 것이 쓰는 포트를 찾아 알린다.

**컨테이너 ↔ Compose** (`internal/app/compose_from.go`, `frontend/src/ComposeFrom.tsx`): 컨테이너 목록에서 고른 컨테이너들의 inspect와 그 이미지의 inspect를 비교해, 이미지에 이미 정해진 값(환경 변수 · 실행 명령 · 작업 폴더 · 상태 검사 등)은 빼고 나머지(포트 · 볼륨 · 폴더 · 네트워크와 별칭 · 고정 IP · MAC · 재시작 · 자원 제한 · cap · devices · tmpfs 등)를 `yaml.v3` 노드로 순서대로 적는다. `container_name`으로 이름을 지키고, 이미 있는 볼륨 · 네트워크는 `external: true`로 이어 써서 데이터를 잃지 않는다(이름 없는 볼륨도 그 이름 그대로). `$`는 `$$`로 적는다. "파일만 만들기"는 `ComposeCreate`로 쓰기만 하고, "Compose로 옮기기"(`ComposeMove`)는 컨테이너를 멈추고 `-old-시각`으로 이름을 비켜 둔 뒤 `docker compose up -d`, 실패하면 down · 되돌리기 · 파일 지우기, 성공하면 비켜 둔 것을 지운다. 거꾸로 "일반 컨테이너로 바꾸기"(`ComposeToPlain`, 진행은 `[끝난 단계/전체] Container 이름 상태` 줄의 "compose" 이벤트로 알림)는 `com.docker.compose.depends_on` 라벨의 순서대로 각 컨테이너를 inspect 그대로 `com.docker.compose.*` 라벨만 빼고 `CreateFrom`으로 다시 만들고, 켜져 있던 것을 켠다. 같은 방식으로 실패하면 모두 되돌린다. 두 바꾸기는 지금 Docker 엔진에서만 된다(containerd는 파일만 만들기).

글은 한국어로 쓰고, 영어는 10.5절의 방식으로 낸다.

---

**터미널 특수 키**: `Terminal.tsx`의 막대가 휴대폰 키보드에 없는 키를 xterm이 보내는 그대로 보낸다(`termkeys.ts`: 방향키 · Home · End는 프로그램이 응용 커서 키 모드를 켰으면 `ESC O x`, 수식키가 있으면 `ESC [1;m x`; F1~F4는 SS3, 나머지는 `ESC [n~`). Ctrl · Alt는 한 번(다음 키 하나) · 두 번(고정)으로 누르고, 휴대폰 키보드로 친 한 글자에도 적용한다(Ctrl은 0x40을 뺀 제어 문자, Alt는 ESC 접두). `pointer: coarse`이면 처음부터 보이고, 선택은 브라우저에 기억한다(`bf.termKeys`). 입력은 앞의 것이 서버에 닿은 뒤 다음 것을 보내 순서가 뒤바뀌지 않는다. 터치로 쓸면 `term.scrollLines`로 지난 출력을 스크롤하고(놓을 때 속도로 조금 더), 대체 화면(less · vim)에서는 ↑ · ↓를 보낸다. 스크롤바에는 `touch-action: none`(끄는 동안 페이지 이동으로 가로채지 않게)과 터치 화면용 너비를 준다. 고르기 · 복사는 xterm의 화면 선택 대신 버퍼 전체(`buffer.active`, 줄바꿈된 줄은 이어 붙임)를 줄 목록으로 보여 주는 화면(`TextView`)에서 한다: 줄을 눌러 시작 · 끝을 정하고(휴대폰에서 선택 손잡이보다 쉬움), 길게 눌러 고른 글이 있으면 그것을 먼저 복사한다. 화면 밖의 지난 출력도 스크롤해 고른다. 휴대폰 키보드(삼성 · Gboard는 영어도 단어 단위로 조합)는 xterm이 조합이 끝날 때만 보내서, 친 글이 한 단어 늦게 가고 한글 사이에 빈칸이 들어가 보였다. 그래서 터치 화면에서는 xterm의 입력 칸(textarea)의 실제 값만 따라간다(`termkeys.ts`의 `InputMirror`, soulfactorx/pi-desktop의 방식): `input`(capture)마다 지난 값과 비교해 지워진 글자는 DEL, 새 글자는 바로 보내고(한글 조합 ㅎ→하→한도 바뀔 때마다 지우고 다시 씀), xterm이 같은 글을 다시 보내면(`onData`, 진짜 키 · 붙여넣기에서 온 것이 아니면) 버린다. 진짜 키(keyCode가 229가 아닌 글자 키, 블루투스 키보드)와 붙여넣기는 xterm이 보낸다. 켜 둔 Ctrl · Alt는 새 글의 첫 글자에 붙고 그 글자는 나중에 지워도 DEL을 보내지 않는다. 조합 미리보기 줄은 글자가 두 번 보이지 않게 투명하게 한다(`display: none`은 입력 칸 크기를 0으로 만들어 안드로이드 키보드가 입력을 멈춤). 키보드가 맞지 않으면 터미널 메뉴에서 "단어마다 보내기"(xterm 기본)로 돌린다(`bf.termInput`).

## 7. Kubernetes

컨테이너 엔진과 모델이 달라서 `Runtime`에 넣지 않고 따로 두었다. 구현은 단순하다.

- **클러스터**: 컨테이너 하나로 도는 단일 노드 k3s(`boxforge-k3s`, 특권 컨테이너, 데이터는 볼륨 `boxforge-k3s`). 화면의 스위치로 만들고 끄고 지운다. API 서버는 이 PC에서만 닿게(`127.0.0.1`) 6443번에 열고, 엔진의 다른 컨테이너나 이 PC의 프로그램이 이미 쓰고 있으면 다음 빈 포트(6464까지)를 쓴다. 저장하는 kubeconfig도 그 포트를 가리킨다.
- **k3s 인자**: `server --disable-network-policy --node-name boxforge --kube-proxy-arg=masquerade-all=true`. masquerade-all: 엔진의 기계에 `br_netfilter` 모듈이 없으면 같은 브리지의 파드끼리 서비스 주소(DNS 10.43.0.10 포함)로 보낸 요청의 답이 브리지로 곧장 와서 버려진다. 서비스 주소로 가는 것을 늘 노드 주소로 바꿔 보내면 모듈 없이도 된다. 네트워크 정책 기능(kube-router)은 마지막으로 기록된 노드 주소로 네트워크 장치를 찾는데, 엔진이 컨테이너를 다시 시작하면 주소가 바뀌어 클러스터가 켜지지 않는다("failed to find interface with specified node ip"). 작은 기계에는 메모리도 아낀다. 노드 이름을 고정해 컨테이너를 다시 만들어도 같은 노드다.
- **만든 방식 표시**: 컨테이너에 라벨 `dev.boxforge.k3s`(지금 `3`)를 단다. 꺼진 클러스터가 다른 방식으로 만들어졌으면 켤 때 컨테이너만 지우고 다시 만든다(볼륨의 상태는 그대로). 예전 이름의 노드는 지운다.
- **다른 클러스터**: 같은 엔진에 BoxForge가 만들지 않은 k3s 컨테이너(Kiri가 자기 Kubernetes 기능으로 만드는 `kiri-k8s` 등)가 있으면 화면에 알린다. 둘은 별개라 함께 켜면 자원을 두 배로 쓴다. BoxForge는 남의 클러스터를 다루지 않는다.
- **조회와 조작**: 모두 그 컨테이너 안의 `kubectl`을 엔진의 exec로 부른다. client-go 같은 새 의존성이 없고, 어느 엔진 위에서도 똑같이 동작하며, 화면이 보여주는 명령이 실제로 실행한 명령과 같다. 목록은 주기적으로 다시 읽는다(변경 감시가 아님).
- **기능**: 파드 · 워크로드 · 서비스 · 주소(Ingress) · 설정값(ConfigMap · Secret) · 저장소(PVC) · 경고 이벤트, 로그, 파드 터미널, describe, 삭제(무엇이 사라지는지 보이고 확인), 개수 조절, 다시 시작, YAML 적용, kubeconfig 보기. 설정값과 저장소의 목록은 그 탭을 연 동안만 읽는다(읽기마다 클러스터 안에서 명령 하나).
- **앱 배포 도우미**: 이미지 · 이름 · 파드 개수 · 포트 · 실행할 명령(`sh -c`) · 터미널을 연 채로 두기(`stdin` · `tty`) · 환경변수 · 넣을 설정값 · 접속 방법(없음 / 클러스터 안 이름 / 주소) · 저장소 크기를 받아 Deployment(+ Service, Ingress, PVC) YAML을 만들고, 보여 주고, 적용한다. "YAML로 고치기"로 그 글을 YAML 적용 창에 넘길 수 있다. 셸만 실행하는 이미지(엔진의 이미지 설명으로, 없으면 alpine · ubuntu 같은 이름으로 판단)는 터미널을 연 채로 두기를 미리 켠다: 그러지 않으면 바로 끝나 CrashLoopBackOff가 된다.
- **고치기**: 워크로드 · 서비스 · 주소 · ConfigMap은 지금 클러스터에 있는 것을 YAML로 받아(`kubectl get -o json`에서 상태 · id · 시각 · apply가 남긴 주석을 빼고 YAML로) 적용 창에 띄우고, 고친 것을 `apply`한다. 지우지 않고 바뀐다. Secret은 값을 화면에 보내지 않으므로 고치기가 없다.
- **엔진의 이미지 넣기**: 클러스터는 이미지를 스스로 받는다. 엔진에 있는 이미지는 `docker save`를 클러스터 컨테이너의 `ctr -n k8s.io images import -`로 흘려 넣을 수 있다(이 PC에서 빌드만 한 이미지도 쓸 수 있다). 기본으로는 하지 않는다: 대부분은 클러스터가 받을 수 있고, 작은 기계에서는 복사가 느리다(엔진이 이미지를 어디서 왔는지 알려 주지 않아, containerd 저장소의 Docker는 만든 이미지에도 digest를 붙인다). 배포 창에서 켜면 넣고 `imagePullPolicy: IfNotPresent`로 배포하고, 켜지 않았는데 파드가 이미지를 받지 못하면(ErrImagePull) 배포 진행에 "이 PC의 이미지를 클러스터에 넣고 다시 해 보기"가 나온다(`KubeLoadFor`: 넣고, IfNotPresent로 고치고, rollout restart).
- **컨테이너에서 배포**: 컨테이너 메뉴의 "Kubernetes로 배포"는 그 컨테이너의 이미지 · 이름 · 포트 · 환경변수 · 터미널 여부로 배포 도우미를 채운다. 명령은 옮기지 않는다(Kubernetes의 `command`는 이미지의 entrypoint를 대신한다). 볼륨의 데이터도 옮기지 않는다.
- **배포 진행**: 적용한 Deployment(적용 결과의 `deployment.apps/이름 created|configured` 줄)를 따라가며, 파드마다의 상태와 그 앱에 대한 클러스터 이벤트(파드를 만듦, 이미지를 받는 중, 컨테이너를 시작함 등)를 쉬운 말로 보여 준다. 따라가는 동안은 목록을 2.5초마다 읽는다. 보내는 동안에는 지난 초를 보이고, 보내기(apply · create)는 5분까지 기다린다.
- **화면을 떠나도**: 읽어 둔 목록, 보내는 중인 배포, 따라가는 배포는 화면 밖에 보관해, 다른 화면에 갔다 와도 그대로 보인다. 목록을 처음 읽기 전에는 "없음" 대신 읽는 중이라고 보인다.
- **흐름 그림**: 워크로드마다 주소(Ingress) → 서비스(selector가 워크로드 라벨과 맞는 것) → 워크로드 → 파드를 한 줄로 보인다. 준비된 파드가 모자라면 그 파드의 원인을 적고, 보낼 파드가 없는 서비스(selector 실수)는 따로 알린다.
- **원인 설명**: 파드가 안 돌 때, 컨테이너의 대기 메시지나 마지막 종료 이유, 아니면 그 파드에 대한 가장 최근 경고 이벤트를 쉬운 말과 함께 보인다(FailedScheduling, FailedMount 등은 뜻을 붙인다).
- **Secret**: 목록에서 값을 지우고 키와 크기만 화면에 보낸다(`kubectl apply`가 남기는 주석도 지운다). 만들 때는 `kubectl create`를 써서 값이 주석에 남지 않게 하고, 하단 명령 줄에도 값은 `****`로 보인다.
- **주소 열기**: k3s의 입구(Traefik, kube-system의 80번)를 이 PC의 8080번에 포트 연결로 잇는다. `*.localhost`는 브라우저가 이 PC로 보내므로 `이름.localhost:8080`으로 열린다.
- **다시 읽기**: 화면은 몇 초마다 클러스터를 다시 읽되, 앞의 읽기가 끝나기 전에는 다음을 시작하지 않는다(상태 · 목록 · 시작 로그 · 앱 배포 창의 설정값). 느린 클러스터에서 읽기가 쌓이면 브라우저의 동시 요청(서버마다 6개)을 다 차지해 배포 같은 요청이 보내지지 못했다.
- **포트 연결**: 클러스터의 주소는 밖에서 닿지 않는다(엔진이 WSL이나 다른 PC에 있을 수 있다). BoxForge가 이 PC의 포트를 듣고, 연결마다 클러스터 컨테이너의 네트워크를 함께 쓰는 도우미 컨테이너에서 중계 셸을 돌려 엔진 연결을 통해 바이트를 나른다. 그냥 `nc 주소 포트`는 입력이 열려 있는 한 상대가 끊어도 끝나지 않아, 끊는 것으로 끝을 알리는 응답(HTTP/1.0, 오류 페이지)이 브라우저에서 끝없이 기다렸다. 그래서 `nc -e`로 연결을 작은 셸에 넘기고, 그 셸이 `dd`로 양쪽을 나르다가 어느 쪽이든 끝나면 자기 프로세스 그룹을 모두 끝낸다(`kill 0`; exec마다 그룹이 따로라 다른 연결은 건드리지 않음). busybox의 `cat`은 sendfile을 써서 파이프와 소켓 사이에서 가끔 멈춰(TLS 핸드셰이크가 끝나지 않음) `dd`를 쓴다. 도우미의 첫 프로세스는 끝난 자식을 거두는 셸이다. 443 · 8443 · 6443 포트는 https로 연다. `default`의 `kubernetes` 서비스(클러스터 자신의 API)를 이으면 앱이 아니라는 안내를 붙인다. 헤드리스 서비스(주소 없음)는 연결마다 엔드포인트에서 파드 주소를 찾아 잇는다. 이 PC의 포트는 서비스 포트(1024 미만이면 +8000)로 하되, 다른 프로그램이 쓰고 있으면 그다음 20개 안의 빈 포트를 쓰고 화면에 알린다.

- **준비 여부**: 노드가 Ready인지는 클러스터 안의 `kubectl`로 묻는데, 느린 기계에서는 몇 초씩 걸리고 가끔 답이 없다. Ready였던 답은 15초 동안 다시 묻지 않고, 답이 없을 때는 2분 안에 Ready였으면 그대로 Ready로 본다(같은 컨테이너일 때). 화면은 목록을 5초마다 읽는다.
- **켜는 동안의 로그**: 켜기를 누르면 클러스터 컨테이너의 로그를 `kube-log` 이벤트로 화면에 보낸다(k3s · kubelet 줄은 "수준: 내용"으로 줄여서). 기다리는 동안 지난 시간과 단계(API 서버 시작 / 노드 준비)도 보인다. 느린 기계를 위해 컨테이너가 살아 있는 동안 25분까지 기다리고, 컨테이너가 멈추면 바로 멈췄다고 알린다. 화면을 떠났다 와도 "아직 시작하는 중"과 로그(`KubeLogTail`)가 보이고, 꺼진 클러스터는 꺼지기 전의 마지막 로그를 보인다.
- **사내 인증서 목록 · 엔진 다시 켜기**: 설정은 추가한 인증서를 이름 · 발급한 곳 · 만료일로 보인다(`TrustedCertificates`). 인증서는 먼저 BoxForge에 저장하고 그다음 WSL 엔진에 넣어 엔진을 다시 켜므로, 엔진 단계만 실패하면 저장됐다고 따로 알린다. 엔진 다시 켜기(`restartEngine`, systemd가 없을 때)는 dockerd가 컨테이너를 멈추고 끝날 때까지 1분까지 기다리고(넘으면 KILL), 시작이 실패하면 3초 뒤 한 번 더, 그래도 안 되면 `/var/log/dockerd.log`의 끝을 오류로 낸다(15초만 기다려 옛 dockerd 옆에서 새 dockerd가 곧바로 끝나 "exit status 2"만 남은 일이 있다). dockerd가 돌고 있는지는 `pgrep`만이 아니라 `/proc/<pid>/stat`의 상태로 본다: KILL된 dockerd가 아직 거둬지지 않은 좀비(Z)로 남으면 `pgrep`이 찾아 새 엔진을 켜지 않았다. 새로 켤 때는 옛 dockerd가 남긴 containerd(`/var/run/docker/containerd/containerd.toml`)를 먼저 끈다. 엔진을 다시 켜는 설정 변경(사내 인증서, 프록시)은 5분까지 기다린다(`restartTimeout`).
- **사내 인증서**: 클러스터는 이미지를 스스로 받으므로, 사용자가 추가한 인증서를 클러스터 컨테이너의 인증서 목록에 더하고(원래 목록의 사본에 매번 다시 더한다) 목록이 바뀌었으면 클러스터를 다시 시작한다.

- **Compose 프로젝트 옮기기**: 프로젝트 화면의 "Kubernetes로 옮기기"는 `docker compose config`(Compose 자신이 정리한 설정)를 읽어 매니페스트를 만든다(`kube_compose.go`). 프로젝트마다 네임스페이스 하나(서비스끼리 Compose에서처럼 이름으로 찾게), 서비스마다 Deployment(entrypoint → `command`, command → `args`, environment, tty · stdin_open, working_dir, deploy.replicas)와 포트가 있으면 같은 이름의 Service(ports의 target과 expose), 이름 붙은 볼륨마다 PVC(1Gi), 이름 없는 볼륨 · tmpfs는 emptyDir. 옮기지 못하는 것(이 PC의 폴더, 값 없는 환경변수, TCP 아닌 포트, depends_on, healthcheck, privileged 등)은 YAML에 넣지 않고 "옮기면서 달라지는 것"으로 알린다. 서비스마다 헤드리스 Service(`clusterIP: None`, `publishNotReadyAddresses`)를 만든다: Compose에서는 같은 네트워크의 서비스끼리 포트를 밝히지 않아도 어느 포트로든 닿으므로, 이름이 파드의 주소 자체를 가리키게 해서 같은 동작을 낸다(밝힌 포트는 목록에 적음). 네트워크 별칭도 같은 파드를 가리키는 헤드리스 Service가 된다. hostname → 파드 `hostname`(첫 마디), extra_hosts → `hostAliases`(host-gateway는 빠짐), user(숫자) → `runAsUser` · `runAsGroup`, cap_add · cap_drop · privileged → `securityContext`. MAC 주소(서비스의 `mac_address` 또는 네트워크별)는 init 컨테이너 `set-mac`이 파드 네트워크에 준다: 앱 이미지에 도구가 없을 수 있어 노드(k3s 컨테이너)의 정적 `/bin/busybox` · `/bin/ip`를 hostPath로 넣고, NET_ADMIN 권한으로 `ip link set eth0 address`(안 되면 내렸다 올리고 경로를 되살림)를 한다. 그래서 BoxForge의 클러스터에서만 되는 방식이다. 고정 IP, 여러 네트워크의 분리, domainname은 옮기지 못한다고 알린다. 모든 컨테이너는 `imagePullPolicy: IfNotPresent`이고, 프로젝트가 쓰는 이미지 중 엔진에 있는 것은 기본으로 모두 클러스터에 넣는다(이 PC에서 태그만 한 이미지는 어디에도 없을 수 있다; 큰 공개 이미지는 꺼서 클러스터가 받게 할 수 있다). 빌드하는 이미지(`프로젝트-서비스`)가 엔진에 없으면 옮기지 않는다. 고른 볼륨은 배포 뒤 데이터를 복사한다(`KubeMoveVolume`): PVC가 묶일 때까지(파드가 처음 쓸 때, 5분까지) 기다려 PV의 노드 경로(local-path)를 읽고, 그 PVC를 쓰는 Deployment를 0개로 줄여 파드가 사라지길 기다린 뒤, 엔진의 볼륨을 tar로 읽어 클러스터 컨테이너 안에서 그 경로에 풀고(있던 것은 지움), 원래 수로 되돌린다. 네임스페이스에 `boxforge.compose/project` 라벨을 붙여 두어, 흐름 그림 위에 옮긴 프로젝트로 보이고 "통째로 지우기"(네임스페이스 삭제, 확인받음)로 한 번에 지운다. 옮긴 프로젝트마다 "연결 점검"(`kube_check.go`)은 서비스 · 엔드포인트를 읽고, 포트 연결 도우미 안에서 각 서비스 이름을 클러스터 DNS로 찾아 보고(`nslookup 이름 kube-dns`) 각 파드 포트에 `nc -z`를 해서, 이름이 찾아지는지 · 포트가 받는지 · 준비되지 않은 파드를 표로 보이고 무엇을 볼지 적는다. "로그 모아 보기"는 `kubectl logs -l app --all-containers --prefix --timestamps`를 시간순으로 섞어 서비스 · 오류/경고 · 낱말로 거른다(init 컨테이너 포함). 적용과 진행은 Kubernetes 화면에서 하며, 진행은 네임스페이스를 따라간다. 옮기는 동안 화면 위쪽에 단계(이미지 넣기 · YAML 적용 · 데이터 복사)를 보이고(`kube-move`), 실패하면 그 이유를 닫을 때까지 남긴다(하단 표시줄의 오류는 다음 명령에 지워지므로). 옮기기는 같은 요청에 한 번만 돈다. 클러스터에 보내는 동안에는 목록 읽기를 쉬어 브라우저의 동시 요청(서버당 6개)을 배포에 남긴다. `KubeApply`는 성공했는데 출력이 비면(출력이 끊김) 한 번 더 적용해 결과를 받는다.

BoxForge가 만든 클러스터만 다룬다. 임의의 kubeconfig는 없다. 만드는 것은 모두 `default` 네임스페이스에 둔다.

---

## 7.5 AI 에이전트 상자 (`internal/app/agents.go`, `agents_ops.go`, `frontend/src/Agents.tsx`)

에이전트 하나(또는 여럿)를 위한 상자는 BoxForge가 써 주는 Compose 프로젝트 `bfa-<이름>`이다. 파일은 설정 폴더의 `BoxForge/agents/<이름>/`(`BOXFORGE_AGENTS_DIR`로 바꿈)에 둔다: `spec.json`(화면에서 고른 것), `compose.yaml`, `Dockerfile`, `egress/proxy.js` · `egress/allow.txt`, `secrets.env`(0600), `snapshots.json`. Compose 화면에도 보통 프로젝트로 보인다.

- **레시피**: 넣을 수 있는 에이전트는 레시피 YAML 하나씩이다(`internal/app/agent_recipes.go`, 들어 있는 것은 `internal/app/recipes/`에 embed, 사용자 것은 설정 폴더의 `BoxForge/agent-recipes/`, `BOXFORGE_AGENT_RECIPES`). 같은 `id`면 사용자 것이 대신한다. 형식은 `docs/AGENT-RECIPES.md`. 세 갈래: `ready`(Pi, Claude Code: 이미지를 만들 때 관리자로 설치), `hot`(OpenClaw, Hermes: 만든 이의 방식으로 상자 사용자의 홈에 설치하고 메모리 · 프로세스 · 네트워크 · 늘 켜 둘 것 · 설정 · 진단 · 업데이트를 레시피대로), `guide`(Codex, Gemini, Copilot, Cursor, Grok: 설치하지 않고, 설치되지 않은 동안 제어판 터미널 탭에 단계별 명령 · 복사 · "터미널에서 실행"을 보이는 카드. 설치됐는지는 `command -v`).
- **이미지**: `node:24-bookworm-slim`(`BOXFORGE_AGENT_BASE`) 위에 git · curl · ripgrep · python3 · xz-utils · unzip · libatomic1 등과 레시피의 `apt`를 한 번에 설치하고, `ready` 에이전트의 `install`(관리자), 그다음 `USER agent`로 바꿔 `hot` 에이전트의 `homeInstall`(홈 `/home/agent`에서, `NPM_CONFIG_PREFIX=~/.npm-global`, `~/.local/bin`이 PATH에)을 실행한다. OpenClaw는 홈의 npm 접두로, Hermes는 공식 설치 스크립트(`--non-interactive --skip-browser --skip-computer-use`, uv · Python을 스스로 받아 `~/.hermes`에)로. 홈 볼륨은 처음 만들 때 이미지의 홈을 복사해 시작하므로, 에이전트가 나중에 더하는 것과 스스로 하는 업데이트가 남는다. 그래서 `hot` · `guide` 에이전트의 "에이전트 업데이트"는 이미지를 다시 만들지 않고 그 에이전트의 `update` 명령을 터미널 탭에서 실행한다(`update:<id>`). 레시피에 `updateStops: true`가 있으면(OpenClaw: 도는 게이트웨이 밑에서 패키지를 바꾸면 안 됨) 먼저 상자를 지금 설정으로 다시 올리고(`up -d --build`), 늘 켜 두는 부분을 멈추고(`docker compose stop service`), 업데이트 터미널이 모두 끝나면(닫혀도) 다시 켠다(`start service`). OpenClaw의 업데이트는 `timeout -k 30 600 npm install … --fetch-timeout=60000 --fetch-retries=5`: npm은 1분 동안 아무것도 오지 않는 내려받기를 버리고 다시 하며, 업데이트 전체는 10분이 넘으면 멈춘다(인터넷이 막혀 게이트웨이가 꺼진 채로 남지 않게). Hermes의 업데이트도 `timeout -k 30 900 hermes update`(15분). 터미널이 끝나면 엔진이 말하는 종료 코드(`TermData.code`: Docker는 `ContainerExecInspect`, nerdctl은 아직 없음)가 화면에 온다. `update`가 `timeout <초>`로 시작하는 명령이 124 · 137로(코드를 모르면 그 시간이 지나서) 끝나면 터미널 탭 위에 시간 안에 끝나지 않아 멈췄다고 알리고(`term-late`), 다른 0 아닌 코드로 끝난 업데이트는 실패했다고 종료 코드와 함께 알린다(`term-failed`). 터미널 아래의 "셸이 끝났습니다"에도 0 아닌 종료 코드를 붙인다. `timeout`은 상자의 터미널에서 세션의 첫 프로세스이므로 터미널 입력(업데이트가 묻는 질문)은 그대로 명령에 간다. 새 게이트웨이는 켜질 때 상태를 스스로 옮긴다. 레시피의 `env`는 상자의 모든 부분에 넣는 환경변수다: OpenClaw는 `OPENCLAW_SUPERVISOR_MODE=external`로 게이트웨이를 다른 것(BoxForge)이 관리한다는 것을 알아, 웹 화면의 자체 업데이트가 게이트웨이를 멈추지 못해 반쯤 하다 실패하는(`gateway-stop-unverified`) 대신 처음부터 바깥의 관리자로 하라고 한다. 사용자 `agent`는 Linux에서 BoxForge 사용자의 uid · gid(root면 1000), 그 밖에서는 1000. 홈 `/home/agent`는 볼륨(로그인 · 설정 · 대화가 남음), npm 전역 설치도 홈으로 간다. "내 이미지"는 설치 없이 그 이미지를 같은 uid로, `HOME=/tmp`로 돌린다.
- **사내 인증서**: 사용자가 추가한 인증서(`trustedCAs`, 설정 → 회사 네트워크)가 있으면 상자 폴더의 `ca/boxforge-N.crt`(하나에 하나)로 쓰고(`.dockerignore`는 `ca`만 통과), Dockerfile이 apt 다음 · 설치 전에 `/usr/local/share/ca-certificates/boxforge/`로 복사해 `update-ca-certificates`하며, `NODE_EXTRA_CA_CERTS` · `SSL_CERT_FILE` · `REQUESTS_CA_BUNDLE` · `PIP_CERT`를 시스템 묶음으로, `UV_NATIVE_TLS=1` · `UV_SYSTEM_CERTS=1`을 준다(curl · git · node · Python · uv가 회사망의 HTTPS 검사 인증서를 믿게: Hermes 설치 스크립트가 GitHub 릴리스에서 uv를 받다 `curl: (60)`으로 실패한 일이 있다). 또 `ca-python/sitecustomize.py`를 `/opt/boxforge/python`에 넣고 `PYTHONPATH`로 가리켜, 상자의 모든 Python(에이전트가 따로 받은 것도)이 X.509 엄격 검사(`VERIFY_X509_STRICT`, Python 3.13부터 기본)를 빼고 3.12처럼 검사한다: 회사 인증서는 CA의 Basic Constraints가 critical이 아닌 일이 많아, Hermes 설치기(uv가 받은 Python 3.14)가 "Basic Constraints of CA cert not marked critical"로 ffmpeg · node · Python을 받지 못했다. 그런데 Hermes의 패키지 관리자는 Python을 `-I -S`로 띄우고 `ssl.create_default_context()`를 써서 환경 변수도 `sitecustomize`도 닿지 않는다(0.45.6에서 이것만으로는 고쳐지지 않았다). 그래서 상자에 넣는 자체 서명 루트가 엄격 검사가 CA에 요구하는 것(critical인 Basic Constraints, Key Usage, Subject Key Identifier)을 갖추지 않았으면 그것을 채운 사본(`strictRoot`, `app/strictca.go`)을 원본 대신 넣는다: Basic Constraints는 critical로, 없는 Key Usage는 CA의 것(인증서 · CRL 서명, 전자 서명)으로, 없는 Subject Key Identifier는 키의 SHA-1(RFC 5280 방식 1, OpenSSL이 만드는 것과 같아 그 루트가 발급한 인증서의 Authority Key Identifier와 맞음)로 넣고, 이름 · 공개 키 · 다른 확장 · 유효 기간은 같고, 같은 종류의 버리는 키로 서명한다(신뢰 목록의 루트는 OpenSSL · GnuTLS · Go 모두 자기 서명을 검사하지 않고 이름과 키로 믿으며, 같은 종류의 키여야 자체 서명으로 인정된다). critical로 바꾸면 허용 범위는 좁아질 뿐이다. 원본과 사본을 함께 두면 원본이 먼저 골라져 실패해 원본은 넣지 않는다. 시험(`strictca_test.go`)은 openssl로 만든 그런 루트와 서버에 Python 3.13을 `-I -S`로 붙여 원본은 실패하고 사본은 되는지, curl · node · git(GnuTLS)도 사본을 믿는지 본다. 회사 네트워크가 사이트마다 보내는 인증서(Authority Key Identifier가 없는 등)나 중간 인증서가 검사를 통과하지 못하면 상자에서는 고칠 수 없다(0.46.0은 Basic Constraints만 고쳐, Key Usage가 없는 회사 루트에서 "CA cert does not include key usage extension"으로 다시 실패했다). 만들기 출력에 인증서 오류가 보이면 화면이 이 설정을 안내한다: 인증서가 없으면 추가하라고, 이미 넣었는데도 나면 루트 인증서가 맞는지 확인하라고, 엄격 검사 오류면 다시 만들라고.
- **이미지는 한 번만**: 이미지(`boxforge-agent/<이름>`)는 `agent` 서비스만 빌드하고, `service`는 그 이미지를 `pull_policy: never`로 쓴다(둘 다 빌드하면 같은 빌드가 나란히 두 번 돌아 메모리 · 시간을 두 배로 썼다). Hermes의 설치 스크립트는 웹 화면 빌드만 실패해도(스스로 받은 node가 ARM VM에서 죽은 일이 있다) 설치 전체를 실패로 끝내므로, 레시피는 `hermes`가 있으면 상자의 node로 웹 화면을 한 번 더 빌드하고 그것도 안 되면 웹 화면 없이 넘어간다.
- **보호(늘)**: `cap_drop: [ALL]`, `no-new-privileges`, `init`, 작업 폴더 하나만 `/workspace`에 쓰기로, 더 고른 폴더는 `/mnt/read-only/…`에 읽기 전용. 고를 것: `mem_limit` · `cpus` · `pids_limit`, `read_only` 루트(+ `/tmp` tmpfs).
- **네트워크**: "AI 서비스만"은 상자를 `internal: true` 네트워크에만 두고, 그 네트워크와 바깥 네트워크 둘 다에 있는 `egress`(같은 node 이미지에서 `proxy.js`, 사용자 node, 읽기 전용 · 특권 없음)를 `HTTPS_PROXY`로 준다. 프록시는 `allow.txt`(바뀌면 다시 읽음)의 이름(`*.x`는 그 아래, `host:port`는 그 포트, 없으면 443 · 80)만 CONNECT · HTTP로 통과시키고, 모든 시도를 JSON 한 줄로 로그에 쓴다(연결 기록 = 그 로그). 30초 안에 닿지 않는 주소는 포기하고(504), 이어진 길은 15초마다 살아 있는지 묻고(TCP keepalive) 한쪽이 끊기면 다른 쪽도 닫는다: 죽은 길이 열린 채 남아 상자의 프로그램(npm)이 오지 않을 답을 기다리지 않게. `egress`에는 스크립트의 해시를 라벨(`io.boxforge.agent.proxy`)로 붙여, 다른 스크립트를 가진 BoxForge가 상자를 다시 올리면 프록시가 새로 만들어진다. 프록시를 쓰지 않는 연결은 네트워크가 없어 실패한다. `host.docker.internal`은 프록시에서 PC로 이어진다(로컬 AI). "인터넷 전체 · 기록"(`watch`)은 상자를 기본 네트워크(어디로든)에 두고 같은 네트워크의 `egress`를 `HTTPS_PROXY`로 주되 `allow.txt`가 `*`(어디든, 어느 포트든)라서, 프록시를 쓰는 연결은 모두 통과하며 이름으로 기록되고 프록시를 쓰지 않는 연결도 막히지 않는다(OpenClaw · Hermes의 기본: 메신저의 웹소켓처럼 프록시를 안 쓰는 것이 끊기지 않게). "인터넷 전체"는 기본 네트워크(기록 없음), "끊김"은 `network_mode: none`. 연결 기록 탭의 "지금 열린 연결"(`AgentSockets`)은 어느 네트워크에서나 상자 안의 `/proc/net/tcp` · `tcp6`(상자와 늘 켜 두는 서비스가 함께 쓰는 네트워크)의 ESTABLISHED 연결을 상대 주소 · 포트와, 상자 사용자의 프로세스 `fd`에서 찾은 프로그램 이름으로 보이고(자기 자신 · 프록시 8888은 뺌), 주소의 역방향 이름을 BoxForge 쪽에서 잠깐(0.8초) 물어 붙인다.
- **API 키**: Compose `secrets`(파일)로 `/run/secrets/agent_env`에만 들어간다. 상자 안의 명령은 상자 폴더의 `run.sh`(상자에 `/opt/boxforge/run`으로 읽기 전용 마운트: 키 파일을 읽고 `/workspace`로 가서 `exec "$@"`, `shell`이면 bash · sh)로 시작해 키를 환경에 넣는다. 외부 터미널은 이 덕에 낱말만으로 연다(Windows에서는 cmd.exe와 WSL의 셸이 명령줄을 다시 읽기 때문). 그 파일이 없는 상자(0.37.0)는 화면 터미널에서는 같은 스크립트를 `sh -c`로 주고, 시작(▶)할 때 `AgentRefresh`가 파일을 지금 버전대로 다시 쓴다(컨테이너 설정 · `docker inspect` · 내보내기에는 없다). 화면은 이름만 받는다.
- **터미널의 끝**: `docker exec`는 연결이 끊겨도 시작한 프로그램을 끄지 않는다. 화면 터미널은 `run.sh --term <id>`로 열어 그 프로그램의 PID(새 세션의 리더)를 상자의 `/tmp/.boxforge/<id>`에 남기고, `TermClose`에서 그 프로세스 그룹에 HUP → TERM → KILL을 보낸다(`endBoxTerm`). 제어판의 터미널은 탭 여럿(`TermTab`: 탭마다 `Terminal` 하나, 보이지 않는 탭도 열어 둠)이고, 한 번 연 상자의 제어판은 목록이나 다른 상자를 보는 동안에도 남겨 두어(숨김) 터미널이 계속 돈다. 탭을 닫아야 세션이 닫힌다. 높이는 끄는 막대로 바꾸고 브라우저에 기억한다(`bf.agentTermHeight`). 외부 터미널 창을 닫은 것은 앱이 알 수 없어 그 프로그램이 남을 수 있다(상자를 멈추면 함께 꺼진다).
- **진행 중인 작업**: `ComposeAction`은 프로젝트별로 실행 중인 작업과 그 출력(최근 800줄)을 서버에 남긴다(`ComposeJobs`, 끝난 것은 10분). 페이지를 다시 열면(브라우저를 닫았다 열기, 다른 기기) AI 에이전트 화면이 그 작업을 찾아 출력과 끝을 따라간다. 같은 프로젝트에 작업이 진행 중이면 새 작업은 거절한다(같은 컨테이너를 두 번 만들다 부딪히는 것을 막음).
- **포트**: 엔진이 공개하지 않는다(만들 때만 정해지고, 내부 네트워크는 공개할 수도 없음). BoxForge가 이 PC의 127.0.0.1에서 받아 연결마다 엔진으로 상자 안에서 `localhost:포트`에 잇는다(`agents_ports.go`: 상자의 node로, 없으면 Kubernetes 중계의 nc 스크립트로; `carryIn`). 그래서 바로 열고 닫히고(상자를 다시 만들지 않음), 어느 네트워크에서든 되고, localhost에서만 듣는 프로그램에도 닿는다. 설정의 포트는 제어판을 열 때 다시 연다(`AgentPortsEnsure`). BoxForge가 켜져 있는 동안만 열린다.
- **브라우저 상자**: `jlesage/firefox`(`BOXFORGE_BROWSER_IMAGE`)에 상자 폴더의 `browser/Dockerfile`로 몇 가지를 더해 지은 이미지(`boxforge-agent/<이름>-browser`)를 쓴다: 한글 글꼴(`font-noto-cjk`, 받지 못하면 `font-wqy-zenhei`, 그것도 못 받으면 글꼴 없이: 원래 이미지에는 한글 글꼴이 없어 한글이 네모로 나왔다), 회사 인증서(설정 → 회사 네트워크: 짓는 동안 시스템이 믿어 글꼴을 회사망으로 받고, Firefox는 자기 인증서 목록을 쓰므로 `policies.json`의 `Certificates.Install`로 넣는다. 없으면 HTTPS를 들여다보는 회사망에서 모든 사이트가 "Software is Preventing Firefox From Safely Connecting"이 되고, HSTS 사이트(google.com)는 넘어갈 수도 없었다), 상자에 길(egress)이 있으면 Firefox도 그 길로(`Proxy`, 잠금: 상자의 주소 목록 · 기록을 따름). 페이지 언어는 한국어 먼저(`intl.accept_languages`, jlesage의 `FF_PREF_`). **화면 잠금**: 브라우저의 화면(jlesage의 웹 페이지, 5800)은 에이전트와 같은 네트워크에 있어 상자 안의 아무 프로그램이나 열어 보고 조작할 수 있었다(사람이 거기서 친 비밀번호까지). 이제 상자마다 키(`browser.key`, 상자 폴더, 0600)를 만들어 브라우저 컨테이너에만 주고(`BOXFORGE_BROWSER_KEY`), 웹 서버(nginx)는 그 키가 `X-BoxForge-Key` 머리글에 없는 요청에 403으로 답한다(`/etc/cont-init.d/11-boxforge-lock.sh`가 `listen.conf`에 덧붙임). BoxForge의 길(`AgentPortOpen`의 5800)은 HTTP 중계(`httputil.ReverseProxy`, websocket 포함)로 그 키를 붙이고, 에이전트 컨테이너가 아니라 브라우저 컨테이너 안으로 잇는다(지나가는 키를 에이전트가 볼 수 없게). VNC 포트(5900)는 끈다(`VNC_LISTENING_PORT=-1`, 화면은 유닉스 소켓으로만). 그래도 에이전트 곁의 브라우저이므로, 화면 글은 로그인 · 비밀번호 입력에 쓰지 말라고 하고, 에이전트를 골라도 저절로 켜지지 않는다(에이전트 웹 화면은 PC 브라우저로 연다). 이미지를 `network_mode: service:<웹 화면을 내는 쪽>`으로 둔다. 그 컨테이너의 localhost가 곧 에이전트의 화면이라 안전한 주소(localhost)를 요구하는 화면(OpenClaw)도 열리고, 그 밖에는 상자만큼만 닿는다. 시작할 때만 root인 이미지라 `cap_drop: ALL`에 시작에 필요한 것(CHOWN · DAC_OVERRIDE · FOWNER · SETGID · SETUID · KILL · NET_BIND_SERVICE)만 더하고 권한 올리기를 막는다. 주소는 프로필의 `user.js` 시작 페이지로 쓰고 Firefox를 끄면 이미지가 다시 켜며 연다(DBus가 없어 실행 중인 Firefox에 넘길 수 없음). 그 화면(5800)은 포트처럼 이 PC에 연다: PC에는 그림만 오고 에이전트의 페이지 코드는 PC 브라우저에서 돌지 않는다.
- **OpenClaw 화면**: 게이트웨이는 `--bind loopback`(상자의 localhost에만)으로 늘 켜 두고, `openclaw dashboard --json`의 한 번 쓰는 로그인 링크(`browserUrl`)를 PC 브라우저(포트 중계, 포트가 다르면 링크 속 `gatewayUrl`도 바꿈) 또는 브라우저 상자로 연다(`AgentWebLink`).
- **늘 켜 두기**: 상자의 `service`(여러 줄이면 한 줄에 하나)를 상자 폴더의 `service.sh`(`/opt/boxforge/service`로 읽기 전용 마운트)로 돌린다: 한 줄이면 `exec`(끝나면 엔진이 다시 켬), 여럿이면 저마다 따로 켜 두어(`keep`: 끝나면 5초 · 10초 · 20초… 최대 60초 뒤 그것만 다시 켬, 2분 넘게 돌았으면 다시 5초부터) Hermes처럼 웹 화면(`hermes dashboard`)과 게이트웨이(`hermes gateway`)를 함께 켜 두고, 하나가 계속 실패해도 다른 것은 돈다. 레시피의 `gate`가 참이면 그 앞에서 `ready`가 0이 될 때까지 기다린다. 한 줄짜리 서비스가 레시피의 `port`를 가진 에이전트의 것이면, 그 포트에서 이미 무언가 답하는 동안(OpenClaw 설정 마법사가 터미널에서 켠 게이트웨이) 그것을 쓰며 10초마다 보고 기다렸다가 끝나면 켠다(옆에서 또 켜면 상태 잠금 · 포트를 못 얻고 끝나 재시작을 되풀이했다). 같은 이미지 · 같은 보호의 `service` 서비스(`restart: unless-stopped`, 상자와 프로세스 공간 · 네트워크를 함께 씀: `pid` · `network_mode: service:agent`. 터미널에서 켠 게이트웨이와 그 잠금을 서로 알아보고, localhost가 같다)로 에이전트의 게이트웨이(OpenClaw `gateway --port 18789 --bind loopback`, Hermes `gateway`)를 돌린다. 셸 상자와 따로라서 서비스가 죽어도 터미널은 남는다. 먼저 설정해야 하는 에이전트(카탈로그의 `Setup` · `Ready`: OpenClaw는 `openclaw onboard`, 끝났는지는 `openclaw config get gateway.mode`)는 서비스 명령을 "설정이 끝날 때까지 10초마다 확인하고 기다린 뒤 `exec` 게이트웨이"로 감싼다(`serviceCommand`). 설정 전 게이트웨이가 끝나고 다시 켜지기를 되풀이하지 않고, 설정을 마치면 저절로 켜진다. Compose가 `$`를 변수로 읽으므로 그 셸 글에는 `$`를 쓰지 않는다. 그래서 만들기 창에서 그런 에이전트(OpenClaw)를 고르면 늘 켜 두기가 함께 켜진다(`Ready`가 없는 Hermes는 아님).
- **설정 먼저**: 터미널 탭은 열 때 `AgentSetupNeeded`(상자 안에서 `Ready`를 실행)로 설정이 남은 에이전트를 찾아, 있으면 첫 탭을 그 설정(`setup:<id>`, 예: `openclaw onboard --mode local --no-install-daemon`)으로 열고 "설정이 아직 안 됐습니다 · 설정 시작" 안내를 보인다. "웹 · 포트"의 그 에이전트 화면 칸에도 같은 안내가 나온다. 설정 마법사가 끝나지 않고 에이전트(OpenClaw 대화)로 이어질 수 있어서, 설정이 남아 있는 동안 5초마다 다시 확인하고, 끝나면 "설정이 끝났습니다 · 웹 화면 열러 가기"로 바꾼다(탭은 저절로 바꾸지 않는다). "웹 · 포트"의 게이트웨이 상태는 컨테이너 상태에 더해 `AgentGatewayCheck`(설정 여부, 상자 안 localhost의 그 포트에 `node`로 연결해 봄)로 "설정을 기다리는 중 · 켜는 중… · 준비됨"을 보인다. 제어판의 에이전트 칸은 `AgentVersions`(각 에이전트의 `--version`)로 설치된 버전을 보인다. 상자 안에서 하는 이런 확인은 무겁지 않아야 하고 쌓이면 안 된다(0.43.0에서 5초마다 `openclaw config get`이 쌓여 상자의 메모리와 프로세스 한도를 다 쓴 일이 있다): OpenClaw의 `Ready`는 설정 파일(`~/.openclaw/openclaw.json`의 `gateway.mode`)을 `node -e` 한 줄로 읽는다(JSON으로 못 읽으면 그때만 `openclaw config get`). 0은 됨, 1은 안 됨, 그 밖은 모름이고 모름은 "설정 필요"로 치지 않는다. 백엔드는 상자마다 확인을 하나씩만 하고 3초 동안 결과를 나눠 쓰며(`boxCheck`), 상자 안 명령을 `timeout -s KILL`로 감싼다(호출한 쪽이 포기한 `docker exec`도 컨테이너 안에서는 계속 돈다). 화면은 `usePoll`로 앞의 확인이 끝난 뒤에만, 보이는 화면에서만 다시 묻는다. 페이지를 닫거나 새로 고치면(`pagehide`) 그 페이지의 터미널을 닫힌 탭처럼 끝낸다: 반쯤 남은 설정 마법사가 잠금을 쥔 채 다음 설정을 막지 않게. 그 마지막 요청이 서버에 닿지 않을 때도 있어서, 웹 서버가 직접 정리한다: 페이지마다 스스로 지은 id를 요청(`X-BoxForge-Page`)과 이벤트 스트림(`/api/events?page=`)에 붙이고, 서버는 그 페이지가 연 것(`Owned`: `TermOpen` · `AgentTermOpen` → `TermClose`)을 적어 두었다가, 그 페이지의 이벤트 스트림이 끊기고 5분(`PageGrace`, 휴대폰이 잠깐 브라우저를 내려놓거나 연결이 끊겼다 이어지는 것은 봐줌) 안에 다시 열리지 않으면 `TermClose`를 부른다.
- **제어판**: 터미널은 `Exec`(`AgentTermOpen`) · 외부 터미널. 바뀐 파일은 작업 폴더가 git이면 `git status`/`git diff HEAD`, 아니면 상자를 만들거나 마지막으로 저장한 때 이후(`find -newermt`). 저장은 `Archive(/workspace)`를 상자가 모르는 볼륨 `bfa-<이름>-snap-<시각>`에 담고, 되돌리기는 상자 사용자로 작업 폴더를 비운 뒤 그 볼륨을 `Put`한다(소유자는 tar대로). 업데이트는 `compose build --pull --no-cache` 후 `up --build`. 삭제는 `down --volumes --rmi local` 후 복사본 볼륨과 설정 폴더를 지운다(작업 폴더는 남음).
- 원격 엔진(SSH · 다른 PC)에서는 작업 폴더 · 키 파일이 그 엔진의 PC에 없으므로 쓸 수 없다.

## 8. 내보내기 · 가져오기 (`.boxforge`)

컨테이너를 다른 PC로 옮기거나 동료에게 주기 위한 파일. zip이며(크기를 모르는 부분을 받는 대로 쓸 수 있다) 안에는:

```
manifest.json           무엇이 들었는지 (형식 번호, 만든 버전, 엔진 종류)
containers/<n>.json     엔진이 준 컨테이너 설명(inspect) 그대로
images/<n>.tar          이미지 (docker save 형식). "바뀐 파일 포함"이면 지금 상태를 이미지로 만든 것
volumes/<이름>.tar       볼륨 데이터
folders/<n>.tar         컨테이너가 연결한 엔진 컴퓨터의 폴더 · 파일, Compose 파일 (같은 경로에 되살림)
```

Docker 엔진에서는 모든 이미지를 `docker save a b c` 하나(`images/all.tar`)로 담아, 이미지들이 함께 쓰는 레이어가 한 번만 들어간다(`ManySaver`; 다른 엔진은 이미지마다 따로). 가져올 때는 이미지 넣기 → 볼륨 채우기 → 컨테이너 만들기(시작하지 않음) 순서로 한다. 같은 이름의 볼륨이나 컨테이너가 이미 있으면 건드리지 않고 알린다. Docker와 containerd는 설명의 모양이 조금 달라서, 각 어댑터의 `CreateFrom`이 상대의 설명도 읽는다. 엔진 사이의 복사도 같은 부품을 쓴다.

자리를 확인하는 이미지(MAC 주소 · 호스트 이름에 묶인 라이선스)와 Compose 프로젝트(서비스끼리 네트워크의 별칭으로 찾음)가 받는 쪽에서도 그대로 돌도록, Docker 어댑터의 `CreateFrom`(`engine/docker/keep.go`)은 컨테이너를 원래 네트워크에 다시 놓는다: 받는 쪽에 없는 네트워크는 컨테이너가 있던 주소 범위(주소와 접두 길이, 아직 돈 적 없으면 고정 주소의 /24)와 게이트웨이로 만들고, Compose 프로젝트의 것이면 Compose가 자기 것으로 알아보는 라벨(`com.docker.compose.project` · `network`)을 붙인다. 각 네트워크의 별칭 · 고정 IP와, 사용자가 정한 MAC 주소(API 1.51까지의 `Config.MacAddress`; 엔진이 지어 준 MAC은 옮기지 않는다)를 끝점 설정으로 준다. 첫 네트워크는 만들 때, 나머지는 만든 뒤 연결한다. 그 주소 범위가 받는 쪽에서 이미 쓰이면 엔진이 고른 범위로 만들고 고정 IP는 지키지 못했다고 알린다. containerd(nerdctl) 어댑터는 아직 기본 네트워크에 놓는다. "설정 바꿔 다시 만들기"(환경변수 고치기 포함)도 옛 컨테이너의 설명을 `RunSpec.From`으로 넘겨, 실행 창에 없는 설정(호스트 이름, MAC, 권한 cap_add · cap_drop, extra_hosts, 장치, DNS, sysctls, ulimits, init, 자원 제한, 같은 이미지면 entrypoint · 작업 폴더)과 같은 네트워크면 그 자리(별칭 · 고정 IP · 다른 네트워크)를 지킨다.

"연결한 폴더와 Compose 파일 포함"(기본 켬)이면 각 컨테이너의 바인드 마운트 원본과 Compose 라벨(`com.docker.compose.project.config_files` · `environment_file`)의 파일을 담는다. 엔진의 컴퓨터(WSL 배포판 등)에 있는 것이라 앱이 직접 읽지 못하므로, 그 경로의 부모 폴더를 마운트한 도우미 컨테이너로 읽고(`Volumes().Archive`에 경로를 줌) 가져올 때도 같은 방법으로 쓴다(`Volumes().Put`, 엔진이 없는 폴더를 만듦). 같은 경로에 이미 있으면(같은 PC의 `/mnt/c` 등) 건드리지 않는다. 시스템 경로(`/proc`, `/run`, 엔진의 소켓 등)와 다른 것 안에 든 경로는 빼고, 하나로 묶는다. 경로가 같으므로 Compose 라벨이 가리키는 파일이 받는 쪽에도 생겨 Compose 화면에서 그대로 다룬다. 되살린 폴더는 엔진이 root로 만든다: 엔진이 이 PC에 있으면(되살린 경로가 여기서 보이면) 새로 생긴 가장 위 폴더를 BoxForge를 쓰는 사용자에게 준다(엔진의 도우미가 `chown -R`, `HostOwner`). 무엇이 새로 생기는지는 이미 있는지 보기(`Archive`) 전에 정한다: 보려고 부모 폴더를 마운트하면 엔진이 없는 부모를 root로 만들어, 그 뒤에 보면 부모가 "이미 있는 것"이 되어 root 것으로 남았다(가져온 Windows 프로젝트 폴더의 Compose 파일을 사용자가 지울 수 없었음). e2e가 root가 아닌 사용자로 돌면(CI) 가져온 폴더 전체가 그 사용자 것인지 본다. 이미 root 것이 된 Compose 폴더는 Compose 파일 탭을 열 때 알리고 "내 것으로 바꾸기"로 같은 일을 한다. 적용 미리 보기의 시험용 파일은 그 폴더에 쓸 수 없으면 임시 폴더에 두고 `--project-directory`로 프로젝트 폴더를 알린다. Windows에서 올린 프로젝트의 라벨은 `C:\…`라서, Windows가 아닌 곳의 Compose 화면 · 명령은 그 파일이 없으면 `/mnt/<드라이브>/…`에서 찾는다(`localFile`). 다른 엔진으로 복사도 같은 부품(`copyHostPath`)을 쓴다. "가져온 뒤 바로 시작"은 depends_on으로 순서를 정해 시작하고, `service_healthy`(또는 `service_completed_successfully`)면 앞의 것이 준비될 때까지(최대 15분) 기다린다. depends_on은 Compose의 라벨과, 함께 담긴 Compose 파일(라벨이 빠진 엔진이 있다: Kiri)에서 읽는다. 시작하는 동안 화면의 "시작 그만두기"(`StopImportStart`, 가져오기의 key로)는 기다림을 끝내고 나머지를 시작하지 않으며 이미 시작한 것은 멈춘다(가져온 것은 남음). 기다리는 컨테이너가 3번 넘게 다시 켜지면 기다림을 끝낸다. 기다리는 동안 15초마다 경과와 상태를 알린다. Compose를 Windows에서 실행하면 라벨의 경로가 `C:\…`라서, WSL의 엔진이 보는 `/mnt/c/…`로 바꿔 읽는다.

Kiri 엔진의 설명은 Docker와 모양이 조금 다르다(실제 사용자의 것으로 확인): 연결한 폴더 · 볼륨이 `HostConfig.Binds` 없이 `Mounts`에만 있고, 사용자가 정한 MAC 주소가 `Config.MacAddress` 없이 맨 위 `NetworkSettings.MacAddress`에만 있으며, 멈춘 컨테이너의 네트워크 끝점은 비어 있다. Docker 어댑터의 `CreateFrom`은 `Binds`에 없는 마운트를 `Mounts`에서 채우고, 자기 네트워크에 있는 컨테이너는 맨 위 MAC을 쓴다(Docker는 자기 네트워크에서 이 칸을 비워 둔다). 볼륨에 데이터를 넣을 때(`Volumes().Restore` · `Put`)는 엔진의 복사(`CopyToContainer`)가 아니라 도우미 컨테이너 안에서 root로 `tar --numeric-owner -xf -`를 돌려 넣는다: Docker의 복사는 tar의 주인을 지키지만 Kiri 엔진은 root로 바꿔서, 자기 사용자로 도는 앱(Oracle)이 자기 파일을 열지 못했다. 도우미에 tar가 없으면 엔진의 복사로 한다. Docker Desktop과 Kiri(와 Podman)가 모든 컨테이너에 주는 `host.docker.internal`이 그냥 Docker에는 없어서, 받는 엔진이 그냥 Docker일 때만(`Info`가 Docker Desktop · Kiri · Podman이 아니고 버전의 구성 요소에 Moby의 `Engine`이 있을 때) `host.docker.internal:host-gateway`를 넣는다: 스스로 주는 엔진에 넣으면 그 엔진의 값을 덮어써 엉뚱한 곳을 가리킨다(Kiri에서 서비스가 Oracle에 닿지 못했다). 스스로 주는 엔진에 가져올 때는, 전에 BoxForge가 그냥 Docker용으로 넣어 설정에 남은 `host.docker.internal:host-gateway`를 뺀다(BoxForge 엔진을 거쳐 Kiri로 돌아가면 Kiri의 값을 덮어썼다). "바뀐 파일 포함"으로 옮긴 이미지(`boxforge-export/…`, `boxforge-copy/…`)는 받는 쪽에 원래 이미지 이름(컨테이너의 `Config.Image`)이 없으면 그 이름을 붙이고 옮길 때의 이름은 떼며, 그 이름으로 컨테이너를 만든다(`asOriginal`): Compose는 이미지를 이름으로 찾는다. 컨테이너의 `Config.Image`부터가 옮길 때의 이름이면(전에 옮긴 것을 다시 옮긴 파일) 함께 담긴 Compose 파일에서 그 서비스의 `image:`를 읽어 쓴다. 같은 이름의 컨테이너가 이미 있어 만들지 않을 때도 이미지에는 이름을 붙인다. 네트워크 별칭에서 컨테이너 자신의 이름은 빼지 않는다: Docker는 이름으로도 찾지만 Kiri는 별칭으로만 찾는다.

볼륨을 들여다보는 도우미 컨테이너(파일 목록 · 내려받기 · 넣기 · 주인 바꾸기)는 이미지가 정한 사용자와 상관없이 root로 돈다(`User: 0:0`, nerdctl은 `--user 0:0`). 엔진에 busybox · alpine이 없으면 가장 작은 이미지로 도우미를 만드는데, Oracle 같은 데이터베이스 이미지는 자기 사용자로 돌아 볼륨의 맨 위 폴더(root만 여는)를 열지 못했다. 그러면 목록 스크립트가 실패해 엔진의 아카이브로 읽는 느린 길로 갔고, 그 길은 폴더 안의 모든 파일을 받아서 큰 볼륨(78GB)은 2분 안에 끝나지 않았다("context deadline exceeded"). 그래서 볼륨 내용 창은 처음 열 때 엔진에 busybox · alpine이 있는지 보고(`VolumeHelperMissing`), 없으면 그렇다고 알리며 busybox를 받는다(`PullVolumeHelper`: Docker Hub, 안 되면 `mirror.gcr.io/library/busybox`; 하단 표시줄에 `docker pull busybox`). 받지 못하면 까닭과 함께 큰 볼륨은 끝나지 않을 수 있다고 알리고 다른 이미지로 읽는다. 보기 전용 로그인은 받지 않는다. 그래도 시간이 넘으면 까닭과 busybox를 받아 두라는 안내를 붙인다.

Windows 엔진(Kiri, Docker Desktop)에서 만든 컨테이너의 폴더는 `C:/…`라서, Linux · Mac의 엔진에 가져오면 "invalid volume specification"으로 만들지 못했다(`C`를 볼륨 이름으로 읽음). 내보낼 때 그 폴더는 WSL이 부르는 이름(`/mnt/c/…`)으로 담겨 가져올 때 그 경로에 되살아나므로, `CreateFrom`은 만들기가 실패하고 Windows 경로가 있으면 바인드의 원본을 `/mnt/<드라이브>/…`로 바꿔 다시 만들고 `bind-moved:원래=새 경로`를 알린다. 처음부터 바꾸지 않는 것은 Windows 경로를 받아 주는 엔진(Docker Desktop · Kiri)에서는 그대로 두기 위해서다. 다만 Windows가 아닌 PC(Mac · Linux)에서 엔진이 같은 PC에 있으면(원격 · ssh · tcp 엔진, WSL 엔진이 아니면) Windows 경로는 처음부터 이 PC의 폴더로 옮긴다(`windowsMover`, `homeFor`): `C:\Users\<이름>\x`는 `~/x`로, 그 밖의 드라이브 경로는 `~/BoxForge-imported/<드라이브>/…`로. 담겨 온 폴더를 그곳에 되살리고, 컨테이너 설명의 바인드 · 마운트 원본과 Compose 라벨(`config_files` · `environment_file` · `working_dir`)을 그 경로로 바꾼 뒤 만든다(`movePaths`), 알림은 `folder-moved:원래=새 경로`. 전에는 colima의 가상 머신 안 `/mnt/c/…`에 되살려, 컨테이너는 돌지만 Mac에서는 Compose 파일이 보이지 않아 Compose 화면이 다루지 못했다. 이 PC에 `/mnt/<드라이브>`가 실제로 있으면 옮기지 않는다. 내보낼 때 엔진이 폴더 · Compose 파일을 읽지 못하면(Windows 엔진이 그 드라이브를 못 보는 경우) 전에는 말없이 빠졌다. 이제 BoxForge가 Windows에서 돌면 Windows 경로는 엔진 대신 이 PC에서 직접 읽어 담고(`localArchive`), 그래도 읽지 못한 것은 파일의 `missing`에 적어 가져올 때 `folder-missing`으로 알린다. 가져온 프로젝트의 Compose 파일(`config_files` 라벨, 옮긴 경로)이 이 PC에 없으면 `compose-missing:원래=새 경로`로 어디에 복사해 두면 되는지 알린다(전 버전에서 내보낸 파일에도). 내보낸 설명에는 같은 폴더가 바인드(`C:/…`)와 마운트(`C:\…`)에 다른 표기로 들어 있을 수 있어, 마운트에서 바인드를 채울 때는 원본 이름뿐 아니라 컨테이너 안의 자리로도 이미 붙은 것을 건너뛴다(한 자리에 두 번이면 "Duplicate mount point"). 데스크톱 앱(Wails)은 셸의 특수 문자(`;` `|` `$` `(` `)` `!` `~` `*` `[` `{` `<` 백슬래시 · 백틱 등)나 빈칸이 든 주소를 말없이 열지 않으므로, `openURL`은 주소의 경로 · 쿼리에서 그 글자를 `%XX`로 바꿔 넘긴다(`openable`): `encodeURIComponent`가 남기는 `(`로 GitHub 이슈 쓰기 화면이 열리지 않았다.

파일에는 환경변수(비밀번호 포함)와 볼륨 데이터가 그대로 들어간다. 화면에서 이를 알린다.

---

## 9. 웹 서버 (`cmd/boxforge-server`, `internal/webserver`)

엔진이 있는 기기에서 켜 두고 휴대폰이나 다른 PC의 브라우저로 쓰기 위한, 창 없는 BoxForge. 창 라이브러리가 필요 없어 순수 Go로 빌드하며, 화면 파일은 실행 파일 안에 들어 있다. 사용법은 [SERVER.md](SERVER.md).

로그인한 사람은 엔진 전체를 다루고, 그것은 그 기기의 관리자 권한과 같다. 그래서:

- 로그인 없이 답하는 것은 화면 파일과 로그인 · 세션 확인뿐이다.
- 비밀번호는 PBKDF2 해시로 저장한다. 한 주소에서 5번 틀리면 1분 잠근다.
- 세션은 `HttpOnly` · `SameSite=Strict` 쿠키. 서버를 다시 켜면 모두 끝난다.
- 두 번째 비밀번호(보기 전용)로 들어온 세션은 읽기만 하는 메서드의 정해진 목록만 부를 수 있다. 목록에 없는 것은 모두 거절하므로, 새 메서드는 일부러 넣기 전에는 보기 전용에게 닫혀 있다.
- 다른 사이트의 페이지가 보낸 요청(`Origin` 불일치)은 거절한다.
- 암호화 없이는 네트워크에 열리지 않는다(`-tls`로 직접 만든 인증서, 또는 가진 인증서, 또는 앞단 프록시가 맡는다는 명시).
- 서버의 화면에 창을 띄우는 일(외부 터미널, 엔진 설치)은 거절한다.
- AI 에이전트 상자의 포트(OpenClaw 화면 등)를 다른 기기에서 열 때는(`AgentPortShare`) 서버가 그 포트를 자기 HTTPS(같은 인증서)로, `-listen`과 같은 주소의 같은 번호 포트(쓰이면 다음)에 따로 연다. 모든 요청(웹소켓 포함)은 이 사이트의 로그인 쿠키를 확인하고(쿠키는 포트와 관계없이 호스트의 것이라 함께 온다), 보기 전용 · 로그인 없음은 403(`ShareHandler`). 상자 쪽에는 서버에서 연 것처럼(`Host` · `Origin`을 127.0.0.1:포트로) 보내고, 이 사이트의 쿠키는 넘기지 않는다. HTTPS가 아닌 서버(`-insecure-network`, 127.0.0.1)는 이것을 열지 않는다.

서버의 폴더나 파일을 골라야 하는 곳(Compose 프로젝트 폴더, 빌드할 폴더 등)에서는, 운영체제의 파일 창이 없으므로 화면이 서버의 폴더 목록을 받아 직접 고르는 창을 그린다(`Browse`, 보기 전용 계정에는 닫혀 있다).

브라우저에서는 파일이 서버가 아니라 그 기기로 가야 하므로, "저장"과 "내보내기"는 서버의 임시 폴더에 쓴 뒤 브라우저가 한 번 받아 가고(받으면 지움), "가져오기"는 브라우저가 올린다.

실행 방법: 터미널에서 그대로, `-daemon`(새 세션으로 떼어 내 백그라운드, 출력은 `~/.config/BoxForge/server.log`, 서버가 자기 프로세스 번호를 `server.pid`에 적고 `-stop` · `-status`가 그것을 씀), 또는 `-install`(root: `/opt/boxforge`에 두고 그 사용자의 것으로, docker 그룹, 비밀번호 · 인증서 준비, systemd 단위나 OpenRC 스크립트를 만들어 켬. `-uninstall`은 서비스만 지움). `-update`는 화면의 자동 업데이트와 같은 부품(체크섬 확인, 실행 중인 파일은 옆으로 옮기고 새 파일을 그 이름에)으로 바꾼 뒤, `-daemon`으로 돌던 서버는 저장해 둔 옵션(`server.args`)으로 다시 켜고, 서비스면 서비스를 다시 켠다. 임시 폴더는 사용자마다 따로다(`/tmp/boxforge-server-<uid>`). Windows에서는 `-daemon`만 되고 서비스 설치는 아직 없다.

개발용 `cmd/devserver`는 같은 패키지를 로그인 없이 쓰며 127.0.0.1에만 열린다.

---

## 10. 업데이트와 릴리스

- **릴리스**: `main`에 올라온 `wails.json`의 버전이 아직 릴리스되지 않았으면 GitHub Actions가 빌드하고 태그와 릴리스를 만든다. 순서는 [RELEASING.md](RELEASING.md).
- **앱의 업데이트** (`internal/update`): GitHub의 최신 릴리스를 보고, 이 기기에 맞는 파일을 받아 `checksums.txt`의 SHA-256과 맞으면 실행 중인 파일을 `.old`로 옮기고 그 자리에 둔다. 다시 시작하지 않고 또 업데이트하면 `.old`가 지금 돌고 있는 파일이라 Windows에서는 지우지도 덮지도 못하므로, 그때는 `.old1`, `.old2`…의 빈 이름으로 옮긴다(`moveAside`). 남은 `.old*`는 다음 시작 때 지운다. 다음에 켤 때(또는 "다시 시작") 새 버전이 뜬다. 데스크톱 앱과 서버는 각자의 파일로 업데이트한다.
- **주의한 점**: Linux는 실행 파일을 옮긴 뒤 "내 경로"를 물으면 옮겨진 이름을 답한다. 그래서 경로는 시작할 때 한 번만 묻는다. 서버는 같은 인자로 제자리에서 다시 시작한다(유닉스는 프로세스 교체).

---

## 10.5 언어

화면의 글은 컴포넌트 안에 한국어로 적혀 있다. 영어는 글마다 조회 함수를 끼우는 대신, 그려진 화면을 옮기는 방식으로 낸다(`frontend/src/i18n.ts`). 표(`i18n/en.json`)가 한국어 글을 영어로 잇고, 관찰자가 React가 화면에 올리는 글자 노드와 라벨을 바꿔 쓴다. React는 화면이 아니라 자신이 마지막에 요청한 값과 비교하므로 방해받지 않는다.

- 표는 `scripts/extract-strings.cjs`가 소스에서 뽑은 글(JSX 글, 문자열, 채워 넣는 자리가 있는 글은 `{0}` 꼴, Go 쪽이 화면에 보내는 한국어)을 키로 한다. 글을 더하거나 고치면 이 스크립트가 번역이 없는 것을 알려 준다.
- 문장이 값과 조각으로 나뉘어 화면에 올라가는 곳은 조각 단위로 옮겨지므로 영어 어순이 어색할 수 있다.
- 터미널 · 로그 · 편집기처럼 사용자나 프로그램이 쓴 글은 건드리지 않는다.
- 고른 언어는 브라우저(웹뷰)에 저장한다. 웹 서버에서는 접속한 사람마다 다를 수 있기 때문이다.

---

## 11. 보안

- 엔진을 다루는 것은 호스트의 관리자 권한과 같다. 데스크톱 앱은 네트워크 포트를 열지 않는다(Kubernetes 포트 연결은 사용자가 요청한 포트를 127.0.0.1에만 연다). 네트워크에 여는 것은 웹 서버뿐이며 9절의 장치를 갖는다.
- 관리자 권한은 Windows의 WSL 설치 단계에서만 요청한다. 앱은 일반 권한으로 돈다.
- 내려받는 것(Linux 배포 파일, 업데이트)은 정해진 배포처에서 받고 체크섬을 확인한다.
- 레지스트리 로그인은 `docker login`에 맡긴다. 비밀번호는 명령줄이 아니라 표준 입력으로 넘기고, 앱이 따로 저장하지 않는다.
- 명령은 셸을 거치지 않고 인자 배열로 실행한다. 원격 주소처럼 사용자가 준 값은 옵션으로 읽히지 않는 모양인지 확인한다.
- 사용 정보를 어디에도 보내지 않는다. 밖으로 나가는 것은 업데이트 확인(GitHub)과 사용자가 시킨 내려받기 · Docker Hub 검색 · 태그 목록뿐이다. 이슈 등록은 앱이 보내지 않는다: 사용자가 읽고 고친 내용을 담은 GitHub 주소를 브라우저로 열 뿐이고, 공개 이슈라 비밀 값은 가린다.

---

## 12. 아직 없는 것

계획에 있었거나 요청받았지만 만들지 않은 것.

| 것 | 사정 |
|----|------|
| 코드 서명 | 인증서가 없다. 릴리스 작업에 Windows 서명 단계는 있고, 인증서를 넣으면 동작한다. macOS는 임시 서명 |
| Kubernetes: 임의의 클러스터, Compose → 매니페스트 변환 | BoxForge가 만든 k3s만 |
| containerd에서 실행 중 네트워크 연결 | nerdctl에 기능이 없다 |
| 웹 서버의 사용자 계정 | 비밀번호 둘(관리용 · 보기 전용)뿐, 사람별 계정은 없다 |
| 화면이 없는 명령을 위한 범용 폼, 커버리지 검사 | 터미널로 대신한다 |
| 한국어 · 영어 밖의 언어 | 영어는 화면을 그리면서 옮기는 방식(10.5절)이라 표만 더하면 다른 언어도 된다 |

확인이 덜 된 곳: 실제 Windows에서의 프록시 · 인증서 · 엔진 유지 · 엔진 자원 · 디스크 자동 줄이기 · 로그인할 때 시작, 실제 Mac에서의 실행과 Colima 설치, 실제 Linux 데스크톱에서의 pkexec 설치, 실제 휴대폰에서의 사용감, WSL 안의 containerd, 사내 인증서를 넣은 클러스터가 실제 회사망에서 이미지를 받는지. 개발 환경에서 실행해 볼 수 없어 흐름만 확인했다. AI 에이전트 상자는 Pi · Hermes(공식 설치 스크립트) 상자를 만드는 것과 설치 안내 에이전트(Gemini)를 터미널에서 설치하는 것까지(CI) 확인했고, OpenClaw · Hermes의 화면 흐름은 그 프로그램을 넣은 대역 이미지로 확인했다. 다른 에이전트의 로그인과 Windows(WSL 엔진)에서의 상자는 실제로 돌려 보지 않았다.

---

## 13. 저장소 구조

```
BoxForge/
├─ main.go  tray*.go  wails.json   데스크톱 앱: 창, 트레이, 파일 대화상자
├─ windows.go                      컨테이너마다 따로 여는 창
├─ assets.go  desktop.js           창에 화면을 내주고, 화면과 Wails를 잇는 것
├─ scripts/build-desktop.sh        데스크톱 앱 만들기 (build/의 아이콘 · Info.plist · manifest)
├─ cmd/
│  ├─ boxforge-server/             웹 서버 (창 없음)
│  └─ devserver/                   개발용 서버 (로그인 없음, 127.0.0.1)
├─ internal/
│  ├─ app/                         화면에 내놓는 메서드
│  ├─ engine/                      공통 모델과 Runtime 인터페이스
│  │  ├─ docker/  nerdctl/  fake/  어댑터
│  ├─ engines/                     엔진 찾기 · 고르기 · 연결 통로 · 설정 파일
│  ├─ hub/                         엔진 상태 따라가기
│  ├─ provision/                   Windows 엔진 설치 · 관리
│  ├─ clirunner/                   docker / nerdctl 명령 실행
│  ├─ webserver/                   HTTP · 로그인 · TLS
│  ├─ update/  version/            자체 업데이트
│  ├─ extterm/                     외부 터미널
│  └─ desktop/                     Linux 앱 메뉴 등록
├─ frontend/
│  ├─ embed.go                     빌드된 화면을 실행 파일에 넣기
│  └─ src/                         React 화면. bridge.ts가 Go 쪽과의 접점
├─ build/                          아이콘
├─ docs/                           DESIGN · SERVER · RELEASING
└─ .github/workflows/              ci.yml, release.yml
```

테스트: 순수한 로직은 Go 단위 테스트. 화면은 `devserver`(실제 Docker 또는 가짜 엔진)에 Playwright로 붙어 확인한다. nerdctl 어댑터에는 실제 containerd를 상대로 도는 테스트가 있다(`BOXFORGE_NERDCTL_IMAGE`를 주면 실행). Windows 전용 동작은 대역 스크립트(`BOXFORGE_WSL`, `BOXFORGE_SSH`)로 흐름만 확인한다.

---

## 14. 참고: Kiri

[libracoder/kiri](https://github.com/libracoder/kiri)(Apache-2.0)는 BoxForge를 만들게 된 계기다. 소스를 읽고 정리한 내용.

Kiri는 Docker GUI가 아니라 **자체 컨테이너 엔진**이다. `dockerd`를 쓰지 않고 Docker Engine API를 Rust로 다시 구현했으며, 창은 그 엔진에 딸린 부속이다.

| | Kiri | BoxForge |
|---|---|---|
| 정체 | Docker Desktop을 대체하는 엔진 + 간단한 창 | 진짜 엔진들 위의 완전한 GUI |
| 엔진 | Docker API 재구현 (빠르고 가벼움) | `dockerd` · Podman · containerd 그대로 |
| 구현 | Rust, OS별 웹뷰 + 단일 HTML | Go + Wails + React |
| 강점 | 속도, 메모리, 설치 경험 | 조작의 폭, 시각화, 초보자 안내 |

Kiri의 **엔진**은 rename · commit · tag · save/load · network connect 등을 지원하지만 **창**에는 그 경로가 없다. "이름 변경조차 안 된다"는 것은 엔진이 아니라 창이 얇아서이고, BoxForge는 그 간격을 메우려는 것이다.

가져온 것: `wsl.exe` 표준 입출력 중계(TCP 배제), 단계가 보이는 설치 화면, 컨테이너 표의 Compose 묶음 · 상태 필터 · 이미지 아이콘 · 포트 링크, 사이드바의 엔진 카드, 컨테이너 하나로 뜨는 k3s, Compose 프로젝트 상세의 구성. Kiri가 화면의 실행 버튼에서 모든 이미지를 터미널을 연 채로 실행한다는 것도 소스에서 확인했고, BoxForge는 셸만 있는 이미지에 한해 같은 방식을 쓴다.

가져오지 않은 것: 자체 엔진과 VM, 공유 링크, 다국어, 이름 · 로고 · 디자인.

Kiri의 엔진은 Docker context로 등록되므로 BoxForge에서 그대로 고를 수 있다. Kiri 엔진이 아직 구현하지 않은 API는 BoxForge에서도 실패하며, 몇 군데는 그 차이를 피해 간다(컨테이너 크기를 주지 않으면 이미지 크기로 대신, 볼륨은 도우미를 실행해야 붙음 등).
