import type { Run, Task } from "./harness.ts";
import { IS_WIN, join, redact } from "./util.ts";

const LIMIT = 48 * 1024;
const MARGIN = 16 * 1024;
const MAX_FILES = 200;
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----/i;
const MASK =
  /(?:sk-|gh[pousr]_|github_pat_|hf_|npm_(?!config_)|xox[baprs]-|AIza|AKIA)[A-Za-z0-9_-]{8,}|eyJ[\w-]{10,}(?:\.[\w-]+)*/g;
const preMask = (s: string) =>
  s.replace(MASK, "[hidden]")
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:\w+\s+)?)[^\s"',]+/gi, "$1[hidden]")
    .replace(/\b(bearer\s+)[^\s"',]+/gi, "$1[hidden]")
    .replace(/([a-z][a-z0-9+.-]{0,16}:\/\/)[^\s/@]+@/gi, "$1[hidden]@")
    .replace(/((?:api[_-]?key|token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',]+/gi, "$1[hidden]");
function safeText(s: string): string {
  const m = preMask(s);
  return m.length <= 8192 ? redact(m) : m.match(/[\s\S]{1,2048}/g)!.map((x) => redact(x)).join("");
}
const segment = (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x !== "." && x !== ".." &&
  !/[\\/\0]/.test(x) && !(IS_WIN && /[:*?"<>|]/.test(x));
const samePath = (a: string, b: string) => a === b || (IS_WIN && a.toLowerCase() === b.toLowerCase());
const canonical = (p: string): string | null => {
  try {
    return Deno.realPathSync(p);
  } catch {
    return null;
  }
};
const basesFor = (task: Task, run: Run, root: string, rootReal: string) =>
  [task.worktree, run.repo, rootReal, root].filter((x): x is string => typeof x === "string" && x.length > 0);
const safeRoot = (b: string) => b.length > 1 && b !== "/" && b !== "\\" && !/^[A-Za-z]:[\\/]?$/.test(b);
function fileLabel(raw: string, bases: string[]): string {
  let s = (typeof raw === "string" ? raw : "").replace(/\\/g, "/");
  for (const base of bases) {
    const b = base.replace(/\\/g, "/").replace(/\/+$/, ""), prefix = b + "/";
    const hit = IS_WIN ? s.toLowerCase().startsWith(prefix.toLowerCase()) : s.startsWith(prefix);
    if (b.length > 1 && hit) {
      s = s.slice(prefix.length);
      break;
    }
  }
  const abs = /^(?:\/|[A-Za-z]:\/)/.test(s);
  s = s.replace(/\/{2,}/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  let label = abs || /(^|\/)\.\.(\/|$)/.test(s) ? (s.split("/").filter(Boolean).pop() ?? "") : s.replace(/^\/+/, "");
  label = safeText(label).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  if (!label || label === "." || label === "..") label = "(file)";
  return label.length > 180 ? label.slice(0, 179) + "…" : label;
}
function secretPath(p: string): boolean {
  const base = p.replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean).pop() ?? "";
  if (!base) return false;
  return /\.env(?:\.|\s|$)/i.test(base) ||
    /^(?:\.?credentials?|\.?secrets?|\.netrc|\.git-credentials|\.npmrc|\.pypirc)$/i.test(base) ||
    /(?:^|[._\s-])(?:credentials?|secrets?|private[_-]?key|service[-_]?account|access[-_]?key)(?:[._\s-]|$)/i.test(
      base,
    ) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i.test(base) ||
    /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i.test(base);
}
function headerPaths(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/(?:"((?:[^"\\]|\\.)*)"|([^\s]+))/g)) {
    let t = (m[1] ?? m[2] ?? "").replace(/\\/g, "/");
    if (/^[ab]\//.test(t)) t = t.slice(2);
    out.push(t);
  }
  return out;
}
const headerSecret = (line: string) =>
  /^(?:diff --git|--- |\+\+\+ |Binary files |rename from |rename to )/.test(line) && headerPaths(line).some(secretPath);
function safePatchText(text: string, changed: string[]): string {
  const starts: number[] = [], re = /^diff --git /gm;
  for (let m = re.exec(text); m; m = re.exec(text)) starts.push(m.index);
  if (!starts.length) {
    if (changed.some(secretPath) || PRIVATE_KEY.test(text)) return "";
    for (const line of text.split(/\r?\n/)) if (headerSecret(line)) return "";
    return text;
  }
  const readable = (part: string) =>
    !PRIVATE_KEY.test(part) &&
    !part.split(/\r?\n/).some((line) => !/^@@/.test(line) && headerSecret(line));
  return starts.map((s, i) => text.slice(s, starts[i + 1] ?? text.length)).filter(readable).join("");
}
const hasBinary = (text: string) => /^(?:GIT binary patch|Binary files .* differ)\s*$/m.test(text);
function decodePatch(raw: Uint8Array, more: boolean): string | null {
  if (raw.includes(0)) return null;
  for (let cut = 0; cut <= (more ? Math.min(3, raw.length) : 0); cut++) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(raw.subarray(0, raw.length - cut));
    } catch { /* boundary */ }
  }
  return null;
}
function clampUtf8(s: string, limit: number): { text: string; cut: boolean } {
  let bytes = 0, i = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + n > limit) return { text: s.slice(0, i), cut: true };
    bytes += n;
    i += ch.length;
  }
  return { text: s, cut: false };
}
function scrubAbsolute(s: string, bases: string[]): string {
  let out = s;
  for (const base of bases) {
    if (!safeRoot(base)) continue;
    out = out.replace(new RegExp(base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), IS_WIN ? "gi" : "g"), "[path]");
  }
  return out
    .replace(/\b[A-Za-z]:[\\/][^\s|,;:"'<>()]*/g, "[path]")
    .replace(/\\\\[^\s|,;:"'<>()]+/g, "[path]")
    .replace(/(^|[\s("'`])\/(?:[^\s/|,;:"'<>()]+\/)+[^\s/|,;:"'<>()]*/g, "$1[path]");
}
const checkText = (verification: string, ms?: number) =>
  verification === "passed" || verification === "failed"
    ? `Check ${verification}${ms === undefined ? "" : ` in ${ms} ms`}`
    : verification === "skipped"
    ? "Check skipped"
    : "No check (none)";
function summarize(stat: unknown, line: string, bases: string[]): string {
  const text = typeof stat === "string" ? safeText(stat) : "";
  const body = scrubAbsolute(text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, " "), bases).replace(/\s+$/, "");
  return body ? `${body}\n${line}` : line;
}
function readPatch(root: string, run: Run, task: Task): { diff: string; truncated: boolean } {
  const none = { diff: "", truncated: false }, pf = task.patchFile;
  if (typeof pf !== "string" || !pf || !segment(run?.id) || !segment(task?.id)) return none;
  const rootReal = canonical(root);
  if (!rootReal) return none;
  const base = join(rootReal, "runs", run.id), expected = join(base, `${task.id}.patch`);
  try {
    const runs = Deno.lstatSync(join(rootReal, "runs")), dir = Deno.lstatSync(base);
    if (runs.isSymlink || !runs.isDirectory || dir.isSymlink || !dir.isDirectory) return none;
  } catch {
    return none;
  }
  let expectedReal: string, givenReal: string, st: Deno.FileInfo, given: Deno.FileInfo;
  try {
    expectedReal = Deno.realPathSync(expected);
    st = Deno.lstatSync(expected);
    givenReal = Deno.realPathSync(pf);
    given = Deno.lstatSync(pf);
  } catch {
    return none;
  }
  if (
    !samePath(expectedReal, expected) || !st.isFile || st.isSymlink || !given.isFile || given.isSymlink ||
    !samePath(givenReal, expectedReal)
  ) return none;
  const total = st.size, want = Math.min(total, LIMIT + MARGIN);
  if (want <= 0) return none;
  const buf = new Uint8Array(want);
  let n = 0;
  try {
    const file = Deno.openSync(expected, { read: true });
    try {
      while (n < want) {
        const r = file.readSync(buf.subarray(n));
        if (!r) break;
        n += r;
      }
    } finally {
      file.close();
    }
  } catch {
    return none;
  }
  const raw = buf.subarray(0, n), more = total > n;
  const text = decodePatch(raw, more);
  if (text === null || hasBinary(text)) return none;
  const filtered = safePatchText(text, Array.isArray(task.changed) ? task.changed : []);
  if (!filtered) return none;
  let safe = safeText(filtered);
  for (const b of basesFor(task, run, root, rootReal)) if (safeRoot(b)) safe = safe.split(b).join("[path]");
  const clamped = clampUtf8(safe, LIMIT);
  return { diff: clamped.text, truncated: more || clamped.cut };
}
export function taskFiles(root: string, run: Run, task: Task): {
  files: string[];
  fileCount: number;
  outside: number;
  diff: string;
  truncated: boolean;
  verification: "passed" | "failed" | "skipped" | "none";
  checkMs?: number;
  summary: string;
} {
  const changed = Array.isArray(task.changed) ? task.changed : [];
  const bases = basesFor(task, run, root, canonical(root) ?? "");
  const files = changed.slice(0, MAX_FILES).map((p) => fileLabel(typeof p === "string" ? p : "", bases));
  const outside = Array.isArray(task.outOfScope) ? task.outOfScope.length : 0, vr = task.verifyResult;
  const verification: "passed" | "failed" | "skipped" | "none" = vr
    ? (vr.ok ? "passed" : "failed")
    : task.verify
    ? "skipped"
    : "none";
  const checkMs = vr && typeof vr.ms === "number" && Number.isFinite(vr.ms) && vr.ms >= 0 ? vr.ms : undefined;
  const patch = ["queued", "preparing", "running", "finishing"].includes(task.state)
    ? { diff: "", truncated: false }
    : readPatch(root, run, task);
  return {
    files,
    fileCount: changed.length,
    outside,
    diff: patch.diff,
    truncated: patch.truncated,
    verification,
    ...(checkMs === undefined ? {} : { checkMs }),
    summary: summarize(task.diffStat, checkText(verification, checkMs), bases),
  };
}
