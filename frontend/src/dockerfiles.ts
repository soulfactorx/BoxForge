import { lang, translate } from "./i18n";

/** A comment line of a starting Dockerfile, in the language of the screen. */
const c = (text: string) => "# " + (lang() === "en" ? translate(text) : text);

/** What a folder to build from holds (the app's BuildFolder). */
export interface BuildFolderInfo {
  folder: boolean;
  hasDockerfile: boolean;
  dockerfile: string;
  kind: string;
  jar: string;
  main: string;
  files: string[] | null;
  more: number;
  ignore: boolean;
}

export interface Starter {
  kind: string;
  title: string;
  about: string;
  /** The port the program usually listens on, said after the build. */
  port?: number;
  text: (f: BuildFolderInfo) => string;
}

/**
 * Starting Dockerfiles, one per kind of project. Each says in comments what
 * its lines do, so a first Dockerfile can be read and changed.
 */
export const starters: Starter[] = [
  {
    kind: "jar",
    title: "Java (만들어 둔 jar 파일)",
    about: "이미 만든 .jar 파일을 Java와 함께 넣고 실행합니다.",
    port: 8080,
    text: (f) => `${c("1) 기반 이미지: Java 실행 환경(JRE)이 든 이미지에서 시작합니다.")}
FROM eclipse-temurin:21-jre

${c("2) 이미지 안에서 일할 폴더")}
WORKDIR /app

${c("3) 내 폴더의 jar 파일을 이미지 안으로 복사합니다.")}
COPY ${f.jar || "app.jar"} app.jar

${c('4) 프로그램이 쓰는 포트(문서용). 실행할 때 "포트" 칸에서 PC의 포트에 잇습니다.')}
EXPOSE 8080

${c("5) 컨테이너가 시작할 때 실행할 명령")}
CMD ["java", "-jar", "app.jar"]
`,
  },
  {
    kind: "maven",
    title: "Java (Maven, pom.xml)",
    about: "이미지 안에서 Maven으로 jar를 만들고, 작은 실행용 이미지에 담습니다.",
    port: 8080,
    text: () => `${c("1단계: 만들기 — Maven과 JDK가 든 이미지에서 소스를 jar로 만듭니다.")}
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
${c("의존 라이브러리를 먼저 받아 두면, 소스만 바뀐 다음 빌드가 빨라집니다.")}
RUN mvn -q dependency:go-offline
COPY . .
RUN mvn -q package -DskipTests && cp "$(ls target/*.jar | grep -v -e sources -e original | head -1)" /app.jar

${c("2단계: 실행 — Java 실행 환경만 든 작은 이미지에 jar만 옮깁니다.")}
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app.jar app.jar
EXPOSE 8080
CMD ["java", "-jar", "app.jar"]
`,
  },
  {
    kind: "gradle",
    title: "Java (Gradle, build.gradle)",
    about: "이미지 안에서 Gradle로 jar를 만들고, 작은 실행용 이미지에 담습니다.",
    port: 8080,
    text: () => `${c("1단계: 만들기 — Gradle과 JDK가 든 이미지에서 소스를 jar로 만듭니다.")}
FROM gradle:8-jdk21 AS build
WORKDIR /src
COPY . .
RUN gradle build -x test --no-daemon -q && cp "$(ls build/libs/*.jar | grep -v plain | head -1)" /app.jar

${c("2단계: 실행 — Java 실행 환경만 든 작은 이미지에 jar만 옮깁니다.")}
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app.jar app.jar
EXPOSE 8080
CMD ["java", "-jar", "app.jar"]
`,
  },
  {
    kind: "node",
    title: "Node.js (package.json)",
    about: "npm으로 패키지를 설치하고 npm start로 실행합니다.",
    port: 3000,
    text: () => `${c("1) 기반 이미지: Node.js가 든 이미지에서 시작합니다.")}
FROM node:22-alpine
WORKDIR /app

${c("2) 패키지 목록을 먼저 복사해 설치합니다(소스만 바뀌면 이 단계는 캐시로 건너뜁니다).")}
COPY package*.json ./
RUN npm ci || npm install

${c("3) 나머지 소스를 복사합니다. node_modules는 .dockerignore에 적어 빼 두면 좋습니다.")}
COPY . .

EXPOSE 3000
CMD ["npm", "start"]
`,
  },
  {
    kind: "python",
    title: "Python",
    about: "requirements.txt의 패키지를 설치하고 파이썬 파일을 실행합니다.",
    port: 8000,
    text: (f) => `${c("1) 기반 이미지: Python이 든 이미지에서 시작합니다.")}
FROM python:3.12-slim
WORKDIR /app

${c("2) 필요한 패키지를 설치합니다(requirements.txt가 없으면 이 두 줄을 지우세요).")}
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

${c("3) 나머지 소스를 복사합니다.")}
COPY . .

EXPOSE 8000
CMD ["python", "${f.main || "app.py"}"]
`,
  },
  {
    kind: "go",
    title: "Go (go.mod)",
    about: "이미지 안에서 Go 프로그램을 만들고, 작은 이미지에 실행 파일만 담습니다.",
    port: 8080,
    text: () => `${c("1단계: 만들기 — Go가 든 이미지에서 실행 파일을 만듭니다.")}
FROM golang:1.23 AS build
WORKDIR /src
COPY go.* ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /app .

${c("2단계: 실행 — 아주 작은 이미지에 실행 파일만 옮깁니다.")}
FROM alpine:3
COPY --from=build /app /app
EXPOSE 8080
CMD ["/app"]
`,
  },
  {
    kind: "static",
    title: "웹 페이지 (HTML 파일)",
    about: "폴더의 HTML · CSS · 그림을 nginx 웹 서버로 보여 줍니다.",
    port: 80,
    text: () => `${c("nginx 웹 서버 이미지에 내 폴더의 파일을 넣습니다.")}
FROM nginx:alpine
COPY . /usr/share/nginx/html
EXPOSE 80
`,
  },
  {
    kind: "",
    title: "빈 예시",
    about: "가장 작은 리눅스(alpine)에서 시작해 직접 채웁니다.",
    text: () => `${c("1) 기반 이미지: 무엇에서 시작할지 고릅니다(예: node:22-alpine, python:3.12-slim, eclipse-temurin:21-jre).")}
FROM alpine:3
WORKDIR /app

${c("2) 내 폴더의 파일을 이미지 안으로 복사합니다.")}
COPY . .

${c("3) 컨테이너가 시작할 때 실행할 명령")}
CMD ["sh", "-c", "echo hello; ls -la"]
`,
  },
];

/** The starter that fits the folder best, the plain one when none does. */
export const fitting = (f: BuildFolderInfo | null) => starters.find((s) => s.kind === (f?.kind ?? "")) ?? starters[starters.length - 1];

/** A name for the image from the folder's own name: lower case, the letters an image name may use. */
export function nameFromFolder(path: string): string {
  const last = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const n = last
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  return n ? `${n}:latest` : "";
}

/** A build's error in plain words, with what to do; "" when there is nothing to add. */
export function buildHint(error: string, lines: string[]): string {
  const all = error + "\n" + lines.slice(-80).join("\n");
  if (/no Dockerfile|Dockerfile: no such file|failed to read dockerfile/i.test(all)) return '폴더에 Dockerfile이 없습니다. 위의 ② 단계에서 "Dockerfile 만들기"로 만드세요.';
  if (/pull access denied|not found: manifest unknown|manifest for .* not found|repository does not exist/i.test(all))
    return "FROM에 적은 기반 이미지를 받지 못했습니다. 이미지 이름과 태그가 맞는지(오타, 없는 버전) 확인하세요.";
  if (/(COPY|ADD) failed|failed to compute cache key|"\/[^"]*": not found/i.test(all))
    return "COPY할 파일을 폴더에서 찾지 못했습니다. 파일 이름과 위치가 Dockerfile과 맞는지, .dockerignore에서 빼지 않았는지 확인하세요. 경로는 고른 폴더를 기준으로 적습니다.";
  if (/did not complete successfully|returned a non-zero code/i.test(all)) return "Dockerfile의 RUN 명령이 실패했습니다. 아래 단계 중 실패로 표시된 것을 눌러 그 명령의 출력을 보세요.";
  if (/invalid reference format|invalid tag/i.test(all)) return "이미지 이름에 쓸 수 없는 글자가 있습니다. 영어 소문자 · 숫자 · - · _ · . 만 쓰고, 버전은 :1.0처럼 뒤에 붙입니다.";
  if (/unable to prepare context|path .* not found|no such file or directory/i.test(all)) return "고른 폴더를 찾지 못했습니다. 폴더 경로가 맞는지 확인하세요.";
  if (/Cannot connect to the Docker daemon|error during connect/i.test(all)) return "엔진에 연결하지 못했습니다. 왼쪽 아래 엔진이 실행 중인지 확인하세요.";
  return "";
}

/**
 * A starting .dockerignore: what a build should not send to Docker. Files
 * kept out make the build faster and keep secrets out of the image.
 */
export function ignoreStarter(f: BuildFolderInfo | null): string {
  const kind = f?.kind ?? "";
  const lines = [
    c(".dockerignore: 빌드할 때 Docker에 보내지 않을 파일과 폴더입니다."),
    c('한 줄에 하나씩 적습니다. * 는 아무 글자, ** 는 아무 폴더, 앞의 ! 는 "그래도 넣기"입니다.'),
    "",
    c("버전 관리와 편집기 파일"),
    ".git",
    ".gitignore",
    ".idea",
    ".vscode",
    "",
    c("비밀 값: 이미지에 들어가면 누구나 꺼내 볼 수 있습니다."),
    ".env",
    "*.pem",
    "",
    c("기록과 임시 파일"),
    "*.log",
    "tmp/",
    "",
  ];
  if (kind === "node") lines.push(c("Node.js: 이미지 안에서 npm install로 다시 받습니다."), "node_modules", "npm-debug.log*", "");
  if (kind === "python") lines.push(c("Python: 이미지 안에서 다시 만듭니다."), "__pycache__", "*.pyc", ".venv", "venv", "");
  if (kind === "maven") lines.push(c("Maven: 이미지 안에서 다시 빌드합니다."), "target", "");
  if (kind === "gradle") lines.push(c("Gradle: 이미지 안에서 다시 빌드합니다."), ".gradle", "build", "");
  if (kind === "go") lines.push(c("Go: 이미지 안에서 다시 빌드합니다."), "bin", "");
  lines.push(c("Dockerfile 자신은 보내지 않아도 빌드됩니다."), "Dockerfile*", ".dockerignore", "");
  return lines.join("\n");
}
