import { strict as assert } from "node:assert";
import { activity } from "../server/inbox-activity.ts";
import type { HistoryItem } from "../server/history.ts";
import type { Run, Task } from "../server/harness.ts";

const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

function task(id: string, state: string, extra: Record<string, unknown> = {}): Task {
  return {
    id,
    title: id,
    prompt: "PRIVATE PROMPT",
    files: [],
    engine: "codex",
    model: "m",
    effort: "high",
    timeoutMin: 30,
    branch: "b",
    worktree: "/wt",
    baseSha: "a",
    state,
    attempts: [],
    progress: { turns: 1, tools: 0 },
    ...extra,
  } as unknown as Task;
}
function entry(
  id: string,
  repo: string,
  createdAt: number,
  tasks: Task[],
  cleaned = false,
  read?: () => Run | undefined,
): HistoryItem {
  const run = { id, repo, createdAt, cleaned, tasks } as unknown as Run;
  return { id, createdAt, count: tasks.length, cleaned, active: false, study: false, read: read ?? (() => run) };
}

Deno.test("seven local calendar days, date selection and validation", () => {
  const now = local(2024, 3, 10); // DST boundary in several zones
  const empty = activity([], now, "");
  assert.equal(empty.date, "2024-03-10");
  assert.deepEqual(empty.days.map((d) => d.date), [
    "2024-03-04",
    "2024-03-05",
    "2024-03-06",
    "2024-03-07",
    "2024-03-08",
    "2024-03-09",
    "2024-03-10",
  ]);
  assert(empty.days.every((d) => d.total === 0));
  assert.deepEqual(empty.projects, []);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.totals, {
    total: 0,
    done: 0,
    attention: 0,
    active: 0,
    changed: 0,
    attempts: 0,
    reportedTokens: null,
    covered: 0,
  });
  assert.equal(activity([], now, "2024-03-04").date, "2024-03-04");
  for (const bad of ["2024-3-10", "2024-03-03", "2024-03-11", "2024-02-30", "nope"]) {
    assert.throws(() => activity([], now, bad), /date/i);
  }
});

Deno.test("latest activity, state buckets, projects, cleaned logs and exact project filter", () => {
  const now = local(2024, 5, 15), today = local(2024, 5, 15, 9);
  const alpha = [
    task("done", "done", { finishedAt: today }),
    task("failed", "failed", { finishedAt: local(2024, 5, 14) }),
    task("queued", "queued", { queuedAt: local(2024, 5, 13) }),
    task("running", "running", { progress: { turns: 1, tools: 0, at: today } }),
    task("progress", "done", {
      attempts: [{ n: 1, startedAt: local(2024, 5, 9), endedAt: local(2024, 5, 10) }],
      progress: { turns: 1, tools: 0, at: local(2024, 5, 12) },
    }),
    task("cancelled", "cancelled", { finishedAt: today }),
    task("blocked", "blocked", { finishedAt: today }),
    task("timeout", "timeout", { finishedAt: today }),
    task("interrupted", "interrupted", { finishedAt: today }),
    task("old", "done", { finishedAt: local(2024, 5, 8) }),
  ];
  const source = [
    entry("r1", "/work/alpha", local(2024, 4, 1), alpha),
    entry("r2", "/work/alpha", local(2024, 4, 1), [task("clean", "done", { finishedAt: today })], true),
    entry("r3", "/work/beta", local(2024, 5, 14), [task("beta", "done", { finishedAt: today })]),
    entry("gone", "/work/beta", local(2024, 5, 15), [], false, () => undefined),
  ];
  const all = activity(source, now, "");
  assert.deepEqual(all.days.map((d) => [d.date, d.total, d.done, d.attention, d.active]), [
    ["2024-05-09", 0, 0, 0, 0],
    ["2024-05-10", 0, 0, 0, 0],
    ["2024-05-11", 0, 0, 0, 0],
    ["2024-05-12", 1, 1, 0, 0],
    ["2024-05-13", 1, 0, 0, 1],
    ["2024-05-14", 1, 0, 1, 0],
    ["2024-05-15", 8, 3, 4, 1],
  ]);
  assert.deepEqual(all.totals, {
    total: 8,
    done: 3,
    attention: 4,
    active: 1,
    changed: 0,
    attempts: 0,
    reportedTokens: null,
    covered: 0,
  });
  assert.deepEqual(all.projects, [
    { repo: "/work/alpha", name: "alpha", total: 7, done: 2, attention: 4, active: 1 },
    { repo: "/work/beta", name: "beta", total: 1, done: 1, attention: 0, active: 0 },
  ]);
  assert.equal(all.items.length, 8);
  assert(all.items.some((i) => i.ref === "r2/clean" && i.cleaned && i.project === "/work/alpha"));
  assert(all.items.every((i) => i.project !== "/work/beta" || i.ref === "r3/beta" && !i.cleaned));

  const only = activity(source, now, "2024-05-15", "/work/alpha");
  assert.equal(only.days.find((d) => d.date === "2024-05-15")?.total, 7);
  assert.equal(only.days.find((d) => d.date === "2024-05-14")?.attention, 1);
  assert.deepEqual(only.projects, [{ repo: "/work/alpha", name: "alpha", total: 7, done: 2, attention: 4, active: 1 }]);
  assert(only.items.every((i) => i.project === "/work/alpha"));
  assert(only.items.some((i) => i.cleaned));
  const none = activity(source, now, "", "/work/alph");
  assert.equal(none.totals.total, 0);
  assert.deepEqual([none.projects, none.items], [[], []]);
});

Deno.test("items keep metadata, redact and cap titles, count lifetime attempts and usage", () => {
  const now = local(2024, 1, 2);
  const run = entry("r1", "/work/demo", local(2024, 1, 1), [
    task("t1", "done", {
      title: "fix sk-abcdefghijklmnop " + "x".repeat(140),
      changed: ["a.ts", "b.ts"],
      finishedAt: local(2024, 1, 2, 11),
      sessionId: "SESSION-SECRET",
      attempts: [
        {
          n: 1,
          startedAt: local(2024, 1, 1, 9),
          endedAt: local(2024, 1, 1, 10),
          sessionId: "SESSION-SECRET",
          resultText: "REPLY-SECRET",
          usage: { input: 100, output: 20, cacheRead: 5 },
        },
        {
          n: 2,
          startedAt: local(2024, 1, 2, 9),
          endedAt: local(2024, 1, 2, 10),
          usage: { input: 0, output: 0, cacheRead: 0 },
        },
      ],
    }),
    task("t2", "failed", {
      finishedAt: local(2024, 1, 2, 10),
      changed: ["c.ts"],
      attempts: [{ n: 1, startedAt: local(2024, 1, 2, 8), usage: { input: 0, output: 0, cacheRead: 0 } }],
    }),
  ]);
  const result = activity([run], now, "");
  assert.deepEqual(result.items.map((i) => i.ref), ["r1/t1", "r1/t2"]);
  assert.deepEqual(result.totals, {
    total: 2,
    done: 1,
    attention: 1,
    active: 0,
    changed: 3,
    attempts: 3,
    reportedTokens: 120,
    covered: 1,
  });
  const t1 = result.items[0];
  assert.deepEqual([t1.at, t1.title.length, t1.changed, t1.attempts, t1.engine, t1.cleaned], [
    local(2024, 1, 2, 11),
    100,
    2,
    2,
    "codex",
    false,
  ]);
  assert.match(t1.title, /\[hidden\]/);
  const raw = JSON.stringify(result);
  for (const secret of ["PRIVATE PROMPT", "SESSION-SECRET", "REPLY-SECRET", "sk-abcdefghijklmnop"]) {
    assert(!raw.includes(secret));
  }
  const zeros = activity(
    [entry("r2", "/work/demo", now, [
      task("t3", "running", {
        progress: { turns: 1, tools: 0, at: now },
        attempts: [{ n: 1, startedAt: now, usage: { input: 0, output: 0, cacheRead: 0 } }],
      }),
    ])],
    now,
    "",
  );
  assert.deepEqual([zeros.totals.reportedTokens, zeros.totals.covered, zeros.totals.attempts], [null, 0, 1]);
});

Deno.test("items are the 100 latest selected-day tasks", () => {
  const now = local(2024, 7, 1);
  const tasks = Array.from({ length: 105 }, (_, i) => task(`t${i}`, "done", { finishedAt: now + i * 1000 }));
  const result = activity([entry("r", "/work/many", now, tasks)], now, "");
  assert.deepEqual([result.items.length, result.items[0].ref, result.items[99].ref], [100, "r/t104", "r/t5"]);
  assert.deepEqual([result.totals.total, result.totals.done, result.projects[0].total, result.days[6].total], [
    105,
    105,
    105,
    105,
  ]);
});
