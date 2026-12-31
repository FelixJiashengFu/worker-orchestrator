// Offline, synthetic measurements. All run files live under a disposable state home.
import { join } from "node:path";
import { core, type Plan } from "../server/core.ts";

const samples = 21;
function measure(name: string, expected: number, fn: () => number) {
  const result = fn();
  for (let i = 0; i < 3; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    const got = fn();
    times.push(performance.now() - start);
    if (got !== result) throw new Error(name + " produced inconsistent results");
  }
  times.sort((a, b) => a - b);
  const ms = (p: number) => Number(times[Math.floor(p * (samples - 1))].toFixed(3));
  console.log(JSON.stringify({ name, samples, result, medianMs: ms(0.5), p95Ms: ms(0.95) }));
  if (result !== expected) throw new Error(name + ": expected " + expected + " results, got " + result);
}

function scheduler(name: string, count: number, shared: number) {
  const tasks = Array.from({ length: count }, (_, i) => ({
    id: "task-" + i, files: [i < shared ? "src/shared/**" : "src/feature-" + i + "/index.ts"],
  }));
  measure(name, count - Math.max(0, shared - 1), () => core<Plan>("plan", { tasks, maxParallel: count }).start.length);
}

const home = Deno.makeTempDirSync({ prefix: "orchestrator-scale-" });
Deno.env.set("DS_WORKERS_HOME", home);
Deno.env.delete("DS_WORKERS_CUSTOM_ENGINES");
try {
  const { botIndex } = await import("../server/bot-index.ts");
  const { panelSnapshot, knownRuns } = await import("../server/harness.ts");
  const origin = Date.now() - 86_400_000;
  const task = (i: number) => ({
    id: "task-" + i, title: "Review package " + i, state: "done", engine: "codex",
    model: "fixture", effort: "medium", files: [], role: "research", progress: { turns: 3, tools: 2 },
    attempts: [{ n: 1, startedAt: origin + i, endedAt: origin + 1000 + i, resultText: "x".repeat(2048) }],
  });
  const addRun = (id: string, i: number, size: number) => {
    const dir = join(home, "runs", id);
    Deno.mkdirSync(dir, { recursive: true });
    const run = { id, createdAt: origin + i, repo: home, tasks: Array.from({ length: size }, (_, j) => task(j)) };
    Deno.writeTextFileSync(join(dir, "run.json"), JSON.stringify(run));
  };
  const panel = () => panelSnapshot().runs.reduce((n, r) => n + r.tasks.length, 0);
  addRun("big", 0, 1024);
  measure("panel/1024-tasks", 1024, panel);
  measure("panel/1024-tasks/paged", 24, () => panelSnapshot({}).runs[0].tasks.length);
  for (let i = 1; i <= 240; i++) addRun("run-" + i, i, 20);
  measure("panel/241-runs", 160, panel);
  measure("bot/summary/without-counts", 5824, () =>
    botIndex(knownRuns().map((entry) => ({ ...entry, states: undefined })), "summary", "", 0, 10).total);
  measure("bot/summary/with-counts", 5824, () => botIndex(knownRuns(), "summary", "", 0, 10).total);
  measure("bot/list/page", 10, () => botIndex(knownRuns(), "list", "", 5100, 10).items.length);
  const { listInbox } = await import("../server/inbox-index.ts");
  measure("inbox/5824-conversations", 5824, () => listInbox({limit:24}).total);
  measure("inbox/filtered-page", 24, () => listInbox({limit:24,query:"task-1"}).items.length);
  scheduler("plan/8", 8, 0);
  scheduler("plan/1024-independent", 1024, 0);
  scheduler("plan/512-shared-512-independent", 1024, 512);
  // Two independent weighted chains plus file and engine contention. The
  // optional forecast must never omit a worker or launch one twice.
  const workload = Array.from({ length: 1024 }, (_, i) => ({
    id: "work-" + i, engine: "e" + i % 3, weight: i % 7 + 1,
    files: ["src/group-" + i % 10 + "/**"],
    dependsOn: i >= 2 && i < 512 ? ["work-" + (i - 2)] : [],
  }));
  measure("plan/1024-weighted-timeline", workload.length, () => {
    const result = core<Plan>("plan", { tasks: workload, maxParallel: 8, engineLimits: { e0: 2 }, timeline: true });
    const { tasks, peakParallel } = result.timeline!;
    if (peakParallel > 8 || tasks.length !== workload.length) throw new Error("Invalid forecast");
    return new Set(tasks.map((t) => t.id)).size;
  });
  measure("plan/1024-balanced", workload.length, () => {
    const result = core<Plan>("plan", {
      tasks: workload, maxParallel: 8, engineLimits: { e0: 2 }, timeline: true, scheduling: "balanced",
    });
    const { lowerBound, makespan, baselineMakespan } = result.optimization!;
    if (lowerBound > makespan || makespan > baselineMakespan || result.timeline?.makespan !== makespan) {
      throw new Error("Invalid schedule comparison");
    }
    return new Set(result.timeline.tasks.map((t) => t.id)).size;
  });
  const util = await import("../server/util.ts");
  const scopes = Array.from({ length: 12 }, (_, i) => "packages/lib-" + i + "/**/*.ts");
  const paths = Array.from({ length: 5000 }, (_, i) => "packages/lib-" + (i % 20) + "/src/file-" + i + ".ts");
  measure("scope/5000-files", 3000, () => {
    const matches = util.scopeMatcher(scopes);
    return paths.filter(matches).length;
  });
} finally {
  Deno.removeSync(home, { recursive: true });
}
