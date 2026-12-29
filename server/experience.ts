// Durable, project-local outcomes. The decision engine receives bounded
// categories and counts, never prompts, raw errors, shell commands or notes.
import { createHash } from "node:crypto";
import { core } from "./core.ts";
import type { Run, Task } from "./harness.ts";
import { tokenCount } from "./usage.ts";
import { IS_WIN, join, log, STATE_HOME } from "./util.ts";

const advice = {
  setup: "Inspect the local preparation step and its prerequisites before rerunning the worker.",
  verify: "Reproduce the failed check independently, isolate one counterexample and verify the fix against it.",
  scope: "Separate file ownership, narrow the assignment and inspect the exact patch before integration.",
  review: "Check every reviewer finding against the current diff. Re-run the reviewer after the author changes it.",
  timeout:
    "Measure startup separately from work. Check session status before repeating a potentially billable operation.",
  quota: "Check provider availability, limits and reset time. Change providers only with authorization.",
  conflict: "Resolve the upstream conflict or refresh the inputs before trying another implementation.",
  protocol: "Confirm the CLI version, authentication and protocol handshake without a model call first.",
  interrupted: "Inspect the recorded session and preserved work before resuming.",
  worker: "Check the worker exit and reproduce the smallest failing case before changing the approach.",
} as const;
type Failure = keyof typeof advice;
export type Strategy = "initial" | "retry" | "replan" | "switch" | "refresh" | "fresh";
export interface Outcome {
  kind: Failure | "pass" | "cancelled";
  fingerprint?: string;
  strategy: Strategy;
  workerMs: number;
  queueMs: number;
  setupMs: number;
  verifyMs: number;
  verified: boolean;
  recoveryHash?: string;
}
export interface Recovery {
  evidence: string;
  change: string;
}
export interface Prior {
  failures: number;
  count: number;
  advice: string;
  references: string[];
  practices?: { summary: string; evidence: string }[];
}
export interface Retrospective {
  runId: string;
  tasks: {
    id: string;
    attempts: number;
    lastFailure?: string;
    strategy?: Strategy;
    workerMs: number;
    verifyMs: number;
    queueMs: number;
  }[];
  updatedAt: number;
  attempts: number;
  attemptedTasks: number;
  tasksRetried: number;
  retryRate: number | null;
  failureCounts: Partial<Record<Failure, number>>;
  recovered: number;
  repeated: { id: string; kind: Failure; consecutive: number }[];
  slowest: { taskId: string; workerMs: number } | null;
  workerMs: number;
  setupMs: number;
  queueMs: number;
  verifyMs: number;
  blocked: number;
  reportedTokens: number | null;
  attemptsWithUsage: number;
  recommendations: string[];
  delivery: string;
  lessonError?: boolean;
}
type Scope = { files?: string[]; role?: string; id: string };

export const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
// A spent allowance or a closed session. Useful as advice, but no sign of risky code. Keep this list
// to causes that cannot be mistaken for a crash: whatever is on it no longer raises the risk.
const OUTAGES = new Set<Failure>(["quota", "interrupted"]);
const failure = (v: unknown): v is Failure => typeof v === "string" && Object.hasOwn(advice, v);
const enabled = () => Deno.env.get("DS_WORKERS_LESSONS") !== "off";

function category(t: Task, ran: boolean): Outcome["kind"] {
  if (t.state === "done") return "pass";
  if (t.state === "cancelled") return "cancelled";
  if (t.state === "timeout") return "timeout";
  if (t.state === "interrupted") return "interrupted";
  // The path of the log contains the run and task ids, which are only names.
  const message = (t.error ?? "").replace(/ See .*\.stderr\.txt$/, "");
  // Judge by which step failed first. Error texts quote the check command, and a test named
  // scope.test.ts or a crate called balance says nothing about the cause.
  if (/^Files outside scope|report-only task changed/i.test(message)) return "scope";
  if (t.verifyResult?.ok === false) return "verify";
  if (/scope/i.test(message)) return "scope";
  if (/\bquota\b|insufficient[ _](?:balance|credit|funds)|\b429\b|rate.?limit|usage limit|resource.?exhausted/i.test(message)) return "quota";
  if (/conflict|stale (input|dependency)/i.test(message)) return "conflict";
  if (/setup command/i.test(message) || !ran) return "setup";
  if (t.role === "review") return "review";
  if (/ACP|protocol|handshake|RPC/i.test(message)) return "protocol";
  return "worker";
}
export function capture(t: Task, before: number, start: number, setupMs: number) {
  const current = t.attempts.length > before ? t.attempts.at(-1) : undefined;
  const kind = category(t, !!current);
  const normalize = (s: string) => {
    let out = s.replace(/\r/g, "");
    for (const wt of new Set([t.worktree, t.worktree.replaceAll("\\", "/"), t.worktree.replaceAll("/", "\\")])) {
      if (wt) out = out.split(wt).join("<worktree>");
    }
    return out.replace(/\b[0-9a-f]{32,64}\b/gi, "<id>").replace(/\b\d+(\.\d+)? ?(ms|s)\b/g, "<duration>")
      .replace(/\b\d{1,2}:\d{2}:\d{2}\b/g, "<time>").replace(/(thread '[^']*' )\(\d+\)/g, "$1(<id>)").trim().slice(-512);
  };
  const check = t.verifyResult;
  const hint = kind === "verify"
    ? [check?.code, check?.command, normalize(check?.tail ?? "")]
    : kind === "timeout"
    ? [t.engine]
    : kind === "review"
    ? [t.pins, current?.exitCode, normalize(t.error ?? "")] // a new verdict on changed code is not a repeat
    : [current?.exitCode, normalize(t.error ?? "")];
  const record: Outcome = {
    kind,
    strategy: t.strategy ?? "initial",
    recoveryHash: t.recoveryHash,
    fingerprint: failure(kind) ? digest([kind, hint]) : undefined,
    workerMs: current ? Math.max(0, (current.endedAt ?? Date.now()) - current.startedAt) : 0,
    queueMs: Math.max(0, start - (t.queuedAt ?? start)),
    verifyMs: check?.ms ?? 0,
    setupMs,
    verified: check?.ok === true,
  };
  (t.outcomes ??= []).push(record);
  t.recoveryHash = undefined;
}

export function streak(t: Task) {
  const records = t.outcomes ?? [], last = records.at(-1);
  if (!last?.fingerprint || !failure(last.kind)) return 0;
  let count = 0;
  for (let i = records.length - 1; i >= 0 && records[i].fingerprint === last.fingerprint; i--) count++;
  return count;
}

export function recoveryPlan(t: Task, changed: boolean, refresh: boolean, recovery?: Recovery) {
  const repeated = streak(t) >= 2;
  if (recovery !== undefined) {
    for (const k of ["evidence", "change"] as const) {
      if (typeof recovery?.[k] !== "string" || recovery[k].trim().length < 5 || recovery[k].length > 1600) {
        throw new Error("recovery requires evidence and change (5–1600 characters each)");
      }
    }
    const note = [recovery.evidence.trim(), recovery.change.trim()];
    const hash = digest(note.map((v) => v.replace(/\s+/g, " ").toLowerCase()));
    if (repeated && !changed && !refresh && t.outcomes?.some((o) => o.recoveryHash === hash)) {
      throw new Error("Repeated recovery proposal. Supply a new testable change.");
    }
    return {
      hash,
      text: "\n\nObserved evidence: " + note[0] + "\nChanged approach: " + note[1] +
        "\nCheck this diagnosis against the repository before editing and report what disproved or confirmed it.",
    };
  }
  if (repeated && !changed && !refresh) {
    const kind = t.outcomes!.at(-1)!.kind as Failure;
    throw new Error(
      "Repeated " + kind + " failure. " + advice[kind] +
        " Provide recovery.evidence and recovery.change or explicitly select a different authorized engine/model.",
    );
  }
  return { hash: undefined, text: "" };
}

export function summarize(run: Run): Retrospective {
  const metrics = core<Retrospective>("retrospect", {
    tasks: run.tasks.map((t) => ({ id: t.id, records: t.outcomes ?? [] })),
  });
  const recommendations: string[] = Object.keys(metrics.failureCounts).filter(failure)
    .sort((a, b) => metrics.failureCounts[b]! - metrics.failureCounts[a]!).map((k) => advice[k]);
  let tokens = 0, covered = 0;
  for (const a of run.tasks.flatMap((t) => t.attempts)) {
    const used = tokenCount(a.usage?.input) + tokenCount(a.usage?.output);
    if (used > 0) {
      tokens += used;
      covered++;
    }
  }
  if (metrics.queueMs > metrics.workerMs && metrics.queueMs > 1000) {
    recommendations.push(
      "The queue and dependencies took longer than worker execution. Check concurrency and prerequisites.",
    );
  }
  if (run.integration?.verifyResult?.ok === false) {
    recommendations.push("Reproduce the failed integration check on the recorded revision.");
  }
  const checks = run.integration?.acceptance;
  if (checks?.ci === false || checks?.smoke === false) {
    recommendations.push("Inspect CI and runtime evidence separately on the same integration revision.");
  }
  const blocked = run.tasks.filter((t) => t.state === "blocked").length;
  if (blocked) recommendations.push("Address the first failed prerequisite before retrying blocked tasks.");
  const delivery = run.integration?.conflict
    ? "conflict"
    : run.landedSha && run.landedSha === run.integration?.headSha
    ? "landed"
    : run.integration?.headSha
    ? "integrated"
    : run.tasks.some((t) => t.landed)
    ? "partially-landed"
    : "not-landed";
  const tasks = run.tasks.map((t) => {
    const records = t.outcomes ?? [];
    const sum = (key: "workerMs" | "queueMs" | "verifyMs") => records.reduce((n, row) => n + row[key], 0);
    return {
      id: t.id,
      attempts: records.length,
      lastFailure: records.findLast((row) => failure(row.kind))?.kind,
      strategy: records.at(-1)?.strategy,
      workerMs: sum("workerMs"),
      queueMs: sum("queueMs"),
      verifyMs: sum("verifyMs"),
    };
  });
  return {
    ...metrics,
    tasks,
    runId: run.id,
    updatedAt: Date.now(),
    blocked,
    reportedTokens: covered ? tokens : null,
    attemptsWithUsage: covered,
    recommendations,
    delivery,
  };
}

type Type = "incident" | "success" | "improvement";
export interface LessonQuery {
  repo: string;
  action: "list" | "record" | "forget";
  id?: string;
  runId?: string;
  taskId?: string;
  type?: Type;
  summary?: string;
  evidence?: string;
  confirm?: boolean;
  limit?: number;
  offset?: number;
}
interface Lesson {
  id: string;
  updatedAt: number;
  scope: string;
  type: Type;
  counts?: Partial<Record<Failure, number>>;
  verified?: boolean;
  strategy?: Strategy;
  summary?: string;
  evidence?: string;
}
const safeId = /^[0-9a-f]{64}$/;
const directory = (repo: string) => {
  const path = Deno.realPathSync(repo);
  return join(STATE_HOME, "lessons", digest(IS_WIN ? path.toLowerCase() : path));
};
const scopeId = (t: Scope) => {
  const paths = [
    ...new Set(
      (t.files ?? []).map((p) => p.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase()),
    ),
  ].sort();
  return digest([t.role ?? "implement", paths.length ? paths : ["task", t.id]]);
};
const autoId = (run: Run, t: Scope) => digest([run.id, run.createdAt, t.id]);
function load(dir: string): Lesson[] {
  if (!enabled()) return [];
  const entries: Lesson[] = [];
  let files: Deno.DirEntry[];
  try {
    files = [...Deno.readDirSync(dir)];
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
  for (const f of files) {
    if (!f.isFile || !/^[0-9a-f]{64}\.json$/.test(f.name)) continue;
    try {
      const file = join(dir, f.name);
      if (Deno.statSync(file).size > 16000) continue;
      const v: Lesson = JSON.parse(Deno.readTextFileSync(file));
      if (v.id + ".json" === f.name && safeId.test(v.scope) && Number.isSafeInteger(v.updatedAt)) entries.push(v);
    } catch { /* skip partial or damaged entries */ }
  }
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}
function write(dir: string, item: Lesson) {
  Deno.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, crypto.randomUUID() + ".tmp");
  Deno.writeTextFileSync(tmp, JSON.stringify(item), { createNew: true, mode: 0o600 });
  Deno.renameSync(tmp, join(dir, item.id + ".json"));
}

// Text explicitly recorded by a user is returned by list only. Workers see
// allowlisted remediation hints, never persisted text from another run.
export function recall(
  repo: string | undefined,
  tasks: Scope[],
  current?: Run,
  includePractices = false,
): (Prior | undefined)[] {
  if (!repo || !enabled()) return tasks.map(() => undefined);
  const skip = new Set(current?.tasks.map((t) => autoId(current, t)));
  const groups = new Map<string, Lesson[]>();
  for (const item of load(directory(repo))) {
    if (skip.has(item.id)) continue;
    if (!groups.has(item.scope)) groups.set(item.scope, []);
    groups.get(item.scope)!.push(item);
  }
  return tasks.map((t) => {
    const events = groups.get(scopeId(t));
    if (!events?.length) return;
    const totals = new Map<Failure, number>();
    let failures = 0, solved = false;
    for (const item of events.slice(0, 16)) {
      if (item.verified) solved = true;
      for (const [key, value] of Object.entries(item.counts ?? {})) {
        if (!failure(key) || !Number.isSafeInteger(value) || value < 1) continue;
        totals.set(key, (totals.get(key) ?? 0) + value);
        if (!solved && !OUTAGES.has(key)) failures += value;
      }
    }
    const most = [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!most && !events.some((v) => v.summary)) return;
    const practices = includePractices
      ? events.filter((v) => typeof v.summary === "string" && typeof v.evidence === "string")
        .slice(0, 3).map((v) => ({ summary: v.summary!.slice(0, 600), evidence: v.evidence!.slice(0, 600) }))
      : undefined;
    const recovery = events.find((v) => v.verified && v.counts && Object.keys(v.counts).length);
    const effective = ({
      switch: "A verified recovery used a different engine or model.",
      refresh: "A verified recovery refreshed upstream inputs.",
      replan: "A verified recovery used a revised diagnosis.",
      fresh: "A verified recovery used a fresh session.",
    } as Record<string, string>)[recovery?.strategy ?? ""];
    const hint = most
      ? advice[most]
      : "This scope has a locally recorded practice. Consult lessons before changing it.";
    return {
      count: events.length,
      failures,
      advice: typeof effective === "string" ? hint + " " + effective : hint,
      practices,
      references: events.slice(0, 3).map((e) => e.id),
    };
  });
}

export function complete(run: Run) {
  if (!run.workflow) return;
  const key = digest(run.tasks.map((t) => [t.id, t.state, t.outcomes?.length]));
  try {
    run.retrospective = summarize(run);
    if (!enabled() || run.lessonVersion === key) return;
    const dir = directory(run.repo);
    for (const t of run.tasks) {
      const records = t.outcomes ?? [], last = records.at(-1);
      if (!last || last.kind === "cancelled") continue;
      const counts: Lesson["counts"] = {};
      for (const o of records) if (failure(o.kind)) counts[o.kind] = (counts[o.kind] ?? 0) + 1;
      const verified = last.kind === "pass" && last.verified;
      if (!Object.keys(counts).length && !verified) continue;
      write(dir, {
        id: autoId(run, t),
        scope: scopeId(t),
        updatedAt: t.finishedAt ?? Date.now(),
        type: verified ? "success" : "incident",
        counts,
        verified,
        strategy: last.strategy,
      });
    }
    run.lessonVersion = key;
  } catch {
    if (run.retrospective) run.retrospective.lessonError = true;
    log("Could not persist local workflow summary", run.id);
  }
}

export function lessonStore(q: LessonQuery, task?: Task) {
  if (!enabled()) throw new Error("Local lessons are disabled by DS_WORKERS_LESSONS");
  const dir = directory(q.repo);
  const limit = q.limit ?? 25, offset = q.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Invalid lessons page");
  }
  if (q.action === "list") {
    const all = load(dir).filter((i) => !task || i.scope === scopeId(task));
    return { total: all.length, items: all.slice(offset, offset + limit) };
  }
  if (q.confirm !== true) throw new Error("Explicit confirmation required to change saved lessons");
  if (q.action === "forget") {
    if (!q.id || !safeId.test(q.id) || !load(dir).some((i) => i.id === q.id)) throw new Error("Unknown lesson ID");
    Deno.removeSync(join(dir, q.id + ".json"));
    return { total: 0, items: [], forgotten: q.id };
  }
  if (q.action !== "record" || !task || !q.type || !["incident", "success", "improvement"].includes(q.type)) {
    throw new Error("Record requires runId, taskId and type");
  }
  for (const v of [q.summary, q.evidence]) {
    if (
      typeof v !== "string" || !v.trim() || v.length > 600 ||
      /[\p{Cc}]|\b(?:sk-|gh[pousr]_|github_pat_|hf_|npm_(?!config_))[a-z0-9_-]{12}|AKIA[0-9A-Z]{16}|xox[baprs]-[a-z0-9-]{10,}|AIza[0-9A-Za-z_-]{32,}|bearer\s+(?!auth)[a-z0-9._~+\/-]{12}|begin [a-z ]*private key/iu.test(v)
    ) {
      throw new Error("Use short, single-line summary and evidence without credentials");
    }
  }
  const scope = scopeId(task);
  const item: Lesson = {
    id: digest(["manual", scope, q.type, q.summary, q.evidence]),
    scope,
    type: q.type,
    updatedAt: Date.now(),
    summary: q.summary!.trim(),
    evidence: q.evidence!.trim(),
  };
  write(dir, item);
  return { total: 1, items: [item] };
}
