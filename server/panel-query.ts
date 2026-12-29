import type { PanelPhase, PanelRun } from "./harness.ts";

export type PanelQuery = {
  phase?: PanelPhase | "all";
  search?: string;
  group?: number;
  index?: number;
  focus?: string;
};

export function validQuery(value: unknown): value is PanelQuery {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { phase, search, group, index, focus } = value as PanelQuery;
  return (phase === undefined || ["all", "working", "resting", "failed", "done"].includes(phase)) &&
    (search === undefined || (typeof search === "string" && search.length <= 128)) &&
    (focus === undefined || (typeof focus === "string" && /^[a-z0-9_-]{1,80}$/i.test(focus))) &&
    [group, index].every((n) => n === undefined || (Number.isSafeInteger(n) && n >= 0));
}

export const GROUP_SIZE = 8;
const PAGE_SIZE = 24;

// Keep each run's full summary, counts and discard list. A filter must never
// change the scope of a cleanup confirmation, a stop-all action or a notice.
export function pageTasks(runs: PanelRun[], query: PanelQuery, group: number, totalRuns: number) {
  const terms = query.search?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  let matches = 0;
  let focusAt: number | undefined;
  for (const r of runs) {
    const project = r.repo.replaceAll("\\", "/").split("/").filter(Boolean).at(-1);
    if (r.id === query.focus) focusAt = matches;
    r.tasks = r.tasks.filter((t) => {
      if (query.phase && query.phase !== "all" && t.phase !== query.phase) return false;
      if (!terms.length) return true;
      const text = [project, r.id, t.id, t.title, t.engine, t.engineLabel, t.model, t.phaseLabel].join(" ").toLowerCase();
      return terms.every((term) => text.includes(term));
    });
    matches += r.tasks.length;
  }
  const pages = Math.max(1, Math.ceil(matches / PAGE_SIZE));
  const index = Math.min(pages - 1, focusAt === undefined ? query.index ?? 0 : Math.floor(focusAt / PAGE_SIZE));
  const start = index * PAGE_SIZE;
  let offset = 0;
  for (const r of runs) {
    const count = r.tasks.length;
    r.tasks = r.tasks.slice(Math.max(0, start - offset), Math.max(0, start + PAGE_SIZE - offset));
    offset += count;
  }
  return {
    group, groups: Math.max(1, Math.ceil(totalRuns / GROUP_SIZE)), totalRuns,
    index, pages, matches, first: matches ? start + 1 : 0, last: Math.min(start + PAGE_SIZE, matches),
  };
}
