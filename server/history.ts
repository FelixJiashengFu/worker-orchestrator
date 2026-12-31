// The panel, Studio and sessions share a directory with other hosts. Keep only
// the small fields needed for sorting and paging. Never cache a prompt, report
// or a mutable Run across scans. Commands that mutate runs use getRun instead.
import { join } from "node:path";
import type { Run, Task } from "./harness.ts";

export function taskRoute(task: Task) {
  const last = task.attempts.at(-1);
  // A queued retry can already name another engine or model before it has an attempt.
  const current = task.state !== "queued" && task.state !== "preparing" &&
    (!last?.engine || last.engine === task.engine) ? last : undefined;
  return {
    model: String(current?.model ?? current?.requestedModel ?? task.model ?? ""),
    effort: String(current?.observedEffort ?? current?.requestedEffort ?? task.effort ?? ""),
    modelReported: !!current?.model,
    effortReported: !!current?.observedEffort,
  };
}

type Header = {
  id: string;
  createdAt: number;
  count: number;
  states?: Readonly<Record<string, number>>;
  cleaned: boolean;
  active: boolean;
  study: boolean;
};

export type HistoryItem = Header & { read: () => Run | undefined };

function readRun(path: string, id: string): Run | undefined {
  try {
    const r: Run = JSON.parse(Deno.readTextFileSync(path));
    if (r?.id === id && Number.isFinite(r.createdAt) && typeof r.repo === "string" && Array.isArray(r.tasks) &&
      r.tasks.every((t) => t && typeof t.id === "string" && typeof t.state === "string" &&
        t.progress && Array.isArray(t.attempts) && t.attempts.every((a) => a && typeof a.startedAt === "number"))) {
      return r;
    }
  } catch { /* removed, incomplete or not a run */ }
}

export class RunHistory {
  private cache = new Map<string, { header: Header; stamp: string; expires: number }>();
  constructor(private root: string, private active: (r: Run) => boolean) {}

  private header(r: Run): Header {
    const states: Record<string, number> = Object.create(null);
    for (const task of r.tasks) states[task.state] = (states[task.state] ?? 0) + 1;
    return {
      states,
      id: r.id, createdAt: r.createdAt, count: r.tasks.length,
      cleaned: !!r.cleaned, active: this.active(r), study: !!r.study,
    };
  }

  local(r: Run): HistoryItem {
    return { ...this.header(r), read: () => r };
  }

  lookup(id: string) {
    if (!/^[a-z0-9_-]{1,80}$/i.test(id)) return;
    return readRun(join(this.root, id, "run.json"), id);
  }

  scan(live: Run[]): HistoryItem[] {
    const rows = live.map((r) => this.local(r));
    const local = new Set(live.map((r) => r.id));
    const next: typeof this.cache = new Map();
    const now = performance.now();
    try {
      for (const entry of Deno.readDirSync(this.root)) {
        const id = entry.name;
        if (!entry.isDirectory || local.has(id)) continue;
        const path = join(this.root, id, "run.json");
        try {
          // Saves use an atomic rename. File identity also catches equal-size
          // replacements within a clock tick. Expire on coarse filesystems.
          const s = Deno.statSync(path);
          if (!s.isFile) continue;
          const stamp = [s.ino, s.size, s.mtime?.getTime(), s.ctime?.getTime()].join("/");
          let item = this.cache.get(id);
          if (!item || stamp !== item.stamp || now >= item.expires) {
            const r = readRun(path, id);
            if (!r) continue;
            item = { header: this.header(r), stamp, expires: now + 30_000 };
          }
          if (next.size < 8192) next.set(id, item);
          rows.push({ ...item.header, read: () => readRun(path, id) });
        } catch { /* a concurrent cleanup may have removed this directory */ }
      }
    } catch { /* no state folder yet, local work remains visible */ }
    this.cache = next;
    return rows.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  }
}
