// Pure fixture tests for the bot session index: bucket rules, counts, exact and
// substring queries, stable paging, read avoidance and privacy of the projection.
import { strict as assert } from "node:assert";
import type { HistoryItem } from "../server/history.ts";
import type { Run, Task } from "../server/harness.ts";
import { botIndex, botRow, type BotFilter, type BotRow } from "../server/bot-index.ts";

const ROW_KEYS = [
  "attempts",
  "bucket",
  "cleaned",
  "createdAt",
  "effort",
  "effortReported",
  "engine",
  "model",
  "modelReported",
  "runId",
  "state",
  "taskId",
  "updatedAt",
];
const COUNT_KEYS = ["active", "archived", "attention", "done", "total"];
const SECRETS = [
  "TOP SECRET prompt",
  "Private title",
  "private-repo-marker",
  "private-worktree-marker",
  "private-branch-marker",
  "provider-session-marker",
  "worker-message-marker",
  "feedback-marker",
  "result-marker",
  "stderr-marker",
  "error-marker",
];

type TaskPatch = Partial<Omit<Task, "attempts">> & { attempts?: Task["attempts"] };

function task(id: string, patch: TaskPatch = {}): Task {
  return {
    id,
    title: `Private title ${id}`,
    prompt: `TOP SECRET prompt ${id}`,
    files: [],
    engine: "dsh",
    model: "configured-model",
    effort: "medium",
    timeoutMin: 30,
    branch: `private-branch-marker-${id}`,
    worktree: `/tmp/private-worktree-marker-${id}`,
    baseSha: "base123",
    state: "queued",
    attempts: [],
    progress: { turns: 0, tools: 0 },
    ...patch,
  };
}

function run(id: string, createdAt: number, tasks: Task[], patch: Partial<Omit<Run, "id" | "createdAt" | "tasks">> = {}): Run {
  return {
    id,
    repo: "/tmp/private-repo-marker",
    createdAt,
    baseSha: "base123",
    baseLabel: "HEAD",
    link: [],
    allowedTools: [],
    permissionMode: "acceptEdits",
    maxParallel: 2,
    tasks,
    ...patch,
  };
}

function item(value: Run | undefined, patch: Partial<HistoryItem> = {}): HistoryItem {
  return {
    id: value?.id ?? "missing",
    createdAt: value?.createdAt ?? 0,
    count: value?.tasks.length ?? 0,
    cleaned: !!value?.cleaned,
    active: false,
    study: false,
    read: () => value,
    ...patch,
  };
}

function keys(value: object): string[] {
  return Object.keys(value).sort();
}

Deno.test("botRow exposes exactly the public routing fields", () => {
  const worker = task("t1", {
    state: "failed",
    engine: "claude",
    model: "configured-model",
    effort: "low",
    queuedAt: 1050,
    finishedAt: 1500,
    sessionId: "provider-session-marker",
    cloudFeedback: "feedback-marker",
    error: "error-marker",
    progress: { turns: 2, tools: 1, at: 1350, lastText: "worker-message-marker" },
    attempts: [
      { n: 1, startedAt: 1100, endedAt: 1200, model: "old-model", observedEffort: "high" },
      { n: 2, startedAt: 1300, endedAt: 1400, model: "Latest-Model", observedEffort: "max", resultText: "result-marker", stderr: "stderr-marker" },
    ],
  });
  const history = run("r1", 1000, [worker]);
  const row = botRow(history, worker);
  assert.deepEqual(row, {
    runId: "r1",
    taskId: "t1",
    state: "failed",
    engine: "claude",
    model: "Latest-Model",
    effort: "max",
    modelReported: true, effortReported: true, attempts: 2,
    cleaned: false,
    createdAt: 1000,
    updatedAt: 1500,
    bucket: "attention",
  });
  assert.deepEqual(keys(row), ROW_KEYS);
  const serialized = JSON.stringify(row);
  for (const marker of SECRETS) assert(!serialized.includes(marker), `row leaked ${marker}`);
});

Deno.test("botRow falls back to configured model, effort and available timestamps", () => {
  const createdAt = 2000;
  const pending = task("pending", {
    state: "queued",
    model: "m-config",
    effort: "low",
    queuedAt: 2500,
    attempts: [{ n: 1, startedAt: 2100, endedAt: 2200 }],
  });
  const fresh = task("fresh", { model: "m-fresh", effort: "high" });
  const running = task("running", {
    state: "running",
    attempts: [{ n: 1, startedAt: 2300, model: "observed-on-last", observedEffort: "max" }],
  });
  const history = run("r1", createdAt, [pending, fresh, running]);

  assert.deepEqual(botRow(history, pending), {
    runId: "r1", taskId: "pending", state: "queued", engine: "dsh", model: "m-config", effort: "low",
    modelReported: false, effortReported: false, attempts: 1, cleaned: false, createdAt, updatedAt: 2500, bucket: "active",
  });
  assert.deepEqual(botRow(history, fresh), {
    runId: "r1", taskId: "fresh", state: "queued", engine: "dsh", model: "m-fresh", effort: "high",
    modelReported: false, effortReported: false, attempts: 0, cleaned: false, createdAt, updatedAt: 2000, bucket: "active",
  });
  assert.deepEqual(botRow(history, running), {
    runId: "r1", taskId: "running", state: "running", engine: "dsh", model: "observed-on-last", effort: "max",
    modelReported: true, effortReported: true, attempts: 1, cleaned: false, createdAt, updatedAt: 2300, bucket: "active",
  });

  const cleanedRun = run("r2", 100, [pending], { cleaned: true });
  const archived = botRow(cleanedRun, pending);
  assert.equal(archived.cleaned, true);
  assert.equal(archived.bucket, "archived");
});

Deno.test("buckets group states and cleaned runs are always archived", () => {
  const states: Task["state"][] = [
    "queued", "preparing", "running", "finishing",
    "failed", "timeout", "blocked", "cancelled", "interrupted",
    "done",
  ];
  const live = run("live", 500, states.map((state, i) => task(`s-${i}`, { state })));
  const cleaned = run("cleaned", 400, [
    task("c-queued", { state: "queued" }),
    task("c-failed", { state: "failed" }),
    task("c-done", { state: "done" }),
  ], { cleaned: true });
  const source = [item(cleaned), item(live)];

  const summary = botIndex(source, "summary", "", 0, 50);
  assert.deepEqual(summary.counts, { total: 13, active: 4, attention: 5, done: 1, archived: 3 });
  assert.equal(summary.total, 13);
  assert.deepEqual(summary.items, []);

  const active = botIndex(source, "active", "", 0, 50);
  assert.equal(active.total, 4);
  assert.deepEqual(active.items.map((r) => r.taskId), ["s-0", "s-1", "s-2", "s-3"]);
  assert(active.items.every((r) => r.bucket === "active" && !r.cleaned));

  const attention = botIndex(source, "attention", "", 0, 50);
  assert.equal(attention.total, 5);
  assert.deepEqual(attention.items.map((r) => r.taskId), ["s-4", "s-5", "s-6", "s-7", "s-8"]);
  assert(attention.items.every((r) => r.bucket === "attention"));

  const archive = botIndex(source, "archive", "", 0, 50);
  assert.equal(archive.total, 3);
  assert.deepEqual(archive.items.map((r) => r.taskId), ["c-queued", "c-failed", "c-done"]);
  assert(archive.items.every((r) => r.bucket === "archived" && r.cleaned));

  const list = botIndex(source, "list", "", 0, 50);
  assert.equal(list.total, 10);
  assert.deepEqual(list.counts, { total: 13, active: 4, attention: 5, done: 1, archived: 3 });
  assert(list.items.every((r) => r.bucket !== "archived" && !r.cleaned));
  assert.deepEqual(list.items.map((r) => r.taskId), [
    "s-0", "s-1", "s-2", "s-3", "s-4", "s-5", "s-6", "s-7", "s-8", "s-9",
  ]);
});

Deno.test("query is a case-insensitive substring over public fields only", () => {
  const history = run("Run-ABC", 900, [
    task("Task-One", {
      state: "done",
      engine: "codex",
      model: "Alpha-Model",
      attempts: [{ n: 1, startedAt: 10, model: "Observed-Beta", observedEffort: "high" }],
    }),
    task("Task-Two", { state: "running", engine: "muse", model: "alpha-model" }),
    task("Task-Three", {
      state: "queued",
      engine: "dsh",
      model: "plain",
      sessionId: "provider-session-marker",
      progress: { turns: 0, tools: 0, lastText: "worker-message-marker" },
    }),
    task("Task-Four", {
      state: "failed",
      engine: "dsh",
      model: "plain",
      cloudFeedback: "feedback-marker",
      error: "error-marker",
    }),
  ], { repo: "/tmp/private-repo-marker" });
  const cleaned = run("Clean-Run", 800, [task("Archived-Task", { state: "done" })], { cleaned: true });
  const source = [item(history), item(cleaned)];

  const ids = (filter: BotFilter, query: string) =>
    botIndex(source, filter, query, 0, 50).items.map((r) => `${r.runId}/${r.taskId}`);

  assert.deepEqual(ids("list", "run-abc"), ["Run-ABC/Task-One", "Run-ABC/Task-Two", "Run-ABC/Task-Three", "Run-ABC/Task-Four"]);
  assert.deepEqual(ids("list", "TASK-ONE"), ["Run-ABC/Task-One"]);
  assert.deepEqual(ids("list", "MuSe"), ["Run-ABC/Task-Two"]);
  assert.deepEqual(ids("list", "OBSERVED-BETA"), ["Run-ABC/Task-One"]);
  // The latest observed model replaces the configured one for matching too.
  assert.deepEqual(ids("list", "alpha-model"), ["Run-ABC/Task-Two"]);
  assert.deepEqual(ids("list", "RUNNING"), ["Run-ABC/Task-Two"]);
  assert.deepEqual(ids("list", "task-four"), ["Run-ABC/Task-Four"]);
  assert.deepEqual(ids("list", ""), [
    "Run-ABC/Task-One", "Run-ABC/Task-Two", "Run-ABC/Task-Three", "Run-ABC/Task-Four",
  ]);

  for (const secret of [
    ...SECRETS,
    "Private title",
    "secret",
  ]) {
    assert.deepEqual(ids("list", secret), [], `query matched private text: ${secret}`);
    assert.equal(botIndex(source, "summary", secret, 0, 50).counts.total, 0);
  }

  // Cleaned entries still count in archived for a substring query, but "list" hides them.
  const hidden = botIndex(source, "list", "clean-run", 0, 50);
  assert.equal(hidden.total, 0);
  assert.deepEqual(hidden.items, []);
  assert.deepEqual(hidden.counts, { total: 1, active: 0, attention: 0, done: 0, archived: 1 });
  const archived = botIndex(source, "archive", "clean-run", 0, 50);
  assert.equal(archived.total, 1);
  assert.deepEqual(archived.items.map((r) => [r.runId, r.taskId, r.bucket, r.cleaned]), [
    ["Clean-Run", "Archived-Task", "archived", true],
  ]);
});

Deno.test("counts span all buckets while total and rows follow the filter", () => {
  const r1 = run("r1", 100, [
    task("a1", { state: "queued" }),
    task("a2", { state: "running" }),
    task("n1", { state: "failed" }),
    task("d1", { state: "done" }),
  ]);
  const r2 = run("r2", 200, [task("c1", { state: "done" }), task("c2", { state: "running" })], { cleaned: true });
  const r3 = run("r3", 300, [task("a3", { state: "preparing" }), task("n2", { state: "blocked" })]);
  const source = [item(r1), item(r2), item(r3)];
  const expectedCounts = { total: 8, active: 3, attention: 2, done: 1, archived: 2 };

  const expected: Record<BotFilter, { total: number; items: number }> = {
    list: { total: 6, items: 6 },
    active: { total: 3, items: 3 },
    attention: { total: 2, items: 2 },
    archive: { total: 2, items: 2 },
    summary: { total: 8, items: 0 },
    run: { total: 0, items: 0 },
  };
  for (const filter of ["list", "active", "attention", "archive", "summary"] as BotFilter[]) {
    const result = botIndex(source, filter, "", 0, 50);
    assert.deepEqual(result.counts, expectedCounts, `${filter} counts`);
    assert.deepEqual(keys(result), ["counts", "items", "total"]);
    assert.deepEqual(keys(result.counts), COUNT_KEYS);
    assert.equal(result.total, expected[filter].total, `${filter} total`);
    assert.equal(result.items.length, expected[filter].items, `${filter} rows`);
    for (const row of result.items) assert.deepEqual(keys(row), ROW_KEYS);
  }

  const listed = botIndex(source, "list", "", 0, 50);
  assert.deepEqual(listed.items.map((r) => r.taskId), ["a1", "a2", "n1", "d1", "a3", "n2"]);

  const one = botIndex(source, "run", "r1", 0, 50);
  assert.deepEqual(one.counts, { total: 4, active: 2, attention: 1, done: 1, archived: 0 });
  assert.equal(one.total, 4);
  assert.deepEqual(one.items.map((r) => [r.taskId, r.bucket]), [
    ["a1", "active"], ["a2", "active"], ["n1", "attention"], ["d1", "done"],
  ]);

  const archivedRun = botIndex(source, "run", "r2", 0, 50);
  assert.deepEqual(archivedRun.counts, { total: 2, active: 0, attention: 0, done: 0, archived: 2 });
  assert.equal(archivedRun.total, 2);
  assert(archivedRun.items.every((r) => r.bucket === "archived" && r.cleaned));
});

Deno.test("run filter reads only the exact run id and includes cleaned histories", () => {
  const reads: Record<string, number> = {};
  const tracked = (value: Run | undefined, id?: string) =>
    item(value, {
      id: id ?? value?.id,
      read: () => {
        const key = id ?? value?.id ?? "missing";
        reads[key] = (reads[key] ?? 0) + 1;
        return value;
      },
    });
  const a = run("run-a", 100, [task("a1", { state: "done" }), task("a2", { state: "failed" })], { cleaned: true });
  const b = run("run-b", 200, [task("b1", { state: "running" })]);
  const c = run("run-c", 300, [task("c1", { state: "queued" })]);
  const d = run("Run-A", 400, [task("d1", { state: "done" })]);
  const source = [tracked(b), tracked(a), tracked(undefined, "run-ghost"), tracked(d), tracked(c)];

  const exact = botIndex(source, "run", "run-a", 0, 50);
  assert.equal(reads["run-a"], 1);
  assert.equal(Object.keys(reads).length, 1);
  assert.equal(exact.total, 2);
  assert.deepEqual(exact.counts, { total: 2, active: 0, attention: 0, done: 0, archived: 2 });
  assert.deepEqual(exact.items.map((r) => [r.runId, r.taskId, r.state, r.cleaned, r.bucket]), [
    ["run-a", "a1", "done", true, "archived"],
    ["run-a", "a2", "failed", true, "archived"],
  ]);

  for (const key of Object.keys(reads)) reads[key] = 0;
  const partial = botIndex(source, "run", "run", 0, 50);
  assert.equal(partial.total, 0);
  assert.deepEqual(partial.items, []);
  assert.deepEqual(partial.counts, { total: 0, active: 0, attention: 0, done: 0, archived: 0 });
  assert(Object.values(reads).every((n) => n === 0), "substring must not read entries in run mode");

  const cased = botIndex(source, "run", "Run-A", 0, 50);
  assert.equal(cased.total, 1);
  assert.equal(cased.items[0].taskId, "d1");
  assert.equal(reads["Run-A"], 1);
  assert.equal(reads["run-a"], 0);

  reads["run-ghost"] = 0;
  const ghost = botIndex(source, "run", "run-ghost", 0, 50);
  assert.equal(ghost.total, 0);
  assert.deepEqual(ghost.items, []);
  assert.equal(reads["run-ghost"], 1);

  assert.equal(botIndex(source, "run", "", 0, 50).total, 0);
  assert.equal(botIndex(source, "run", "run-a", 1, 1).items[0].taskId, "a2");
});

Deno.test("missing entries are skipped and paging is stable in source order", () => {
  const r1 = run("r1", 500, [task("t1"), task("t2"), task("t3")]);
  const r2 = run("r2", 400, [task("u1", { state: "done" }), task("u2", { state: "failed" })], { cleaned: true });
  const r3 = run("r3", 300, [task("v1", { state: "running" })]);
  const r4 = run("r4", 200, [
    task("w1", { state: "done" }), task("w2", { state: "failed" }),
    task("w3", { state: "timeout" }), task("w4", { state: "queued" }),
  ]);
  const source = [
    item(r1),
    item(undefined, { id: "gone" }),
    item(r2),
    { ...item(r3), read: () => { throw new Error("disk gone"); } },
    item(r4),
  ];
  const counts = { total: 9, active: 4, attention: 2, done: 1, archived: 2 };

  const all = botIndex(source, "list", "", 0, 50);
  assert.deepEqual(all.counts, counts);
  assert.equal(all.total, 7);
  assert.deepEqual(all.items.map((r) => `${r.runId}/${r.taskId}`), [
    "r1/t1", "r1/t2", "r1/t3", "r4/w1", "r4/w2", "r4/w3", "r4/w4",
  ]);

  const pages = [0, 3, 6].map((offset) => botIndex(source, "list", "", offset, 3));
  assert(pages.every((page) => page.total === 7 && page.counts.active === 4));
  assert.deepEqual(pages.flatMap((page) => page.items.map((r) => `${r.runId}/${r.taskId}`)),
    ["r1/t1", "r1/t2", "r1/t3", "r4/w1", "r4/w2", "r4/w3", "r4/w4"]);
  assert.deepEqual(botIndex(source, "list", "", 7, 3).items, []);
  const beyond = botIndex(source, "list", "", 100, 3);
  assert.equal(beyond.total, 7);
  assert.deepEqual(beyond.items, []);

  const attentionPages = [0, 1].map((offset) => botIndex(source, "attention", "", offset, 1));
  assert.deepEqual(attentionPages.flatMap((page) => page.items.map((r) => r.taskId)), ["w2", "w3"]);
  assert(attentionPages.every((page) => page.counts.archived === 2));

  const summary = botIndex(source, "summary", "", 3, 2);
  assert.equal(summary.total, 9);
  assert.deepEqual(summary.items, []);

  assert.deepEqual(source.map((entry) => entry.id), ["r1", "gone", "r2", "r3", "r4"]);
});

Deno.test("invalid limits and offsets are rejected before touching history", () => {
  let reads = 0;
  const history = run("r1", 100, [task("t1")]);
  const source = [item(history, { read: () => { reads++; return history; } })];

  for (const [offset, limit] of [
    [0, 0], [0, 51], [0, -1], [0, 1.5], [0, Number.NaN], [0, Number.POSITIVE_INFINITY], [0, Number.MAX_SAFE_INTEGER + 1],
    [-1, 10], [0.5, 10], [Number.NaN, 10], [Number.POSITIVE_INFINITY, 10], [-100, 1],
  ] as [number, number][]) {
    assert.throws(() => botIndex(source, "list", "", offset, limit), /limit|offset/i,
      `expected rejection for offset=${offset} limit=${limit}`);
  }
  assert.equal(reads, 0, "validation must happen before any read()");
  assert.throws(() => botIndex(source, "bogus" as BotFilter, "", 0, 10));

  const first = botIndex(source, "list", "", 0, 1);
  assert.equal(first.items.length, 1);
  assert.equal(first.total, 1);
  const full = botIndex(source, "list", "", 0, 50);
  assert.equal(full.items.length, 1);
  assert.equal(reads, 2);

  assert.deepEqual(botIndex([], "list", "", 0, 50), {
    counts: { total: 0, active: 0, attention: 0, done: 0, archived: 0 },
    total: 0,
    items: [],
  });
});

Deno.test("every filter response stays private and exact", () => {
  const secret = task("t1", {
    state: "failed",
    title: "Private title",
    prompt: "TOP SECRET prompt",
    files: ["private-branch-marker-file"],
    worktree: "/tmp/private-worktree-marker",
    branch: "private-branch-marker",
    sessionId: "provider-session-marker",
    cloudFeedback: "feedback-marker",
    error: "error-marker",
    progress: { turns: 1, tools: 1, at: 1100, lastText: "worker-message-marker" },
    attempts: [{ n: 1, startedAt: 1000, endedAt: 1100, resultText: "result-marker", stderr: "stderr-marker" }],
  });
  const history = run("r1", 900, [secret], {
    repo: "/tmp/private-repo-marker",
    context: "TOP SECRET context",
    setup: "TOP SECRET setup",
    verify: "TOP SECRET verify",
  });
  const cleaned = run("r2", 800, [task("t2", { state: "done" })], { cleaned: true });
  const source = [item(history), item(cleaned)];

  const results = (["list", "active", "attention", "archive", "summary"] as BotFilter[])
    .map((filter) => botIndex(source, filter, "", 0, 50))
    .concat([botIndex(source, "run", "r1", 0, 50), botIndex(source, "run", "r2", 0, 50)]);
  for (const result of results) {
    const serialized = JSON.stringify(result);
    for (const marker of SECRETS) assert(!serialized.includes(marker), `response leaked ${marker}: ${serialized}`);
    assert.deepEqual(keys(result), ["counts", "items", "total"]);
    assert.deepEqual(keys(result.counts), COUNT_KEYS);
    for (const row of result.items) {
      assert.deepEqual(keys(row), ROW_KEYS);
      for (const key of ["runId", "taskId", "state", "engine", "model", "effort"]) {
        assert.equal(typeof row[key as keyof BotRow], "string");
      }
      for (const key of ["attempts", "createdAt", "updatedAt"]) {
        assert.equal(typeof row[key as keyof BotRow], "number");
      }
      assert.equal(typeof row.cleaned, "boolean");
      assert(["active", "attention", "done", "archived"].includes(row.bucket));
    }
  }
});

Deno.test("summary and unfiltered pagination use only counts outside the visible page", async () => {
  const { RunHistory } = await import("../server/history.ts");
  const history = new RunHistory("", () => false);
  let reads = 0;
  const source = Array.from({ length: 500 }, (_, i) => {
    const record = run("batch-" + i, i, [task("x", {state:"done"}),task("y", {state:"failed"})], {cleaned:i<100});
    return { ...history.local(record), read: () => { reads++; return record; } };
  });
  const summary = botIndex(source, "summary", "", 0, 10);
  assert.deepEqual(summary.counts, { total: 1000, archived: 200, active: 0, attention: 400, done: 400 });
  assert.equal(reads, 0);
  const page = botIndex(source, "attention", "", 310, 4);
  assert.deepEqual(page.counts, summary.counts);
  assert.equal(page.items[0].runId, "batch-410");
  assert.equal(page.total, 400);
  assert.equal(reads, 4);
});

Deno.test("queued retries never display a previous provider's model", () => {
  const t = task("resume", {state:"queued", engine:"dsh-acp", model:"next", effort:"high",
    attempts:[{n:1, startedAt:1, endedAt:2, model:"old", observedEffort:"max", engine:"muse"}]});
  const r = run("batch", 1, [t]);
  assert.equal(botRow(r,t).model, "next");
  assert.equal(botRow(r,t).effort, "high");
  assert.equal(botIndex([item(r)], "active", "old", 0, 1).total, 0);
});
