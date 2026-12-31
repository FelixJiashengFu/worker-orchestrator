import type { PanelPhase, PanelRun, PanelTask } from "./harness.ts";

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

function taskMatcher(run: PanelRun, phase: PanelPhase | undefined, terms: string[]) {
  const project = run.repo.replaceAll("\\", "/").split("/").filter(Boolean).at(-1);
  return (task: PanelTask) => {
    if (phase !== undefined && task.phase !== phase) return false;
    if (!terms.length) return true;
    const text = [project, run.id, task.id, task.title, task.engine, task.engineLabel, task.model, task.phaseLabel]
      .join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  };
}

// Keep each run's full summary, counts and discard list. A filter must never
// change the scope of a cleanup confirmation, a stop-all action or a notice.
// Count matches first, then materialise only the page slice, so a large
// filtered list never builds a full filtered task array per run.
export function pageTasks(runs: PanelRun[], query: PanelQuery, group: number, totalRuns: number) {
  const terms = query.search?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const phase = query.phase && query.phase !== "all" ? query.phase : undefined;
  const filtering = phase !== undefined || terms.length > 0;
  const counts = new Array<number>(runs.length);
  let matches = 0;
  let focusAt: number | undefined;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.id === query.focus) focusAt = matches;
    let count = run.tasks.length;
    if (filtering) {
      const keep = taskMatcher(run, phase, terms);
      count = 0;
      for (const task of run.tasks) if (keep(task)) count++;
    }
    counts[i] = count;
    matches += count;
  }
  const pages = Math.max(1, Math.ceil(matches / PAGE_SIZE));
  const index = Math.min(pages - 1, focusAt === undefined ? query.index ?? 0 : Math.floor(focusAt / PAGE_SIZE));
  const start = index * PAGE_SIZE;
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const count = counts[i];
    // slice() truncates its bounds, so do the same before comparing them with match positions.
    const from = Math.trunc(Math.max(0, start - offset));
    const to = Math.trunc(Math.max(0, start + PAGE_SIZE - offset));
    offset += count;
    if (to <= 0 || from >= count) {
      run.tasks = [];
    } else if (!filtering) {
      run.tasks = run.tasks.slice(from, to);
    } else {
      const keep = taskMatcher(run, phase, terms);
      const page: PanelTask[] = [];
      let seen = 0;
      for (const task of run.tasks) {
        if (!keep(task)) continue;
        if (seen >= from) page.push(task);
        seen++;
        if (seen >= to) break;
      }
      run.tasks = page;
    }
  }
  return {
    group, groups: Math.max(1, Math.ceil(totalRuns / GROUP_SIZE)), totalRuns,
    index, pages, matches, first: matches ? start + 1 : 0, last: Math.min(start + PAGE_SIZE, matches),
  };
}
