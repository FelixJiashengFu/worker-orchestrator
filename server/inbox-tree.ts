// Read-only view of files at a pinned commit: no working-tree reads, no shell, no Git writes.
import { git } from "./git.ts";
import { redact } from "./util.ts";

export interface TreeEntry {
  name: string;
  path: string;
  type: "tree" | "file";
  size: number;
}

export interface TreePage {
  entries: TreeEntry[];
  truncated: boolean;
}

export interface TreeFile {
  text: string;
  size: number;
  language: string;
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REGULAR = /^100(?:644|755)$/;
const MAX_ENTRIES = 300;
const MAX_BYTES = 128 * 1024;

const SENSITIVE_DIRS = new Set([".git", ".ssh", ".aws", ".gnupg", ".kube", ".docker"]);
const SENSITIVE_FILES = new Set([
  ".gitconfig",
  ".gitmodules",
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".htpasswd",
  ".yarnrc",
  ".yarnrc.yml",
  "kubeconfig",
  "authorized_keys",
  "known_hosts",
]);
const SENSITIVE_EXT = new Set([
  "env",
  "pem",
  "key",
  "p12",
  "pfx",
  "jks",
  "keystore",
  "ppk",
  "kdbx",
  "asc",
  "gpg",
  "tfvars",
  "tfstate",
]);
// Fast superset of everything util.redact can match; avoids its costly URL regex on huge plain text.
const MAYBE_SECRET =
  /(?:sk-|gh[pousr]_|github_pat_|hf_|npm_|xox[baprs]-|AIza|AKIA|eyJ|authorization|bearer|:\/\/|api[_-]?key|token|secret|password)/i;

const LANGS: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  csv: "csv",
  tsv: "tsv",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  txt: "text",
  text: "text",
  py: "python",
  rb: "ruby",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  cs: "csharp",
  php: "php",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  bat: "batch",
  cmd: "batch",
  ps1: "powershell",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "sass",
  less: "less",
  xml: "xml",
  svg: "svg",
  sql: "sql",
  vue: "vue",
  svelte: "svelte",
  lua: "lua",
  r: "r",
  dart: "dart",
  scala: "scala",
  ex: "elixir",
  exs: "elixir",
  hs: "haskell",
  zig: "zig",
  nim: "nim",
  graphql: "graphql",
  gql: "graphql",
  proto: "protobuf",
  tf: "hcl",
  hcl: "hcl",
  tex: "latex",
  diff: "diff",
  patch: "diff",
};

function fail(message: string): never {
  throw new Error(message);
}

function isSha(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}

function isSensitive(path: string): boolean {
  for (const segment of path.split("/")) {
    const s = segment.toLowerCase();
    if (s.startsWith(".git") || SENSITIVE_DIRS.has(s) || SENSITIVE_FILES.has(s)) return true;
    if (/^\.env(?:\..*)?$/.test(s) || s === ".envrc") return true;
    if (/^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/.test(s)) return true;
    if (
      /(?:^|[._-])(?:secrets?|credentials?|passwd|password|tokens?|apikeys?|keys?)(?:[._-]|$)|api[_-]?key|private[_-]?key|access[_-]?key/
        .test(s)
    ) {
      return true;
    }
    const dot = s.lastIndexOf(".");
    if (dot > 0 && SENSITIVE_EXT.has(s.slice(dot + 1))) return true;
  }
  return false;
}

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function checkPath(path: unknown, root: boolean): string {
  if (typeof path !== "string") fail("路径无效");
  if (path === "") {
    if (root) return "";
    fail("路径无效");
  }
  if (path.length > 4096 || hasControl(path) || path.includes("\\")) fail("路径无效");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.startsWith(":")) fail("路径无效");
  for (const segment of path.split("/")) {
    if (!segment || segment === "." || segment === "..") fail("路径无效");
  }
  if (isSensitive(path)) fail("禁止访问敏感内容");
  return path;
}

async function run(repo: string, args: string[]) {
  try {
    return await git(repo, ["--literal-pathspecs", ...args], { check: false });
  } catch {
    fail("仓库不可用");
  }
}

async function requireCommit(repo: string, sha: string) {
  const r = await run(repo, ["cat-file", "-t", sha]);
  if (r.code !== 0 || r.stdout.trim() !== "commit") fail("提交不存在");
}

interface RawEntry {
  mode: string;
  type: string;
  oid: string;
  size: number;
  name: string;
  path: string;
}

function parse(out: string, prefix: string): RawEntry[] {
  const entries: RawEntry[] = [];
  for (const record of out.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const head = record.slice(0, tab).trim().split(/\s+/);
    if (head.length < 3) continue;
    const [mode, type, oid, rawSize = "-"] = head;
    if (!OID.test(oid)) continue;
    const name = record.slice(tab + 1);
    if (!name) continue;
    const size = rawSize === "-" ? 0 : Number(rawSize);
    entries.push({
      mode,
      type,
      oid,
      size: Number.isSafeInteger(size) && size >= 0 ? size : 0,
      name,
      path: prefix ? `${prefix}/${name}` : name,
    });
  }
  return entries;
}

function languageOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile";
  if (name === "makefile" || name === "gnumakefile") return "makefile";
  if (name === ".bashrc" || name === ".zshrc" || name === ".profile") return "shell";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "text" : LANGS[name.slice(dot + 1)] ?? "text";
}

export async function treePage(repo: string, sha: string, dir: string): Promise<TreePage> {
  if (!isSha(sha)) fail("提交标识无效");
  const path = checkPath(dir, true);
  await requireCommit(repo, sha);
  let target = sha;
  if (path) {
    const resolved = await run(repo, ["ls-tree", "-z", "--full-tree", sha, "--", path]);
    if (resolved.code !== 0) fail("提交不存在");
    const hit = parse(resolved.stdout, "").find((entry) => entry.path === path);
    if (!hit || hit.type !== "tree" || hit.mode !== "040000") fail("目录不存在");
    target = hit.oid;
  }
  const listed = await run(repo, ["ls-tree", "-l", "-z", "--full-tree", target]);
  if (listed.code !== 0) fail("读取目录失败");
  const entries: TreeEntry[] = [];
  for (const entry of parse(listed.stdout, path)) {
    if (isSensitive(entry.path)) continue;
    if (entry.type === "tree" && entry.mode === "040000") {
      entries.push({ name: entry.name, path: entry.path, type: "tree", size: 0 });
    } else if (entry.type === "blob" && REGULAR.test(entry.mode)) {
      entries.push({ name: entry.name, path: entry.path, type: "file", size: entry.size });
    }
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "tree" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return { entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES };
}

export async function treeFile(repo: string, sha: string, path: string): Promise<TreeFile> {
  if (!isSha(sha)) fail("提交标识无效");
  const rel = checkPath(path, false);
  await requireCommit(repo, sha);
  const resolved = await run(repo, ["ls-tree", "-l", "-z", "--full-tree", sha, "--", rel]);
  if (resolved.code !== 0) fail("提交不存在");
  const hit = parse(resolved.stdout, "").find((entry) => entry.path === rel);
  if (!hit) fail("文件不存在");
  if (hit.type !== "blob" || !REGULAR.test(hit.mode) || !OID.test(hit.oid)) fail("仅支持普通文件");
  if (hit.size > MAX_BYTES) fail("文件过大");
  const blob = await run(repo, ["cat-file", "blob", hit.oid]);
  if (blob.code !== 0) fail("读取内容失败");
  if (blob.bytes.length > MAX_BYTES) fail("文件过大");
  if (blob.bytes.includes(0)) fail("不支持二进制文件");
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes);
  } catch {
    fail("不支持非 UTF-8 文件");
  }
  return {
    text: MAYBE_SECRET.test(decoded) ? redact(decoded) : decoded,
    size: blob.bytes.length,
    language: languageOf(rel),
  };
}
