// Pure, privacy-preserving queries over the shared run history. Rows keep only
// routing and status fields: prompts, titles, paths, provider session handles,
// messages and feedback never enter an index response.
import { type HistoryItem, taskRoute } from "./history.ts";
import type { Run, Task } from "./harness.ts";

export type BotFilter = "list" | "active" | "attention" | "archive" | "run" | "summary";

type BotBucket = "active" | "attention" | "done" | "archived";

export type BotRow = {
  runId: string;
  taskId: string;
  state: string;
  engine: string;
  model: string;
  effort: string;
  modelReported: boolean;
  effortReported: boolean;
  attempts: number;
  cleaned: boolean;
  createdAt: number;
  updatedAt: number;
  bucket: BotBucket;
};

const FILTERS = new Set<string>(["list", "active", "attention", "archive", "run", "summary"]);
const ATTENTION = new Set<string>(["failed", "timeout", "blocked", "cancelled", "interrupted"]);

function bucketOf(cleaned: boolean, state: string): BotBucket {
  if (cleaned) return "archived";
  if (state === "done") return "done";
  if (ATTENTION.has(state)) return "attention";
  return "active";
}

function taskUpdatedAt(run: Run, task: Task): number {
  let at = typeof run.createdAt === "number" && Number.isFinite(run.createdAt) ? run.createdAt : 0;
  const bump = (value: unknown) => {
    if (typeof value === "number" && Number.isFinite(value) && value > at) at = value;
  };
  bump(task.queuedAt);
  bump(task.progress?.at);
  bump(task.finishedAt);
  for (const attempt of task.attempts ?? []) {
    bump(attempt?.startedAt);
    bump(attempt?.endedAt);
  }
  return at;
}

export function botRow(run: Run, task: Task): BotRow {
  const state = String(task.state ?? "");
  const cleaned = !!run.cleaned;
  return {
    runId: String(run.id ?? ""),
    taskId: String(task.id ?? ""),
    state,
    engine: String(task.engine ?? ""),
    ...taskRoute(task),
    attempts: Array.isArray(task.attempts) ? task.attempts.length : 0,
    cleaned,
    createdAt: run.createdAt,
    updatedAt: taskUpdatedAt(run, task),
    bucket: bucketOf(cleaned, state),
  };
}

function matchesQuery(run: Run, task: Task, needle: string): boolean {
  if (!needle) return true;
  const { model, effort } = taskRoute(task);
  return (
    String(run.id ?? "").toLowerCase().includes(needle) ||
    String(task.id ?? "").toLowerCase().includes(needle) ||
    String(task.engine ?? "").toLowerCase().includes(needle) ||
    model.toLowerCase().includes(needle) || effort.toLowerCase().includes(needle) ||
    String(task.state ?? "").toLowerCase().includes(needle)
  );
}

function admits(filter: BotFilter, bucket: BotBucket): boolean {
  switch (filter) {
    case "list":
      return bucket !== "archived";
    case "active":
      return bucket === "active";
    case "attention":
      return bucket === "attention";
    case "archive":
      return bucket === "archived";
    case "run":
    case "summary":
      return true;
  }
}

export function botIndex(
  source: HistoryItem[],
  filter: BotFilter,
  query: string,
  offset: number,
  limit: number,
): {
  counts: { total: number; active: number; attention: number; done: number; archived: number };
  total: number;
  items: BotRow[];
} {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Expected limit 1..50 and nonnegative offset");
  }
  if (!FILTERS.has(filter)) throw new Error("Unknown session filter");

  const counts = { total: 0, active: 0, attention: 0, done: 0, archived: 0 };
  const items: BotRow[] = [];
  const text = typeof query === "string" ? query : "";
  const needle = text.toLowerCase();
  let total = 0;

  for (const entry of source) {
    // For "run" the query names one exact run id, so other entries need no read.
    if (filter === "run" && entry.id !== text) continue;
    // Cached counts let most unfiltered pages skip opening old run files entirely.
    if (!needle && entry.states) {
      let size = 0;
      for (const [state, n] of Object.entries(entry.states)) {
        if (admits(filter, bucketOf(entry.cleaned, state))) size += n;
      }
      if (filter === "summary" || !size || total + size <= offset || items.length >= limit) {
        for (const [state, n] of Object.entries(entry.states)) {
          counts[bucketOf(entry.cleaned, state)] += n;
          counts.total += n;
        }
        total += size;
        continue;
      }
    }
    let run: Run | undefined;
    try {
      run = entry.read();
    } catch {
      run = undefined;
    }
    if (!run || !Array.isArray(run.tasks)) continue;
    const cleaned = !!run.cleaned;
    for (const task of run.tasks) {
      if (!task || typeof task !== "object") continue;
      if (filter !== "run" && !matchesQuery(run, task, needle)) continue;
      const bucket = bucketOf(cleaned, String(task.state ?? ""));
      counts.total++;
      counts[bucket]++;
      if (!admits(filter, bucket)) continue;
      if (filter !== "summary" && total >= offset && items.length < limit) items.push(botRow(run, task));
      total++;
    }
  }
  return { counts, total, items };
}
