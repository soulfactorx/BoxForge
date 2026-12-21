import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import groovy from "highlight.js/lib/languages/groovy";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import less from "highlight.js/lib/languages/less";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import nginx from "highlight.js/lib/languages/nginx";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import properties from "highlight.js/lib/languages/properties";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";

// Colours for the text files one opens in a container or a volume, by the
// file's name. YAML, Dockerfiles and ignore files have colourers of their
// own (CodeEditor); the rest is highlight.js's, a few languages only.

const langs: Record<string, any> = {
  bash, c, cpp, csharp, css, diff, go, groovy, ini, java, javascript, json, kotlin, less, lua, makefile, markdown, nginx, perl, php, powershell, properties, python, ruby, rust, scss, sql, typescript, xml,
};
for (const [name, l] of Object.entries(langs)) hljs.registerLanguage(name, l);

/** A language: "yaml", "dockerfile", "ignore" (coloured by CodeEditor) or one of highlight.js's above. */
export type Lang = string;

const byExt: Record<string, Lang> = {
  yml: "yaml", yaml: "yaml",
  json: "json", jsonc: "json", json5: "json", "code-workspace": "json",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  py: "python", pyw: "python",
  sh: "bash", bash: "bash", zsh: "bash", ash: "bash", ksh: "bash", env: "bash",
  go: "go", java: "java", kt: "kotlin", kts: "kotlin", gradle: "groovy", groovy: "groovy",
  xml: "xml", html: "xml", htm: "xml", xhtml: "xml", svg: "xml", plist: "xml", xsd: "xml", xsl: "xml",
  css: "css", scss: "scss", sass: "scss", less: "less",
  sql: "sql",
  ini: "ini", cfg: "ini", cnf: "ini", conf: "ini", toml: "ini", service: "ini",
  properties: "properties",
  md: "markdown", markdown: "markdown",
  php: "php", rb: "ruby", rs: "rust",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  cs: "csharp", lua: "lua", pl: "perl", pm: "perl",
  diff: "diff", patch: "diff",
  ps1: "powershell", psm1: "powershell",
  mk: "makefile", dockerfile: "dockerfile",
};

const byName: Record<string, Lang> = {
  dockerfile: "dockerfile", containerfile: "dockerfile",
  ".dockerignore": "ignore", ".gitignore": "ignore", ".npmignore": "ignore",
  makefile: "makefile", gnumakefile: "makefile",
  ".bashrc": "bash", ".profile": "bash", ".bash_profile": "bash", ".zshrc": "bash", ".env": "bash",
  "nginx.conf": "nginx", gemfile: "ruby", rakefile: "ruby", jenkinsfile: "groovy",
  "my.cnf": "ini", "php.ini": "ini", ".editorconfig": "ini", ".gitconfig": "ini",
};

/** The language a file is coloured as, by its path; "" when none. */
export function langOf(path: string): Lang {
  const leaf = (path.split("/").pop() ?? "").toLowerCase();
  if (byName[leaf]) return byName[leaf];
  if (leaf.startsWith("dockerfile.") || leaf.endsWith(".dockerfile")) return "dockerfile";
  if (leaf.startsWith(".env.")) return "bash";
  // nginx's own folders: sites-enabled/default, conf.d/*.conf
  if (/\/nginx\//.test(path) && (leaf.endsWith(".conf") || /\/sites-(enabled|available)\//.test(path))) return "nginx";
  const dot = leaf.lastIndexOf(".");
  return dot > 0 ? byExt[leaf.slice(dot + 1)] ?? "" : "";
}

/** A name to show for a language. */
export const langName = (l: Lang): string =>
  ({ yaml: "YAML", dockerfile: "Dockerfile", ignore: "ignore", javascript: "JavaScript", typescript: "TypeScript", csharp: "C#", cpp: "C++", xml: "XML · HTML", ini: "INI · TOML · conf", bash: "셸" } as Record<string, string>)[l] ?? (l ? l[0].toUpperCase() + l.slice(1) : "");

/** Whether highlight.js colours this language. */
export const hljsHas = (l: Lang) => !!l && l in langs;

/** The text as HTML with highlight.js's classes (escaped by it). */
export function highlightHtml(text: string, l: Lang): string {
  return hljs.highlight(text, { language: l, ignoreIllegals: true }).value;
}
