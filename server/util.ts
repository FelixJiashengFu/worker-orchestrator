// Shared helpers: paths, logging, processes, environment for DeepSeek workers.

export const IS_WIN = Deno.build.os === "windows";
export const SEP = IS_WIN ? "\\" : "/";
export const HOME = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? ".";
export const STATE_HOME = Deno.env.get("DS_WORKERS_HOME") ?? join(HOME, ".deepseek-harness");

const enc = new TextEncoder();
const dec = new TextDecoder();

export function join(...parts: string[]): string {
  const s = parts.filter((p) => p !== "").join(SEP);
  return IS_WIN ? s.replace(/\//g, "\\").replace(/(?<!^)\\{2,}/g, "\\") : s.replace(/\/{2,}/g, "/");
}

export const MAX_TIMEOUT_MS = 2_147_483_647;
export function clampTimeout(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 1;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(ms)));
}

export function normPath(p: string): string {
  let s = p.trim();
  if (IS_WIN) s = s.replace(/\//g, "\\");
  if (/^(?:[a-zA-Z]:)?[\\/]+$/.test(s)) return s;
  return s.replace(/[\\/]+$/, "");
}

export function exists(p: string): boolean {
  try {
    Deno.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function ensureDir(p: string) {
  Deno.mkdirSync(p, { recursive: true });
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;
export function log(...a: unknown[]) {
  const line = `[${new Date().toISOString()}] ${a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")}\n`;
  try {
    Deno.stderr.writeSync(enc.encode(line));
  } catch { /* stderr closed */ }
  try {
    const logPath = join(STATE_HOME, "server.log");
    try {
      if (Deno.statSync(logPath).size >= MAX_LOG_BYTES) {
        Deno.renameSync(logPath, `${logPath}.old`);
      }
    } catch { /* file does not exist or rotation raced */ }
    Deno.writeTextFileSync(logPath, line, { append: true, mode: 0o600 });
  } catch { /* log dir missing */ }
}

export class Mutex {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.#tail.then(fn);
    this.#tail = r.catch(() => {});
    return r;
  }
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  bytes: Uint8Array;
  timedOut: boolean;
}

/** Read a stream to its end, or until `stop` fires. */
export async function readStream(
  s: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void | Promise<void>,
  stop?: AbortSignal,
) {
  const reader = s.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  if (stop?.aborted) cancel();
  stop?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value?.byteLength) await onChunk(value);
    }
  } finally {
    stop?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

// A child's pipes normally close when it exits. A background process it started (a dev server, a
// watcher) can inherit them and keep them open forever, so once the child is gone read only what
// is still arriving: stop after a quiet spell, or at the limit if the leftover keeps talking.
// Time spent handling a chunk is ours, not the child's: a slow log disk must not cost any output.
const PIPE_QUIET_MS = 750;
const PIPE_LIMIT_MS = 5000;
const PIPE_CAP_MS = 60_000;
export class Pipes {
  #stop = new AbortController();
  #reading: Promise<unknown>[] = [];
  #busy = 0;
  #last = 0;
  read(s: ReadableStream<Uint8Array>, onChunk: (chunk: Uint8Array) => void | Promise<void>): Promise<void> {
    const reading = readStream(s, async (chunk) => {
      this.#busy++;
      try {
        await onChunk(chunk);
      } finally {
        this.#busy--;
        this.#last = Date.now();
      }
    }, this.#stop.signal);
    this.#reading.push(reading.catch(() => {}));
    return reading;
  }
  /** Resolves when everything the child wrote has been handled. */
  async settle(exited: Promise<unknown>) {
    let open = true;
    const closed = Promise.all(this.#reading).then(() => { open = false; });
    await exited;
    const from = Date.now();
    let seen = from, waited = 0;
    while (open) {
      const now = Date.now();
      if (!this.#busy) waited += now - seen;
      seen = now;
      const quiet = !this.#busy && now - Math.max(from, this.#last) >= PIPE_QUIET_MS;
      if (quiet || waited >= PIPE_LIMIT_MS || now - from >= PIPE_CAP_MS) {
        this.#stop.abort();
        break;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([closed, new Promise((r) => timer = setTimeout(r, 50))]);
      clearTimeout(timer);
    }
    await closed;
  }
}

// Keep the last `maxBytes`, so a failing check still shows its final diagnostics.
export class Tail {
  #chunks: Uint8Array[] = [];
  #kept = 0;
  #truncated = false;
  constructor(readonly maxBytes = Infinity) {}
  push(chunk: Uint8Array) {
    this.#chunks.push(chunk);
    this.#kept += chunk.byteLength;
    while (this.#kept - this.#chunks[0].byteLength >= this.maxBytes) {
      this.#kept -= this.#chunks.shift()!.byteLength;
      this.#truncated = true;
    }
  }
  /** Text without the partial first line that cutting leaves: half a credential is hard to recognize. */
  wholeLines(): string {
    const text = dec.decode(this.bytes());
    return this.#truncated || this.#kept > this.maxBytes ? text.split("\n").slice(3).join("\n") : text;
  }
  bytes(): Uint8Array {
    const extra = Math.max(0, this.#kept - this.maxBytes);
    const marker = this.#truncated || extra ? enc.encode("\n… [output truncated]\n") : new Uint8Array();
    const out = new Uint8Array(marker.byteLength + this.#kept - extra);
    out.set(marker);
    let off = marker.byteLength, skip = extra;
    for (const c of this.#chunks) {
      const part = skip ? c.subarray(skip) : c;
      skip = 0;
      out.set(part, off);
      off += part.byteLength;
    }
    return out;
  }
}

export async function exec(
  cmd: string,
  args: string[],
  o: {
    cwd?: string;
    env?: Record<string, string>;
    clearEnv?: boolean;
    input?: string | Uint8Array;
    timeoutMs?: number;
    maxOutputBytes?: number;
    /** Run in its own process group and stop whatever it leaves behind (setup, checks). */
    group?: boolean;
    onPid?: (pid: number) => void;
  } = {},
): Promise<ExecResult> {
  const group = !!o.group && !IS_WIN;
  const child = new Deno.Command(cmd, {
    args,
    cwd: o.cwd,
    env: o.clearEnv ? o.env : { ...cleanEnv(), ...o.env },
    clearEnv: true,
    ...(group ? { detached: true } : {}),
    stdin: o.input !== undefined ? "piped" : "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  o.onPid?.(child.pid);
  // Feed stdin while the output is drained, so a chatty child can't deadlock on a full pipe.
  if (o.input !== undefined) {
    void (async () => {
      const w = child.stdin.getWriter();
      try {
        await w.write(typeof o.input === "string" ? enc.encode(o.input) : o.input!);
      } finally {
        await w.close().catch(() => {});
      }
    })().catch(() => {});
  }
  let timedOut = false;
  const timer = o.timeoutMs
    ? setTimeout(() => {
      timedOut = true;
      void killTree(child.pid);
    }, clampTimeout(o.timeoutMs))
    : undefined;
  const out = new Tail(o.maxOutputBytes), err = new Tail(o.maxOutputBytes);
  const pipes = new Pipes();
  const reading = Promise.all([pipes.read(child.stdout, (c) => out.push(c)), pipes.read(child.stderr, (c) => err.push(c))]);
  await pipes.settle(child.status);
  await reading;
  const status = await child.status;
  clearTimeout(timer);
  if (group) stopGroup(child.pid);
  const bytes = out.bytes();
  return { code: status.code, stdout: dec.decode(bytes), stderr: dec.decode(err.bytes()), bytes, timedOut };
}

/** Stop what is left of a process group whose leader (a `detached` child) has already exited. */
export function stopGroup(pid: number) {
  if (IS_WIN || pid <= 1) return;
  try {
    Deno.kill(-pid, "SIGTERM");
  } catch {
    return; // nothing left behind
  }
  setTimeout(() => {
    try {
      Deno.kill(-pid, "SIGKILL");
    } catch { /* it stopped */ }
  }, 1500);
}

function posixAlive(pid: number): boolean {
  try {
    Deno.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Deno.errors.PermissionDenied;
  }
}

async function posixDescendants(rootPid: number): Promise<number[]> {
  try {
    const out = await new Deno.Command("ps", {
      args: ["-ax", "-o", "pid=,ppid="],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).output();
    if (!out.success) return [];
    const children = new Map<number, number[]>();
    for (const line of dec.decode(out.stdout).split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]), ppid = Number(m[2]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid)!.push(pid);
    }
    const order: number[] = [];
    const seen = new Set<number>([rootPid]);
    const stack = [...(children.get(rootPid) ?? [])];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur <= 1 || cur === Deno.pid || seen.has(cur)) continue;
      seen.add(cur);
      order.push(cur);
      stack.push(...(children.get(cur) ?? []));
    }
    return order.reverse();
  } catch {
    return [];
  }
}

export async function killTree(pid: number | undefined, graceMs = 350) {
  if (!pid || pid <= 1 || pid === Deno.pid) return;
  try {
    if (IS_WIN) {
      await new Deno.Command("taskkill", { args: ["/PID", String(pid), "/T", "/F"], stdout: "null", stderr: "null" }).output();
      return;
    }
    const descendants = await posixDescendants(pid);
    const targets = [...descendants, pid];
    for (const p of targets) {
      try {
        Deno.kill(p, "SIGTERM");
      } catch { /* already gone */ }
    }
    const deadline = Date.now() + Math.max(0, graceMs);
    while (Date.now() < deadline) {
      if (!targets.some(posixAlive)) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    for (const p of targets) {
      try {
        if (posixAlive(p)) Deno.kill(p, "SIGKILL");
      } catch { /* already gone */ }
    }
  } catch { /* already gone */ }
}

function normalizedScope(glob: string): string {
  const path = glob.replaceAll("\\", "/");
  const parts = path.split("/").filter((part) => part && part !== ".");
  return parts.join("/") + (parts.length && path.endsWith("/") ? "/" : "");
}

// Glob for task scopes: `**` crosses folders, `*` and `?` stay inside one; a bare folder covers everything under it.
export function globToRegExp(glob: string): RegExp {
  let g = normalizedScope(glob);
  if (g.endsWith("/")) g += "**";
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$", IS_WIN ? "i" : "");
}

// Compile once per changed-file list. Each assignment owns its matcher, so
// revisions to a scope never depend on a shared regex cache.
export function scopeMatcher(globs: string[]): (path: string) => boolean {
  const literals: string[] = [];
  const patterns: RegExp[] = [];
  for (const glob of globs) {
    const scope = normalizedScope(glob);
    if (!scope) return () => true;
    if (/[*?]/.test(scope)) patterns.push(globToRegExp(scope));
    else {
      const plain = scope.replace(/\/$/, "");
      literals.push(IS_WIN ? plain.toLowerCase() : plain);
    }
  }
  return (path) => {
    const normalized = path.replaceAll("\\", "/");
    const value = IS_WIN && literals.length ? normalized.toLowerCase() : normalized;
    return literals.some((p) => value === p || value.startsWith(p + "/")) ||
      patterns.some((re) => re.test(normalized));
  };
}

export function inScope(path: string, globs: string[]): boolean {
  return scopeMatcher(globs)(path);
}

export function isExecutableFile(p: string): boolean {
  try {
    const st = Deno.statSync(p);
    if (!st.isFile) return false;
    if (!IS_WIN && st.mode !== null && (st.mode & 0o111) === 0) return false;
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(envName: string, binBase: string): string | null {
  const env = envName ? Deno.env.get(envName) : undefined;
  if (env) return env;
  // On Windows a CLI ships as muse.exe, or as muse.cmd + a versioned muse-bin-<ver>.exe (Muse Code
  // does the latter). Accept every shape, preferring a real .exe over the .cmd shim.
  const names = IS_WIN ? [`${binBase}.exe`, `${binBase}.cmd`, `${binBase}.bat`] : [binBase];
  const dirs: string[] = [join(HOME, ".local", "bin")];
  // GUI apps on macOS inherit a minimal PATH without Homebrew, so check the well-known spots too.
  if (!IS_WIN) dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  for (const dir of (Deno.env.get("PATH") ?? "").split(IS_WIN ? ";" : ":")) if (dir) dirs.push(dir);
  const found: string[] = [];
  // Name-major so a real .exe anywhere on PATH beats a .cmd shim earlier in PATH.
  for (const name of names) for (const dir of dirs) if (isExecutableFile(join(dir, name))) found.push(join(dir, name));
  if (found.length) return found[0];
  if (!IS_WIN) return null;
  // Last resort: the versioned binary Muse Code keeps beside its .cmd launcher.
  for (const dir of dirs) {
    let entries: string[] = [];
    try { entries = [...Deno.readDirSync(dir)].map((e) => e.name); } catch { continue; }
    const bins = entries.filter((n) => n.startsWith(`${binBase}-bin-`) && n.toLowerCase().endsWith(".exe")).sort().reverse();
    if (bins.length) return join(dir, bins[0]);
  }
  return null;
}

export function findClaudeOpt(): string | null {
  return findOnPath("DS_WORKERS_CLAUDE", "claude");
}

export function findClaude(): string {
  const found = findClaudeOpt();
  if (found) return found;
  throw new Error("Claude Code CLI not found. Install it (irm https://claude.ai/install.ps1 | iex) or set DS_WORKERS_CLAUDE to claude.exe.");
}

export function findMuseOpt(): string | null {
  return findOnPath("DS_WORKERS_MUSE", "muse");
}

export function findMuse(): string {
  const found = findMuseOpt();
  if (found) return found;
  throw new Error("Muse Code CLI not found. Install Muse Code (the `muse` CLI, signed in to your Muse account) or set DS_WORKERS_MUSE to its path.");
}

export function findBash(): string | null {
  const c = [
    Deno.env.get("CLAUDE_CODE_GIT_BASH_PATH"),
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ];
  if (!IS_WIN) return exists("/bin/bash") ? "/bin/bash" : "/bin/sh";
  for (const p of c) if (p && exists(p)) return p;
  return null;
}

// Windows does not interpret shebangs. Use argv (never shell -c) for an explicitly configured script.
export function workerCommand(cmd: string, args: string[]): [string, string[]] {
  if (!IS_WIN || !/\.sh$/i.test(cmd)) return [cmd, args];
  const bash = findBash();
  if (!bash) throw new Error("A .sh worker on Windows requires Git Bash. Set CLAUDE_CODE_GIT_BASH_PATH.");
  return [bash, ["--noprofile", "--norc", "--", cmd.replaceAll("\\", "/"), ...args]];
}

// Setup and verify commands run in Git Bash when it exists (the same shell Claude Code's Bash tool uses).
export function shellArgs(cmd: string): [string, string[]] {
  const bash = findBash();
  if (bash) return [bash, ["-c", `exec 2>&1\n${cmd}`]];
  // Propagate both PowerShell errors ($?) and native command exit codes ($LASTEXITCODE).
  return [
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `& { $global:LASTEXITCODE = 0; ${cmd}; if (-not $?) { exit $(if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }) }; if ($LASTEXITCODE) { exit $LASTEXITCODE } } 2>&1`,
    ],
  ];
}

// A positive-integer env var, falling back when unset, non-numeric or <= 0 (Number("x") is NaN,
// which would otherwise silently disable every scheduler comparison that uses the value).
export function positiveEnvInt(name: string, fallback: number): number {
  const n = Math.floor(Number(Deno.env.get(name) ?? fallback));
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

let cachedOsKey = "";
export async function deepseekKey(): Promise<string> {
  const envKey = Deno.env.get("DEEPSEEK_API_KEY")?.trim();
  if (envKey) return envKey;
  if (cachedOsKey) return cachedOsKey;
  let k = "";
  if (!k && IS_WIN) {
    for (const hive of ["HKCU\\Environment", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"]) {
      const r = await exec("reg", ["query", hive, "/v", "DEEPSEEK_API_KEY"]);
      const m = r.stdout.match(/DEEPSEEK_API_KEY\s+REG_(?:EXPAND_)?SZ\s+(\S+)/);
      if (m) {
        k = m[1];
        break;
      }
    }
  }
  if (!k && Deno.build.os === "darwin") {
    // GUI apps inherit launchd's environment, not the shell's, so a key exported only in ~/.zshrc is
    // invisible to them. `launchctl setenv` publishes it where every GUI app can read it back.
    const r = await exec("launchctl", ["getenv", "DEEPSEEK_API_KEY"]);
    k = r.stdout.trim();
  }
  if (!k) {
    const hint = IS_WIN
      ? 'Set it with: setx DEEPSEEK_API_KEY "sk-..." and restart the session (the Windows user registry is also read).'
      : Deno.build.os === "darwin"
      ? 'Export it in your shell profile, or run: launchctl setenv DEEPSEEK_API_KEY "sk-..." so GUI apps can see it, then restart the session.'
      : "Export it in your shell profile and restart the session.";
    throw new Error(`DEEPSEEK_API_KEY is not set. ${hint}`);
  }
  cachedOsKey = k;
  return k;
}

const KEEP = new Set(["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CONFIG_DIR"]);
const DROP = ["CLAUDE", "ANTHROPIC", "OTEL_", "DSH_", "ELECTRON_", "DS_WORKERS_HUB", "DS_WORKERS_WEBHOOK", "DS_WORKERS_CLOUD"];
// Set when we are started from a Git hook, alias or `rebase --exec`. They would point every Git call,
// ours and the workers', at that repository instead of the one in the working directory.
const GIT_LOCATION = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_SHALLOW_FILE", "GIT_CEILING_DIRECTORIES", "GIT_EXTERNAL_DIFF"]);
const PRIVATE_KEYS = new Set(["DS_WORKERS_HERDR_CONTROL", "DS_WORKERS_HERDR_SOCKET", "DS_WORKERS_DSH_ACP_PATCH", "DEEPSEEK_API_KEY", "CURSOR_API_KEY", "DEVIN_API_KEY", "DEVIN_ORG_ID", "DS_WORKERS_QUOTA_COMMANDS",
  "KIMI_CODE_API_KEY", "MINIMAX_API_KEY", "DS_WORKERS_MINIMAX_KEY", "QODER_PERSONAL_ACCESS_TOKEN", "QODER_SERVICE_ACCOUNT_KEY",
  "STEP_API_KEY", "STEPFUN_API_KEY", "STEP_BASE_URL", "GEMINI_API_KEY", "GOOGLE_API_KEY"]);

// The parent's environment minus everything that would tie a child to the calling Claude or DSH session.
export function cleanEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(Deno.env.toObject())) {
    const K = k.toUpperCase();
    if (KEEP.has(K)) out[k] = v;
    else if (DROP.some((p) => K.startsWith(p)) || PRIVATE_KEYS.has(K) || GIT_LOCATION.has(K)) continue;
    else out[k] = v;
  }
  // GUI apps on macOS start with a bare PATH, so `npm test` or `gh` would not be found. Add the usual
  // install folders at the end, where they never shadow what the user already has.
  if (!IS_WIN) {
    const path = (out.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(":").filter(Boolean);
    for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", join(HOME, ".local", "bin")]) {
      if (!path.includes(dir) && exists(dir)) path.push(dir);
    }
    out.PATH = path.join(":");
  }
  return out;
}

// DeepSeek Harness (DSH) desktop install: dsh.cmd runs "DeepSeek Harness.exe" as Node on the CLI
// inside app.asar, so workers launch that pair directly. DS_WORKERS_DSH may name the install folder
// or, outside Windows, a `dsh` launcher.
export interface DshLauncher {
  cmd: string;
  prefix: string[];
  env: Record<string, string>;
}

export function findDsh(): DshLauncher | null {
  const configured = Deno.env.get("DS_WORKERS_DSH");
  if (IS_WIN) {
    const dirs = [configured, join(Deno.env.get("LOCALAPPDATA") ?? join(HOME, "AppData", "Local"), "Programs", "DeepSeek Harness")];
    for (const d of dirs) {
      if (!d) continue;
      const dir = d.toLowerCase().endsWith(".exe") ? join(d, "..") : d;
      const exe = join(dir, "DeepSeek Harness.exe");
      const cli = join(dir, "resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js");
      if (exists(exe) && exists(join(dir, "resources", "app.asar"))) return { cmd: exe, prefix: ["--expose-internals", cli], env: { ELECTRON_RUN_AS_NODE: "1" } };
    }
    return null;
  }
  // macOS desktop app, mirroring the Windows branch above: launch the app binary as Node on the
  // bundled CLI inside app.asar. Needed when `dsh` is not on PATH (GUI apps inherit a minimal PATH).
  const macApp = (app: string): DshLauncher | null => {
    if (Deno.build.os !== "darwin") return null;
    const exe = join(app, "Contents", "MacOS", "DeepSeek Harness");
    const asar = join(app, "Contents", "Resources", "app.asar");
    if (!exists(exe) || !exists(asar)) return null;
    const cli = join(asar, "dsh", "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js");
    return { cmd: exe, prefix: ["--expose-internals", cli], env: { ELECTRON_RUN_AS_NODE: "1" } };
  };
  if (configured?.toLowerCase().endsWith(".app")) {
    const app = macApp(configured);
    if (app) return app;
  }
  const candidates = [
    configured,
    join("/opt/homebrew/bin", "dsh"),
    join("/usr/local/bin", "dsh"),
    join(HOME, ".local", "bin", "dsh"),
    ...(Deno.env.get("PATH") ?? "").split(":").filter(Boolean).map((d) => join(d, "dsh")),
  ];
  for (const c of candidates) if (c && exists(c)) return { cmd: c, prefix: [], env: {} };
  for (const app of ["/Applications/DeepSeek Harness.app", join(HOME, "Applications", "DeepSeek Harness.app")]) {
    const found = macApp(app);
    if (found) return found;
  }
  return null;
}

// Open set of engine ids (see server/engines.ts for the registry). Legacy engines are
// "dsh" | "claude" | "muse"; generic/claude-api/custom engines are plain strings.
export type Engine = string;

/** Which model family an engine's workers run: dsh/claude are DeepSeek, muse is Meta/Muse, everything else is its own. */
export function engineFamily(engine: Engine): "deepseek" | "muse" | "other" {
  if (engine === "muse") return "muse";
  if (engine === "dsh" || engine === "claude") return "deepseek";
  return "other";
}

export function defaultEngine(): Engine {
  const e = Deno.env.get("DS_WORKERS_ENGINE")?.trim();
  if (e) return e; // validated against the registry (server/engines.ts) at dispatch
  if (findDsh()) return "dsh";
  if (findClaudeOpt()) return "claude";
  if (findMuseOpt()) return "muse";
  return "claude"; // preserve the historical "install claude" error as the last resort
}

/** Default worker model from DS_WORKERS_MODEL (any spec resolveWorkerModel accepts). */
export function envDefaultModel(): string | undefined {
  const v = Deno.env.get("DS_WORKERS_MODEL")?.trim();
  return v ? v : undefined;
}

/** Default reasoning-effort tier from DS_WORKERS_EFFORT (validated by the caller). */
export function envDefaultEffort(): string | undefined {
  const v = Deno.env.get("DS_WORKERS_EFFORT")?.trim();
  return v ? v : undefined;
}

/** Default sandbox setting from DS_WORKERS_SANDBOX=on|off (validated by the caller). */
export function envDefaultSandbox(): string | undefined {
  const v = Deno.env.get("DS_WORKERS_SANDBOX")?.trim().toLowerCase();
  return v ? v : undefined;
}

export type SandboxSetting = "on" | "off";

/**
 * Whether a worker's engine sandbox is on. An explicit per-task/run override (`"on"`/`"off"`)
 * wins; otherwise the sandbox follows the permission mode: on for `acceptEdits`, off for
 * `bypassPermissions`. Decoupling the two matters on Windows, where the Muse shell sandbox can
 * fail to start at all (its elevated exec launcher is unavailable there), which would leave
 * Muse workers unable to run any shell command — `--disable-sandbox` keeps approvals off and
 * the workspace gating while letting commands run.
 */
export function sandboxOn(permissionMode: string, override?: string | null): boolean {
  if (override === "on") return true;
  if (override === "off") return false;
  return permissionMode !== "bypassPermissions";
}

/** Every reasoning-effort tier name any engine understands; engines map tiers they lack to the nearest equivalent. */
export const EFFORT_TIERS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

export const DEEPSEEK_MODEL_ALIASES: Record<string, string> = { flash: "deepseek-flash", pro: "deepseek-v4-pro" };
export const MUSE_MODEL_ALIASES: Record<string, string> = {
  spark: "muse-spark-1.3",
  ember: "muse-ember-1.1",
  wonder: "muse-wonder-1.0",
};
const MUSE_LATEST: Record<string, string> = { spark: "1.3", ember: "1.1", wonder: "1.0" };

function museAlias(specLower: string): string | null {
  const direct = MUSE_MODEL_ALIASES[specLower];
  if (direct) return direct;
  const m = /^(spark|ember|wonder)(?:-(\d+\.\d+))?(?:-(contributor))?$/.exec(specLower);
  if (!m) return null;
  return `muse-${m[1]}-${m[2] ?? MUSE_LATEST[m[1]]}${m[3] ? "-contributor" : ""}`;
}

/**
 * Resolve a user-chosen model spec to the canonical model id for an engine. Accepted forms:
 * tier aliases (`flash`/`pro` for DeepSeek engines, `spark`/`ember`/`wonder` for Muse, with
 * versioned Muse forms like `spark-1.2` or `spark-contributor`), full catalog ids
 * (`deepseek-v4-pro`, `muse-ember-1.1`), and provider-qualified ids (`deepseek:pro`,
 * `muse:muse-wonder-1.0`, `dsh:`/`claude:` also name the DeepSeek family). A spec from the other
 * model family is rejected with guidance instead of being sent to the wrong API.
 */
export function resolveWorkerModel(engine: Engine, spec?: string): string {
  const family = engineFamily(engine);
  const raw = (spec ?? "").trim();
  if (!raw) {
    return family === "muse" ? MUSE_MODEL_ALIASES.ember : engine === "claude" ? "deepseek-flash[1m]" : "deepseek-flash";
  }
  let qualified: "deepseek" | "muse" | null = null;
  let name = raw;
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const head = raw.slice(0, colon).toLowerCase();
    const fam = head === "muse" ? "muse" : head === "deepseek" || head === "dsh" || head === "claude" ? "deepseek" : null;
    if (fam) {
      qualified = fam;
      name = raw.slice(colon + 1);
    }
  }
  if (qualified && qualified !== family) {
    throw new Error(`Model "${raw}" targets ${qualified} models, but engine "${engine}" runs ${family} models. Use a ${family} model (or the matching engine) instead.`);
  }
  const lower = name.trim().toLowerCase();
  const isMuseSpec = lower.startsWith("muse-") || museAlias(lower) !== null;
  const isDeepseekSpec = lower.startsWith("deepseek-") || lower in DEEPSEEK_MODEL_ALIASES;
  if (family === "deepseek") {
    if (isMuseSpec) {
      throw new Error(`Model "${raw}" is a Muse model, but engine "${engine}" runs DeepSeek models. Use engine "muse" for Muse models, or a DeepSeek model (flash, pro, or a deepseek-* id).`);
    }
    const base = DEEPSEEK_MODEL_ALIASES[lower] ?? name.trim();
    if (engine === "claude") return lower in DEEPSEEK_MODEL_ALIASES ? `${base}[1m]` : base;
    return base.replace(/\[1m\]$/, "");
  }
  if (isDeepseekSpec) {
    throw new Error(`Model "${raw}" is a DeepSeek model, but engine "muse" runs Muse models. Use a DeepSeek engine (dsh/claude) for DeepSeek models, or a Muse model (spark, ember, wonder, or a muse-* id).`);
  }
  const resolved = museAlias(lower) ?? name.trim();
  if (!resolved.toLowerCase().startsWith("muse-")) {
    throw new Error(`Unknown Muse model "${raw}". Use spark, ember or wonder (versioned forms like spark-1.2 and spark-contributor work too), or a full muse-* model id — run \`muse exec --list-models\` for the catalog.`);
  }
  return resolved;
}

// Model ids as each DeepSeek engine names them. DSH routes deepseek-official straight to DeepSeek's API.
export function dshModelId(m?: string): string {
  return resolveWorkerModel("dsh", m);
}

export const MODELS: Record<string, string> = { flash: "deepseek-flash[1m]", pro: "deepseek-v4-pro[1m]" };

export function modelId(m?: string): string {
  return resolveWorkerModel("claude", m);
}

// DSH's DeepSeek route accepts off | low | high | max.
export function dshEffort(e: string): string {
  return ({ none: "off", minimal: "low", low: "low", medium: "high", high: "high", xhigh: "max", max: "max", ultra: "max" } as Record<string, string>)[e] ?? "max";
}

// Claude Code's --effort accepts low | medium | high | xhigh | max.
export function claudeEffort(e: string): string {
  if (e === "none" || e === "minimal") return "low";
  if (e === "ultra") return "max";
  return (EFFORT_TIERS as readonly string[]).includes(e) ? e : "max";
}

// Muse's --reasoning-effort accepts the full tier list as-is.
export function museEffort(e: string): string {
  return (EFFORT_TIERS as readonly string[]).includes(e) ? e : "max";
}

// Same settings as claude-deepseek.cmd (DeepSeek's Claude Code guide), set only for the worker process.
export function workerEnv(model: string, key: string): Record<string, string> {
  return {
    ...cleanEnv(),
    ANTHROPIC_BASE_URL: Deno.env.get("DS_WORKERS_BASE_URL") ?? "https://api.deepseek.com/anthropic",
    ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-flash",
    CLAUDE_CODE_SUBAGENT_MODEL: "deepseek-flash",
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: "786432",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

export function fmtMs(ms: number | undefined): string {
  if (ms === undefined || ms < 0) return "-";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

export function fmtTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

export function tailText(s: string, maxLines = 60, maxChars = 4000): string {
  let t = s.replace(/\r\n/g, "\n").trimEnd().split("\n").slice(-maxLines).join("\n");
  if (t.length > maxChars) t = "…" + t.slice(-maxChars);
  return t;
}

// Byte-level line-ending helpers, so files in any encoding (UTF-8, GBK, ...) pass through untouched.
export function isBinary(b: Uint8Array): boolean {
  for (let i = 0, n = Math.min(b.length, 8000); i < n; i++) if (b[i] === 0) return true;
  return false;
}

export function eolOf(b: Uint8Array): "crlf" | "lf" | null {
  for (let i = 0; i < b.length; i++) if (b[i] === 10) return i > 0 && b[i - 1] === 13 ? "crlf" : "lf";
  return null;
}

export function toLF(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let j = 0;
  for (let i = 0; i < b.length; i++) if (!(b[i] === 13 && b[i + 1] === 10)) out[j++] = b[i];
  return out.subarray(0, j);
}

export function withEol(b: Uint8Array, style: "crlf" | "lf" | null): Uint8Array {
  if (!style || isBinary(b)) return b;
  const lf = toLF(b);
  if (style === "lf") return lf;
  let n = 0;
  for (const x of lf) if (x === 10) n++;
  const out = new Uint8Array(lf.length + n);
  let j = 0;
  for (const x of lf) {
    if (x === 10) out[j++] = 13;
    out[j++] = x;
  }
  return out;
}

/** Hide credentials before showing something a CLI printed. */
export function redact(s: string): string {
  return s
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|hf_|npm_(?!config_)|xox[baprs]-|AIza|AKIA)[A-Za-z0-9_-]{8,}/g, "[hidden]")
    .replace(/\beyJ[\w-]{10,}(?:\.[\w-]+)*/g, "[hidden]")
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:\w+\s+)?)[^\s"',]+/gi, "$1[hidden]")
    .replace(/\b(bearer\s+)[^\s"',]+/gi, "$1[hidden]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[hidden]@")
    .replace(/((?:api[_-]?key|token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',]+/gi, "$1[hidden]");
}

export function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + `\n… [${s.length - n} more characters]` : s;
}
