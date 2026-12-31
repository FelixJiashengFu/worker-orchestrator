// Panel task paging must match the original filter-then-slice behaviour while
// materialising only the page it returns.
import { strict as assert } from "node:assert";
import { GROUP_SIZE, pageTasks, type PanelQuery } from "../server/panel-query.ts";

type Run = Parameters<typeof pageTasks>[0][number];
type Task = Run["tasks"][number];
type Phase = Task["phase"];

// Mirrors the private PAGE_SIZE in server/panel-query.ts.
const PAGE_SIZE = 24;

const PHASES: Phase[] = ["working", "resting", "done", "failed"];
const PHASE_LABELS: Record<Phase, string> = {
  working: "工作中",
  resting: "休息待命",
  done: "已完工",
  failed: "失败",
};
const STATES: Record<Phase, Task["state"]> = {
  working: "running",
  resting: "queued",
  done: "done",
  failed: "failed",
};
const TITLES = ["Fix login", "Study reader", "Paging cache", "本地对照", "Polish panel"];

function task(id: string, n: number, phase: Phase): Task {
  const engine = n % 2 ? "codex" : "claude";
  return {
    id,
    title: `${TITLES[n % TITLES.length]} #${n}`,
    state: STATES[phase],
    phase,
    phaseLabel: PHASE_LABELS[phase],
    attempts: 1 + (n % 3),
    turns: n,
    tools: n % 4,
    elapsedMs: n * 1000,
    now: `step ${n}`,
    changed: n % 3,
    verify: phase === "done" ? "passed" : phase === "failed" ? "failed" : null,
    outOfScope: 0,
    engine,
    engineLabel: engine === "codex" ? "Codex" : "Claude Code",
    model: n % 3 === 0 ? "sample-v4" : n % 3 === 1 ? "gpt-x" : "deepseek-v4",
    effort: "high",
    sandbox: "default",
    canStop: phase === "working",
    canRetry: phase === "failed",
  };
}

function makeRun(id: string, repo: string, tasks: Task[]): Run {
  const counts: Run["counts"] = { working: 0, resting: 0, done: 0, failed: 0 };
  for (const t of tasks) counts[t.phase]++;
  return {
    id,
    repo,
    tasks,
    taskCount: tasks.length,
    stoppable: tasks.filter((t) => t.canStop).length,
    tokens: { reported: null, covered: 0, attempts: tasks.length, limit: 5000 },
    canClean: true,
    unlanded: tasks.slice(-1).map((t) => t.id),
    missing: false,
    summary: { code: "ok", act: false, what: `Run ${id} summary`, next: "Wait for the next update" },
    engine: "codex",
    engines: ["codex", "claude"],
    engineLabel: "Codex、Claude Code",
    baseLabel: "main",
    createdAt: 123,
    landed: false,
    cleaned: false,
    wallMs: 5000,
    workerMs: 2500,
    ratio: 0.5,
    counts,
  };
}

// Six runs with 72 tasks: spans three pages, mixes repos (Windows path, trailing
// slash, relative), phases, engines, models and labels, and includes empty runs.
function baseline(): Run[] {
  const noResting: Phase[] = ["working", "done", "failed"];
  const runA = makeRun("run-a", "/home/ada/alpha-project",
    Array.from({ length: 30 }, (_, n) => task(`a-${n}`, n, PHASES[n % 4])));
  const runB = makeRun("run-b", "C:\\work\\beta tools",
    Array.from({ length: 10 }, (_, n) => task(`b-${n}`, n, noResting[n % 3])));
  const runC = makeRun("run-c", "/srv/gamma/", []);
  const runD = makeRun("run-d", "/srv\\delta/delta-app",
    Array.from({ length: 25 }, (_, n) => task(`d-${n}`, n + 3, PHASES[(n + 1) % 4])));
  const runE = makeRun("run-e", "relative/epsilon",
    Array.from({ length: 7 }, (_, n) => task(`e-${n}`, n + 1, PHASES[(n + 2) % 4])));
  const runF = makeRun("run-f", "/srv/zeta", []);
  return [runA, runB, runC, runD, runE, runF];
}

// The original implementation: filter each run into r.tasks, then slice the
// concatenated matches into the requested page.
function reference(runs: Run[], query: PanelQuery, group: number, totalRuns: number) {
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

function check(query: PanelQuery, options: { totalRuns?: number; group?: number } = {}) {
  const { totalRuns = 6, group = 0 } = options;
  const expectedRuns = structuredClone(baseline());
  const actualRuns = structuredClone(baseline());
  const before = actualRuns.map(({ tasks: _tasks, ...rest }) => structuredClone(rest));
  const originalTasks = actualRuns.map((run) => run.tasks);
  const originalLengths = originalTasks.map((tasks) => tasks.length);
  const originalById = new Map(actualRuns.flatMap((run) => run.tasks.map((t) => [t.id, t] as const)));

  const expected = reference(expectedRuns, query, group, totalRuns);
  const actual = pageTasks(actualRuns, query, group, totalRuns);
  const label = `${JSON.stringify(query)} (group=${group}, totalRuns=${totalRuns})`;

  assert.deepEqual(actual, expected, `page metadata for ${label}`);
  assert.deepEqual(actualRuns.map((run) => run.tasks), expectedRuns.map((run) => run.tasks), `page tasks for ${label}`);

  actualRuns.forEach((run, i) => {
    const { tasks: _tasks, ...rest } = run;
    assert.deepEqual(rest, before[i], `run summary and counters unchanged for ${run.id} in ${label}`);
    assert.notEqual(run.tasks, originalTasks[i], `tasks array replaced for ${run.id} in ${label}`);
    assert.equal(originalTasks[i].length, originalLengths[i], `input tasks untouched for ${run.id} in ${label}`);
    for (const t of run.tasks) {
      assert.equal(t, originalById.get(t.id), `page keeps task object ${t.id} in ${label}`);
    }
  });

  const flat = actualRuns.flatMap((run) => run.tasks);
  assert(flat.length <= PAGE_SIZE, `at most one page for ${label}`);
  assert.equal(flat.length, actual.matches ? actual.last - actual.first + 1 : 0, `page bounds match tasks for ${label}`);
  assert.equal(flat.length, Math.min(PAGE_SIZE, Math.max(0, actual.matches - (actual.first ? actual.first - 1 : 0))),
    `page holds MIN(page size, remaining matches) for ${label}`);
}

Deno.test("pageTasks matches filter+slice across runs, filters, focus and pages", () => {
  const cases: Array<{ query: PanelQuery; totalRuns?: number; group?: number }> = [
    { query: {} },
    { query: { phase: "all" } },
    { query: { index: 0 } },
    { query: { index: 1 } },
    { query: { index: 2 } },
    { query: { index: 999 } },
    { query: { phase: "failed" } },
    { query: { phase: "working", index: 1 } },
    { query: { phase: "resting", index: 99 } },
    { query: { phase: "done", index: 1 } },
    { query: { search: "paging" } },
    { query: { search: "paging", index: 1 } },
    { query: { search: "CODEX" } },
    { query: { search: "  sample-V4  " } },
    { query: { search: "codex paging" } },
    { query: { search: "run-d 本地对照" } },
    { query: { search: "beta" } },
    { query: { search: "beta codex" } },
    { query: { search: "休息待命" } },
    { query: { search: "not-anywhere" } },
    { query: { search: "   " } },
    { query: { search: "  ", phase: "done" } },
    { query: { search: "sample-v4", phase: "done" } },
    { query: { search: "sample-v4", phase: "failed", index: 3 } },
    { query: { focus: "run-a" } },
    { query: { focus: "run-a", index: 2 } },
    { query: { focus: "run-b" } },
    { query: { focus: "run-c" } },
    { query: { focus: "run-d" } },
    { query: { focus: "run-e" } },
    { query: { focus: "run-f" } },
    { query: { focus: "run-b", phase: "resting" } },
    { query: { focus: "run-b", search: "run-a" } },
    { query: { focus: "run-e", search: "run-d" } },
    { query: { focus: "run-c", phase: "working" } },
    { query: { focus: "run-c", search: "run-a" } },
    { query: { focus: "run-a", search: "not-anywhere" } },
    { query: { focus: "run-d", search: "paging" } },
    { query: { focus: "run-f", search: "run-a" } },
    { query: { focus: "missing-run" } },
    { query: { focus: "missing-run", index: 1 } },
    { query: { focus: "run-e", phase: "done", index: 0 } },
    { query: { index: 1 }, totalRuns: 17, group: 1 },
    { query: { focus: "run-d" }, totalRuns: 17, group: 1 },
    { query: { focus: "run-b", search: "run-a" }, totalRuns: 17, group: 2 },
    { query: { index: 5 }, totalRuns: 0 },
    { query: { index: 5 }, totalRuns: 8 },
    { query: { index: 5 }, totalRuns: 9 },
  ];
  for (const { query, totalRuns, group } of cases) check(query, { totalRuns, group });
});

Deno.test("pageTasks keeps large filtered lists to one page", () => {
  const large = (): Run[] => [
    makeRun("large-1", "/srv/large-one",
      Array.from({ length: 1600 }, (_, n) => task(`l1-${n}`, n, PHASES[n % 4]))),
    makeRun("large-2", "/srv/large-two",
      Array.from({ length: 1200 }, (_, n) => task(`l2-${n}`, n + 1, PHASES[(n + 1) % 4]))),
    makeRun("large-3", "/srv/large-three",
      Array.from({ length: 800 }, (_, n) => task(`l3-${n}`, n + 2, PHASES[(n + 2) % 4]))),
  ];
  const queries: PanelQuery[] = [
    {},
    { phase: "all", index: 90 },
    { index: 120 },
    { phase: "failed", index: 30 },
    { search: "sample-v4" },
    { search: "large-two", phase: "done", index: 4 },
    { search: "paging cache", index: 2 },
    { focus: "large-2" },
    { focus: "large-3", search: "sample-v4 gpt-x" },
    { focus: "large-2", phase: "resting", search: "not-there" },
  ];
  for (const query of queries) {
    const expectedRuns = structuredClone(large());
    const actualRuns = structuredClone(large());
    const before = actualRuns.map(({ tasks: _tasks, ...rest }) => structuredClone(rest));
    const expected = reference(expectedRuns, query, 0, 3);
    const actual = pageTasks(actualRuns, query, 0, 3);
    const label = JSON.stringify(query);

    assert.deepEqual(actual, expected, `large metadata for ${label}`);
    assert.deepEqual(actualRuns.map((run) => run.tasks), expectedRuns.map((run) => run.tasks), `large page for ${label}`);
    const shown = actualRuns.flatMap((run) => run.tasks);
    assert(shown.length <= PAGE_SIZE, `bounded page for ${label}`);
    actualRuns.forEach((run, i) => {
      const { tasks: _tasks, ...rest } = run;
      assert.deepEqual(rest, before[i], `large run fields kept for ${run.id} in ${label}`);
    });
  }
});
