// Runs, tasks and the worker scheduler. Each task is one headless agent process, working in its
// own git worktree on branch dsh/<run>/<task>, on the task's own engine (see server/engines.ts for
// the registry): DeepSeek Harness's `dsh --profile headless` (engine "dsh", the default when DSH is
// installed), `claude -p` against DeepSeek (engine "claude"), `muse exec` against Meta's Muse models
// (engine "muse"), declarative generic CLIs (codex, gemini, ...), or claude-api engines that reuse
// the Claude Code binary against another provider. Tasks in one run may mix engines.

import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { type AcceptanceInput, type Evidence, assertUnchanged, decision, runChecks, validateChecks } from "./acceptance.ts";
import { runAcp } from "./acp.ts";
import { agyInput, agyParser, agyWorkerArgs } from "./antigravity.ts";
import { stepfunParser, stepfunWorkerArgs, stepfunWorkerEnv } from "./stepfun.ts";
import { mathActive, shutdownMath } from "./mathematics.ts";
import { cancelCloud, type CloudTask, cloudProvider, followCloud, pollCloud, startCloud, validateCloud, type Ticket } from "./cloud.ts";
import { applyCloudPatch, checkPatchBase, cloudPrompt, destination } from "./cloud-task.ts";
import { invalidateQuota, preflight, quotaFor, type QuotaPolicy } from "./quota.ts";
import { type Assignment, core, MAX_TASK_WEIGHT, type Pin, type Plan, type Policy, type Risk } from "./core.ts";
import { capture, complete, lessonStore, type LessonQuery, type Outcome, type Prior,
  recall, type Recovery, recoveryPlan, type Retrospective, type Strategy, streak, summarize } from "./experience.ts";
import { basename, dirname } from "node:path";
import {
  claudeApiEnv,
  claudeApiKey,
  type EngineSpec,
  engineEffortValue,
  findEngineBinary,
  getEngine,
  knownEngineIds,
  maxWorkerDepth,
  nestedAllowed,
  pickDefaultEngine,
  qoderWorkerArgs,
  qoderWorkerEnv,
  requireEngineBinary,
  resolveEngineModel,
  workerDepth,
} from "./engines.ts";
import { explainRun, explainTask, type Words } from "./explain.ts";
import { RunHistory, taskRoute, type HistoryItem } from "./history.ts";
import { tokenCount, type Usage, usageCounts, usageSummary } from "./usage.ts";
import { GROUP_SIZE, pageTasks, type PanelQuery } from "./panel-query.ts";
import * as G from "./git.ts";
import { canArchive, checkStudyBase, checkStudyTree, exportStudy, progress as studyProgress, recordStudyStage,
  type Study, studyContext, studyTargets, type Summary, validateStudyBatch } from "./study.ts";
import {
  cleanEnv,
  clampTimeout,
  clip,
  claudeEffort,
  deepseekKey,
  dshEffort,
  EFFORT_TIERS,
  type Engine,
  STATE_HOME,
  ensureDir,
  envDefaultEffort,
  envDefaultModel,
  envDefaultSandbox,
  eolOf,
  exec,
  exists,
  findClaude,
  findDsh,
  findMuse,
  fmtMs,
  fmtTokens,
  scopeMatcher,
  isBinary,
  IS_WIN,
  join,
  killTree,
  log,
  museEffort,
  Mutex,
  Pipes,
  positiveEnvInt,
  redact,
  resolveWorkerModel,
  sandboxOn,
  SEP,
  type SandboxSetting,
  shellArgs,
  stopGroup,
  Tail,
  tailText,
  toLF,
  withEol,
  workerEnv,
  workerCommand,
} from "./util.ts";

const MCP_ENTRY = fileURLToPath(new URL("./main.ts", import.meta.url));
const mutations = new Mutex(); // serialize public mutations across await boundaries, never wait/status or worker execution
let stopping = false;

export type TaskState = "queued" | "preparing" | "running" | "finishing" | "done" | "failed" | "cancelled" | "timeout" | "interrupted" | "blocked";
const TERMINAL = new Set<TaskState>(["done", "failed", "cancelled", "timeout", "interrupted", "blocked"]);
const ACTIVE = new Set<TaskState>(["preparing", "running", "finishing"]);

interface Attempt {
  quotaAtStart?: string;
  remote?: Omit<Ticket, "output">;
  observedEffort?: string;
  permissionsDenied?: number;
  resumed?: boolean;
  engine?: string;
  requestedModel?: string;
  requestedEffort?: string;
  feedback?: string;
  n: number;
  startedAt: number;
  endedAt?: number;
  sessionId?: string;
  model?: string;
  exitCode?: number;
  resultText?: string;
  isError?: boolean;
  subtype?: string;
  turns?: number;
  usage?: Usage;
  /** The end of what a failed worker printed to stderr, without credentials. */
  stderr?: string;
}

interface CheckResult {
  ok: boolean;
  code: number;
  ms: number;
  tail: string;
  file: string;
  command: string;
}

interface WorkerSettings {
  model: string;
  effort: string;
  /** Sandbox override for the next launch: "on"/"off", or null/absent = follow the permission mode. */
  sandbox?: SandboxSetting | null;
}

interface PanelSettings extends WorkerSettings {
  revision: string;
}

export interface Conversation {
  thread: string;
  projectId?: string;
  projectTask?: string;
  parent?: string;
  text: string;
  agent: string;
  mode: "ask" | "reply" | "handoff" | "room";
  quoted?: string;
  sharedMemory?: boolean;
}

export interface Task extends Assignment {
  conversation?: Conversation;
  steps?: {at:number; attempt:number; tool:string; count:number}[];
  nextFeedback?: string;
  measurement?: Summary;
  queuedAt?: number;
  finishedAt?: number;
  outcomes?: Outcome[];
  strategy?: Strategy;
  recoveryHash?: string;
  prior?: Prior;
  auditFor?: { head: string; snapshot: string };
  cloud?: CloudTask;
  cloudFeedback?: string;
  originalBase?: string;
  pins?: Pin[];
  verdict?: string;
  waitingFor?: string;
  prepared?: boolean;
  refreshInputs?: boolean;
  id: string;
  title: string;
  prompt: string;
  files: string[];
  verify?: string;
  context?: string;
  engine: Engine;
  model: string;
  effort: string;
  /** Explicit sandbox override ("on"/"off"); undefined follows the run permission mode. */
  sandbox?: SandboxSetting;
  panelSettingsRevision?: string;
  maxTurns?: number;
  timeoutMin: number;
  branch: string;
  worktree: string;
  baseSha: string;
  state: TaskState;
  attempts: Attempt[];
  sessionId?: string;
  progress: { turns: number; tools: number; last?: string; lastText?: string; at?: number; msgId?: string };
  pendingInput?: string;
  resume?: boolean;
  headSha?: string;
  changed?: string[];
  outOfScope?: string[];
  diffStat?: string;
  patchFile?: string;
  verifyResult?: CheckResult;
  error?: string;
  seen?: boolean;
  merged?: boolean;
  landed?: boolean;
  pid?: number;
  cancelRequested?: boolean;
  timedOut?: boolean;
  /** True when this launch hands the worker the harness MCP tools so it can dispatch sub-workers. */
  nestedHarness?: boolean;
}

interface Integration {
  acceptance?: Evidence;
  branch: string;
  worktree: string;
  merged: string[];
  headSha?: string;
  checkedSha?: string;
  checkedInputs?: string;
  conflict?: { taskId: string; files: string[] };
  verifyResult?: CheckResult;
}

export interface Run extends Policy {
  study?: Study;
  risk?: Risk;
  retrospective?: Retrospective;
  lessonVersion?: string;
  quotaPolicy?: QuotaPolicy;
  id: string;
  repo: string;
  createdAt: number;
  baseSha: string;
  baseLabel: string;
  context?: string;
  verify?: string;
  setup?: string;
  link: string[];
  allowedTools: string[];
  permissionMode: string;
  /** Run-level sandbox default ("on"/"off") inherited by tasks that don't override it. */
  sandbox?: SandboxSetting;
  maxParallel: number;
  tasks: Task[];
  integration?: Integration;
  landedSha?: string;
  cleaned?: boolean;
  owner?: number; // pid of the harness server driving the run's workers
  engine?: Engine;
}

const GLOBAL_MAX = positiveEnvInt("DS_WORKERS_MAX_PARALLEL", 12);
const VERIFY_TIMEOUT_MS = positiveEnvInt("DS_WORKERS_VERIFY_TIMEOUT_MIN", 15) * 60_000;
const runs = new Map<string, Run>();
const procs = new Map<string, Deno.ChildProcess>();
const controllers = new Map<Task, AbortController>();
const inFlight = new Set<Promise<void>>();
const repoLocks = new Map<string, Mutex>();
const listeners = new Set<() => void>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const unfinished = (run: Run) => run.tasks.some((t) => !TERMINAL.has(t.state));
const history = new RunHistory(join(STATE_HOME, "runs"), unfinished);
export interface TaskEvent {
  id: string;
  at: string;
  runId: string;
  taskId: string;
  attempt: number;
  engine: string;
  state: TaskState;
}
const observers = new Set<(event: TaskEvent) => void>();
export function onTaskEvent(observer: (event: TaskEvent) => void) {
  observers.add(observer);
  return () => observers.delete(observer);
}
function publish(run: Run, task: Task) {
  if (!observers.size) return;
  const event = { id: crypto.randomUUID(), at: new Date().toISOString(), runId: run.id, taskId: task.id,
    attempt: task.attempts.length, engine: task.engine, state: task.state };
  for (const observer of observers) {
    try { observer(event); } catch { log("Task notification failed", run.id, task.id); }
  }
}
export function hasActiveRuns() {
  return mathActive() || inFlight.size > 0 || [...runs.values()].some((r) => r.tasks.some((t) => !TERMINAL.has(t.state)));
}

// Each connected MCP client has an independent cursor. Keep it in memory only,
// bounded per task. A reconnect can always recover an earlier result by id.
const readers = new WeakMap<Task, Set<string>>();
function hasRead(t: Task, client?: string) {
  return client ? readers.get(t)?.has(client) : t.seen;
}
function acknowledge(t: Task, client?: string) {
  if (!client) { t.seen = true; return; }
  const ids = readers.get(t) ?? new Set<string>();
  if (ids.size >= 128) ids.delete(ids.values().next().value!);
  ids.add(client);
  readers.set(t, ids);
}

const runDir = (id: string) => join(STATE_HOME, "runs", id);
const wtDir = (id: string) => join(STATE_HOME, "wt", id);

function repoLock(repo: string): Mutex {
  const k = repo.toLowerCase();
  if (!repoLocks.has(k)) repoLocks.set(k, new Mutex());
  return repoLocks.get(k)!;
}

function notify() {
  for (const l of [...listeners]) l();
}

function save(run: Run, now: boolean | "dispatch" = false) {
  const write = () => {
    if (!now) saveTimers.delete(run.id);
    if (run.cleaned && !runs.has(run.id)) return;
    try {
      if (run.workflow && run.tasks.every((t) => TERMINAL.has(t.state))) complete(run);
      else run.retrospective = undefined;
      const path = join(runDir(run.id), "run.json");
      const tmp = `${path}.${Deno.pid}.${crypto.randomUUID().slice(0, 6)}.tmp`;
      const payload = JSON.stringify(run, null, 1);
      Deno.writeTextFileSync(tmp, payload, { mode: 0o600, createNew: true });
      let lastErr: unknown;
      for (let attempt = 0; attempt < (IS_WIN ? 4 : 1); attempt++) {
        try {
          Deno.renameSync(tmp, path);
          lastErr = undefined;
          break;
        } catch (err) {
          lastErr = err;
          if (IS_WIN && attempt < 3) {
            const end = Date.now() + 25 * (attempt + 1);
            while (Date.now() < end) { /* short backoff for Windows AV/reader lock */ }
          }
        }
      }
      if (lastErr) {
        try { Deno.removeSync(tmp); } catch { /* ignore */ }
        throw lastErr;
      }
    } catch (e) {
      log("save failed", run.id, String(e));
      if (now === "dispatch") {
        throw new Error(`Could not save run ${run.id} to run.json. No new workers started. Check disk space and write access.`, { cause: e });
      }
    }
  };
  if (now) {
    // A failed append must leave the original run's pending progress write intact.
    write();
    clearTimeout(saveTimers.get(run.id));
    saveTimers.delete(run.id);
  } else if (!saveTimers.has(run.id)) saveTimers.set(run.id, setTimeout(write, 1000));
}

// Several harness servers can share the state folder (Claude Code and DeepSeek Harness side by side).
// A run whose owner server is still alive belongs to that server; this one leaves it alone.
async function ownerAlive(pid: number | undefined): Promise<boolean> {
  if (!pid || pid === Deno.pid) return false;
  if (!IS_WIN) {
    try {
      // Signal 0 is the existence probe: it delivers nothing. (SIGCONT would resume a stopped
      // owner process as a side effect of merely checking on it.)
      Deno.kill(pid, 0);
    } catch {
      return false;
    }
    // After a crash or reboot the pid can belong to an unrelated program, which would keep the run
    // locked for as long as that program lives. Only a Deno process can be a harness server.
    const ps = await exec("ps", ["-p", String(pid), "-o", "comm="]).catch(() => null);
    const name = ps?.stdout.trim().split("/").at(-1)?.toLowerCase();
    return !name || name.includes("deno") || name === basename(Deno.execPath()).toLowerCase().slice(0, 15);
  }
  const r = await exec("tasklist", ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"]);
  return new RegExp(`^"deno\\.exe","${pid}"`, "im").test(r.stdout);
}

// Returns false when the run is driven by another live harness server.
async function adopt(run: Run): Promise<boolean> {
  const active = run.tasks.some((t) => !TERMINAL.has(t.state));
  if (active && (await ownerAlive(run.owner))) return false;
  let changed = false;
  for (const t of run.tasks) {
    if (!TERMINAL.has(t.state)) {
      t.state = "interrupted";
      publish(run, t);
      t.error = "The harness restarted while this task was queued or running. Use retry to continue it.";
      const last = t.attempts.at(-1);
      if (last) last.endedAt ??= t.progress.at ?? last.startedAt; // or its clock would run on forever
      if (run.workflow) {
        t.finishedAt = Date.now();
        capture(t, t.attempts.length, t.queuedAt ?? Date.now(), 0);
      }
      t.pid = undefined;
      changed = true;
    }
  }
  runs.set(run.id, run);
  if (changed) save(run, true);
  return true;
}

export async function loadRuns() {
  ensureDir(join(STATE_HOME, "runs"));
  // Completed runs stay on disk until a command needs them. Only abandoned
  // work needs recovery, and another host may have finished it in the meantime.
  for (const item of knownRuns()) {
    if (!item.active || runs.has(item.id)) continue;
    try {
      const run = item.read();
      if (run && unfinished(run)) await adopt(run);
    } catch { /* not a run */ }
  }
}

export async function shutdown() {
  stopping = true;
  clearInterval(stopWatch);
  stopWatch = undefined;
  const stoppingWorkers: Promise<void>[] = [];
  for (const run of runs.values()) {
    let changed = false;
    for (const t of run.tasks) {
      if (run.owner === Deno.pid && !TERMINAL.has(t.state)) {
        t.cancelRequested = true;
        changed = true;
        if (t.state === "queued") {
          t.state = "cancelled";
          publish(run, t);
        }
        controllers.get(t)?.abort();
        stoppingWorkers.push(killTree(t.pid));
      }
    }
    if (run.owner === Deno.pid && (changed || saveTimers.has(run.id))) save(run, true);
  }
  await Promise.allSettled(stoppingWorkers);
  await Promise.allSettled(inFlight);
  await shutdownMath();
  notify();
}

async function getRun(id: string): Promise<Run> {
  if (!/^[a-z0-9_-]{1,80}$/i.test(id)) throw new Error("Invalid run id");
  const r = runs.get(id);
  // Finished runs may have been retried by a different host since our last read.
  if (r && (saveTimers.has(id) || r.tasks.some((t) => !TERMINAL.has(t.state)))) return r;
  let disk: Run;
  try {
    disk = JSON.parse(Deno.readTextFileSync(join(runDir(id), "run.json")));
  } catch {
    throw new Error(`Unknown run ${id}. Call status without runId to list runs.`);
  }
  // Acknowledging a finished task is local to this session. Disk reloads must
  // still pick up retries by other hosts, without replaying unchanged batches.
  if (r) {
    const record = (v: Run) => JSON.stringify(v, (key, value) => key === "seen" ? undefined : value);
    if (record(r) === record(disk)) return r;
  }
  if (!(await adopt(disk))) {
    throw new Error(`Run ${id} is being driven by another harness server (pid ${disk.owner}), for example in another app. Use it there, or wait until its tasks finish.`);
  }
  return disk;
}

function getTask(run: Run, id: string): Task {
  const t = run.tasks.find((x) => x.id === id);
  if (!t) throw new Error(`Run ${run.id} has no task ${id}. Tasks: ${run.tasks.map((x) => x.id).join(", ")}`);
  return t;
}

// The panel can belong to another process. Exchange settings in a separate file so neither
// process overwrites the worker's progress in run.json. A revision applies at most once.
const panelSettingsPath = (runId: string, taskId: string) => join(runDir(runId), `${taskId}.settings.json`);

// Settings and cross-host stop notes are sparse, even with 1,024 workers.
// One listing per refresh avoids a failed file open for every missing note.
function noteOwners(run: Run, suffix: string) {
  const ids = new Set<string>();
  try {
    for (const e of Deno.readDirSync(runDir(run.id))) {
      if (e.isFile && e.name.endsWith(suffix)) ids.add(e.name.slice(0, -suffix.length));
    }
  } catch { return undefined; } // Fall back to individual reads.
  return ids;
}

function pendingPanelSettings(run: Run, task: Task): PanelSettings | undefined {
  try {
    const settings = JSON.parse(Deno.readTextFileSync(panelSettingsPath(run.id, task.id))) as PanelSettings;
    if (settings.revision !== task.panelSettingsRevision) return settings;
  } catch { /* no settings to apply */ }
}

/** Panel vocabulary for a task's sandbox: the explicit override, or "default" (follow permissionMode). */
function sandboxVocab(s?: string | null): string {
  return s === "on" || s === "off" ? s : "default";
}

function applyPanelSettings(run: Run, task: Task): boolean {
  const settings = pendingPanelSettings(run, task);
  if (!settings) return false;
  // Settings files written before the sandbox column existed have no sandbox key: keep the task's
  // own override instead of clearing it, so a model-only change can't silently re-enable the sandbox.
  const nextSandbox: SandboxSetting | undefined = "sandbox" in settings
    ? settings.sandbox === "on" || settings.sandbox === "off" ? settings.sandbox : undefined
    : task.sandbox;
  const changed = task.model !== settings.model || task.effort !== settings.effort || task.sandbox !== nextSandbox;
  task.model = settings.model;
  task.effort = settings.effort;
  task.sandbox = nextSandbox;
  task.panelSettingsRevision = settings.revision;
  return changed;
}

// ---- stopping and retrying from the panel ----

/**
 * Whether a person can sensibly send this task back from the panel. Studies have their own page,
 * cloud work needs a fresh authorization, and a task whose inputs failed has to wait for them.
 */
function panelRetryable(run: Run, t: Task): boolean {
  return !run.cleaned && !run.study && !t.auditFor && !t.cloud && !t.landed &&
    ["failed", "timeout", "interrupted", "cancelled", "blocked"].includes(t.state) &&
    (t.dependsOn ?? []).every((id) => run.tasks.find((x) => x.id === id)?.state === "done");
}

// The server showing the panel is often not the one running the workers. Leave the owner a note
// saying which queueing it is about, so a late note can never stop a later retry.
const stopKey = (t: Task) => String(t.queuedAt ?? 0);
const stopNote = (runId: string, taskId: string) => join(runDir(runId), `${taskId}.stop`);
let stopWatch: ReturnType<typeof setInterval> | undefined;
let stopScan = false;

function watchStopNotes() {
  const active = [...runs.values()].some((r) => r.owner === Deno.pid && r.tasks.some((t) => !TERMINAL.has(t.state)));
  if (active && stopWatch === undefined) stopWatch = setInterval(() => void readStopNotes(), 1000);
  if (!active && stopWatch !== undefined) {
    clearInterval(stopWatch);
    stopWatch = undefined;
  }
}

async function readStopNotes() {
  if (stopScan) return;
  stopScan = true;
  try {
    for (const run of [...runs.values()]) {
      if (run.owner !== Deno.pid || !run.tasks.some((t) => !TERMINAL.has(t.state))) continue;
      const notes = noteOwners(run, ".stop");
      if (notes?.size === 0) continue;
      const hit: string[] = [];
      for (const t of run.tasks) {
        if (TERMINAL.has(t.state) || (notes && !notes.has(t.id))) continue;
        let key: string;
        try {
          key = Deno.readTextFileSync(stopNote(run.id, t.id));
          Deno.removeSync(stopNote(run.id, t.id));
        } catch {
          continue;
        }
        if (key === stopKey(t)) hit.push(t.id);
      }
      if (hit.length) await cancel({ runId: run.id, taskIds: hit });
    }
  } catch (e) {
    log("could not read stop notes", String(e));
  } finally {
    stopScan = false;
  }
}

/** Stop one task, or every unfinished task of a run, whichever server is running it. */
export async function stopFromPanel(runId: string, taskId?: string, guard?: () => void): Promise<{ stopped: string[] }> {
  if (!/^[a-z0-9_-]{1,80}$/i.test(runId)) throw new Error("Invalid run id");
  let run = runs.get(runId);
  const mine = run?.owner === Deno.pid && unfinished(run);
  if (!mine) {
    try {
      run = JSON.parse(Deno.readTextFileSync(join(runDir(runId), "run.json"))) as Run;
    } catch {
      throw new Error(`Unknown run ${runId}.`);
    }
  }
  const tasks = (taskId ? [getTask(run!, taskId)] : run!.tasks).filter((t) => !TERMINAL.has(t.state));
  const ids = tasks.map((t) => t.id);
  if (!ids.length) return { stopped: [] };
  if (mine) await mutations.run(() => doCancel({ runId, taskIds: ids }, guard));
  else if (await ownerAlive(run!.owner)) {
    guard?.();
    for (const t of tasks) Deno.writeTextFileSync(stopNote(runId, t.id), stopKey(t), { mode: 0o600 });
  } else await getRun(runId); // the owner is gone: taking the run over marks its tasks as interrupted
  return { stopped: ids };
}

// Bot confirmations never approve a pending settings change or a sandbox opt-out.
export function botRetryable(run: Run, task: Task) {
  return panelRetryable(run, task) && !task.merged && exists(run.repo) &&
    (run.workflow === "advisory" || streak(task) < 2) &&
    sandboxOn(run.permissionMode, task.sandbox) && !pendingPanelSettings(run, task) &&
    !hasActiveDownstream(run, task.id) &&
    !(unfinished(run) && run.owner !== Deno.pid);
}

export async function retryFromPanel(runId: string, taskId: string, feedback: string, evidence?: string, guard?: () => void) {
  const run = await getRun(runId);
  if (!panelRetryable(run, getTask(run, taskId))) throw new Error("Retry this task through the assistant.");
  const recovery = evidence?.trim() ? { evidence, change: feedback } : undefined;
  await mutations.run(() => doRetry({ runId, taskId, feedback, recovery }, guard));
}

export function setPanelWorkerSettings(
  runId: string,
  taskId: string,
  settings: WorkerSettings,
): { settings: WorkerSettings } | { status: 400 | 404 | 409; error: string } {
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(runId) || !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(taskId)) {
    return { status: 400, error: "任务标识无效。" };
  }
  if (!EFFORTS.has(settings.effort)) {
    return { status: 400, error: "推理档位无效。" };
  }
  let run: Run;
  try {
    run = JSON.parse(Deno.readTextFileSync(join(runDir(runId), "run.json")));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return { status: 404, error: "找不到这次任务。" };
    if (e instanceof SyntaxError) return { status: 409, error: "任务状态正在更新，请重试。" };
    throw e;
  }
  const task = run.tasks.find((item) => item.id === taskId);
  if (!task || run.cleaned) return { status: 404, error: "找不到这个工人，任务可能已清理。" };
  if (task.conversation) return { status: 409, error: "请在会话中心选择其他工人继续，原对话的设置会保留。" };
  let model: string;
  try {
    model = resolveEngineModel(task.engine, settings.model);
  } catch {
    return { status: 400, error: "请选择与本任务引擎匹配的模型。" };
  }
  if (settings.sandbox !== undefined && settings.sandbox !== null && settings.sandbox !== "on" && settings.sandbox !== "off") {
    return { status: 400, error: "沙箱设置无效，请选择跟随默认、开启或关闭。" };
  }
  if (run.study && settings.sandbox === "off") return { status: 400, error: "研究任务需要开启沙箱。" };
  const normalized: WorkerSettings = { model, effort: settings.effort, sandbox: run.study ? "on" : settings.sandbox ?? null };
  const current = pendingPanelSettings(run, task) ?? task;
  const currentSandbox = "sandbox" in current ? sandboxVocab(current.sandbox) : sandboxVocab(task.sandbox);
  if (current.model === model && current.effort === settings.effort && currentSandbox === sandboxVocab(normalized.sandbox)) return { settings: normalized };
  const revision = crypto.randomUUID();
  const destination = panelSettingsPath(runId, taskId);
  const temp = `${destination}.${revision}.tmp`;
  try {
    Deno.writeTextFileSync(temp, JSON.stringify({ ...normalized, revision }), { createNew: true, mode: 0o600 });
    Deno.renameSync(temp, destination);
  } catch (e) {
    if (exists(temp)) Deno.removeSync(temp);
    if (e instanceof Deno.errors.NotFound) return { status: 404, error: "任务已清理。" };
    throw e;
  }
  return { settings: normalized };
}

function newRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  for (let i = 0; i < 8; i++) {
    const id = `${stamp}-${crypto.randomUUID().replaceAll("-", "").slice(0, 6)}`;
    if (!exists(runDir(id)) && !runs.has(id)) return id;
  }
  return `${stamp}-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

// ---------- worker configuration ----------

const DEFAULT_ALLOWED = [
  "Read", "Glob", "Grep", "Edit", "Write", "NotebookEdit", "TodoWrite", "Task", "Skill",
  "Bash(git status)", "Bash(git status *)", "Bash(git diff *)", "Bash(git diff)", "Bash(git log *)", "Bash(git show *)",
  "Bash(git ls-files *)", "Bash(git grep *)", "Bash(git rm *)", "Bash(git mv *)", "Bash(git add *)",
  "Bash(ls)", "Bash(ls *)", "Bash(pwd)", "Bash(cd *)", "Bash(cat *)", "Bash(head *)", "Bash(tail *)", "Bash(wc *)",
  "Bash(echo *)", "Bash(mkdir *)", "Bash(touch *)", "Bash(find *)", "Bash(grep *)", "Bash(rg *)", "Bash(sort *)",
  "Bash(diff *)", "Bash(which *)", "Bash(sed -n *)",
  "Bash(deno *)", "Bash(node *)", "Bash(npm *)", "Bash(npx *)", "Bash(pnpm *)", "Bash(yarn *)", "Bash(bun *)", "Bash(tsc *)",
  "Bash(python *)", "Bash(python3 *)", "Bash(py *)", "Bash(pytest *)", "Bash(uv *)",
  "Bash(cargo *)", "Bash(go *)", "Bash(dotnet *)", "Bash(make *)", "Bash(cmake *)", "Bash(mvn *)", "Bash(gradle *)",
  "Bash(./gradlew *)", "Bash(java *)", "Bash(javac *)", "Bash(rustc *)", "Bash(gcc *)", "Bash(g++ *)", "Bash(clang *)",
];

const DEFAULT_DENIED = [
  "Bash(git commit *)", "Bash(git push *)", "Bash(git merge *)", "Bash(git rebase *)", "Bash(git checkout *)",
  "Bash(git switch *)", "Bash(git reset *)", "Bash(git stash *)", "Bash(git worktree *)", "Bash(git clean *)",
  "Bash(git branch *)", "Bash(git restore *)", "Bash(git cherry-pick *)",
  "EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "SendMessage",
  "ListAgents", "Workflow", "WebSearch",
];

function systemPrompt(run: Run, t: Task): string {
  const scope = t.files.length ? t.files.join(", ") : "whatever the task needs";
  const links = run.link.length
    ? `\n- These paths are shared links into the main checkout: ${run.link.join(", ")}. Treat them as read-only: never delete, reinstall or modify them.`
    : "";
  const spec = getEngine(t.engine);
  const label = spec?.label ?? t.engine;
  return [
    `You are worker "${t.id}" on a parallel team coordinated by DeepSeek Harness. Other workers are changing other parts of the same project at the same time, each in its own git worktree. An orchestrator reviews and merges everyone's work afterwards.`,
    `Rules:`,
    `- Your working directory ${t.worktree} is your own git worktree (branch ${t.branch}). Read and edit files only inside it.`,
    ...(reportOnly(t) ? ["- Report-only assignment. Do not edit files or delegate work."] : []),
    `- Your scope: ${scope}. Change files outside it only when the task cannot be done otherwise, keep such changes minimal, and list them in your report.`,
    `- Do not commit, push, merge, rebase, switch branches, reset or stash. The harness commits your work when you finish.`,
    t.conversation
      ? `- If user input is essential, finish your report with a single line QUESTION: followed by the question. You may append up to four lines starting with OPTION: for suggested replies. Never ask for secrets or permission to bypass a restriction.`
      : `- Nobody can answer questions while you work. When something is unclear, pick the most reasonable option, note the assumption, and keep going.`,
    ...(t.nestedHarness
      ? [
        `- The harness MCP tools are available to you (mcp__harness__*: dispatch, wait, status, result, retry, cancel, integrate, land, cleanup, engines), so you can dispatch sub-workers of your own. You MAY dispatch sub-workers only for a sub-part of this task that itself splits into 3+ independent parts that can run in parallel in separate worktrees (a depth limit applies: DS_WORKERS_DEPTH / DS_WORKERS_MAX_DEPTH). Otherwise work directly. At the depth limit you must work directly. The parent orchestrator reviews and merges your work afterwards.`,
      ]
      : []),
    t.engine === "dsh"
      ? sandboxOn(run.permissionMode, t.sandbox)
        ? `- A sandbox lets you write only inside this worktree and a private temp folder, and it blocks named pipes, so some test runners (for example \`deno test\`) crash inside it. Nobody can approve sandbox escalation, so do not request it. If a check cannot run in the sandbox, verify another way (type-check, run the code directly) and say so in your report.${links}`
        : `- You run with no sandbox (full access). Stay inside this worktree anyway: the orchestrator merges only the changes here, and anything you change elsewhere is lost.${links}`
      : t.engine === "muse"
      ? sandboxOn(run.permissionMode, t.sandbox)
        ? `- You run headless under Muse Code with approvals disabled and its sandbox on, gated to this worktree; web tools and delegation are disabled, so work only with local files and commands. If a check cannot run under the sandbox (it restricts paths and network), verify another way (type-check, run the code directly) and say so in your report.${links}`
        : `- You run headless under Muse Code with approvals disabled and its shell sandbox disabled, gated to this worktree; web tools and delegation are disabled, so work only with local files and commands. Shell commands run unsandboxed — run your checks yourself, but keep every command inside this worktree.${links}`
      : t.engine === "qoder" || t.engine === "qoder-acp"
      ? `- Qoder has ${reportOnly(t) ? "read-only" : "read and edit"} file tools. Do not use a shell, MCP or other agents. Report any checks that require the orchestrator to run commands.${links}`
      : t.engine === "stepfun" || t.engine === "antigravity"
      ? `- Use only the file tools available in this worktree. Do not request extra permissions or delegate work. Report any checks the orchestrator needs to run.${links}`
      : spec?.kind === "acp"
      ? `- Your ACP agent controls its own sandbox. No terminal or filesystem is provided by the client. Stay inside this worktree.${links}`
      : spec?.kind === "generic"
      ? sandboxOn(run.permissionMode, t.sandbox)
        ? `- You run headless under ${label}, gated to this worktree by its sandbox. Stay inside this worktree. If a check cannot run under the sandbox (it restricts paths and network), verify another way (type-check, run the code directly) and say so in your report.${links}`
        : `- You run headless under ${label} with its sandbox disabled. Stay inside this worktree anyway: the orchestrator merges only the changes here, and anything you change elsewhere is lost.${links}`
      : t.sandbox === "off"
      ? `- You run with permissions bypassed: shell commands are not limited to an allow list. Keep every command inside this worktree anyway.${links}`
      : `- Shell commands outside the allowed list are denied automatically. If one is denied, use another way instead of retrying it.${links}`,
    t.verify
      ? `- When you finish, the orchestrator runs \`${t.verify}\` in your worktree${t.engine === "claude" || spec?.kind === "claude-api" ? "" : " outside the sandbox"}. Run it yourself first and fix what fails.`
      : `- Check your work before finishing (run the project's tests or build when there are any).`,
    `- End with a short report: files changed, how you verified, assumptions, anything left undone.`,
  ].join("\n");
}

function taskPrompt(t: Task): string {
  const parts = [`# Task ${t.id}: ${t.title}`, "", t.prompt.trim()];
  if (t.prior && !t.cloud) parts.push("", "## Project lessons (advisory)", t.prior.advice);
  if (t.context?.trim()) parts.push("", "## Shared context (the same for every worker)", t.context.trim());
  if (t.files.length) parts.push("", "## Files you own", ...t.files.map((f) => `- ${f}`));
  if (t.verify) parts.push("", "## Check", `\`${t.verify}\` must pass in your worktree.`);
  return parts.join("\n");
}

function describeTool(t: Task, name: string, input: Record<string, unknown>): string {
  const rel = (p: unknown) => {
    const s = String(p ?? "");
    return s.toLowerCase().startsWith(t.worktree.toLowerCase()) ? s.slice(t.worktree.length + 1) : s;
  };
  if (input?.file_path) return `${name} ${rel(input.file_path)}`;
  if (input?.command) {
    // Show commands relative to the worktree: workers often cd into their absolute path first.
    let cmd = String(input.command);
    for (const p of [t.worktree, t.worktree.replace(/\\/g, "/")]) cmd = cmd.split(`"${p}"`).join(".").split(p).join(".");
    return `${name}: ${cmd.replace(/\s+/g, " ").slice(0, 70)}`;
  }
  if (input?.pattern) return `${name} ${String(input.pattern).slice(0, 60)}`;
  if (name === "Task" && input?.description) return `Task: ${String(input.description).slice(0, 60)}`;
  return name;
}

// deno-lint-ignore no-explicit-any
function parseEvent(line: string): Record<string, any> | null {
  try {
    const e = JSON.parse(line);
    return e && typeof e === "object" ? e : null;
  } catch {
    return null; // stray log lines share stdout with the event stream
  }
}

// Qoder shares the Claude stream envelope. Its result can signal failure by
// subtype alone. https://docs.qoder.com/cli/sdk/references-typescript
function onClaudeEvent(t: Task, a: Attempt, line: string) {
  const e = parseEvent(line);
  if (!e) return;
  t.progress.at = Date.now();
  if (e.type === "system" && e.subtype === "init") {
    t.sessionId = a.sessionId = e.session_id;
    a.model = e.model;
  } else if (e.type === "assistant" && e.message) {
    if (e.message.id && e.message.id !== t.progress.msgId) {
      t.progress.msgId = e.message.id;
      t.progress.turns++;
    }
    for (const c of e.message.content ?? []) {
      if (c.type === "tool_use") {
        t.progress.tools++;
        t.progress.last = describeTool(t, c.name, c.input);
      } else if (c.type === "text" && c.text?.trim()) t.progress.lastText = c.text.trim().replace(/\s+/g, " ").slice(0, 160);
    }
  } else if (e.type === "result") {
    const qoder = t.engine === "qoder";
    const errors = qoder && Array.isArray(e.errors) ? e.errors.filter((v: unknown) => typeof v === "string").join("\n") : "";
    a.resultText = qoder ? (typeof e.result === "string" && e.result ? e.result : redact(errors)) : e.result ?? "";
    a.isError = !!e.is_error || (qoder && e.subtype !== "success");
    a.subtype = e.subtype;
    a.turns = e.num_turns;
    a.usage = {
      input: tokenCount(e.usage?.input_tokens) + tokenCount(e.usage?.cache_creation_input_tokens) + tokenCount(e.usage?.cache_read_input_tokens),
      output: tokenCount(e.usage?.output_tokens),
      cacheRead: tokenCount(e.usage?.cache_read_input_tokens),
    };
    if (e.session_id) t.sessionId = a.sessionId = e.session_id;
  }
}

// `dsh --profile headless --json`: session, status (turn/step phases with usage), thinking, text,
// tool_call, tool_result, final, error.
function onDshEvent(t: Task, a: Attempt, line: string) {
  const e = parseEvent(line);
  if (!e) return;
  t.progress.at = Date.now();
  if (e.type === "session") {
    t.sessionId = a.sessionId = e.sessionId;
  } else if (e.type === "status") {
    if (e.phase === "step_start") a.turns = t.progress.turns = (a.turns ?? 0) + 1;
    else if (e.phase === "step_end" && e.usage) {
      const u = (a.usage ??= { input: 0, output: 0, cacheRead: 0 });
      u.input += tokenCount(e.usage.inputTokens) + tokenCount(e.usage.cacheReadTokens) + tokenCount(e.usage.cacheWriteTokens);
      u.output += tokenCount(e.usage.outputTokens);
      u.cacheRead += tokenCount(e.usage.cacheReadTokens);
    } else if (e.phase === "turn_end") {
      a.subtype = e.reason?.kind ?? "unknown";
      a.isError = a.subtype !== "completed";
    }
  } else if (e.type === "tool_call") {
    t.progress.tools++;
    t.progress.last = describeTool(t, e.tool, e.input ?? {});
  } else if (e.type === "text" && e.text?.trim()) {
    t.progress.lastText = e.text.trim().replace(/\s+/g, " ").slice(0, 160);
  } else if (e.type === "final") {
    a.resultText = e.text ?? "";
  } else if (e.type === "error") {
    a.isError = true;
    a.subtype = e.code ?? "error";
    a.resultText = e.message ?? JSON.stringify(e);
  }
}

// `muse exec --json`: every record carries a payload envelope (payload_type + payload) on a
// session stream. Text arrives as run.output.delta chunks with the full text repeated on the
// run.terminal.* record; model steps announce themselves as task.lifecycle.proposed with a
// model.* task_kind; run.usage is a cumulative snapshot, not a delta.
export function onMuseEvent(t: Task, a: Attempt, line: string) {
  const e = parseEvent(line);
  if (!e) return;
  t.progress.at = Date.now();
  // deno-lint-ignore no-explicit-any
  const p = (e.payload && typeof e.payload === "object" ? e.payload : {}) as Record<string, any>;
  const pt = typeof e.payload_type === "string" ? e.payload_type : "";
  // deno-lint-ignore no-explicit-any
  const stream = (e.stream && typeof e.stream === "object" ? e.stream : {}) as Record<string, any>;
  if (stream.kind === "session" && typeof stream.id === "string") t.sessionId = a.sessionId = stream.id;
  if (pt === "run.model.configured") {
    if (typeof p.model_id === "string") a.model = p.model_id;
    else if (typeof p.display_label === "string") a.model = p.display_label;
  } else if (pt === "task.lifecycle.proposed" && typeof p.event?.task_kind === "string" && p.event.task_kind.startsWith("model.")) {
    a.turns = t.progress.turns = (a.turns ?? 0) + 1;
  } else if (pt === "run.output.delta" && typeof p.text === "string" && p.text) {
    a.resultText = (a.resultText ?? "") + p.text;
    t.progress.lastText = p.text.trim().replace(/\s+/g, " ").slice(0, 160);
  } else if (pt === "tool.result") {
    t.progress.tools++;
    const tool = typeof p.correlation_facts?.tool_name === "string" ? p.correlation_facts.tool_name : "tool";
    const summary = typeof p.text === "string" ? p.text.split("\n")[0].trim().replace(/\s+/g, " ").slice(0, 70) : "";
    t.progress.last = summary ? `${tool}: ${summary}` : tool;
  } else if (pt === "run.usage" && Array.isArray(p.models)) {
    const u = { input: 0, output: 0, cacheRead: 0 };
    for (const m of p.models) {
      u.input += tokenCount(m?.input_tokens);
      u.output += tokenCount(m?.output_tokens);
      u.cacheRead += tokenCount(m?.cached_tokens);
      if (typeof m?.model === "string") a.model = m.model;
    }
    a.usage = u;
  } else if (pt.startsWith("run.terminal.")) {
    const terminal = typeof p.terminal === "string" ? p.terminal : pt.slice("run.terminal.".length);
    a.subtype = terminal;
    a.isError = terminal !== "completed";
    if (typeof p.text === "string" && p.text) a.resultText = p.text;
    else if (typeof p.reason === "string" && p.reason) a.resultText = a.resultText ?? p.reason;
  } else if (pt === "run.terminal." + "failed" || pt === "error" || pt.endsWith(".error") || pt.endsWith(".failed")) {
    a.isError = true;
    a.subtype = pt;
    if (typeof p.text === "string" && p.text) a.resultText = p.text;
  }
}

// `codex exec --json`: thread/turn/item events. An agent_message item carries the worker's text;
// a command_execution item means a shell command ran. Usage arrives once, on turn.completed.
export function onCodexEvent(t: Task, a: Attempt, line: string) {
  t.progress.at = Date.now();
  const e = parseEvent(line);
  if (!e) return;
  if (e.type === "thread.started") {
    if (typeof e.thread_id === "string") t.sessionId = a.sessionId = e.thread_id;
  } else if (e.type === "turn.started") {
    a.turns = t.progress.turns = (a.turns ?? 0) + 1;
  } else if (e.type === "item.completed" && e.item && typeof e.item === "object") {
    const item = e.item;
    if (item.type === "agent_message" && typeof item.text === "string") {
      a.resultText = item.text;
      const text = item.text.trim().replace(/\s+/g, " ").slice(0, 160);
      if (text) t.progress.lastText = text;
    } else if (item.type === "command_execution") {
      t.progress.tools++;
      if (typeof item.command === "string" && item.command.trim()) {
        t.progress.last = item.command.trim().replace(/\s+/g, " ").slice(0, 160);
      }
    }
  } else if (e.type === "turn.completed") {
    // Transient reconnect "error" events may precede a completed turn; preserve only explicit turn.failed.
    if (a.subtype !== "turn.failed") a.isError = false;
    if (e.usage && typeof e.usage === "object") {
      a.usage = {
        input: tokenCount(e.usage.input_tokens),
        output: tokenCount(e.usage.output_tokens),
        cacheRead: tokenCount(e.usage.cached_input_tokens),
      };
    }
  } else if (e.type === "turn.failed" || e.type === "error") {
    a.isError = true;
    a.subtype = e.type === "turn.failed" ? "turn.failed" : typeof e.error?.code === "string" ? e.error.code : e.type;
    const msg = typeof e.error?.message === "string"
      ? e.error.message
      : typeof e.message === "string"
      ? e.message
      : typeof e.error === "string"
      ? e.error
      : "";
    if (msg) a.resultText = msg;
  }
}

// Gemini CLI `--output-format stream-json` is shaped like claude's stream: init, message/assistant
// content, tool_use blocks, and a final result record.
export function onGeminiEvent(t: Task, a: Attempt, line: string) {
  t.progress.at = Date.now();
  const e = parseEvent(line);
  if (!e) return;
  const noteText = (text: unknown) => {
    if (typeof text === "string" && text.trim()) t.progress.lastText = text.trim().replace(/\s+/g, " ").slice(0, 160);
  };
  // deno-lint-ignore no-explicit-any
  const walkContent = (content: any) => {
    if (typeof content === "string") {
      noteText(content);
    } else if (Array.isArray(content)) {
      for (const c of content) {
        if (!c || typeof c !== "object") continue;
        if (c.type === "tool_use") {
          t.progress.tools++;
          t.progress.last = describeTool(t, typeof c.name === "string" ? c.name : "tool", c.input ?? {});
        } else if (c.type === "text") {
          noteText(c.text);
        }
      }
    }
  };
  if (e.type === "init") {
    if (typeof e.session_id === "string") t.sessionId = a.sessionId = e.session_id;
    else if (typeof e.sessionId === "string") t.sessionId = a.sessionId = e.sessionId;
    if (typeof e.model === "string") a.model = e.model;
  } else if (e.type === "message" || e.type === "assistant") {
    if (e.role === "user" || e.message?.role === "user") return;
    const content = e.message?.content ?? e.content ?? e.text;
    if (typeof content === "string") {
      a.resultText = ((e.delta ? (a.resultText ?? "") : "") + content).slice(-20_000);
    }
    walkContent(content);
    noteText(e.text);
  } else if (e.type === "tool_use") {
    t.progress.tools++;
    t.progress.last = describeTool(t, typeof e.name === "string" ? e.name : "tool", e.input ?? e.args ?? {});
  } else if (e.type === "result") {
    const r = e.result ?? e.message ?? e.response ?? e.text;
    if (r) a.resultText = typeof r === "string" ? r : JSON.stringify(r);
    a.isError = !!e.error || e.status === "error";
    if (typeof e.subtype === "string") a.subtype = e.subtype;
    const u = e.usage ?? e.stats;
    if (u && typeof u === "object") {
      a.usage = {
        input: tokenCount(u.input_tokens ?? u.inputTokens ?? u.promptTokenCount),
        output: tokenCount(u.output_tokens ?? u.outputTokens ?? u.candidatesTokenCount),
        cacheRead: tokenCount(u.cache_read_input_tokens ?? u.cacheReadTokens ?? u.cached_input_tokens ?? u.cachedContentTokenCount ?? u.cached),
      };
    }
    if (typeof e.session_id === "string") t.sessionId = a.sessionId = e.session_id;
  }
}

// Plain-text CLIs (and opencode's shifting JSON shapes): keep any text we can find, otherwise keep
// the raw line. The exit code is the authority for these workers (see finish()).
export function onPlainEvent(t: Task, a: Attempt, line: string) {
  t.progress.at = Date.now();
  let text: string | undefined;
  try {
    const parsed = JSON.parse(line) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") {
      // deno-lint-ignore no-explicit-any
      const p = parsed as Record<string, any>;
      if (typeof p.part?.text === "string") text = p.part.text;
      else if (typeof p.text === "string") text = p.text;
      else if (typeof p.message === "string") text = p.message;
    }
  } catch { /* not JSON: fall through to the plain handling below */ }
  if (text !== undefined) {
    const collapsed = text.trim().replace(/\s+/g, " ").slice(0, 160);
    if (collapsed) t.progress.lastText = collapsed;
    if (text) a.resultText = ((a.resultText ?? "") + text).slice(-20000);
    return;
  }
  if (!line.trim()) return;
  t.progress.lastText = line.trim().replace(/\s+/g, " ").slice(-160);
  a.resultText = ((a.resultText ?? "") + line + "\n").slice(-20000);
}

export function onOpencodeEvent(t: Task, a: Attempt, line: string) {
  onPlainEvent(t, a, line);
}

// ---------- links (shared dependency folders) ----------

async function makeLink(target: string, linkPath: string) {
  if (!exists(target)) throw new Error(`link: ${target} does not exist in the main checkout`);
  if (exists(linkPath)) throw new Error(`link: ${linkPath} already exists in the worktree (is it tracked by git?)`);
  ensureDir(dirname(linkPath)); // not join(linkPath, ".."): creating that path creates linkPath itself
  if (IS_WIN) {
    const dir = Deno.statSync(target).isDirectory;
    const r = await exec("cmd", ["/c", "mklink", dir ? "/J" : "/H", linkPath, target]);
    if (r.code !== 0) throw new Error(`mklink failed: ${(r.stderr || r.stdout).trim()}`);
  } else Deno.symlinkSync(target, linkPath);
}

// Remove only the link itself, never what it points to.
async function removeLink(linkPath: string): Promise<boolean> {
  if (!exists(linkPath)) return true;
  const st = Deno.lstatSync(linkPath);
  if (IS_WIN && (st.isSymlink || st.isDirectory)) {
    await exec("cmd", ["/c", "rmdir", linkPath]);
  } else if (st.isSymlink || st.isFile) Deno.removeSync(linkPath);
  return !exists(linkPath);
}

async function runCheck(command: string, cwd: string, file: string, onPid?: (pid: number) => void): Promise<CheckResult> {
  const [exe, args] = shellArgs(command);
  const t0 = Date.now();
  const r = await exec(exe, args, {
    cwd,
    env: cleanEnv(),
    clearEnv: true,
    maxOutputBytes: 4 * 1024 * 1024,
    timeoutMs: VERIFY_TIMEOUT_MS,
    group: true,
    onPid,
  });
  const out = r.stdout + (r.stderr ? "\n" + r.stderr : "") + (r.timedOut ? `\n[timed out after ${fmtMs(VERIFY_TIMEOUT_MS)}]` : "");
  Deno.writeTextFileSync(file, `$ ${command}\n${out}\n[exit ${r.code}]\n`, { mode: 0o600 });
  return { ok: r.code === 0 && !r.timedOut, code: r.code, ms: Date.now() - t0, tail: tailText(out, 40, 3000), file, command };
}

// ---------- scheduler ----------

function reportOnly(t: Task) {
  return t.role === "research" || t.role === "review";
}

function handoff(run: Run, task: Task) {
  const parents = (task.dependsOn ?? []).map((id) => {
    const p = getTask(run, id);
    return {
      id, baseSha: p.baseSha, headSha: p.headSha, check: p.verifyResult?.ok ?? null,
      files: p.changed?.slice(0, 20).map((x) => x.slice(0, 180)),
      report: task.role === "review" ? undefined : p.attempts.at(-1)?.resultText?.slice(0, 4000),
    };
  });
  return core<string>("handoff", { role: task.role, parents });
}

function gateEvidence(run: Run) {
  const tasks = run.tasks.filter(t=>!t.auditFor).map((t) => ({
    id: t.id, state: t.state, role: t.role, headSha: t.headSha, attempt: t.attempts.length,
    dependsOn: t.dependsOn, pins: t.pins, verdict: t.verdict, changed: t.changed?.length,
    outOfScope: t.outOfScope?.length, checkFailed: t.verifyResult?.ok === false,
  }));
  // With 40-byte IDs and 64-byte commits, 64K edges leave room for task
  // metadata below the 16 MiB Wasm limit. Larger graphs use lossless tables.
  const edges = tasks.reduce((n, t) => n + Math.max(t.dependsOn?.length ?? 0, t.pins?.length ?? 0), 0);
  if (edges <= 65_536) return { tasks };
  const ids = new Map(tasks.map((task, i) => [task.id, i]));
  const commits = new Map<string, number>();
  const parent = (id: string) => {
    const index = ids.get(id);
    if (index === undefined) throw new Error("Unknown task " + id);
    return index;
  };
  const dependsOn: number[][] = [];
  const pins: [number, number, number][][] = [];
  const taskTable = tasks.map(({ dependsOn: deps = [], pins: inputs = [], ...row }) => {
    // The declared graph and the captured inputs must stay independent.
    // Include old SHAs too, so Rust can check every original pin itself.
    dependsOn.push(deps.map(parent));
    pins.push(inputs.map(({ id, headSha, attempt }) => {
      if (!commits.has(headSha)) commits.set(headSha, commits.size);
      return [parent(id), commits.get(headSha)!, attempt];
    }));
    return row;
  });
  return { taskTable, compact: { shas: [...commits.keys()], dependsOn, pins } };
}

function gate(run: Run, targets: string[], checkReviews = true): string[] {
  return core<{ order: string[] }>("gate", {
    ...gateEvidence(run), targets, strictScope: run.strictScope, requireReview: checkReviews && run.requireReview,
  }).order;
}

function validateFileScopes(files: unknown): string[] | undefined {
  if (files === undefined) return undefined;
  if (!Array.isArray(files) || files.length > 64) throw new Error("files must be an array of up to 64 repository-relative paths or globs");
  for (const path of files) {
    if (typeof path !== "string" || !path.trim() || path.includes("\0") || path.length > 512) {
      throw new Error("Each file scope must be a nonempty string up to 512 characters");
    }
    const normalized = path.replaceAll("\\", "/");
    if (
      normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) ||
      normalized.split("/").some((part) => part === ".." || part.toLowerCase() === ".git") ||
      // deno-lint-ignore no-control-regex
      /[\x00-\x1f\x7f]/.test(path)
    ) {
      throw new Error(`File scope "${path}" must be a repository-relative path or glob`);
    }
  }
  return files;
}

function validateTasks({ tasks, maxParallel }: Pick<DispatchInput, "tasks" | "maxParallel">) {
  if (!Array.isArray(tasks) || !tasks.length) throw new Error("tasks must list at least one task");
  if (tasks.length > 1024) throw new Error("tasks must contain 1..=1024 entries");
  if (maxParallel !== undefined && (!Number.isSafeInteger(maxParallel) || maxParallel < 1)) {
    throw new Error("maxParallel must be a positive integer");
  }
  for (const s of tasks) {
    if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("Each task must be an object with an id and a prompt");
    if (typeof s.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(s.id)) {
      throw new Error(`Bad task id "${s.id}": use letters, digits, - and _ (max 40).`);
    }
    if (s.dependsOn !== undefined && (!Array.isArray(s.dependsOn) || s.dependsOn.some((id) => typeof id !== "string"))) {
      throw new Error(`Task ${s.id} dependsOn must be a list of task ids`);
    }
    if (s.weight !== undefined && (!Number.isSafeInteger(s.weight) || s.weight < 1 || s.weight > MAX_TASK_WEIGHT)) {
      throw new Error(`Task ${s.id} weight must be an integer in 1..${MAX_TASK_WEIGHT}`);
    }
    validateFileScopes(s.files);
  }
}

function checkScheduling(value?: Policy["scheduling"]) {
  if (value !== undefined && value !== "critical" && value !== "balanced") {
    throw new Error("scheduling must be critical or balanced");
  }
}

function limits(policy: Policy) {
  checkScheduling(policy.scheduling);
  for (const flag of [policy.requireReview, policy.strictScope]) {
    if (flag !== undefined && typeof flag !== "boolean") throw new Error("requireReview and strictScope must be booleans");
  }
  if (policy.workflow !== undefined && policy.workflow !== "adaptive" && policy.workflow !== "advisory") {
    throw new Error("workflow must be adaptive or advisory");
  }
  if (policy.maxTokens !== undefined && (!Number.isSafeInteger(policy.maxTokens) || policy.maxTokens < 1)) {
    throw new Error("maxTokens must be a positive safe integer");
  }
  for (const [engine, limit] of Object.entries(policy.engineLimits ?? {})) {
    if (!getEngine(engine)) throw new Error("Unknown engine in engineLimits: " + engine);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1024) {
      throw new Error("engineLimits values must be integers in 1..1024");
    }
  }
  if (policy.requireAcceptance !== undefined && typeof policy.requireAcceptance !== "boolean") throw new Error("requireAcceptance must be a boolean");
  return { engineLimits: policy.engineLimits, maxTokens: policy.maxTokens, workflow: policy.workflow ?? "adaptive",
    scheduling: policy.scheduling };
}

// Bound the contribution of each change list to the 16 MiB snapshot, even
// when hundreds of tasks each have a moderately sized diff. Checkpointing
// replaces t.changed, so a new attempt cannot reuse the previous summary.
interface FileSummary { reasons: string[]; nonDocs: boolean }
const summaries = new WeakMap<readonly string[], FileSummary>();
function observed(files?: readonly string[]) {
  if (!files?.length) return {};
  if (files.length <= 64 && files.reduce((total, p) => total + p.length + 3, 0) <= 1024) {
    return { observedFiles: files };
  }
  const cached = summaries.get(files);
  if (cached) return { observed: cached };
  const reasons = new Set<string>();
  let nonDocs = false;
  for (let start = 0; start < files.length;) {
    // UTF-16 code units may expand to six bytes when JSON-escaped.
    let end = start, units = 0;
    while (end < files.length && end - start < 2000) {
      units += files[end].length + 3;
      if (end > start && units > 1_000_000) break;
      end++;
    }
    const part = core<FileSummary>("classify", { files: files.slice(start, end) });
    for (const reason of part.reasons) reasons.add(reason);
    nonDocs ||= part.nonDocs;
    start = end;
  }
  const summary = { reasons: [...reasons], nonDocs };
  summaries.set(files, summary);
  return { observed: summary };
}

// Use the same projection for offline previews, newly appended tasks and live runs.
function graphTask({ id, engine, dependsOn, priority, weight, role, files, risks }: TaskSpecInput, prior?: Prior) {
  return { id, engine, dependsOn, priority, weight, role, files, risks, priorFailures: prior?.failures };
}

function checkTimeline(timeline?: boolean) {
  if (timeline !== undefined && typeof timeline !== "boolean") throw new Error("timeline must be a boolean");
}

// Intern exact (commit, attempt) pairs once per snapshot. Dense graphs can
// exceed the Wasm input limit if every edge repeats its entire pin.
function snapshotRevisions(run: Run) {
  if (!run.workflow || !run.tasks.some((t) => t.state === "done" && (t.dependsOn?.length || t.pins?.length))) return;
  const versions = new Map<string, Map<number, number>>();
  let next = 1; // Zero marks a missing or ambiguous version.
  for (const t of run.tasks) {
    if (t.state !== "done" || typeof t.headSha !== "string" || !t.headSha.trim()) continue;
    let attempts = versions.get(t.headSha);
    if (!attempts) versions.set(t.headSha, attempts = new Map());
    if (!attempts.has(t.attempts.length)) attempts.set(t.attempts.length, next++);
  }
  return (t: Task) => {
    if (t.state !== "done") return;
    const revision = versions.get(t.headSha ?? "")?.get(t.attempts.length) ?? 0;
    const deps = t.dependsOn ?? [];
    const pins = t.pins ?? [];
    if (!Array.isArray(pins) || pins.length !== deps.length) return { revision: 0 };
    if (!deps.length) return { revision };
    const inputs = new Map<string, number>();
    for (const pin of pins) {
      if (!pin || inputs.has(pin.id)) return { revision: 0 };
      inputs.set(pin.id, versions.get(pin.headSha)?.get(pin.attempt) ?? 0);
    }
    return { revision, inputRevisions: deps.map((id) => inputs.get(id) ?? 0) };
  };
}

function schedule(run: Run, options: {
  extra?: TaskSpecInput[]; previous?: (Prior | undefined)[]; timeline?: boolean; scheduling?: Policy["scheduling"];
} = {}): Plan {
  const revisions = snapshotRevisions(run);
  const tasks = run.tasks.map((t) => {
    const usage = usageOf(t);
    return { ...graphTask(t, t.prior), state: t.state, tokens: usage.input + usage.output,
      ...revisions?.(t), ...observed(t.changed), repeatFailures: streak(t) };
  });
  const extra = options.extra?.map((task, i) => graphTask(task, options.previous?.[i]));
  return core<Plan>("plan", { maxParallel: run.maxParallel, engineLimits: run.engineLimits, maxTokens: run.maxTokens,
    workflow: run.workflow ?? "advisory", scheduling: options.scheduling ?? run.scheduling,
    timeline: options.timeline, tasks: extra ? [...tasks, ...extra] : tasks });
}

// Neither risk nor accounting depends on order. Avoid comparing multiple
// simulated schedules in the bookkeeping around each worker completion.
function schedulingSummary(run: Run): Pick<Plan, "risk" | "usedTokens"> {
  return schedule(run, { scheduling: "critical" });
}

function escalate(run: Run, risk: Risk) {
  const high = risk.level === "high" || run.risk?.level === "high";
  const required = !!run.requireAcceptance || risk.requireAcceptance;
  run.risk = { ...risk, level: high ? "high" : risk.level,
    reasons: [...new Set([...(run.risk?.reasons ?? []), ...risk.reasons])],
    requireAcceptance: required, strictScope: !!run.strictScope || required || risk.strictScope };
  if (required) { run.requireAcceptance = true; run.strictScope = true; }
}

export function plan(a: Omit<DispatchInput,"repo"> & {repo?:string;includePractices?:boolean;timeline?:boolean}) {
  validateTasks(a);
  checkTimeline(a.timeline);
  const fallback = a.engine ?? (a.tasks.every((t) => t.engine) ? a.tasks[0].engine! : pickDefaultEngine());
  if(a.includePractices===true && (!a.repo||workerDepth())) throw new Error("Reading confirmed practice notes requires a project root and coordinator");
  const previous = recall(a.repo, a.tasks, undefined, a.includePractices===true);
  const tasks = a.tasks.map((task, i) => {
    const { engine = fallback } = task;
    resolveEngineModel(engine, task.model ?? a.model ?? ambientModel(engine));
    return { ...graphTask(task, previous[i]), engine };
  });
  const result = core<Plan>("plan", { ...limits(a), tasks, timeline: a.timeline, study:a.study, strictScope:a.strictScope, requireReview:a.requireReview,
    maxParallel: Math.min(GLOBAL_MAX, a.maxParallel ?? 6) });
  result.lessons = previous.flatMap((v,i)=>v ? [{taskId:tasks[i].id,advice:v.advice,count:v.count,references:v.references,practices:v.practices}]:[]);
  if (a.requireAcceptance) result.risk.requireAcceptance = true;
  if (result.risk.requireAcceptance || a.strictScope) result.risk.strictScope = true;
  if (result.risk.requireAcceptance) {
    result.warnings.push("Landing requires integrated commit audit, CI and runtime evidence.");
    if (result.risk.unscopedWriters) result.warnings.push("Declare files for each writer before dispatch.");
  }
  if (a.requireReview) for (const t of tasks) {
    if (t.role === "research" || t.role === "review") continue;
    if (!tasks.some((r) => r.role === "review" && r.dependsOn?.includes(t.id))) {
      result.warnings.push("Add a direct review for " + t.id + " before integrating changes.");
    }
  }
  return result;
}

export async function insights(a: { runId: string; timeline?: boolean; scheduling?: Policy["scheduling"] }) {
  checkTimeline(a.timeline);
  checkScheduling(a.scheduling);
  const run = await getRun(a.runId);
  // Project metadata only. Omit prompts, shell output, raw logs, provider settings and paths.
  const tasks = run.tasks.map((t) => ({
    id: t.id, state: t.state, role: t.role, engine: t.engine, model: t.model, dependsOn: t.dependsOn,
    verifyResult: t.verifyResult && {ok: t.verifyResult.ok}, outOfScope: (t.outOfScope ?? []).map(() => "redacted"),
    attempts: t.attempts.map(({engine,requestedModel,model,startedAt,endedAt,usage}) =>
      ({engine,requestedModel,model,startedAt,endedAt,usage:usage && usageCounts(usage)})),
  }));
  const i = run.integration;
  const metrics = core<object>("metrics", { id: run.id, tasks, integration: i && {
    verifyResult: i.verifyResult && {ok: i.verifyResult.ok}, conflict: i.conflict && true,
  }});
  let gateError: string | undefined;
  const targets = run.tasks.filter((t) => !reportOnly(t) && t.changed?.length).map((t) => t.id);
  try { if (targets.length) gate(run, targets); }
  catch (e) { gateError = (e as Error).message; }
  const preview = schedule(run, { timeline: a.timeline, scheduling: a.scheduling });
  return JSON.stringify({ ...metrics, schedule: preview, gateError, risk: run.risk, retrospective:run.retrospective }, null, 2);
}

export async function retrospective(a: { runId:string }) {
  const run = await getRun(a.runId);
  return { ...(run.retrospective ?? summarize(run)), risk: run.risk, provisional: !run.retrospective };
}

export async function lessons(a: LessonQuery) {
  if (workerDepth()) throw new Error("Only the coordinator can manage project lessons");
  const repo = await G.repoRoot(a.repo);
  const run = a.runId ? await getRun(a.runId) : undefined;
  if (run && Deno.realPathSync(repo) !== Deno.realPathSync(run.repo)) throw new Error("Different project");
  if (a.taskId && !run) throw new Error("taskId requires runId");
  return lessonStore({ ...a, repo }, a.taskId && run ? getTask(run,a.taskId) : undefined);
}

// Rust owns priorities, dependency order, file scopes and engine limits
// inside a run. Rotate between runs only after those checks pass.
let lastStartedRun: string | undefined;
function pump() {
  if (stopping) return;
  let slots = GLOBAL_MAX;
  const all = [...runs.values()];
  const start = all.findIndex((r) => r.id === lastStartedRun) + 1;
  const queues: { run: Run; tasks: Task[]; next: number }[] = [];
  for (let i = 0; i < all.length; i++) {
    const run = all[(start + i) % all.length];
    for (const t of run.tasks) if (ACTIVE.has(t.state)) slots--;
    if (run.cleaned || switchingBranches.has(run) || !run.tasks.some((t) => t.state === "queued")) continue;
    let plan: Plan;
    try {
      plan = schedule(run);
    } catch (e) {
      // One unreadable run must not keep the others from starting.
      for (const t of run.tasks) {
        if (t.state !== "queued") continue;
        Object.assign(t, { state: "blocked", error: "Could not schedule: " + (e as Error).message, seen: false });
        publish(run, t);
      }
      save(run, true);
      notify();
      continue;
    }
    const byId = new Map(run.tasks.map((t) => [t.id, t]));
    for (const {id, reason} of plan.waiting) byId.get(id)!.waitingFor = reason;
    for (const {id, reason} of plan.blocked) {
      Object.assign(byId.get(id)!, { state: "blocked", error: reason, seen: false });
    }
    if (plan.blocked.length) {
      save(run, true);
      for (const { id } of plan.blocked) publish(run, byId.get(id)!);
      notify();
    }
    if (plan.start.length) queues.push({ run, tasks: plan.start.map((id) => byId.get(id)!), next: 0 });
  }
  // Each eligible run gets one free slot before rejoining the back of the
  // queue. Never preempt work that's already running.
  for (let i = 0; i < queues.length; i++) {
    const queue = queues[i];
    const { run, tasks } = queue;
    if (slots <= 0) {
      for (let j = queue.next; j < tasks.length; j++) tasks[j].waitingFor = "Global worker limit reached";
      continue;
    }
    const t = tasks[queue.next++];
    if (queue.next < tasks.length) queues.push(queue);
    t.state = "preparing";
    t.waitingFor = undefined;
    lastStartedRun = run.id;
    slots--;
    const task = startTask(run, t);
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  }
  watchStopNotes();
}

// Rebuild on a new branch for changed inputs. Preserve previous commits until cleanup.
async function prepareInputs(run: Run, t: Task) {
  if (!t.dependsOn?.length) return;
  gate(run, t.dependsOn, false);
  const pins = t.dependsOn.map((id) => {
    const parent = getTask(run, id);
    return {id, headSha: parent.headSha!, attempt: parent.attempts.length};
  });
  const rebuild = t.refreshInputs || (reportOnly(t) && t.changed?.length);
  if (!rebuild && JSON.stringify(t.pins) === JSON.stringify(pins)) return;
  t.originalBase ??= t.baseSha;
  const sha = await repoLock(run.repo).run(() => G.combine(run.repo, t.originalBase!, pins.map((p) => p.headSha)));
  if (exists(t.worktree)) {
    if (!reportOnly(t) && !t.refreshInputs) {
      throw new Error("Stale dependency. Retry with refreshInputs: true to rebuild from new inputs on a fresh branch.");
    }
    const edits = await G.changes(t.worktree, ".", ...run.link.map((l) => ":(exclude,literal)" + l));
    if (t.merged || t.landed || edits.trim() || await G.headSha(t.worktree) !== (t.headSha ?? t.baseSha)) {
      throw new Error("Already integrated or non-clean worktree. Preserve this task and start a new run on current dependencies.");
    }
    // Keep the old branch in case its snapshot is still needed.
    const branch = "dsh/" + run.id + "/_refresh-" + t.id + "-" + crypto.randomUUID().slice(0, 8);
    await G.git(t.worktree, ["switch", "-c", branch, sha]);
    t.branch = branch;
    t.prepared = false;
    t.changed = t.outOfScope = undefined;
    t.headSha = t.patchFile = t.diffStat = undefined;
    t.refreshInputs = false;
  }
  t.pins = pins;
  t.baseSha = sha;
}

async function startTask(run: Run, t: Task) {
  notify();
  const before = t.attempts.length;
  const startedAt = Date.now();
  let setupMs = 0;
  try {
    await prepareInputs(run, t);
    if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
    const created = !exists(t.worktree);
    if (created) {
      await repoLock(run.repo).run(async () => {
        if (!t.cancelRequested && !stopping) await G.worktreeAdd(run.repo, t.worktree, t.branch, t.baseSha);
      });
      t.prepared = false;
    }
    // A retry replaces links that are missing, so it never starts without its dependencies.
    for (const l of run.link) {
      if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
      const at = join(t.worktree, l);
      if (created || !exists(at)) await makeLink(join(run.repo, l), at);
    }
    if (t.prepared === false) {
      if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
      if (run.setup) {
        const r = await runCheck(run.setup, t.worktree, join(runDir(run.id), `${t.id}.setup.txt`), (pid) => (t.pid = pid));
        setupMs = r.ms;
        t.pid = undefined;
        if (!r.ok) {
          if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
          throw new Error(`setup command failed (exit ${r.code}):\n${r.tail}`);
        }
      }
      t.prepared = true;
    }
    if (t.cancelRequested || stopping) t.state = "cancelled";
    else await runWorker(run, t);
  } catch (e) {
    t.state = t.cancelRequested ? "cancelled" : "failed";
    t.error = String((e as Error).message ?? e);
    log("task failed", run.id, t.id, t.error);
  } finally {
    if (t.attempts.length !== before) invalidateQuota(t.engine);
    t.pid = undefined;
    t.seen = false;
    t.finishedAt = Date.now();
    // Nothing here may throw: an error would end the whole server and every other run with it.
    try {
      capture(t, before, startedAt, setupMs);
      escalate(run, schedulingSummary(run).risk);
    } catch (e) {
      log("could not assess the task", run.id, t.id, String(e));
      const strict = run.workflow === "adaptive";
      escalate(run, { level: "high", reasons: ["unknownCause"], writers: 0, unscopedWriters: 0, strictScope: strict,
        requireAcceptance: strict, recommendation: "This run could not be assessed. Inspect the changes before landing." });
    }
    save(run, true);
    publish(run, t);
    notify();
    pump();
  }
}

interface Launch {
  cmd: string;
  args: string[];
  env: Record<string, string>;
  onLine: (line: string) => void;
  /** False when the worker takes its prompt from a file/arg instead of stdin (muse exec, generic CLIs). */
  feedStdin?: boolean;
  /** Text to feed on stdin when it differs from the task input (generic stdin-delivery CLIs). */
  stdinText?: string;
}

// Tools handed to a nested worker so it can dispatch sub-workers of its own.
const NESTED_MCP_TOOLS = [
  "mcp__harness__dispatch", "mcp__harness__wait", "mcp__harness__status", "mcp__harness__result",
  "mcp__harness__retry", "mcp__harness__cancel", "mcp__harness__integrate", "mcp__harness__land",
  "mcp__harness__cleanup", "mcp__harness__engines",
  "mcp__harness__compose", "mcp__harness__plan", "mcp__harness__insights", "mcp__harness__compare",
];

function claudeLaunch(
  run: Run,
  t: Task,
  a: Attempt,
  key: string,
  resume: boolean,
  overrides?: { bin?: string; env?: Record<string, string> },
): Launch {
  // Claude has no separate sandbox flag: the sandbox column maps onto its permission mode.
  const permissionMode = t.sandbox === "off" ? "bypassPermissions" : t.sandbox === "on" ? "acceptEdits" : run.permissionMode;
  // Nested dispatch: when allowed, this worker gets the harness MCP server (see engines.ts) and
  // may dispatch sub-workers. The flag is set before systemPrompt() runs so its prompt says so.
  let mcpFile: string | null = null;
  if (!run.study && !t.conversation && nestedAllowed() && !reportOnly(t)) {
    mcpFile = join(runDir(run.id), `${t.id}.mcp.json`);
    ensureDir(runDir(run.id));
    const nestedEnv: Record<string, string> = {
      DENO_NO_UPDATE_CHECK: "1",
      DS_WORKERS_DEPTH: String(workerDepth() + 1),
      DS_WORKERS_MAX_DEPTH: String(maxWorkerDepth()),
      DS_WORKERS_HOME: STATE_HOME,
    };
    const customEnginesEnv = Deno.env.get("DS_WORKERS_CUSTOM_ENGINES");
    if (customEnginesEnv) nestedEnv.DS_WORKERS_CUSTOM_ENGINES = customEnginesEnv;
    Deno.writeTextFileSync(mcpFile, JSON.stringify({
      mcpServers: {
        harness: {
          command: Deno.execPath(),
          args: ["run", "-A", "--no-config", "--quiet", MCP_ENTRY],
          env: nestedEnv,
        },
      },
    }), { mode: 0o600 });
    t.nestedHarness = true;
  }
  const args = [
    "-p", "--output-format", "stream-json", "--verbose",
    "--permission-mode", permissionMode, "--permission-prompts", "none",
    "--strict-mcp-config", "--setting-sources", "project,local",
    "--effort", claudeEffort(t.effort),
    ...(t.maxTurns ? ["--max-turns", String(t.maxTurns)] : []),
    ...(resume ? ["--resume", t.sessionId!] : []),
    "--append-system-prompt", systemPrompt(run, t),
    "--allowedTools", ...DEFAULT_ALLOWED, ...run.allowedTools,
    "--disallowedTools", ...DEFAULT_DENIED,
  ];
  let env: Record<string, string>;
  if (mcpFile) {
    const strictAt = args.indexOf("--strict-mcp-config");
    if (strictAt >= 0) args.splice(strictAt, 1, "--strict-mcp-config", "--mcp-config", mcpFile);
    else args.push("--strict-mcp-config", "--mcp-config", mcpFile);
    const deniedAt = args.indexOf("--disallowedTools");
    args.splice(deniedAt >= 0 ? deniedAt : args.length, 0, ...NESTED_MCP_TOOLS);
    env = { ...(overrides?.env ?? workerEnv(resolveWorkerModel("claude", t.model), key)), DS_WORKERS_DEPTH: String(workerDepth() + 1) };
  } else {
    env = overrides?.env ?? workerEnv(resolveWorkerModel("claude", t.model), key);
  }
  return { cmd: overrides?.bin ?? findClaude(), args, env, onLine: (l) => onClaudeEvent(t, a, l) };
}

// Claude-API engines (e.g. minimax): the Claude Code binary against another provider's
// Anthropic-compatible endpoint, with that provider's key and base URL in the env.
function claudeApiLaunch(run: Run, t: Task, a: Attempt, resume: boolean): Launch {
  const spec = getEngine(t.engine)!;
  const bin = findEngineBinary(spec) ?? findClaude();
  const env = claudeApiEnv(spec, t.model, claudeApiKey(spec));
  return claudeLaunch(run, t, a, "", resume, { bin, env });
}

function parserFor(format: EngineSpec["eventFormat"], t: Task, a: Attempt): (line: string) => void {
  switch (format) {
    case "stepfun":
      return stepfunParser(t, a);
    case "codex":
      return (l) => onCodexEvent(t, a, l);
    case "gemini":
      return (l) => onGeminiEvent(t, a, l);
    case "claude":
      return (l) => onClaudeEvent(t, a, l);
    case "dsh":
      return (l) => onDshEvent(t, a, l);
    case "muse":
      return (l) => onMuseEvent(t, a, l);
    case "opencode":
    case "plain":
    default:
      return (l) => onPlainEvent(t, a, l);
  }
}

// Configure just this child through Codex's per-process TOML override. Never
// duplicate its auth.json or user configuration inside retained harness logs.
function codexServerOverride() {
  const args = ["run", "-A", "--no-config", "--quiet", MCP_ENTRY].map((v) => JSON.stringify(v)).join(",");
  const customEnginesEnv = Deno.env.get("DS_WORKERS_CUSTOM_ENGINES");
  const env = [
    `DENO_NO_UPDATE_CHECK="1"`,
    `DS_WORKERS_DEPTH="${workerDepth() + 1}"`,
    `DS_WORKERS_MAX_DEPTH="${maxWorkerDepth()}"`,
    `DS_WORKERS_HOME=${JSON.stringify(STATE_HOME)}`,
    ...(customEnginesEnv ? [`DS_WORKERS_CUSTOM_ENGINES=${JSON.stringify(customEnginesEnv)}`] : []),
  ].join(",");
  return `mcp_servers.harness={command=${JSON.stringify(Deno.execPath())},args=[${args}],env={${env}},tool_timeout_sec=3720}`;
}

// Generic engines have no system-prompt channel: runWorker prepends the worker rules to
// promptText (systemPrompt + task input) and each spec says how that text reaches the CLI.
function genericLaunch(run: Run, t: Task, a: Attempt, resume: boolean, promptText: string): Launch {
  const spec = getEngine(t.engine)!;
  const cmd = requireEngineBinary(spec);
  let args: string[] = [...(spec.prefixArgs ?? [])];
  if (t.nestedHarness) args.push("-c", codexServerOverride());
  const effortValue = engineEffortValue(spec, t.effort);
  if (effortValue !== null) {
    if (spec.effortConfigKey) args.push("-c", spec.effortConfigKey + "=" + effortValue);
    else if (spec.effortFlag) args.push(spec.effortFlag, effortValue);
  }
  if (t.model && spec.modelFlag) args.push(spec.modelFlag, t.model);
  if (spec.jsonFlag) args.push(spec.jsonFlag, ...(spec.jsonFlagValue !== undefined ? [spec.jsonFlagValue] : []));
  if (spec.alwaysArgs?.length) args.push(...spec.alwaysArgs);
  if (spec.id === "stepfun") args.push(...stepfunWorkerArgs(reportOnly(t)));
  if (spec.id === "antigravity") args.push(...agyWorkerArgs(reportOnly(t)));
  if (spec.id === "qoder") {
    args.push(...qoderWorkerArgs(reportOnly(t)));
    if (t.maxTurns) args.push("--max-turns", String(t.maxTurns));
  }
  const sandboxArgs = reportOnly(t) && spec.id === "codex"
    ? ["-s", "read-only", "--skip-git-repo-check"]
    : sandboxOn(run.permissionMode, t.sandbox) ? spec.sandboxOnArgs : spec.sandboxOffArgs;
  if (sandboxArgs?.length) args.push(...sandboxArgs);
  if (spec.cwdFlag) args.push(spec.cwdFlag, t.worktree);
  if (resume && t.sessionId) {
    if (spec.resumeArgs) args = spec.resumeArgs.map((x) => x.replaceAll("{session}", t.sessionId!));
    else if (spec.resumeFlag) args.push(spec.resumeFlag, t.sessionId);
  }
  let feedStdin: boolean | undefined;
  let stdinText: string | undefined;
  switch (spec.promptDelivery) {
    case "arg":
      // Codex exec reads "-" from stdin. This keeps prompts out of the process list
      // and clear of the argv limits (32 KB on Windows, 128 KB per argument on Linux).
      if (t.engine === "codex") {
        args.push("-");
        stdinText = promptText;
        break;
      }
      args.push(promptText);
      feedStdin = false;
      break;
    case "prompt-arg":
      args.push(spec.promptFlag!, promptText);
      feedStdin = false;
      break;
    case "prompt-file": {
      const file = join(runDir(run.id), `${t.id}.prompt.txt`);
      ensureDir(runDir(run.id));
      Deno.writeTextFileSync(file, promptText, { mode: 0o600 });
      args.push(spec.promptFlag ?? "--prompt-file", file);
      feedStdin = false;
      break;
    }
    case "stdin":
    default:
      stdinText = spec.id === "antigravity" ? agyInput(promptText) : promptText;
      break;
  }
  const env: Record<string, string> = { ...cleanEnv() };
  if (spec.id === "stepfun") Object.assign(env, stepfunWorkerEnv());
  if (spec.id === "antigravity") env.DS_WORKERS_NESTED = "off";
  if (spec.id === "gemini") {
    for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY"]) {
      const value = Deno.env.get(key);
      if (value) env[key] = value;
    }
  }
  if (spec.id === "qoder") Object.assign(env, qoderWorkerEnv());
  if (t.engine === "kimi" && Deno.env.get("KIMI_CODE_API_KEY")) env.KIMI_CODE_API_KEY = Deno.env.get("KIMI_CODE_API_KEY")!;
  if (nestedAllowed()) env.DS_WORKERS_DEPTH = String(workerDepth() + 1);
  return {
    cmd,
    args,
    env,
    onLine: spec.id === "antigravity" ? agyParser(t, a, resume) : parserFor(spec.eventFormat, t, a),
    ...(feedStdin === false ? { feedStdin: false } : {}),
    ...(stdinText !== undefined ? { stdinText } : {}),
  };
}

// Each DSH worker gets its own DSH_HOME: an isolated session store, and an AGENTS.md there that
// DSH injects as user-global instructions (the worker rules). A --patch overlay picks the model.
function dshLaunch(run: Run, t: Task, a: Attempt, key: string, resume: boolean): Launch {
  const dsh = findDsh();
  if (!dsh) throw new Error("DeepSeek Harness (DSH) is not installed. Install it, set DS_WORKERS_DSH to its folder, or use engine \"claude\".");
  const home = join(runDir(run.id), "dsh", t.id);
  ensureDir(home);
  Deno.writeTextFileSync(join(home, "AGENTS.md"), systemPrompt(run, t) + "\n");
  const patch = join(home, "worker.patch.yml");
  Deno.writeTextFileSync(patch, [
    "- id: agent-default-model",
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    "  config:",
    "    provider: deepseek-official",
    `    model: ${JSON.stringify(resolveWorkerModel("dsh", t.model))}`,
    `    reasoningEffort: ${dshEffort(t.effort)}`,
    "",
  ].join("\n"));
  const args = [...dsh.prefix, "--profile", "headless", "--patch", patch, "--json", ...(resume ? ["--session-id", t.sessionId!] : [])];
  const env = {
    ...cleanEnv(),
    ...dsh.env,
    DSH_HOME: home,
    DEEPSEEK_API_KEY: key,
    DSH_PERMISSION_MODE: sandboxOn(run.permissionMode, t.sandbox) ? "workspace-write" : "danger-full-access",
  };
  return { cmd: dsh.cmd, args, env, onLine: (l) => onDshEvent(t, a, l) };
}

// Muse Code workers run `muse exec` headless with a JSONL event stream. The prompt arrives via
// --prompt-file (muse exec has no stdin prompt channel) with the worker rules prepended by
// runWorker, since there is no --append-system-prompt equivalent. Approvals are always disabled
// (nobody can answer a headless worker). The sandbox is separate: on (default under acceptEdits)
// leaves `muse exec`'s shell sandbox in place, off passes --disable-sandbox so shell commands can
// run — needed on Windows, where the sandbox's elevated exec launcher is unavailable and every
// shell call fails. bypassPermissions with the sandbox off maps to --yolo (approval + sandbox off,
// workspace trusted), as before. No DeepSeek key is involved: muse uses the machine's own Muse
// sign-in, and DS_WORKERS_MUSE_PROVIDER=echo is a quota-free smoke mode.
/**
 * Approval/sandbox flags for a Muse worker (exported for tests). Approvals are always disabled
 * headless. `--yolo` only when the run bypasses permissions AND the sandbox is off; an explicit
 * sandbox "on" wins over bypassPermissions and keeps the sandbox with approvals disabled.
 */
export function museSandboxArgs(run: Pick<Run, "permissionMode">, t: Pick<Task, "sandbox">): string[] {
  if (run.permissionMode === "bypassPermissions" && !sandboxOn(run.permissionMode, t.sandbox)) return ["--yolo"];
  return sandboxOn(run.permissionMode, t.sandbox) ? ["--disable-approval"] : ["--disable-approval", "--disable-sandbox"];
}

function museLaunch(run: Run, t: Task, a: Attempt, resume: boolean, promptText: string): Launch {
  const model = resolveWorkerModel("muse", t.model);
  const provider = (Deno.env.get("DS_WORKERS_MUSE_PROVIDER")?.trim() || "meta").toLowerCase();
  if (provider !== "meta" && provider !== "echo") {
    throw new Error(`DS_WORKERS_MUSE_PROVIDER must be "meta" or "echo", got "${provider}".`);
  }
  const promptFile = join(runDir(run.id), `${t.id}.prompt.txt`);
  Deno.writeTextFileSync(promptFile, promptText, { mode: 0o600 });
  const args = [
    "exec", "--json",
    ...(provider === "echo" ? ["--provider", "echo"] : []),
    "--worktree", "off",
    "--workspace", t.worktree,
    "--prompt-file", promptFile,
    ...museSandboxArgs(run, t),
    "--disable-web-tools", "--disable-reminders", "--no-foreign-personal-context",
    // The echo provider rejects --model/--reasoning-effort; both are meta-provider settings.
    ...(provider === "echo" ? [] : ["--model", model, "--reasoning-effort", museEffort(t.effort)]),
    ...(provider !== "echo" && model.endsWith("-contributor") ? ["--contributor-mode", "on"] : []),
    ...(t.maxTurns ? ["--max-model-steps", String(t.maxTurns)] : []),
    ...(resume && t.sessionId ? ["--session-id", t.sessionId] : []),
  ];
  return { cmd: findMuse(), args, env: cleanEnv(), onLine: (l) => onMuseEvent(t, a, l), feedStdin: false };
}

async function cloudWorker(run: Run, t: Task, a: Attempt, resume: boolean) {
  const provider = cloudProvider(t.engine)!;
  const config = t.cloud!;
  validateCloud(provider, config, t.model);
  if (config.delivery === "patch") {
    if (run.link.length || run.setup || config.ref !== t.baseSha || await G.headSha(t.worktree) !== t.baseSha ||
      await G.isDirty(t.worktree)) throw new Error("Cloud patch checkout changed. Start a clean task at a published commit.");
  }
  const reports = config.shareReports ? (t.dependsOn ?? []).map((id) => {
    const parent = getTask(run, id);
    if (parent.role !== "research") throw new Error("Cloud workers only accept authorized research reports");
    return parent.attempts.at(-1)?.resultText?.slice(0, 4000) ?? "";
  }) : [];
  const prompt = cloudPrompt({ ...t, cloud: config }, reports, t.cloudFeedback);
  if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
  t.cloudFeedback = undefined;
  const controller = new AbortController();
  controllers.set(t, controller);
  const timeoutMs = clampTimeout(t.timeoutMin * 60_000);
  const deadline = Date.now() + timeoutMs;
  const timer = setTimeout(() => { t.timedOut = true; controller.abort(); }, timeoutMs);
  const handle = resume && t.sessionId ? t.sessionId : crypto.randomUUID();
  t.state = "running";
  t.sessionId = a.sessionId = handle;
  save(run, true);
  const record = (ticket: Ticket) => {
    const { output: _output, ...metadata } = ticket;
    a.remote = metadata;
    a.usage = ticket.usage;
    t.progress.last = provider + " · " + (ticket.detail ?? ticket.state);
    t.progress.at = Date.now();
    save(run, true);
    notify();
  };
  try {
    // Never abort a creation request halfway. Obtain its remote id first so
    // cancellation can address the exact run even if it raced a slow POST.
    controller.signal.throwIfAborted();
    const active = resume ? await followCloud(handle, prompt, t.model, true)
      : await startCloud(config, provider, prompt, t.model, handle, true);
    record(active);
    controller.signal.throwIfAborted();
    const result = await pollCloud(handle, deadline, controller.signal, record);
    if (result.state === "running" && Date.now() >= deadline) t.timedOut = true;
    controller.signal.throwIfAborted();
    if (result.state !== "finished") throw new Error("Remote state: " + result.state + " (" + result.detail + ")");
    a.resultText = result.output ?? "";
    if (config.delivery === "patch") {
      await applyCloudPatch(t.worktree, t.files, a.resultText, t.baseSha);
    }
    a.turns = t.progress.turns = 1;
    a.exitCode = 0;
  } catch (e) {
    a.isError = true;
    a.exitCode = 1;
    a.subtype = t.engine;
    a.resultText = (e as Error).message + " (cloudId " + handle + ")";
    if (t.cancelRequested || t.timedOut) {
      try { record(await cancelCloud(handle)); }
      catch { t.error = "Remote cancellation unconfirmed. Check cloudId " + handle + " for billable work."; }
    }
  } finally {
    clearTimeout(timer);
    controllers.delete(t);
    a.endedAt = Date.now();
  }
  t.state = "finishing";
  if (t.timedOut) t.error ??= "Timed out. Requested remote cancellation for " + handle;
  await finish(run, t, a);
}

// Keep bounded activity labels for the timeline, never shell arguments or a raw tool response.
function reportStep(t: Task, label: string, count = 1) {
  const kind = /^(read|write|edit|list|grep|search|find|bash|command|shell|patch|fetch|glob|test|permission)\b/i.exec(label);
  const steps = t.steps ??= [];
  steps.push({ at: Date.now(), attempt: t.attempts.length, tool: kind?.[0].toLowerCase() ?? "tool", count });
  if (steps.length > 60) steps.shift();
}

async function acpWorker(run: Run, t: Task, a: Attempt, spec: EngineSpec, prompt: string, resume: boolean) {
  const controller = new AbortController();
  controllers.set(t, controller);
  t.state = "running";
  const timer = setTimeout(() => {
    t.timedOut = true;
    controller.abort();
  }, clampTimeout(t.timeoutMin * 60_000));
  try {
    const result = await runAcp({
      spec, cwd: t.worktree, session: resume ? t.sessionId : undefined,
      model: t.model, effort: t.effort, prompt, signal: controller.signal,
      reportOnly: reportOnly(t), sandbox: t.sandbox, permissionMode: run.permissionMode,
      sessionStarted(id) { t.sessionId = a.sessionId = id; save(run, true); },
      configured(model, effort) {
        a.model = model;
        a.observedEffort = effort;
        save(run, true);
      },
      progress(kind, value) {
        if (kind === "text") t.progress.lastText = value;
        else {
          if (kind === "tool") { t.progress.tools++; reportStep(t, value); }
          t.progress.last = value;
        }
        t.progress.at = Date.now();
        save(run);
        notify();
      },
    });
    a.resultText = result.text;
    a.usage = result.usage;
    a.resumed = result.resumed;
    a.permissionsDenied = result.denied;
    a.subtype = result.stop;
    a.turns = t.progress.turns = 1;
    a.isError = result.stop !== "end_turn" || (!result.text.trim() && result.denied > 0);
    a.exitCode = a.isError ? 1 : 0;
  } catch (e) {
    a.exitCode = 1;
    a.isError = true;
    a.subtype = "ACP";
    a.resultText = (e as Error).message;
  } finally {
    controllers.delete(t);
    clearTimeout(timer);
    a.endedAt = Date.now();
  }
  t.state = "finishing";
  if (t.timedOut) t.error = "ACP worker timed out. Partial changes are kept on the branch.";
  await finish(run, t, a);
}

async function runWorker(run: Run, t: Task) {
  const spec = getEngine(t.engine);
  const kind = spec?.kind ?? "claude"; // unknown legacy engine id: historical claude launch
  // Only the DeepSeek engines bill to a DeepSeek key; claude-api fetches its own provider key in
  // its launch, and generic/muse workers need none here.
  const key = kind === "dsh" || kind === "claude" ? await deepseekKey() : "";
  const settingsChanged = t.conversation ? false : applyPanelSettings(run, t);
  await preflight(run.quotaPolicy, t.engine, t.model);
  if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
  const wasResuming = !!(t.resume && t.sessionId);
  const resume = wasResuming && !settingsChanged;
  let input = t.pendingInput ?? taskPrompt(t);
  if (wasResuming && settingsChanged && t.pendingInput) {
    input = `${taskPrompt(t)}\n\nThe previous attempt's changes are already in this worktree. Continue from them.\n\n${t.pendingInput}`;
  }
  if (t.role || t.dependsOn?.length) input += "\n\n## Collaboration contract\n" + handoff(run, t);
  if (run.study) input += "\n" + studyContext(run,t);
  const a: Attempt = { engine: t.engine, requestedModel: t.model, requestedEffort: t.effort, n: t.attempts.length + 1, startedAt: Date.now() };
  if (run.quotaPolicy && run.quotaPolicy !== "off") {
    const q = await quotaFor(t.engine, t.model);
    const shared = q.windows.filter((w) => !w.bucket || w.bucket === "codex");
    a.quotaAtStart = shared.length ? shared.map((w) => w.label + " " + w.remainingPercent + "%").join(" / ") : q.status;
    if (t.cancelRequested || stopping) { t.state = "cancelled"; return; }
  }
  if (t.nextFeedback) a.feedback = t.nextFeedback;
  t.nextFeedback = undefined;
  t.attempts.push(a);
  t.pendingInput = undefined;
  t.resume = false;
  t.timedOut = false;
  t.progress = { turns: 0, tools: 0, at: Date.now() };
  if (spec?.kind === "cloud") return await cloudWorker(run, t, a, resume);
  if (spec?.kind === "acp") {
    // A worker without session/load receives the complete assignment again on retry.
    const context = resume ? taskPrompt(t) + "\n\n" + input : input;
    return await acpWorker(run, t, a, spec, systemPrompt(run, t) + "\n\n" + context, resume);
  }
  // Codex nesting is prepared before the prompt is built so a successful setup is announced in it.
  if (kind === "generic") t.nestedHarness = !run.study && !t.conversation && t.engine === "codex" && nestedAllowed() && !reportOnly(t);
  // Muse and generic CLIs have no system-prompt channel, so the worker rules ride at the top of
  // the prompt text for every delivery mode (file for muse, spec delivery for generic).
  const museInput = kind === "muse" ? `${systemPrompt(run, t)}\n\n---\n\n${input}` : input;
  const genericInput = kind === "generic" ? `${systemPrompt(run, t)}\n\n---\n\n${input}` : input;
  const launch = kind === "dsh"
    ? dshLaunch(run, t, a, key, resume)
    : kind === "muse"
    ? museLaunch(run, t, a, resume, museInput)
    : kind === "claude-api"
    ? claudeApiLaunch(run, t, a, resume)
    : kind === "generic"
    ? genericLaunch(run, t, a, resume, genericInput)
    : claudeLaunch(run, t, a, key, resume);
  const [cmd, args] = workerCommand(launch.cmd, launch.args);
  const child = new Deno.Command(cmd, {
    args,
    cwd: t.worktree,
    env: { ...launch.env, DS_WORKERS_HUB: "off", DS_WORKERS_DEPTH: String(workerDepth() + 1) },
    clearEnv: true,
    ...(IS_WIN ? {} : { detached: true }), // its own process group, so nothing it starts outlives it
    stdin: launch.feedStdin === false ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const pkey = `${run.id}/${t.id}`;
  procs.set(pkey, child);
  t.pid = child.pid;
  t.state = "running";
  if (t.cancelRequested) void killTree(child.pid); // cancel arrived while the process was starting
  save(run);
  notify();
  if (launch.feedStdin !== false) {
    (async () => {
      const w = child.stdin.getWriter();
      await w.write(new TextEncoder().encode(launch.stdinText ?? input));
      await w.close();
    })().catch(() => {});
  }
  const timer = setTimeout(() => {
    t.timedOut = true;
    void killTree(child.pid);
  }, clampTimeout(t.timeoutMin * 60_000));
  const writeAll = async (file: Deno.FsFile | null, chunk: Uint8Array) => {
    if (!file) return;
    let off = 0;
    while (off < chunk.byteLength) {
      const n = await file.write(chunk.subarray(off));
      if (!n) break;
      off += n;
    }
  };
  const errors = new Tail(16_000);
  let logFile: Deno.FsFile | null = null;
  let errFile: Deno.FsFile | null = null;
  let status: Deno.CommandStatus;
  try {
    try {
      logFile = await Deno.open(join(runDir(run.id), `${t.id}.jsonl`), { create: true, append: true, mode: 0o600 });
    } catch (e) {
      log("log open failed", run.id, t.id, String(e));
    }
    try {
      errFile = await Deno.open(join(runDir(run.id), `${t.id}.stderr.txt`), { create: true, append: true, mode: 0o600 });
    } catch (e) {
      log("stderr log open failed", run.id, t.id, String(e));
    }
    const pipes = new Pipes();
    // One event in an unexpected shape must not stop the reader: a worker whose pipe is full hangs.
    const onLine = (line: string) => {
      const before = t.progress.tools;
      try { launch.onLine(line); } catch (e) { log("unreadable worker event", run.id, t.id, String(e)); }
      if (t.progress.tools > before) reportStep(t, t.progress.last ?? "", t.progress.tools - before);
    };
    const readOut = (async () => {
      const dec = new TextDecoder();
      let buf = "";
      let logOk = !!logFile;
      await pipes.read(child.stdout, async (chunk) => {
        if (logOk) {
          try { await writeAll(logFile, chunk); } catch { logOk = false; }
        }
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          onLine(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
      if (buf.trim()) onLine(buf);
    })();
    let errOk = !!errFile;
    const readErr = pipes.read(child.stderr, async (chunk) => {
      errors.push(chunk);
      if (errOk) {
        try { await writeAll(errFile, chunk); } catch { errOk = false; }
      }
    });
    await pipes.settle(child.status);
    await Promise.allSettled([readOut, readErr]);
    status = await child.status;
    stopGroup(child.pid);
  } finally {
    clearTimeout(timer);
    try { logFile?.close(); } catch { /* already closed */ }
    try { errFile?.close(); } catch { /* already closed */ }
    procs.delete(pkey);
    t.pid = undefined;
  }
  a.endedAt = Date.now();
  a.exitCode = status.code;
  if (t.engine === "qoder" && a.isError === undefined) {
    a.isError = true;
    a.subtype = "missing Qoder result";
    a.resultText = /not logged in|please run \/login/i.test(errors.wholeLines())
      ? "Not logged in. Run qoder login in a terminal, then retry."
      : "Qoder exited without a final stream-json result. Inspect the worker stderr before retrying.";
  }
  if (status.code !== 0 || a.isError) {
    a.stderr = tailText(redact(errors.wholeLines()), 6, 600) || undefined; // hide first, then shorten
  }
  t.state = "finishing";
  if (t.timedOut) t.error = `Timed out after ${t.timeoutMin} min; partial work is kept on the branch.`;
  notify();
  await finish(run, t, a);
}

async function finish(run: Run, t: Task, a: Attempt) {
  let recordError = "";
  try {
    const sha = await G.checkpoint(t.worktree, `${t.id}: ${t.title} (attempt ${a.n})`, run.link);
    if (sha) { t.merged = false; t.landed = false; }
    t.headSha = (await G.git(t.worktree, ["rev-parse", "HEAD"])).stdout.trim();
    if (t.headSha === t.baseSha) {
      // No diff to compute. Still run verify and the post-check snapshot guard.
      t.changed = [];
      t.outOfScope = [];
      t.diffStat = "";
      t.patchFile = undefined;
    } else {
      const changes = await G.rawDiff(run.repo, t.baseSha, t.headSha);
      t.changed = changes.map((c) => c.path);
      const allowed = t.conversation && t.files.length ? (p:string) => t.files.includes(p) : scopeMatcher(t.files);
      t.outOfScope = t.files.length ? t.changed.filter((p) => !allowed(p)) : [];
      t.diffStat = await G.diffStat(run.repo, t.baseSha, t.headSha);
      t.patchFile = join(runDir(run.id), `${t.id}.patch`);
      Deno.writeFileSync(t.patchFile, await G.patch(run.repo, t.baseSha, t.headSha), { mode: 0o600 });
      escalate(run, schedulingSummary(run).risk);
    }
  } catch (e) {
    recordError = `Could not record the worker's changes: ${(e as Error).message}`;
    log("record failed", run.id, t.id, recordError);
    t.error = `${t.error ? t.error + " " : ""}${recordError}`;
  }
  // Do not wake wait/cleanup on a terminal state until the checkpoint has finished.
  if (t.cancelRequested) { t.state = "cancelled"; return; }
  if (t.timedOut) { t.state = "timeout"; return; }
  const workerOk = a.exitCode === 0 && a.isError !== true;
  if (t.verify && !recordError && !t.cancelRequested && !stopping) {
    t.verifyResult = await runCheck(t.verify, t.worktree, join(runDir(run.id), `${t.id}.verify.txt`), (pid) => (t.pid = pid));
    t.pid = undefined;
    if (t.verifyResult.ok && !t.cancelRequested) {
      try {
        await checkSnapshot(t, run.link);
      } catch (e) {
        t.verifyResult.ok = false;
        t.verifyResult.tail += "\n" + String(e);
        recordError = String(e);
      }
    }
  }
  if (t.cancelRequested) { t.state = "cancelled"; return; }
  if (recordError) {
    t.state = "failed";
    t.error = recordError;
  } else if (!workerOk) {
    t.state = "failed";
    t.error = a.isError
      ? `Worker stopped with ${a.subtype ?? "an error"}: ${clip(a.resultText ?? "", 400)}`
      : `Worker exited with code ${a.exitCode} and no result. See ${join(runDir(run.id), `${t.id}.stderr.txt`)}`;
  } else if (t.role === "research" && !a.resultText?.trim()) {
    t.state = "failed";
    t.error = "Research worker returned no report.";
  } else if (reportOnly(t) && t.changed?.length) {
    t.state = "failed";
    t.error = "A report-only task changed files; inspect the patch and use a new task.";
  } else if (run.requireAcceptance && t.changed?.length && !t.files.length) {
    t.state = "failed";
    t.error = "Acceptance requires explicit file scope. Supply files on retry.";
  } else if (run.strictScope && t.outOfScope?.length) {
    t.state = "failed";
    t.error = "Files outside scope: " + t.outOfScope.join(", ");
  } else if (t.verifyResult && !t.verifyResult.ok) {
    t.state = "failed";
    t.error = `Check \`${t.verify}\` failed (exit ${t.verifyResult.code}).`;
  } else {
    if (run.study) await recordStudyStage(run,t);
    if (t.role === "review") {
      t.verdict = core<string>("verdict", {report: a.resultText});
      if (t.verdict !== "PASS") {
        t.state = "failed";
        t.error = "Review requests changes. Read the findings and retry upstream before re-review.";
        return;
      }
    }
    t.state = "done";
    t.error = undefined;
  }
}

// ---------- reporting ----------

function taskTime(t: Task): number {
  return t.attempts.reduce((s, a) => s + ((a.endedAt ?? Date.now()) - a.startedAt), 0);
}

function runTimes(run: Run) {
  const now = Date.now();
  let first = Infinity, last = 0, workerMs = 0;
  for (const task of run.tasks) {
    for (const attempt of task.attempts) {
      const end = attempt.endedAt ?? now;
      first = Math.min(first, attempt.startedAt);
      last = Math.max(last, end);
      workerMs += Math.max(0, end - attempt.startedAt);
    }
  }
  return { wallMs: Math.max(0, last - first), workerMs };
}

function usageOf(t: Task): Usage {
  const u = { input: 0, output: 0, cacheRead: 0 };
  for (const a of t.attempts) {
    u.input += tokenCount(a.usage?.input);
    u.output += tokenCount(a.usage?.output);
    u.cacheRead += tokenCount(a.usage?.cacheRead);
  }
  return u;
}

function nowText(t: Task): string {
  if (t.state === "running") return t.progress.last ?? "starting";
  if (t.state === "preparing") return "creating worktree";
  if (t.state === "finishing") return t.verify ? `checking: ${t.verify}` : "recording changes";
  if (t.state === "queued") return t.waitingFor ?? (t.attempts.length ? "queued for retry" : "waiting for a free slot");
  const n = t.changed?.length ?? 0;
  const v = t.verifyResult ? (t.verifyResult.ok ? "check passed" : "check FAILED") : t.verify ? "check skipped" : "";
  const s = [`${n} file${n === 1 ? "" : "s"}`, v, t.outOfScope?.length ? `${t.outOfScope.length} outside scope` : ""].filter(Boolean).join(" · ");
  return t.state === "done" ? s : `${t.error ? clip(t.error.split("\n")[0], 90) : t.state}${n ? " · " + s : ""}`;
}

const ROLE_NAMES: Record<string, string> = { research: "调查", review: "复核", implement: "实现", synthesize: "汇总" };

/** What the panel shows a person. Waiting and failure reasons come from explainTask instead. */
function panelNow(t: Task): string {
  if (t.state === "running") return t.progress.last ?? "刚开始，正在读任务";
  if (t.state === "preparing") return "正在准备独立工作区";
  if (t.state === "finishing") return t.verify ? `正在检查：${t.verify}` : "正在保存改动";
  if (t.state === "done") {
    if (t.role === "review") return t.verdict === "PASS" ? "复核通过" : "已交报告";
    return t.changed?.length ? `改了 ${t.changed.length} 个文件` : reportOnly(t) ? "已交报告" : "没有改动文件";
  }
  return "";
}

export function engineLabel(engine: Engine | undefined): string {
  if (!engine) return "Claude Code";
  return getEngine(engine)?.label ?? engine;
}

// Distinct task engines in first-appearance order, and their display label for run headers.
function runEngines(run: Run): string[] {
  return [...new Set(run.tasks.map((t) => t.engine))];
}

function runEngineLabel(run: Run): string {
  const engines = runEngines(run);
  if (engines.length > 1) return `mixed (${engines.map((e) => engineLabel(e)).join(", ")})`;
  return engineLabel(engines[0] ?? run.engine);
}

export function statusText(run: Run, note = ""): string {
  const rows = run.tasks.map((t) => [
    t.id,
    t.state,
    t.role ?? "implement",
    t.dependsOn?.join(",") || "-",
    String(t.attempts.length || "-"),
    fmtMs(t.attempts.length ? taskTime(t) : undefined),
    String(t.state === "running" ? t.progress.turns : t.attempts.at(-1)?.turns ?? t.progress.turns ?? "-"),
    nowText(t),
  ]);
  const head = ["TASK", "STATE", "ROLE", "DEPENDS ON", "TRY", "TIME", "TURNS", "NOW / RESULT"];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]))).join("  ");
  const count = (s: TaskState) => run.tasks.filter((t) => t.state === s).length;
  const { wallMs: wall, workerMs: work } = runTimes(run);
  const u = run.tasks.map(usageOf).reduce((x, y) => ({ input: x.input + y.input, output: x.output + y.output, cacheRead: x.cacheRead + y.cacheRead }), { input: 0, output: 0, cacheRead: 0 });
  const lines = [
    `Run ${run.id} · ${run.repo} · base ${run.baseSha.slice(0, 8)} (${run.baseLabel}) · ${runEngineLabel(run)} workers${run.cleaned ? " · cleaned up" : ""}`,
    fmt(head),
    ...rows.map(fmt),
    `done ${count("done")} · running ${count("running") + count("preparing") + count("finishing")} · queued ${count("queued")} · blocked ${count("blocked")} · failed ${count("failed") + count("timeout")} · cancelled ${count("cancelled")}` +
    (wall ? ` · wall ${fmtMs(wall)}, worker time ${fmtMs(work)} (${(work / wall).toFixed(1)}x)` : ""),
    `tokens: in ${fmtTokens(u.input)} (cache hits ${fmtTokens(u.cacheRead)}) · out ${fmtTokens(u.output)}`,
  ];
  if (run.integration) {
    const I = run.integration;
    lines.push(`integration: ${I.merged.length} merged into ${I.branch}${I.conflict ? ` · CONFLICT while merging ${I.conflict.taskId}` : ""}${I.verifyResult ? ` · check ${I.verifyResult.ok ? "passed" : "FAILED"}` : ""}${run.landedSha ? " · landed" : ""}`);
  }
  if (run.risk) lines.push("Risk: " + run.risk.level + " " + run.risk.reasons.join(", ") +
    (run.requireAcceptance ? " · acceptance required before land" : ""));
  if (run.retrospective?.repeated.length) lines.push("Replan required: " + run.retrospective.repeated.map((t)=>t.id + " (" + t.kind + ")").join(", "));
  if (!run.cleaned) {
    // Say who needs help and why, so the coordinator can act (or explain it) without opening logs.
    const help = run.tasks.flatMap((t) => {
      const advice = explainTask(t, engineLabel(t.engine));
      return advice && (advice.act || ["quiet", "blocked"].includes(advice.code)) ? [`- ${t.id}: ${advice.en.what}. Next: ${advice.en.next}.`] : [];
    });
    if (help.length) lines.push("Needs attention:", ...help);
    const { en } = explainRun(run, acceptanceState(run), !exists(run.repo));
    lines.push(`Where it stands: ${en.what}. Next: ${en.next}.`);
  }
  if (note) lines.push("", note);
  return lines.join("\n");
}

export function inspectRun(id: string) {
  const r = runs.get(id);
  return r && (saveTimers.has(id) || unfinished(r)) ? r : history.lookup(id);
}

export function knownRuns() {
  return history.scan([...runs.values()].filter((r) => saveTimers.has(r.id) || unfinished(r)));
}

function readHistory(items: HistoryItem[], limit: number, includeCleaned = false): Run[] {
  const result: Run[] = [];
  for (const item of items) {
    if (!includeCleaned && item.cleaned) continue;
    const run = item.read();
    if (run && (includeCleaned || !run.cleaned)) result.push(run);
    if (result.length === limit) break;
  }
  return result;
}

export function listRunsText(): string {
  const all = readHistory(knownRuns(), 15, true);
  if (!all.length) return "No runs yet.";
  return all.map((r) => {
    const c = (s: TaskState) => r.tasks.filter((t) => t.state === s).length;
    const active = r.tasks.filter((t) => !TERMINAL.has(t.state)).length;
    return `${r.id}  ${new Date(r.createdAt).toLocaleString()}  ${r.repo}  tasks ${r.tasks.length} (done ${c("done")}, active ${active}, failed ${c("failed") + c("timeout")})${r.landedSha ? " · landed" : ""}${r.cleaned ? " · cleaned" : ""}`;
  }).join("\n");
}

// ---------- worker panel snapshot ----------
// Active runs first. Local workers have fresher progress than their last
// save, while the disk is authoritative once another host can retry a run.

export type PanelPhase = "working" | "resting" | "done" | "failed";

export interface PanelTask {
  id: string;
  title: string;
  state: TaskState;
  phase: PanelPhase;
  phaseLabel: string;
  attempts: number;
  turns: number;
  tools: number;
  elapsedMs: number;
  now: string;
  lastText?: string;
  changed: number;
  verify: "passed" | "failed" | "skipped" | null;
  outOfScope: number;
  engine: string;
  engineLabel: string;
  model: string;
  effort: string;
  /** Explicit sandbox override in panel vocabulary: "on" | "off" | "default" (follow permissionMode). */
  sandbox: string;
  nextSettings?: { model: string; effort: string; sandbox: string };
  /** What happened and what to do about it, in plain words. Absent while all is well. */
  advice?: Words & { code: string; act: boolean };
  /** Which buttons make sense right now. */
  canStop: boolean;
  canRetry: boolean;
  error?: string;
}

export interface PanelRun {
  stoppable: number;
  taskCount: number;
  tokens: ReturnType<typeof usageSummary>;
  workflow?: ReturnType<typeof panelWorkflow>;
  /** Whether it can be cleared from the panel, and which finished work would be lost with it. */
  canClean: boolean;
  unlanded: string[];
  /** The project folder is gone or its disk is not connected. */
  missing: boolean;
  /** Where the run stands and whose move it is. */
  summary: Words & { code: string; act: boolean };
  id: string;
  repo: string;
  engine: Engine | undefined;
  engines: string[];
  engineLabel: string;
  baseLabel: string;
  createdAt: number;
  landed: boolean;
  cleaned: boolean;
  wallMs: number;
  workerMs: number;
  ratio: number;
  counts: Record<PanelPhase, number>;
  tasks: PanelTask[];
}

export interface PanelSnapshot {
  generatedAt: number;
  runs: PanelRun[];
  page?: ReturnType<typeof pageTasks>;
}

function panelPhase(t: Task): { phase: PanelPhase; label: string } {
  switch (t.state) {
    case "preparing":
      return { phase: "working", label: "上工准备" };
    case "running":
      return { phase: "working", label: "工作中" };
    case "finishing":
      return { phase: "working", label: "收尾检查" };
    case "queued":
      return { phase: "resting", label: t.attempts.length ? "休息待命（等返工）" : "休息待命" };
    case "done":
      return { phase: "done", label: "已完工" };
    case "blocked":
      return { phase: "failed", label: "还没开始" };
    case "failed":
      return { phase: "failed", label: "失败" };
    case "timeout":
      return { phase: "failed", label: "已超时" };
    case "cancelled":
      return { phase: "resting", label: "已停止休息" };
    case "interrupted":
      return { phase: "resting", label: "中断休息" };
  }
}

function acceptanceState(run: Run): ReturnType<typeof decision> | undefined {
  const i = run.integration;
  if (!i?.headSha || !run.requireAcceptance) return undefined;
  try {
    return decision(run, integrationInputs(run, i));
  } catch {
    return undefined;
  }
}

function panelWorkflow(run: Run) {
  if (!run.risk) return undefined;
  const retro = run.retrospective;
  const i = run.integration;
  const result = acceptanceState(run);
  return {
    level:run.risk.level, reasons:run.risk.reasons, required:!!run.requireAcceptance,
    missing:run.requireAcceptance ? result?.missing??["audit","ci","smoke"] : [],
    head:i?.headSha?.slice(0,10), stale:result?.stale, conflict:!!i?.conflict,
    failedCheck:i?.verifyResult?.ok===false, finished:!!retro,
    retryRate:retro?.retryRate, slowest:retro?.slowest, recovered:retro?.recovered,
    blocked:retro?.blocked, queueMs:retro?.queueMs, verifyMs:retro?.verifyMs,
    repeated:retro?.repeated.map((r)=>r.id), lessonCount:run.tasks.filter(t=>t.prior).length,
  };
}

export function panelSnapshot(query?: PanelQuery): PanelSnapshot {
  const items = knownRuns().filter((item) => !item.cleaned).sort((a, b) => Number(b.active) - Number(a.active));
  const focus = query?.focus ? items.findIndex((item) => item.id === query.focus) : -1;
  const lastGroup = Math.floor(Math.max(0, items.length - 1) / GROUP_SIZE);
  const group = focus >= 0 ? Math.floor(focus / GROUP_SIZE) : Math.min(query?.group ?? 0, lastGroup);
  const recent = readHistory(items.slice(group * GROUP_SIZE), GROUP_SIZE);
  const snapshot: PanelSnapshot = {
    generatedAt: Date.now(),
    runs: recent.map((run) => {
      const counts: Record<PanelPhase, number> = { working: 0, resting: 0, done: 0, failed: 0 };
      const missing = !exists(run.repo);
      const settings = noteOwners(run, ".settings.json");
      const tasks: PanelTask[] = run.tasks.map((t) => {
        const { phase, label } = panelPhase(t);
        const latest = t.attempts.at(-1);
        const details = [
          latest?.quotaAtStart ? "启动时剩余额度 " + latest.quotaAtStart : "",
          latest?.observedEffort ? "确认档位 " + latest.observedEffort : "",
          latest?.permissionsDenied ? "已拒绝 " + latest.permissionsDenied + " 次授权" : "",
          latest?.remote ? "云端 " + latest.remote.state : "",
          latest?.remote?.acusConsumed != null ? latest.remote.acusConsumed + " ACU" : "",
        ];
        const advice = explainTask(t, engineLabel(t.engine));
        const canRetry = !missing && panelRetryable(run, t);
        const next = !settings || settings.has(t.id) ? pendingPanelSettings(run, t) : undefined;
        const pendingSandbox = next && "sandbox" in next ? sandboxVocab(next.sandbox) : sandboxVocab(t.sandbox);
        const nextSettings = next && (next.model !== t.model || next.effort !== t.effort || pendingSandbox !== sandboxVocab(t.sandbox))
          ? { model: next.model, effort: next.effort, sandbox: pendingSandbox }
          : undefined;
        counts[phase]++;
        return {
          id: t.id,
          title: t.title,
          state: t.state,
          phase,
          phaseLabel: label,
          attempts: t.attempts.length,
          turns: t.state === "running" ? t.progress.turns : t.attempts.at(-1)?.turns ?? t.progress.turns ?? 0,
          tools: t.progress.tools,
          elapsedMs: t.attempts.length ? taskTime(t) : 0,
          now: [ROLE_NAMES[t.role ?? ""], t.dependsOn?.length && t.state !== "queued" ? "接在 " + t.dependsOn.join("、") + " 之后" : "", panelNow(t), ...details].filter(Boolean).join(" · "),
          canStop: !TERMINAL.has(t.state) && !t.cancelRequested,
          canRetry,
          ...(advice ? {
            advice: { code: advice.code, act: advice.act, what: advice.zh.what,
              next: canRetry ? advice.zh.next.replace("让助手重试", "点「重试」") : advice.zh.next },
          } : {}),
          ...(t.progress.lastText ? { lastText: t.progress.lastText } : {}),
          changed: t.changed?.length ?? 0,
          verify: t.verifyResult ? (t.verifyResult.ok ? "passed" : "failed") : t.verify && TERMINAL.has(t.state) ? "skipped" : null,
          outOfScope: t.outOfScope?.length ?? 0,
          engine: t.engine,
          engineLabel: engineLabel(t.engine),
          model: t.model,
          effort: t.effort,
          sandbox: sandboxVocab(t.sandbox),
          ...(nextSettings ? { nextSettings } : {}),
          ...(t.error ? { error: clip(t.error.split("\n")[0], 140) } : {}),
        };
      });
      const { wallMs, workerMs } = runTimes(run);
      const summary = explainRun(run, acceptanceState(run), missing);
      return {
        id: run.id,
        repo: run.repo,
        taskCount: tasks.length,
        stoppable: tasks.filter((t) => t.canStop).length,
        tokens: usageSummary(run),
        workflow:panelWorkflow(run),
        canClean: run.tasks.every((t) => TERMINAL.has(t.state)),
        unlanded: unlandedTasks(run).map((t) => t.id),
        missing,
        summary: { code: summary.code, act: summary.act, ...summary.zh },
        engine: run.engine,
        engines: runEngines(run),
        engineLabel: runEngines(run).map((e) => engineLabel(e)).join("、") || engineLabel(run.engine),
        baseLabel: run.baseLabel,
        createdAt: run.createdAt,
        landed: !!run.landedSha,
        cleaned: !!run.cleaned,
        wallMs,
        workerMs,
        ratio: wallMs ? workerMs / wallMs : 0,
        counts,
        tasks,
      };
    }),
  };
  if (query) snapshot.page = pageTasks(snapshot.runs, query, group, items.length);
  return snapshot;
}

// ---------- tool implementations ----------

export interface TaskSpecInput extends Assignment {
  cloud?: CloudTask;
  id: string;
  title?: string;
  prompt: string;
  files?: string[];
  verify?: string;
  engine?: string;
  model?: string;
  effort?: string;
  sandbox?: string;
  maxTurns?: number;
}

export interface DispatchInput extends Policy {
  study?: Study;
  quotaPolicy?: QuotaPolicy;
  repo: string;
  tasks: TaskSpecInput[];
  runId?: string;
  base?: string;
  context?: string;
  verify?: string;
  setup?: string;
  link?: string[];
  model?: string;
  effort?: string;
  maxParallel?: number;
  timeoutMin?: number;
  maxTurns?: number;
  allowedTools?: string[];
  permissionMode?: string;
  sandbox?: string;
  engine?: string;
}

const EFFORTS = new Set<string>(EFFORT_TIERS);

function ambientModel(engine: string) {
  const selected = Deno.env.get("DS_WORKERS_ENGINE")?.trim();
  return selected && selected !== engine ? undefined : envDefaultModel();
}

async function probeEngine(eng: string) {
  const spec = getEngine(eng);
  if (!spec) throw new Error("Unknown engine " + eng);
  if (spec.kind === "cloud") return; // destination() validates authorization, keys and provider.
  if (spec.kind === "dsh") {
    if (!findDsh()) throw new Error("DeepSeek Harness (DSH) is not installed. Set DS_WORKERS_DSH or use another engine.");
  } else if (spec.kind === "claude") findClaude();
  else if (spec.kind === "muse") findMuse();
  else requireEngineBinary(spec);
  if (spec.kind === "dsh" || spec.kind === "claude") await deepseekKey();
  if (spec.kind === "claude-api") claudeApiKey(spec);
}

export async function dispatch(a: DispatchInput): Promise<string> {
  return await mutations.run(() => doDispatch(a));
}

export async function studyStatus(runId: string) {
  return studyProgress(await getRun(runId));
}

export function studyRuns() {
  return readHistory(knownRuns().filter((r) => r.study), 40).filter((r) => r.study)
    .map((r) => ({ id: r.id, createdAt: r.createdAt, rounds: r.study!.rounds, ready: studyProgress(r).ready }));
}

export async function studyReport(runId: string) {
  return await mutations.run(async () => {
    const run = await getRun(runId);
    gate(run, studyTargets(run));
    return await exportStudy(run);
  });
}

// Only the local workbench can request a ZIP. Never expose an arbitrary
// repository or worktree through this endpoint. https://git-scm.com/docs/git-archive
export async function studyArchive(runId: string, head: string) {
  return await mutations.run(async () => {
    const run = await getRun(runId);
    gate(run, studyTargets(run));
    if (
      !run.study?.rounds || !canArchive(run) ||
      run.tasks.find((t) => t.id === "manuscript")?.headSha !== head
    ) {
      throw new Error("Stale view or study outside the local workbench");
    }
    const { stdout } = await G.git(run.repo, ["ls-tree", "-rlz", head]);
    const paths = stdout.split("\0").filter(Boolean);
    let size = 0;
    if (paths.length > 256) throw new Error("At most 256 study files per archive");
    for (const row of paths) {
      const match = /^100(?:644|755) blob [0-9a-f]+\s+(\d+)\t(.+)$/.exec(row);
      if (!match || (size += Number(match[1])) > 16 * 1024 * 1024) {
        throw new Error("Archive requires regular files up to 16 MiB total");
      }
      const name = match[2];
      if (
        !(name === "question.md" || name === "sources.json" || name.startsWith("inputs/") ||
          name.startsWith(run.study.outputDir + "/")) ||
        name.split("/").some((p) => p.startsWith(".") || /[\\:\p{Cc}]/u.test(p))
      ) throw new Error("Unexpected study archive path");
    }
    return (await G.git(run.repo, ["archive", "--format=zip", head])).bytes;
  });
}

// Keep the live task identities used by waiters, but publish no changes or
// cursor resets until the entire replacement queue has reached run.json.
function commitRequeue(run: Run, changes: Map<Task, Task>) {
  const staged = { ...run, owner: Deno.pid, tasks: run.tasks.map((t) => changes.get(t) ?? t) };
  save(staged, "dispatch");
  run.owner = staged.owner;
  run.retrospective = staged.retrospective;
  for (const [task, next] of changes) {
    Object.assign(task, next);
    readers.delete(task);
  }
}

// Retry is intentionally separate. Only previously unstarted tasks may be
// requeued together, after the coordinator explicitly addresses the failure.
export async function resumeStudy(runId: string, confirm: boolean) {
  if (workerDepth() || confirm !== true) throw new Error("Coordinator confirmation required to resume a study.");
  return await mutations.run(async () => {
    const run = await getRun(runId);
    if (!run.study || run.cleaned) throw new Error("Select an active study.");
    const pending = run.tasks.filter((t) =>
      !t.auditFor && (t.state === "blocked" || t.state === "interrupted") && t.attempts.length === 0
    );
    if (
      !pending.length || studyProgress(run).stale.length ||
      run.tasks.some((t) => !t.auditFor && t.state !== "done" && !pending.includes(t))
    ) {
      throw new Error("Repair failed or stale stages with retry and wait for them before resuming untouched stages.");
    }
    if (run.maxTokens && schedulingSummary(run).usedTokens >= run.maxTokens) throw new Error("Study token budget exhausted.");
    const queuedAt = Date.now();
    commitRequeue(run, new Map(pending.map((t) => [t, {
      ...t, state: "queued", queuedAt, seen: false,
      finishedAt: undefined, error: undefined, cancelRequested: undefined, waitingFor: undefined,
    }])));
    pump();
    return { runId, queued: pending.map((t) => t.id) };
  });
}

// An inbox turn has its own run, with no inherited setup, links or verification commands.
interface ConversationInput {
  thread?: string;
  projectId?: string;
  projectTask?: string;
  parent?: string;
  text: string;
  mode: Conversation["mode"];
  quoted?: string;
  sharedMemory?: boolean;
  agents: string[];
  files?: string[];
  guard: () => void;
}

export async function dispatchConversation(
  repo: string, base: string, tasks: Pick<TaskSpecInput, "id" | "engine" | "model" | "effort" | "prompt" | "title">[],
  info: ConversationInput,
) {
  if (workerDepth() || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base) || !tasks.length || tasks.length > 6 ||
    tasks.length !== info.agents.length || (info.files?.length && tasks.length !== 1)) throw new Error("Invalid conversation dispatch");
  let id = "";
  await mutations.run(() => doDispatch({
    repo, base, sandbox: "on", permissionMode: "acceptEdits", strictScope: true, maxParallel: 4,
    timeoutMin: 15, quotaPolicy: "block",
    tasks: tasks.map(({id, engine, model, effort, prompt, title}) =>
      ({id, engine, model, effort, prompt, title, files:info.files, role: info.files?.length ? "implement" : "research", sandbox: "on"})),
  }, undefined, { ...info, started: (runId) => { id = runId; } }));
  return id;
}

async function doDispatch(a: DispatchInput, auditFor?:Task["auditFor"], turn?: ConversationInput & { started(id: string): void }): Promise<string> {
  validateTasks(a);
  if (a.timeoutMin !== undefined && (!Number.isFinite(a.timeoutMin) || a.timeoutMin <= 0)) {
    throw new Error("timeoutMin must be a positive number of minutes");
  }
  const repo = await G.repoRoot(a.repo);
  let run: Run;
  let original: Run | undefined;
  const warnings: string[] = [];
  if (a.runId) {
    original = await getRun(a.runId);
    run = { ...original, tasks: [...original.tasks] };
    if (run.cleaned) throw new Error(`Run ${run.id} was cleaned up; start a new run.`);
    if (run.repo.toLowerCase() !== repo.toLowerCase()) throw new Error(`Run ${run.id} belongs to ${run.repo}, not ${repo}`);
  } else {
    const id = newRunId();
    run = {
      id, repo, createdAt: Date.now(), baseSha: "", baseLabel: "", link: [], allowedTools: [],
      permissionMode: "acceptEdits", maxParallel: Math.min(6, GLOBAL_MAX), tasks: [],
    };
  }
  // Validate the task specs before mutating the run or probing for worker binaries, so malformed
  // input fails identically on every machine (a missing dsh/claude must not mask a bad task id).
  const ids = new Set(run.tasks.map((t) => t.id));
  for (const s of a.tasks) {
    if (s.dependsOn?.some(id=>run.tasks.some(t=>t.id===id && t.auditFor))) throw new Error("Final audit is not a data dependency");
    if (ids.has(s.id)) throw new Error(`Duplicate task id ${s.id}`);
    if (typeof s.prompt !== "string" || !s.prompt.trim()) throw new Error(`Task ${s.id} has no prompt`);
    for (const e of [s.effort, a.effort]) if (e && !EFFORTS.has(e)) throw new Error(`effort must be one of ${[...EFFORTS].join(", ")}`);
    for (const sb of [s.sandbox, a.sandbox]) if (sb !== undefined && sb !== "on" && sb !== "off") throw new Error(`sandbox must be "on" or "off" (task ${s.id})`);
    ids.add(s.id);
  }
  // Nesting guard: a worker already at the depth limit must work directly, not dispatch more
  // workers. Checked after syntax validation so malformed input still fails the same way.
  if (workerDepth() >= maxWorkerDepth()) {
    throw new Error(`This worker is already at the maximum nesting depth (DS_WORKERS_DEPTH=${workerDepth()}, DS_WORKERS_MAX_DEPTH=${maxWorkerDepth()}); workers at max depth must work directly instead of dispatching sub-workers.`);
  }

  limits(a);
  if (run.study && !auditFor) throw new Error("A study has a fixed graph. Retry or resume its stages instead.");
  if (a.study !== undefined) {
    if (original) throw new Error("Cannot convert an existing run into a study.");
    plan(a);
    validateStudyBatch(a);
    run.study = a.study;
  }
  if (run.workflow === "adaptive" && a.workflow === "advisory") throw new Error("Cannot weaken workflow after dispatch");
  if (run.requireAcceptance && a.requireAcceptance === false) throw new Error("Cannot disable acceptance after dispatch");
  run.workflow = a.workflow ?? run.workflow ?? (original ? "advisory" : "adaptive");
  run.scheduling = a.scheduling ?? run.scheduling ?? "critical";
  run.requireAcceptance = a.requireAcceptance ?? run.requireAcceptance;
  if ((run.requireReview && a.requireReview === false) || (run.strictScope && a.strictScope === false)) {
    throw new Error("A later wave cannot disable an existing review or scope gate");
  }
  run.maxTokens = a.maxTokens ?? run.maxTokens;
  run.engineLimits = a.engineLimits ?? run.engineLimits;
  run.requireReview = a.requireReview ?? run.requireReview;
  run.strictScope = a.strictScope ?? run.strictScope;
  if (a.quotaPolicy !== undefined && !["off", "warn", "block"].includes(a.quotaPolicy)) {
    throw new Error("quotaPolicy must be off, warn or block");
  }
  if (run.quotaPolicy === "block" && a.quotaPolicy && a.quotaPolicy !== "block") {
    throw new Error("A later wave cannot disable quota blocking");
  }
  run.quotaPolicy = a.quotaPolicy ?? run.quotaPolicy;
  if (a.permissionMode) {
    if (!["acceptEdits", "bypassPermissions"].includes(a.permissionMode)) throw new Error("permissionMode must be acceptEdits or bypassPermissions");
    run.permissionMode = a.permissionMode;
  }
  // Sandbox default: explicit dispatch value wins, then DS_WORKERS_SANDBOX, else follow permissionMode.
  if (a.sandbox !== undefined) run.sandbox = a.sandbox as SandboxSetting;
  else if (!run.sandbox) {
    const envSandbox = envDefaultSandbox();
    if (envSandbox === "on" || envSandbox === "off") run.sandbox = envSandbox;
    else if (envSandbox) warnings.push(`DS_WORKERS_SANDBOX "${envSandbox}" is not "on" or "off"; ignoring it.`);
  }
  if (a.context !== undefined) run.context = a.context;
  if (a.verify !== undefined) run.verify = a.verify;
  if (a.setup !== undefined) run.setup = a.setup;
  if (a.link) {
    const normalizedLinks = a.link.map((l) => l.replace(/[\\/]+$/, ""));
    if (original && original.tasks.length && JSON.stringify(normalizedLinks) !== JSON.stringify(original.link)) {
      throw new Error("Cannot change shared links on an existing run; start a new run instead.");
    }
    run.link = normalizedLinks;
  }
  if (a.allowedTools) run.allowedTools = a.allowedTools;
  if (a.maxParallel !== undefined) run.maxParallel = Math.min(GLOBAL_MAX, a.maxParallel);
  // Per-task engines: each task may name its own engine, else the dispatch engine, else the run's
  // recorded default (run.engine, kept for compat), else the machine default. Waves of one run may
  // therefore mix engines; the header and the panel list every distinct engine in the run.
  const fallbackEngine: Engine = a.engine ?? run.engine ?? (a.tasks.every((t) => t.engine) ? a.tasks[0].engine! : pickDefaultEngine());
  const taskEngines = a.tasks.map((s) => s.engine ?? fallbackEngine);
  if (a.engine && !getEngine(a.engine)) {
    throw new Error(`Unknown engine "${a.engine}". Known engines: ${knownEngineIds().join(", ")}. Or register a custom engine with DS_WORKERS_CUSTOM_ENGINES.`);
  }
  for (let i = 0; i < a.tasks.length; i++) {
    if (!getEngine(taskEngines[i])) {
      throw new Error(`Unknown engine "${taskEngines[i]}" for task ${a.tasks[i].id}. Known engines: ${knownEngineIds().join(", ")}. Or register a custom engine with DS_WORKERS_CUSTOM_ENGINES.`);
    }
  }
  // Resolve every task's model against its own engine before touching any worker binary or API
  // key, so a mismatched model (e.g. a run-level model meant for another engine) fails the same
  // way everywhere, with that engine's guidance.
  const taskModels = a.tasks.map((s, i) => resolveEngineModel(taskEngines[i], s.model ?? a.model ?? ambientModel(taskEngines[i])));
  const allTasks = [...run.tasks, ...a.tasks];
  const destinations = a.tasks.map((s, i) => destination(taskEngines[i], taskModels[i], s, allTasks));
  for (const d of destinations) {
    if (!d) continue;
    if (d.delivery === "patch" && (a.base !== "head" || run.link.length || run.setup)) {
      throw new Error("Cloud patches require base: head without setup or shared links. Use a remote-visible commit.");
    }
    warnings.push("Billable cloud task on " + d.repo + ". Local files are never uploaded. Timeout/cancel requests remote cancellation.");
  }
  const envEffort = envDefaultEffort();
  const defaultEffort = envEffort && EFFORTS.has(envEffort) ? envEffort : "max";
  if (envEffort && !EFFORTS.has(envEffort)) {
    warnings.push(`DS_WORKERS_EFFORT "${envEffort}" is not a known tier (${[...EFFORTS].join(", ")}); ignoring it.`);
  }
  // Binary and key probes are per distinct engine in this wave: a wave that never uses dsh must
  // not fail (or fetch a DeepSeek key) because dsh is missing, and vice versa.
  const waveEngines = [...new Set(taskEngines)];
  const previous = turn ? a.tasks.map(() => undefined) : recall(repo, a.tasks, run);
  const priorRisk = original?.risk;
  const preview = schedule(run, { extra: a.tasks.map((s,i) => ({ ...s, engine: taskEngines[i] })), previous });
  const assessWave = (risk: Risk) => {
    // A run promoted from advisory to adaptive must retain earlier high-risk findings.
    if (run.workflow === "adaptive" && run.risk?.level === "high") run.requireAcceptance = true;
    escalate(run, risk);
    if (run.requireAcceptance && a.tasks.some(t => t.role !== "research" && t.role !== "review" && !t.files?.length)) {
      throw new Error("Acceptance requires files for each writer. Inspect the plan before dispatch.");
    }
  };
  assessWave(preview.risk);
  for (const [i,p] of previous.entries()) if (p) warnings.push(a.tasks[i].id + " · project lesson: " + p.advice);
  warnings.push(...preview.warnings);
  for (const eng of waveEngines) await probeEngine(eng);
  if (run.quotaPolicy && run.quotaPolicy !== "off") {
    const checks = taskEngines.map((engine, i) => preflight(run.quotaPolicy, engine, taskModels[i]));
    for (const note of new Set(await Promise.all(checks))) if (note) warnings.push(note);
  }
  run.engine ??= taskEngines[0];
  ensureDir(runDir(run.id));
  if ((a.maxTurns || a.tasks.some((s) => s.maxTurns)) && taskEngines.some((e) => {
    const k = getEngine(e)!.kind;
    return k !== "claude" && k !== "muse" && k !== "claude-api" && e !== "qoder";
  })) {
    warnings.push("maxTurns applies only to the claude, muse, qoder and claude-api engines; workers on other engines ignore it (timeoutMin still applies).");
  }
  if (a.allowedTools?.length && taskEngines.some((e) => {
    const k = getEngine(e)!.kind;
    return k !== "claude" && k !== "claude-api";
  })) {
    warnings.push("allowedTools applies only to the claude and claude-api engines; other workers are confined by their own sandbox/permission flags instead.");
  }
  for (let i = 0; i < a.tasks.length; i++) {
    const s = a.tasks[i];
    const spec = getEngine(taskEngines[i])!;
    if (spec.kind === "acp") {
      warnings.push(`Task ${s.id}: ACP sandboxing depends on ${spec.label}. Permission requests: ${spec.permissionPolicy ?? "deny"} (report-only always denies).`);
    }
    if (s.model && spec.kind === "generic" && !spec.modelFlag) {
      warnings.push(`Task ${s.id}: model "${taskModels[i]}" is ignored by the ${spec.label} CLI (it takes no model flag); that CLI will use its configured default model.`);
    }
  }

  // Base commit for the new tasks.
  const base = a.base ?? "snapshot";
  let baseSha: string, baseLabel: string;
  const head = await G.headSha(repo);
  if (base === "snapshot") {
    const dirty = await G.isDirty(repo);
    if (dirty) {
      baseSha = await repoLock(repo).run(() => G.snapshot(repo, join(runDir(run.id), `snapshot-${Date.now()}.index`)));
      baseLabel = "snapshot of the working tree, uncommitted changes included";
    } else {
      if (!head) throw new Error("The repository has no commits and no files to snapshot.");
      baseSha = head;
      baseLabel = "HEAD";
    }
  } else if (base === "head") {
    if (!head) throw new Error("The repository has no commits yet.");
    baseSha = head;
    baseLabel = "HEAD";
    if (await G.isDirty(repo)) warnings.push("The working tree has uncommitted changes; base \"head\" leaves them out of the workers' copies.");
  } else if (base === "integration") {
    if (!run.integration?.headSha) throw new Error("This run has no integration branch yet; call integrate first.");
    if (run.integration.conflict) throw new Error("The integration branch has an unresolved merge; finish it first.");
    baseSha = run.integration.headSha;
    baseLabel = "integration branch";
  } else {
    baseSha = await G.resolveCommit(repo, base);
    baseLabel = base;
  }
  if (a.study) await checkStudyBase(repo,baseSha,a.study);
  if (!run.baseSha) {
    run.baseSha = baseSha;
    run.baseLabel = baseLabel;
  }
  for (const d of destinations) if (d) await checkPatchBase(repo, baseSha, d);

  for (const d of ["node_modules", ".venv", "venv", "vendor"]) {
    if (exists(join(repo, d)) && !run.link.includes(d)) {
      const ignored = (await G.git(repo, ["check-ignore", "-q", d], { check: false })).code === 0;
      if (ignored && !run.setup) {
        warnings.push(`${d}/ is git-ignored, so worktrees start without it. Pass link: ["${d}"] to share it read-only, or setup to rebuild it.`);
      }
    }
  }

  for (let i = 0; i < a.tasks.length; i++) {
    const s = a.tasks[i];
    run.tasks.push({
      ...(turn ? { conversation: {
        thread: turn.thread ?? run.id + "/" + a.tasks[0].id, parent: turn.parent,
        projectId: turn.projectId, projectTask: turn.projectTask,
        text: turn.text, mode: turn.mode, agent: turn.agents[i], quoted: turn.quoted, sharedMemory: turn.sharedMemory,
      }} : {}),
      id: s.id,
      risks: s.risks, prior:previous[i], queuedAt: Date.now(), auditFor,
      title: s.title?.trim() || s.id,
      prompt: s.prompt,
      role: s.role, dependsOn: s.dependsOn, priority: s.priority, weight: s.weight,
      files: s.files ?? [],
      verify: s.verify ?? run.verify,
      context: run.context,
      engine: taskEngines[i],
      cloud: destinations[i],
      model: taskModels[i],
      effort: s.effort ?? a.effort ?? defaultEffort,
      sandbox: (s.sandbox ?? run.sandbox) as SandboxSetting | undefined,
      maxTurns: s.maxTurns ?? a.maxTurns,
      timeoutMin: a.timeoutMin ?? 30,
      branch: `dsh/${run.id}/${s.id}`,
      worktree: join(wtDir(run.id), s.id),
      baseSha,
      state: "queued",
      attempts: [],
      progress: { turns: 0, tools: 0 },
    });
  }
  if (a.tasks.some((s) => !sandboxOn(run.permissionMode, s.sandbox ?? run.sandbox))) {
    warnings.push("sandbox off for this dispatch: workers run without their engine's sandbox (each engine maps this to its own flags; the engines tool lists them). They are still expected to stay inside their worktree.");
  }
  // Worker completion can escalate the live run during Git or quota checks. Reassess
  // the staged tasks under the new policy before replacing that live snapshot.
  if (original?.risk && original.risk !== priorRisk) {
    escalate(run, original.risk);
    assessWave(schedulingSummary(run).risk);
  }
  if (run.requireAcceptance) warnings.push("Landing requires a final audit, CI and a runtime smoke check against the integration commit.");
  turn?.guard();
  run.owner = Deno.pid;
  // Commit the staged wave before exposing its tasks or policy to any worker.
  save(run, "dispatch");
  if (original) run = Object.assign(original, run);
  runs.set(run.id, run);
  pump();
  turn?.started(run.id);
  const engineCounts = new Map<string, number>();
  for (const t of run.tasks) engineCounts.set(t.engine, (engineCounts.get(t.engine) ?? 0) + 1);
  const workersText = [...engineCounts.entries()].map(([eng, n]) => `${engineLabel(eng)} x${n}`).join(" + ");
  const lines = [
    `${a.runId ? "Added" : "Started"} ${a.tasks.length} task(s) in run ${run.id}; up to ${run.maxParallel} run at once.`,
    `Base: ${baseSha.slice(0, 8)} (${baseLabel}). Workers: ${workersText}${run.sandbox ? ` · sandbox ${run.sandbox}` : ""}. Worktrees: ${wtDir(run.id)}`,
    "Waves (dependency layers): " + preview.waves.map((ids) => ids.join("+")).join(" → "),
    ...warnings.map((w) => `Warning: ${w}`),
    "",
    statusText(run),
    "",
    `Next: wait with mode "any", format "review" for new reports and patches. Use result for details.`,
  ];
  return lines.join("\n");
}

export async function wait(
  a: { runId: string; taskIds?: string[]; mode?: string; timeoutSec?: number; format?: "table" | "review"; batchSize?: number; maxDiffChars?: number },
  progress?: (done: number, total: number, msg: string) => void,
  client?: string,
  signal?: AbortSignal,
): Promise<string> {
  const run = await getRun(a.runId);
  const tasks = a.taskIds?.length ? [...new Set(a.taskIds)].map((id) => getTask(run, id)) : run.tasks;
  const batch = a.batchSize ?? 3;
  const limit = a.maxDiffChars ?? 3000;
  if (a.format !== undefined && a.format !== "table" && a.format !== "review") throw new Error("Unknown wait format");
  if (!Number.isInteger(batch) || batch < 1 || batch > 10) throw new Error("batchSize must be 1..10");
  if (!Number.isInteger(limit) || limit < 0 || limit > 12000) throw new Error("maxDiffChars must be 0..12000");
  const mode = a.mode === "any" ? "any" : "all";
  const deadline = Date.now() + Math.max(1, Math.min(3600, a.timeoutSec ?? 240)) * 1000;
  const allDone = () => tasks.every((t) => TERMINAL.has(t.state));
  const cond = () => allDone() || (mode === "any" && tasks.some((t) => TERMINAL.has(t.state) && !hasRead(t, client)));
  let reported = -1, reportedAt = Date.now();
  while (!cond() && !stopping && !signal?.aborted && Date.now() < deadline) {
    await new Promise<void>((res) => {
      const tm = setTimeout(() => l(), Math.max(1, Math.min(15_000, deadline - Date.now())));
      const l = () => {
        listeners.delete(l);
        signal?.removeEventListener("abort", l);
        clearTimeout(tm);
        res();
      };
      listeners.add(l);
      signal?.addEventListener("abort", l, { once: true });
    });
    const done = tasks.filter((t) => TERMINAL.has(t.state)).length;
    // Every line a worker prints wakes this loop. Report changes, plus a heartbeat every few seconds.
    if (done !== reported || Date.now() - reportedAt >= 5000) {
      reported = done;
      reportedAt = Date.now();
      progress?.(done, tasks.length, `${done}/${tasks.length} tasks finished`);
    }
  }
  signal?.throwIfAborted();
  const fresh = tasks.filter((t) => TERMINAL.has(t.state) && !hasRead(t, client));
  if (a.format === "review") {
    const done = tasks.filter((t) => TERMINAL.has(t.state)).length;
    const selected = fresh.slice(0, batch);
    const remaining = fresh.length - selected.length;
    const heading = `Run ${run.id} · ${done}/${tasks.length} finished · ${remaining} more ready`;
    const next = remaining ? "Call wait again for the next batch." :
      done < tasks.length ? "Call wait again for pending tasks." : "All selected tasks finished.";
    // Render synchronously before acknowledging. A concurrent retry must not
    // replace the attempt between selecting the batch and reading its patch.
    const body = selected.length ? renderResults(run, selected, limit > 0, limit, client) : "No new results.";
    return [heading, body, next].join("\n");
  }
  const note = cond()
    ? (allDone()
      ? `All ${tasks.length} task(s) have finished.`
      : `Newly finished: ${fresh.map((t) => `${t.id} (${t.state})`).join(", ")}. Others are still running.`) +
      " Next: result for these tasks; retry with feedback where needed."
    : `Still running after ${a.timeoutSec ?? 240}s. Call wait again, or do other work meanwhile.`;
  for (const t of fresh) acknowledge(t, client);
  return statusText(run, note);
}

export async function status(a: { runId?: string }): Promise<string> {
  return a.runId ? statusText(await getRun(a.runId)) : listRunsText();
}

export async function sessions(a: { runId?: string; limit?: number; offset?: number } = {}) {
  const limit = a.limit ?? 50, offset = a.offset ?? 0;
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset) || limit < 1 || limit > 200 || offset < 0) {
    throw new Error("Expected limit 1..200 and nonnegative offset");
  }
  const source = a.runId ? [history.local(await getRun(a.runId))] : knownRuns();
  const session = (r: Run, t: Task) => ({
    runId: r.id, taskId: t.id, engine: t.engine, sessionId: t.sessionId, state: t.state, attempts: t.attempts.length,
    createdAt: r.createdAt, cleaned: r.cleaned ?? false, ...taskRoute(t),
  });
  const items: ReturnType<typeof session>[] = [];
  let total = 0;
  for (const entry of source) {
    if (items.length < limit && total + entry.count > offset) {
      const r = entry.read();
      if (!r) continue;
      for (let i = Math.max(0, offset - total); i < r.tasks.length && items.length < limit; i++) {
        items.push(session(r, r.tasks[i]));
      }
      total += r.tasks.length;
    } else total += entry.count;
  }
  return { total, items };
}

export async function result(a: { runId: string; taskIds?: string[]; includeDiff?: boolean; maxDiffChars?: number }, client?: string): Promise<string> {
  const run = await getRun(a.runId);
  const tasks = a.taskIds?.length ? a.taskIds.map((id) => getTask(run, id)) : run.tasks.filter((t) => TERMINAL.has(t.state));
  if (!tasks.length) return "No finished tasks yet.";
  return renderResults(run, tasks, a.includeDiff !== false, a.maxDiffChars ?? 12000, client) +
    "\nNext: retry tasks that need fixes (with specific feedback), then integrate.";
}

// Read only the requested prefix. A UTF-16 code unit needs at most three
// UTF-8 bytes on average, including surrogate pairs. Look ahead for truncation.
function patchPreview(path: string, max: number): string {
  if (!Number.isSafeInteger(max) || max < 0) throw new Error("Invalid diff limit");
  using file = Deno.openSync(path, { read: true });
  const bytes = new Uint8Array(Math.min(file.statSync().size, 3 * (max + 2)));
  let n = 0;
  while (n < bytes.length) {
    const read = file.readSync(bytes.subarray(n));
    if (!read) break;
    n += read;
  }
  const text = new TextDecoder().decode(bytes.subarray(0, n));
  if (text.length <= max) return text;
  const end = max && /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max;
  return text.slice(0, end) + "\n… [truncated, see full patch above]";
}

function renderResults(run: Run, tasks: Task[], includeDiff: boolean, max: number, client?: string): string {
  const out: string[] = [];
  for (const t of tasks) {
    const last = t.attempts.at(-1);
    const u = usageOf(t);
    out.push(
      `## ${t.id} — ${t.state}${t.attempts.length ? ` (attempt ${t.attempts.length}, ${fmtMs(taskTime(t))}, ${last?.turns ?? t.progress.turns} turns, ${fmtTokens(u.input)} in / ${fmtTokens(u.output)} out)` : ""}`,
      `Title: ${t.title}`,
      `Branch ${t.branch} · worktree ${t.worktree}${t.sessionId ? ` · session ${t.sessionId}` : ""}${t.engine === "dsh" ? ` · DSH_HOME ${join(runDir(run.id), "dsh", t.id)}` : ""}`,
    );
    if (t.role || t.pins) out.push(`Role: ${t.role ?? "implement"} · inputs: ${t.pins?.map((p) => p.id + "@" + p.headSha.slice(0,8) + "#" + p.attempt).join(", ") || "none"}${t.verdict ? " · " + t.verdict : ""}`);
    if (last?.permissionsDenied !== undefined) {
      out.push(`ACP: ${last.resumed ? "resumed" : "new session"} · model ${last.model ?? "unreported"} · effort ${last.observedEffort ?? "unreported"} · permissions declined ${last.permissionsDenied}`);
    } else if (last?.observedEffort || (last && getEngine(last.engine ?? t.engine)?.kind === "acp" && last.model)) {
      out.push(`ACP: model ${last.model ?? "unreported"} · effort ${last.observedEffort ?? "unreported"}`);
    }
    if (last?.remote) out.push("Cloud receipt: " + JSON.stringify(last.remote));
    if (last?.quotaAtStart) out.push("Remaining quota at launch: " + last.quotaAtStart);
    if (t.error) out.push(`Problem: ${t.error}`);
    if (!TERMINAL.has(t.state)) {
      out.push(`Still ${t.state}: ${nowText(t)}`, "");
      continue;
    }
    out.push("", "Worker report:", last?.resultText?.trim() ? clip(last.resultText.trim(), 4000) : "(none)");
    out.push("", `Files changed (${t.changed?.length ?? 0}):`, t.diffStat || "(no changes)");
    if (t.outOfScope?.length) out.push(`Outside the task's scope: ${t.outOfScope.join(", ")}`);
    if (t.verifyResult) {
      out.push(`Check \`${t.verifyResult.command}\`: ${t.verifyResult.ok ? "passed" : `FAILED (exit ${t.verifyResult.code})`} in ${fmtMs(t.verifyResult.ms)} · log ${t.verifyResult.file}`);
      if (!t.verifyResult.ok) out.push("```", t.verifyResult.tail, "```");
    }
    if (t.patchFile && t.changed?.length) {
      out.push(`Full patch: ${t.patchFile}`);
      if (includeDiff) {
        try {
          out.push("```diff", patchPreview(t.patchFile, max), "```");
        } catch { out.push("Patch preview unavailable. Inspect the worktree before accepting."); }
      }
    }
    out.push("");
  }
  for (const t of tasks) if (TERMINAL.has(t.state)) acknowledge(t, client);
  return out.join("\n");
}

interface RetryInput {
  recovery?: Recovery; files?: string[];
  runId: string; taskId: string; feedback: string; engine?: string; fresh?: boolean; refreshInputs?: boolean;
  model?: string; effort?: string; sandbox?: string; timeoutMin?: number; allowCloud?: boolean;
}
export async function retry(a: RetryInput): Promise<string> {
  return await mutations.run(() => doRetry(a));
}

const switchingBranches = new WeakSet<Run>();

function hasActiveDownstream(run: Run, id: string): boolean {
  const ancestors = new Set(run.tasks.filter((t) => ACTIVE.has(t.state)));
  if (!ancestors.size) return false;
  const byId = new Map(run.tasks.map((t) => [t.id, t]));
  // Set iteration visits newly added parents once, including completed intermediates.
  for (const task of ancestors) {
    for (const dep of task.dependsOn ?? []) {
      if (dep === id) return true;
      const parent = byId.get(dep);
      if (parent) ancestors.add(parent);
    }
  }
  return false;
}

// A failed write must not leave the checkout on a different branch. If someone
// edited it during the switch, preserve their work and report both failures.
async function restoreCloudCheckout(previous: Task, staged: Task, error: unknown): Promise<never> {
  const wt = staged.worktree;
  try {
    if ((await G.git(wt, ["branch", "--show-current"])).stdout.trim() !== staged.branch ||
      await G.headSha(wt) !== staged.baseSha || await G.isDirty(wt) ||
      await G.resolveCommit(wt, "refs/heads/" + previous.branch) !== previous.headSha) {
      throw new Error("Checkout changed");
    }
    await G.git(wt, ["switch", "--no-guess", "--no-overwrite-ignore", previous.branch]);
  } catch (restoreError) {
    throw new Error(`${(error as Error).message} Could not safely restore ${previous.branch}. Inspect ${wt} before retrying.`,
      { cause: restoreError });
  }
  throw error;
}

async function doRetry(a: RetryInput, guard?: () => void): Promise<string> {
  const run = await getRun(a.runId);
  const current = getTask(run, a.taskId);
  const t = { ...current };
  if (run.cleaned) throw new Error("This run was cleaned up.");
  if (t.conversation && (a.sandbox === "off" || a.engine || a.model || a.effort || a.files)) {
    throw new Error("Use a new conversation to change worker settings.");
  }
  if (!TERMINAL.has(t.state)) throw new Error(`Task ${t.id} is ${t.state}; cancel it first or wait.`);
  if (!a.feedback?.trim()) throw new Error("feedback is required: say what is wrong and what to change.");
  if (a.effort && !EFFORTS.has(a.effort)) throw new Error(`effort must be one of ${[...EFFORTS].join(", ")}`);
  if (a.sandbox !== undefined && a.sandbox !== "on" && a.sandbox !== "off") throw new Error('sandbox must be "on" or "off"');
  if (a.timeoutMin !== undefined && (!Number.isFinite(a.timeoutMin) || a.timeoutMin <= 0)) {
    throw new Error("timeoutMin must be a positive number of minutes");
  }
  const verifyNote = t.verifyResult && !t.verifyResult.ok
    ? `\n\nThe check \`${t.verifyResult.command}\` failed (exit ${t.verifyResult.code}). Last output:\n\`\`\`\n${t.verifyResult.tail}\n\`\`\``
    : "";
  if (a.refreshInputs && (!t.dependsOn?.length || t.landed || t.merged)) {
    throw new Error("refreshInputs requires dependencies and an unmerged, unlanded task.");
  }
  const nextEngine = a.engine ?? t.engine;
  if(run.study && a.sandbox==="off") throw new Error("Keep study sandboxes on.");
  if(t.auditFor) {
    if(a.sandbox==="off" || a.refreshInputs)throw new Error("A final audit must retain its original inputs and sandbox.");
    const i=run.integration;
    if(!i || i.headSha!==t.auditFor.head || integrationInputs(run,i)!==t.auditFor.snapshot) {
      throw new Error("Stale audit. Use acceptance action audit for a new final review.");
    }
  }
  const switched = nextEngine !== t.engine;
  const provider = cloudProvider(nextEngine);
  if (switched && (provider || t.cloud)) throw new Error("Start a new task to change cloud boundaries");
  if (provider) {
    if (a.allowCloud !== true) throw new Error("A billable retry requires allowCloud: true");
    validateCloud(provider, t.cloud!, a.model ?? t.model);
    if (t.merged || t.landed) throw new Error("Start a new cloud task after integration");
  }
  const model = switched || a.model !== undefined ? resolveEngineModel(nextEngine, a.model) : undefined;
  const change = switched || (model !== undefined && model !== t.model);
  const recovery = recoveryPlan(t, change || run.workflow === "advisory", !!a.refreshInputs, a.recovery);
  if (a.files !== undefined && (t.files.length > 0 || reportOnly(t) || !Array.isArray(a.files) ||
    !a.files.length || a.files.some((p) => typeof p !== "string" || !p.trim()))) {
    throw new Error("Only an unscoped writer can declare files during retry");
  }
  if (a.files !== undefined) validateFileScopes(a.files);
  if (run.requireAcceptance && !reportOnly(t) && !t.files.length && !a.files) throw new Error("Declare files for this writer on retry");
  if (switched) await probeEngine(nextEngine);
  const quotaNote = await preflight(run.quotaPolicy, nextEngine, model ?? pendingPanelSettings(run, t)?.model ?? t.model);
  const resetPatch = provider && t.cloud?.delivery === "patch" && t.changed?.length && !a.refreshInputs;
  if (resetPatch && (await G.isDirty(t.worktree) || await G.headSha(t.worktree) !== t.headSha ||
    (await G.git(t.worktree, ["branch", "--show-current"])).stdout.trim() !== t.branch)) {
    throw new Error("Cloud task has local edits or a different branch. Preserve them and use a new task.");
  }
  if (hasActiveDownstream(run, t.id)) {
    throw new Error("Wait for active downstream tasks before retrying " + t.id);
  }
  if (run.maxTokens && schedulingSummary(run).usedTokens >= run.maxTokens) {
    throw new Error("maxTokens reached. Increase the run budget in a new dispatch wave before retry.");
  }
  guard?.();
  if (resetPatch) {
    t.branch = "dsh/" + run.id + "/_refresh-" + t.id + "-" + crypto.randomUUID().slice(0, 8);
    t.headSha = t.patchFile = t.diffStat = undefined;
    t.changed = t.outOfScope = undefined;
  }
  // Explicit retry parameters override an earlier panel selection for the same fields.
  const panelChanged = t.conversation ? false : applyPanelSettings(run, t);
  const sandboxChanged = a.sandbox !== undefined && (a.sandbox as SandboxSetting) !== t.sandbox;
  t.refreshInputs = !!a.refreshInputs;
  const fresh = a.fresh || t.refreshInputs || switched || reportOnly(t) || !t.sessionId || panelChanged || sandboxChanged || !!recovery.text || (run.workflow==="adaptive" && streak(t)>=2) ||
    (provider && (!t.attempts.at(-1)?.remote?.remoteId || t.attempts.at(-1)?.remote?.state === "cancelled"));
  if (a.files) t.files = a.files;
  t.queuedAt = Date.now();
  t.finishedAt = undefined;
  t.recoveryHash = recovery.hash;
  t.strategy = change ? "switch" : t.refreshInputs ? "refresh" : recovery.hash ? "replan" : fresh ? "fresh" : "retry";
  if (provider) t.cloudFeedback = a.feedback.trim() + recovery.text;
  if (fresh) t.sessionId = undefined;
  t.engine = nextEngine;
  t.verdict = undefined;
  t.measurement = undefined;
  t.nestedHarness = false;
  t.nextFeedback = redact(a.feedback.trim()).slice(0, 4000);
  t.pendingInput = t.refreshInputs
    ? `${taskPrompt(t)}\n\n## Rebuild from current dependencies\nPrevious branch ${t.branch} is retained for review. Reapply only relevant changes.\n${a.feedback.trim()}`
    : fresh
    ? `${taskPrompt(t)}\n\n## Feedback on the previous attempt\nThe previous attempt's changes are already in this worktree; continue from them.\n\n${a.feedback.trim()}${verifyNote}`
    : `Feedback from the orchestrator on your work:\n\n${a.feedback.trim()}${verifyNote}\n\nFix this in the same worktree, check again, and end with an updated report.`;
  t.pendingInput += recovery.text;
  t.resume = !fresh;
  if (model !== undefined) t.model = model;
  if (a.effort) t.effort = a.effort;
  if (a.sandbox !== undefined) t.sandbox = a.sandbox as SandboxSetting;
  if (a.timeoutMin) t.timeoutMin = a.timeoutMin;
  t.state = "queued";
  t.error = undefined;
  t.verifyResult = undefined;
  t.seen = false;
  t.cancelRequested = false;
  const changes = new Map([[current, t]]);
  if (resetPatch) {
    // Do not launch descendants against a checkout being switched or restored.
    switchingBranches.add(run);
    try {
      await G.git(t.worktree, ["switch", "--no-overwrite-ignore", "-c", t.branch, t.baseSha]);
      try {
        commitRequeue(run, changes);
      } catch (error) {
        await restoreCloudCheckout(current, t, error);
      }
    } finally {
      switchingBranches.delete(run);
      pump();
    }
  } else {
    commitRequeue(run, changes);
    pump();
  }
  return (quotaNote ? "Warning: " + quotaNote + "\n" : "") +
    `Task ${t.id} queued again (${fresh ? "fresh session" : `resuming session ${t.sessionId}`}).\n\n${statusText(run)}`;
}

export async function cancel(a: { runId: string; taskIds?: string[] }): Promise<string> {
  return await mutations.run(() => doCancel(a));
}

async function doCancel(a: { runId: string; taskIds?: string[] }, guard?: () => void) {
  const run = await getRun(a.runId);
  guard?.();
  const tasks = a.taskIds?.length ? [...new Set(a.taskIds)].map((id) => getTask(run, id)) : run.tasks;
  const hit: string[] = [];
  const stops: Promise<void>[] = [];
  // Mark every selected task before yielding. A finishing sibling can pump
  // the queue while the first process tree is still shutting down.
  for (const t of tasks) {
    if (t.state === "queued") {
      t.state = "cancelled";
      publish(run, t);
      hit.push(t.id);
    } else if (ACTIVE.has(t.state)) {
      t.cancelRequested = true;
      controllers.get(t)?.abort();
      stops.push(killTree(t.pid));
      hit.push(t.id);
    }
  }
  save(run, true);
  notify();
  pump();
  await Promise.allSettled(stops);
  return `Cancelling: ${hit.join(", ") || "nothing was queued or running"}. Partial work is kept on each task's branch.`;
}

async function ensureIntegration(run: Run): Promise<Integration> {
  if (run.integration) {
    if (!exists(run.integration.worktree)) throw new Error(`The integration worktree ${run.integration.worktree} is missing; land single tasks instead, or start a new run.`);
    return run.integration;
  }
  const I: Integration = { branch: `dsh/${run.id}/integration`, worktree: join(wtDir(run.id), "_integration"), merged: [], headSha: run.baseSha };
  await repoLock(run.repo).run(() => G.worktreeAdd(run.repo, I.worktree, I.branch, run.baseSha));
  for (const l of run.link) await makeLink(join(run.repo, l), join(I.worktree, l));
  for (const t of run.tasks) t.merged = false;
  run.integration = I;
  save(run, true);
  return I;
}

// Identical file content can come from a later attempt. Include reviewers
// and the full dependency chain, even when Git does not create a new commit.
function integrationInputs(run: Run, integration: Integration) {
  const ids = new Set(integration.merged);
  const byId = new Map(run.tasks.map((t) => [t.id, t]));
  for (const id of ids) for (const dep of byId.get(id)?.dependsOn ?? []) ids.add(dep);
  for (const t of run.tasks) {
    if (!t.auditFor && t.role === "review" && t.dependsOn?.some((id) => ids.has(id))) ids.add(t.id);
  }
  const records = [...ids].sort().map((id) => {
    const t = getTask(run, id);
    return [id, t.state, t.attempts.length, t.headSha, t.verdict, t.verifyResult?.ok];
  });
  return createHash("sha256").update(JSON.stringify([integration.headSha, records])).digest("hex");
}

async function checkSnapshot(i: Pick<Integration, "worktree" | "headSha">, links: string[]) {
  const exclusions = links.map((p) => ":(exclude,literal)" + p);
  if (await G.changes(i.worktree, ".", ...exclusions) || (i.headSha && await G.headSha(i.worktree) !== i.headSha)) {
    throw new Error("Verification checkout changed or has uncommitted changes. Preserve edits and restore the recorded snapshot. Retry the source task before rechecking.");
  }
}

export async function integrate(a: { runId: string; taskIds?: string[]; verify?: string; continue?: boolean; abort?: boolean }): Promise<string> {
  return await mutations.run(() => doIntegrate(a));
}

async function doIntegrate(a: { runId: string; taskIds?: string[]; verify?: string; continue?: boolean; abort?: boolean }): Promise<string> {
  const run = await getRun(a.runId);
  if (run.cleaned) throw new Error("This run was cleaned up.");
  if (run.study && !a.abort) {
    if (!run.study.rounds) throw new Error("A proposal has no changes to integrate.");
    gate(run, studyTargets(run));
    if (a.taskIds && run.tasks.some(t=>!reportOnly(t) && !t.merged && !a.taskIds!.includes(t.id))) {
      throw new Error("Integrate all study writers together.");
    }
  }
  const targets = a.taskIds ?? run.tasks.filter((t) => t.state === "done" && !t.merged && !reportOnly(t)).map((t) => t.id);
  const pending = run.integration?.conflict?.taskId;
  const ids = a.abort ? [] : gate(run, [...(run.integration?.merged ?? []), ...(pending ? [pending] : []), ...targets]);
  const I = await ensureIntegration(run);
  const notes: string[] = [];
  if (!I.conflict) await checkSnapshot(I, run.link);
  if (I.conflict) {
    if (a.abort) {
      await G.git(I.worktree, ["merge", "--abort"]);
      notes.push(`Aborted the merge of ${I.conflict.taskId}. Retry that task with base "integration" or merge it later.`);
      I.conflict = undefined;
      save(run, true);
      return notes.join("\n") + "\n\n" + statusText(run);
    }
    if (!a.continue) {
      return `The merge of ${I.conflict.taskId} is waiting for conflict resolution in ${I.worktree}:\n${I.conflict.files.map((f) => `- ${f}`).join("\n")}\nEdit those files there (remove the conflict markers), then call integrate with continue: true. Or call integrate with abort: true.`;
    }
    const left = await G.unmergedFiles(I.worktree);
    const marked: string[] = [];
    for (const f of I.conflict.files) {
      try {
        if (/^(<{7}|>{7}|\|{7})(\s|$)/m.test(Deno.readTextFileSync(join(I.worktree, f)))) marked.push(f);
      } catch { /* deleted */ }
    }
    if (marked.length) throw new Error(`Conflict markers are still in: ${marked.join(", ")}`);
    await G.addAll(I.worktree, run.link);
    await G.git(I.worktree, ["commit", "--no-edit", "--no-verify"], { env: G.IDENTITY });
    const t = getTask(run, I.conflict.taskId);
    t.merged = true;
    if (!I.merged.includes(t.id)) I.merged.push(t.id);
    notes.push(`Finished the merge of ${t.id}${left.length ? ` (resolved ${left.length} file(s))` : ""}.`);
    I.conflict = undefined;
  }
  if (a.abort) throw new Error("No unresolved merge to abort");
  for (const id of ids) {
    const t = getTask(run, id);
    if (t.merged) continue;
    if (!t.headSha || !t.changed?.length) {
      t.merged = true;
      notes.push(`Skipped ${id}: no changes.`);
      continue;
    }
    const r = await G.git(I.worktree, ["merge", "--no-ff", "--no-verify", "-m", `harness: ${t.id} - ${t.title}`, t.headSha], { env: G.IDENTITY, check: false });
    if (r.code !== 0) {
      const files = await G.unmergedFiles(I.worktree);
      if (!files.length) throw new Error(`Merging ${id} failed: ${(r.stderr || r.stdout).trim()}`);
      I.conflict = { taskId: id, files };
      save(run, true);
      return [
        ...notes,
        `CONFLICT merging ${id} into ${I.branch}. Files with conflict markers in ${I.worktree}:`,
        ...files.map((f) => `- ${f}`),
        `Resolve them there (Read/Edit the files), then call integrate with continue: true. Or call integrate with abort: true and dispatch ${id}'s work again under a new id with runId and base "integration".`,
      ].join("\n");
    }
    t.merged = true;
    if (!I.merged.includes(id)) I.merged.push(id);
    I.headSha = (await G.git(I.worktree, ["rev-parse", "HEAD"])).stdout.trim();
    notes.push(`Merged ${id}.`);
  }
  I.headSha = (await G.git(I.worktree, ["rev-parse", "HEAD"])).stdout.trim();
  const from = run.landedSha ?? run.baseSha;
  // Manual conflict fixes can add sensitive paths that no worker touched.
  // Inspect the final tree itself rather than relying on planned scopes.
  if (run.workflow) {
    const files = (await G.rawDiff(run.repo, from, I.headSha)).map(c=>c.path);
    const merged = core<Plan>("plan",{workflow:run.workflow,maxParallel:1,tasks:[{id:"combined",...observed(files)}]});
    if (merged.risk.level === "high") {
      const current = schedulingSummary(run).risk;
      escalate(run,{ ...merged.risk, writers:current.writers, unscopedWriters:current.unscopedWriters });
    }
  }
  const stat = await G.diffStat(run.repo, from, I.headSha);
  await checkStudyTree(run,I.headSha);
  const check = a.verify?.trim() || run.verify?.trim() || I.verifyResult?.command;
  if (check) {
    I.checkedSha = undefined;
    const file = join(runDir(run.id), "_integration.verify.txt");
    I.verifyResult = { ok:false, code:-1, command:check, ms:0, tail:"Verification incomplete", file };
    save(run, true);
    const result = await runCheck(check, I.worktree, file);
    await checkSnapshot(I, run.link);
    I.verifyResult = result;
    I.checkedSha = I.headSha;
    I.checkedInputs = integrationInputs(run, I);
  }
  save(run, true);
  const out = [...notes, "", `Integration branch ${I.branch} (${I.worktree}), changes not yet landed:`, stat || "(none)"];
  if (I.verifyResult && check) {
    out.push("", `Check \`${check}\` on the combined result: ${I.verifyResult.ok ? "passed" : `FAILED (exit ${I.verifyResult.code})`} in ${fmtMs(I.verifyResult.ms)}`);
    if (!I.verifyResult.ok) out.push("```", I.verifyResult.tail, "```", "Retry the source task and refresh reviews before integrating again. taskIds: [] rechecks the clean committed snapshot.");
  }
  if (I.verifyResult?.ok !== false) out.push("", run.requireAcceptance
    ? "Next: use acceptance action audit, wait, then acceptance action check for CI and runtime evidence."
    : `Next: land to apply these changes to ${run.repo} as uncommitted edits.`);
  return out.join("\n");
}

export async function acceptance(a:AcceptanceInput){
  if(workerDepth()) throw new Error("Only the coordinator can certify an integration");
  return await mutations.run(async()=>{
    const run=await getRun(a.runId);
    const i=run.integration;
    if(run.cleaned || !i?.headSha || !i.merged.length || i.conflict)throw new Error("Integrate a clean change before acceptance.");
    await checkSnapshot(i,run.link);
    const snapshot=integrationInputs(run,i);
    const head=i.headSha;
    if(a.action==="status")return decision(run,snapshot);
    if(!["audit","check"].includes(a.action))throw new Error("Unknown acceptance action");
    gate(run,i.merged);
    if(i.merged.some(id=>!getTask(run,id).merged))throw new Error("Integrate the latest task versions first.");
    if(i.verifyResult && (!i.verifyResult.ok || i.checkedSha!==head || i.checkedInputs!==snapshot)) {
      throw new Error("Recheck stale or failed integration verification before acceptance.");
    }
    if (a.action==="audit") {
      if(!a.engine || cloudProvider(a.engine))throw new Error("Select an explicitly authorized local reviewer engine.");
      if (a.focus!==undefined && (typeof a.focus!=="string"||a.focus.length>2000))throw new Error("Invalid review focus");
      if (run.maxTokens && schedulingSummary(run).usedTokens >= run.maxTokens) {
        throw new Error("maxTokens reached before audit. Increase maxTokens via a new dispatch wave or start a fresh run.");
      }
      const taskId="audit-"+crypto.randomUUID().slice(0,12);
      const prompt=[
        "Inspect this exact integration commit against the baseline, including any manual conflict resolutions.",
        "Check both the combined diff and the actual implementation. Do not modify files.",
        "Integration HEAD: "+head+". Baseline: "+run.baseSha+".",
        "Use git diff "+run.baseSha+" "+head+" and verify HEAD yourself.",
        "Examine the acceptance criteria, regressions, input boundaries and interactions between changed modules.",
        a.focus??"",
        "Cite concrete evidence, file and line or test results. End with VERDICT: PASS or VERDICT: REVISE on one line.",
      ].join("\n");
      await doDispatch({runId:run.id,repo:run.repo,base:"integration",requireAcceptance:true,
        tasks:[{id:taskId,role:"review",dependsOn:[...i.merged],prompt,engine:a.engine,model:a.model??"",effort:a.effort,
        verify:"",sandbox:"on",title:"Integrated code review"}]}, {head,snapshot});
      return {...decision(run,snapshot),taskId};
    }
    validateChecks(a);
    const before=decision(run,snapshot);
    if(before.missing.includes("audit")) throw new Error("Complete a passing audit of this integration commit first.");
    run.requireAcceptance=true;
    i.acceptance={head,snapshot,reviewRevision:before.reviewRevision,ci:false,smoke:false,checkedAt:Date.now()};
    save(run,true);
    const results=await runChecks(run,a,i.acceptance,(fn)=>repoLock(run.repo).run(fn));
    await checkSnapshot(i,run.link);
    if(integrationInputs(run,i)!==snapshot || i.headSha!==head)throw new Error("Integration changed during acceptance");
    i.acceptance=results;
    save(run,true);
    return decision(run,snapshot);
  });
}

export async function land(a: { runId: string; source?: string; dryRun?: boolean }): Promise<string> {
  return await mutations.run(() => doLand(a));
}

// ---- landing: checks against the user's own files ----

function lstat(path: string): Deno.FileInfo | null {
  try {
    return Deno.lstatSync(path);
  } catch {
    return null;
  }
}

/** The first thing above a path that is no folder, apart from files this landing removes. */
function notFolderAbove(root: string, path: string, removed: Set<string>): { path: string; symlink: boolean } | null {
  const parts = path.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    const st = lstat(join(root, folder));
    if (!st || removed.has(join(root, folder))) return null;
    if (!st.isDirectory) return { path: folder, symlink: st.isSymlink };
  }
  return null;
}

function sameFile(a: string, b: string): boolean {
  const x = lstat(a), y = lstat(b);
  return !!x && !!y && (x.ino ? x.ino === y.ino && x.dev === y.dev : IS_WIN);
}

/** What stands where a new file should go, apart from files this landing removes. */
function occupied(path: string, removed: Set<string>): string | null {
  const st = lstat(path);
  if (!st) return null;
  if (st.isSymlink) return "a symlink";
  if (!st.isDirectory) return st.isFile ? null : "something else";
  const left = (dir: string): boolean => {
    const entries = [...Deno.readDirSync(dir)];
    return !entries.length || entries.some((e) => e.isDirectory ? left(join(dir, e.name)) : !removed.has(join(dir, e.name)));
  };
  return left(path) ? "a folder" : null;
}

// Git leaves no empty folders behind when it removes files.
function removeEmptyParents(root: string, path: string) {
  for (let parts = path.split("/").slice(0, -1); parts.length; parts = parts.slice(0, -1)) {
    try {
      Deno.removeSync(join(root, ...parts));
    } catch {
      return; // not empty
    }
  }
}

async function doLand(a: { runId: string; source?: string; dryRun?: boolean }): Promise<string> {
  const run = await getRun(a.runId);
  if (run.study) {
    if (!run.study.rounds || (a.source && a.source!=="integration")) throw new Error("Only a complete integrated study can land.");
    gate(run,studyTargets(run));
    if (run.integration?.headSha) await checkStudyTree(run,run.integration.headSha);
  }
  const root = run.repo;
  let from: string, to: string, label: string;
  let task: Task | undefined;
  if (run.requireAcceptance && a.source && a.source !== "integration") throw new Error("Acceptance requires the integration branch");
  if (!a.source || a.source === "integration") {
    const I = run.integration;
    if (!I?.headSha) throw new Error("Nothing integrated yet; call integrate first (or land a single task with source: <taskId>).");
    if (I.conflict) throw new Error(`The integration merge of ${I.conflict.taskId} is unresolved.`);
    await checkSnapshot(I, run.link);
    gate(run, I.merged);
    if (I.verifyResult && (!I.verifyResult.ok || I.checkedSha !== I.headSha || I.checkedInputs !== integrationInputs(run, I))) {
      throw new Error("Integration check failed or is stale. Re-run integrate with taskIds: [] and verify.");
    }
    if (I.merged.some((id) => !getTask(run, id).merged)) throw new Error("Task updated since integration; integrate again.");
    if (run.requireAcceptance) {
      const report=decision(run,integrationInputs(run,I));
      if (!report.ready)throw new Error("Acceptance missing or stale: " + report.missing.join(", "));
    }
    from = run.landedSha ?? run.baseSha;
    to = I.headSha;
    label = "the integration branch";
  } else {
    task = getTask(run, a.source);
    if (reportOnly(task)) throw new Error("Cannot land report-only task " + task.id);
    if (task.dependsOn?.length) throw new Error("Use integrate to include all dependencies before landing");
    gate(run, [task.id]);
    const i=run.integration;
    if (i?.verifyResult && (!i.verifyResult.ok || i.checkedSha!==i.headSha || i.checkedInputs!==integrationInputs(run,i))) {
      throw new Error("Integration check failed or is stale. Recheck before landing.");
    }
    if (!task.headSha) throw new Error(`Task ${task.id} has no recorded changes.`);
    from = task.baseSha;
    to = task.headSha;
    label = `task ${task.id}`;
  }
  if (from === to) return `Nothing new to land from ${label}.`;
  return await repoLock(root).run(async () => {
    if (run.requireAcceptance) await assertUnchanged(root,from,run.id);
    // Deletions first, so a folder can become a file and a case-only rename keeps its new name.
    const changes = (await G.rawDiff(root, from, to)).sort((x, y) => Number(!!x.newBlob) - Number(!!y.newBlob));
    const current = await G.hashWorkingFiles(root, changes.map((c) => c.path));
    const tmp = join(runDir(run.id), "tmp");
    ensureDir(tmp);
    const applied: string[] = [], merged: string[] = [], same: string[] = [], conflicts: string[] = [], skipped: string[] = [];
    const removed = new Set<string>(); // absolute paths this landing deletes (or would, in a dry run)
    const renamedCase = new Set<string>(); // on a case-insensitive disk, deleting Foo.ts also frees foo.ts
    const setMode = (path: string, mode: string) => {
      if (IS_WIN) return;
      const now = Deno.statSync(path).mode ?? 0o644;
      Deno.chmodSync(path, mode === "100755" ? 0o755 : now & 0o666);
    };
    const incoming = async (path: string) => {
      if (a.dryRun) return;
      const target = join(root, path) + ".harness-incoming";
      ensureDir(dirname(target));
      Deno.writeFileSync(target, await G.catFiltered(root, to, path));
    };
    let k = 0;
    const apply = async (c: G.Change) => {
      const abs = join(root, c.path);
      if (c.oldMode === "160000" || c.newMode === "160000" || c.oldMode === "120000" || c.newMode === "120000") {
        skipped.push(`${c.path} (submodule or symlink: apply by hand)`);
        return;
      }
      // Git refuses to write "beyond a symbolic link" and so do we: the target may be outside the project.
      const above = notFolderAbove(root, c.path, removed);
      if (above?.symlink) {
        skipped.push(`${c.path} (${above.path} is a symlink in your working tree, so this would write to where it points: apply by hand)`);
        return;
      }
      if (above && c.newBlob) {
        // Its folder cannot exist, so the copy goes next to the file that is in the way.
        const copy = above.path + ".harness-incoming" + c.path.slice(above.path.length);
        conflicts.push(`${c.path}: your file ${above.path} is where this needs a folder; the harness version is at ${copy}`);
        if (!a.dryRun) {
          ensureDir(dirname(join(root, copy)));
          Deno.writeFileSync(join(root, copy), await G.catFiltered(root, to, c.path));
        }
        return;
      }
      const cur = renamedCase.has(c.path.toLowerCase()) ? null : current.get(c.path) ?? null;
      const inTheWay = !cur && !renamedCase.has(c.path.toLowerCase()) ? occupied(abs, removed) : null;
      if (inTheWay && c.newBlob) {
        conflicts.push(`${c.path}: ${inTheWay} with this name is in the way; the harness version is at ${c.path}.harness-incoming`);
        await incoming(c.path);
        return;
      }
      const curBytes = cur ? Deno.readFileSync(abs) : null;
      if (cur === c.oldBlob) {
        if (c.newBlob) {
          if (!a.dryRun) {
            ensureDir(dirname(abs));
            // Keep the line endings the file already has; new files get git's checkout form.
            const body = await G.catFiltered(root, to, c.path);
            Deno.writeFileSync(abs, curBytes ? withEol(body, eolOf(curBytes)) : body);
            if (c.newMode === "100755" || c.oldMode === "100755") setMode(abs, c.newMode);
          }
        } else {
          for (const other of changes) {
            if (other.newBlob && other.path !== c.path && other.path.toLowerCase() === c.path.toLowerCase() &&
              sameFile(abs, join(root, other.path))) renamedCase.add(other.path.toLowerCase());
          }
          removed.add(abs);
          if (!a.dryRun) {
            Deno.removeSync(abs);
            removeEmptyParents(root, c.path);
          }
        }
        applied.push(`${c.status} ${c.path}`);
      } else if (cur === c.newBlob) {
        same.push(c.path);
      } else if (curBytes && c.oldBlob && c.newBlob) {
        // The file changed in the working tree after the workers started: three-way merge it,
        // with all three sides in LF so a line-ending difference alone is not a conflict.
        const sides = [curBytes, await G.catFiltered(root, from, c.path), await G.catFiltered(root, to, c.path)];
        if (sides.some(isBinary)) {
          conflicts.push(`${c.path}: binary file changed on both sides; the harness version is at ${c.path}.harness-incoming`);
          await incoming(c.path);
          return;
        }
        const files = ["ours", "base", "theirs"].map((n) => join(tmp, `${n}-${k}`));
        k++;
        sides.forEach((b, i) => Deno.writeFileSync(files[i], toLF(b)));
        const r = await exec("git", ["merge-file", "-p", "-L", "working tree", "-L", "harness base", "-L", "harness", ...files], { cwd: root });
        if (r.code < 0 || r.code >= 128) {
          conflicts.push(`${c.path}: git merge-file failed (${r.stderr.trim()}); the harness version is at ${c.path}.harness-incoming`);
          await incoming(c.path);
          return;
        }
        if (!a.dryRun) {
          Deno.writeFileSync(abs, withEol(r.bytes, eolOf(curBytes)));
          if (c.newMode !== c.oldMode) setMode(abs, c.newMode);
        }
        if (r.code === 0) merged.push(c.path);
        else conflicts.push(`${c.path}: ${r.code} conflict(s)${a.dryRun ? "" : ", markers written into the file"}`);
      } else {
        const why = !cur ? "deleted in the working tree" : !c.oldBlob ? "also created in the working tree" : "deleted by the harness but edited in the working tree";
        conflicts.push(`${c.path}: ${why}${c.newBlob ? `; the harness version is at ${c.path}.harness-incoming` : ""}`);
        if (c.newBlob) await incoming(c.path);
      }
    };
    for (const c of changes) {
      try {
        await apply(c);
      } catch (e) {
        // A read-only or locked file. Say so and go on: stopping here would hide what already changed.
        conflicts.push(`${c.path}: could not be written (${(e as Error).message})`);
      }
    }
    try {
      Deno.removeSync(tmp, { recursive: true });
    } catch { /* gone */ }
    if (!a.dryRun && conflicts.length === 0 && skipped.length === 0) {
      if (task) task.landed = true;
      else run.landedSha = to;
      save(run, true);
    }
    const partial = conflicts.length > 0 || skipped.length > 0;
    const sec = (title: string, xs: string[]) => (xs.length ? [`${title} (${xs.length}):`, ...xs.map((x) => `  ${x}`)] : []);
    return [
      `${a.dryRun ? "Dry run: would land" : partial ? "Partially landed" : "Landed"} ${label} into ${root} as uncommitted changes (nothing was committed).`,
      ...sec("Applied", applied),
      ...sec("Merged with your newer edits", merged),
      ...sec("Already identical", same),
      ...sec("CONFLICTS to resolve", conflicts),
      ...sec("Skipped", skipped),
      "",
      a.dryRun
        ? "Call land without dryRun to apply."
        : partial
        ? "Resolve conflicts/skipped items manually before running cleanup (branches were retained because landing was incomplete)."
        : "Review with git status / git diff, run the tests, then commit if the user wants it. cleanup removes the worktrees and branches.",
    ].join("\n");
  });
}

export async function cleanup(a: { runId: string; force?: boolean; deleteLogs?: boolean }): Promise<string> {
  return await mutations.run(() => doCleanup(a));
}

/** Finished work that exists only on the run's own branches: neither landed nor part of what landed. */
function unlandedTasks(run: Run): Task[] {
  const integrationLanded = !!run.landedSha && run.landedSha === run.integration?.headSha;
  return run.tasks.filter((t) => t.changed?.length && !t.landed && !(integrationLanded && t.merged && run.integration!.merged.includes(t.id)));
}

/** Clean up from the panel. `discard` must name exactly the unlanded work the user agreed to lose. */
export async function cleanFromPanel(runId: string, discard: string[]): Promise<{ cleaned: string; missing: boolean }> {
  return await mutations.run(async () => {
    const run = await getRun(runId);
    if (run.tasks.some((t) => !TERMINAL.has(t.state))) throw new Error("Tasks still active. Stop them first.");
    const unlanded = unlandedTasks(run).map((t) => t.id).sort();
    if (JSON.stringify(unlanded) !== JSON.stringify([...discard].sort())) throw new Error("Work not landed yet: " + unlanded.join(", "));
    const missing = !exists(run.repo);
    await doCleanup({ runId, force: true });
    return { cleaned: runId, missing };
  });
}

async function doCleanup(a: { runId: string; force?: boolean; deleteLogs?: boolean }): Promise<string> {
  const run = await getRun(a.runId);
  const busy = run.tasks.filter((t) => !TERMINAL.has(t.state));
  if (busy.length && !a.force) throw new Error(`Tasks still active: ${busy.map((t) => t.id).join(", ")}. Cancel them or pass force: true.`);
  const unlanded = unlandedTasks(run);
  if (unlanded.length && !a.force) {
    throw new Error(`Work not landed yet: ${unlanded.map((t) => t.id).join(", ")}. Land it first, or pass force: true to delete those branches anyway.`);
  }
  if (busy.length) {
    await doCancel({ runId: run.id });
    for (let i = 0; i < 40 && run.tasks.some((t) => ACTIVE.has(t.state)); i++) await new Promise((r) => setTimeout(r, 250));
  }
  if (run.tasks.some((t) => ACTIVE.has(t.state))) throw new Error("Workers still shutting down; retry cleanup after they stop.");
  const notes: string[] = [];
  const trees = [...run.tasks.map((t) => t.worktree), ...(run.integration ? [run.integration.worktree] : [])];
  // The project may be gone, or on a disk that is not connected. The run's own folder can still go.
  const present = await G.isRepo(run.repo);
  await repoLock(run.repo).run(async () => {
    for (const wt of trees) {
      if (!exists(wt)) continue;
      let linksGone = true;
      for (const l of run.link) linksGone = (await removeLink(join(wt, l))) && linksGone;
      if (!linksGone) {
        notes.push(`Kept ${wt}: a shared link inside it could not be removed safely.`);
        continue;
      }
      const r = present ? await G.git(run.repo, ["worktree", "remove", "--force", wt], { check: false }) : null;
      if (r?.code === 0) continue;
      // Git no longer knows this folder (or there is no Git to ask). It is ours, so remove it directly.
      // The shared links are gone, and removal never follows any other link out of it.
      if (/locked/i.test(r?.stderr ?? "") || !wt.startsWith(wtDir(run.id) + SEP)) {
        notes.push(`git worktree remove ${wt}: ${r?.stderr.trim() ?? "outside the run's folder"}`);
        continue;
      }
      try {
        Deno.removeSync(wt, { recursive: true });
      } catch (e) {
        notes.push(`Could not remove ${wt}: ${(e as Error).message}`);
      }
    }
    if (!present) {
      notes.push(`The project folder ${run.repo} was not found, so any dsh/${run.id}/* branches in it were left alone.`);
      return;
    }
    await G.git(run.repo, ["worktree", "prune"], { check: false });
    for (const b of await G.listBranches(run.repo, `dsh/${run.id}`)) await G.git(run.repo, ["branch", "-D", b], { check: false });
  });
  try {
    const leftover = [...Deno.readDirSync(wtDir(run.id))];
    if (!leftover.length) Deno.removeSync(wtDir(run.id));
    else notes.push(`Left ${wtDir(run.id)} in place (${leftover.length} item(s) remain).`);
  } catch { /* already gone */ }
  run.cleaned = true;
  clearTimeout(saveTimers.get(run.id));
  saveTimers.delete(run.id);
  if (a.deleteLogs) {
    runs.delete(run.id);
    try {
      Deno.removeSync(runDir(run.id), { recursive: true });
    } catch { /* gone */ }
  } else save(run, true);
  return [`Cleaned up run ${run.id}: worktrees${present ? ` and dsh/${run.id}/* branches` : ""} removed${a.deleteLogs ? ", logs deleted" : `; logs kept in ${runDir(run.id)}`}.`, ...notes].join("\n");
}
