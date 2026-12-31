// Pure, privacy-preserving daily activity over shared run history.
import type { HistoryItem } from "./history.ts";
import type { Run, Task } from "./harness.ts";
import { usageSummary } from "./usage.ts";
import { redact } from "./util.ts";

type Counts = { total: number; done: number; attention: number; active: number };
export type ActivityDay = Counts & { date: string };
export type ActivityProject = Counts & { repo: string; name: string };
export type ActivityItem = {
  ref: string;
  title: string;
  engine: string;
  state: string;
  at: number;
  changed: number;
  attempts: number;
  cleaned: boolean;
  project: string;
};
export type ActivityReport = {
  date: string;
  days: ActivityDay[];
  projects: ActivityProject[];
  totals: Counts & { changed: number; attempts: number; reportedTokens: number | null; covered: number };
  items: ActivityItem[];
};

const ATTENTION = new Set(["failed", "cancelled", "blocked", "timeout", "interrupted"]);
const pad = (n: number) => String(n).padStart(2, "0");

function dateKey(at: number, offset = 0): string {
  const d = new Date(at);
  // Noon keeps local calendar arithmetic safe across DST transitions and missing midnights.
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, 12);
  return `${String(x.getFullYear()).padStart(4, "0")}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

function projectName(repo: string): string {
  return repo.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? repo;
}

function latestAt(run: Run, task: Task): number {
  let at = typeof run.createdAt === "number" && Number.isFinite(run.createdAt) ? run.createdAt : 0;
  const bump = (value: unknown) => {
    if (typeof value === "number" && Number.isFinite(value) && value > at) at = value;
  };
  bump(task.finishedAt);
  bump(task.queuedAt);
  bump(task.progress?.at);
  for (const a of Array.isArray(task.attempts) ? task.attempts : []) {
    bump(a?.startedAt);
    bump(a?.endedAt);
  }
  return at;
}

function kind(state: string): "done" | "attention" | "active" {
  return state === "done" ? "done" : ATTENTION.has(state) ? "attention" : "active";
}

function count(row: Counts, k: "done" | "attention" | "active") {
  row.total++;
  row[k]++;
}

export function activity(source: HistoryItem[], now: number, date: string, project = ""): ActivityReport {
  const days: ActivityDay[] = Array.from({ length: 7 }, (_, i) => ({
    date: dateKey(now, i - 6),
    total: 0,
    done: 0,
    attention: 0,
    active: 0,
  }));
  const byDate = new Map(days.map((d) => [d.date, d]));
  let selected = days[6].date;
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !byDate.has(date)) {
      throw new Error("Invalid date: expected YYYY-MM-DD within the last 7 local days");
    }
    selected = date;
  }

  const projects = new Map<string, ActivityProject>();
  const selectedTasks: { attempts: Task["attempts"] }[] = [];
  const items: ActivityItem[] = [];

  for (const entry of source) {
    if (!entry) continue;
    let run: Run | undefined;
    try {
      run = entry.read();
    } catch {
      run = undefined;
    }
    if (!run || !Array.isArray(run.tasks)) continue;
    if (project && run.repo !== project) continue;
    for (const task of run.tasks) {
      if (!task || typeof task !== "object") continue;
      const at = latestAt(run, task);
      const slot = byDate.get(dateKey(at));
      if (!slot) continue;
      const state = String(task.state ?? "");
      const k = kind(state);
      count(slot, k);
      if (slot.date !== selected) continue;

      const attempts = Array.isArray(task.attempts) ? task.attempts : [];
      selectedTasks.push({ attempts });
      let row = projects.get(run.repo);
      if (!row) {
        row = { repo: run.repo, name: projectName(run.repo), total: 0, done: 0, attention: 0, active: 0 };
        projects.set(run.repo, row);
      }
      count(row, k);
      items.push({
        ref: `${run.id}/${task.id}`,
        title: redact(String(task.title ?? "")).slice(0, 100),
        engine: String(task.engine ?? ""),
        state,
        at,
        changed: Array.isArray(task.changed) ? task.changed.length : 0,
        attempts: attempts.length,
        cleaned: !!(run.cleaned || entry.cleaned),
        project: run.repo,
      });
    }
  }

  const tokens = usageSummary({ tasks: selectedTasks });
  const totals = {
    total: 0,
    done: 0,
    attention: 0,
    active: 0,
    changed: 0,
    attempts: tokens.attempts,
    reportedTokens: tokens.reported,
    covered: tokens.covered,
  };
  for (const row of projects.values()) {
    totals.total += row.total;
    totals.done += row.done;
    totals.attention += row.attention;
    totals.active += row.active;
  }
  for (const item of items) totals.changed += item.changed;

  return {
    date: selected,
    days,
    projects: [...projects.values()].sort((a, b) =>
      b.total - a.total || a.name.localeCompare(b.name) || a.repo.localeCompare(b.repo)
    ),
    totals,
    items: items.sort((a, b) => b.at - a.at || a.ref.localeCompare(b.ref)).slice(0, 100),
  };
}
