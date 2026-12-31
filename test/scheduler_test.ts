import { strict as assert } from "node:assert";
import type { Plan } from "../server/core.ts";
import type { Run } from "../server/harness.ts";

Deno.test("weighted scheduling agrees across previews, running snapshots and Git workers", async (t) => {
  const home = Deno.makeTempDirSync({ prefix: "harness-schedule-" });
  const repo = home + "/project";
  const release = home + "/release";
  // Keep the first worker active until both snapshots have been read.
  const worker = `
    await new Response(Deno.stdin.readable).text();
    while (!await Deno.stat(Deno.args[0]).catch((err) => {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
    })) await new Promise((resolve) => setTimeout(resolve, 20));
    console.log("Ready");
  `;
  const engine = "localweighted";
  const env = {
    DS_WORKERS_HOME: home + "/state",
    DS_WORKERS_MAX_PARALLEL: "2",
    DS_WORKERS_NESTED: "off",
    DS_WORKERS_DEPTH: "0",
    DS_WORKERS_MODEL: "",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify({
      id: engine, label: "Fixture", kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", worker, release],
    }),
  };
  const saved = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  try {
    const H = await import("../server/harness.ts");
    const G = await import("../server/git.ts");
    const tasks = [
      { id: "short" }, { id: "next", dependsOn: ["short"], weight: 2 },
      { id: "heavy", weight: 4 }, { id: "urgent", priority: 1 },
    ].map((task) => ({ ...task, role: "research" as const, prompt: "Read the files" }));
    const request = { engine, maxParallel: 1, tasks };
    const expected = [["urgent", 0, 1], ["heavy", 1, 5], ["short", 5, 6], ["next", 6, 8]];
    const check = (plan: Plan) => {
      assert.deepEqual(plan.criticalPath, ["short", "next"]);
      assert.deepEqual(plan.remainingPath, ["heavy"]);
      assert.equal(plan.remainingWeight, 4);
      assert.equal(plan.timeline?.makespan, 8);
      assert.equal(plan.timeline.peakParallel, 1);
      assert.deepEqual(plan.timeline.tasks.map(({ id, start, end }) => [id, start, end]), expected);
    };
    await t.step("reject invalid inputs before checking the repository or launching a worker", async () => {
      for (const weight of [0, -1, 0.5, 1_000_001, NaN, "1", null]) {
        const invalid = { engine, tasks: [{ ...tasks[0], weight: weight as number }] };
        assert.throws(() => H.plan(invalid), /weight/);
        await assert.rejects(() => H.dispatch({ repo, ...invalid }), /weight/);
      }
      const timeline = "false" as unknown as boolean;
      assert.throws(() => H.plan({ ...request, timeline }), /timeline/);
      await assert.rejects(() => H.insights({ runId: "unknown", timeline }), /timeline/);
    });
    await t.step("timeline is opt-in and uses relative weights after explicit priority", () => {
      assert(!("timeline" in H.plan(request)));
      check(H.plan({ ...request, timeline: true }));
    });
    await t.step("the weighted example shows why an earlier prerequisite can shorten the schedule", () => {
      const example = JSON.parse(Deno.readTextFileSync(new URL("../examples/weighted-plan.json", import.meta.url)));
      const initial = H.plan(example);
      assert.deepEqual(initial.start, ["bench", "docs"]);
      assert.equal(initial.timeline?.makespan, 11);
      example.tasks[0].priority = 1;
      const adjusted = H.plan(example);
      assert.deepEqual(adjusted.start, ["spec", "docs"]);
      assert.equal(adjusted.timeline?.makespan, 9);
    });
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const order: string[] = [];
    const unsubscribe = H.onTaskEvent((e) => {
      if (e.state === "done") order.push(e.taskId);
    });
    try {
      const started = await H.dispatch({ repo, ...request, quotaPolicy: "off" });
      const runId = started.match(/run (\S+);/)![1];
      const insights = async (timeline?: boolean): Promise<Plan> => JSON.parse(await H.insights({ runId, timeline })).schedule;
      await t.step("an active worker holds its slot in the live forecast", async () => {
        assert(!("timeline" in await insights()));
        const live = await insights(true);
        check(live);
        assert.equal(live.timeline?.tasks[0].active, true);
      });
      Deno.writeTextFileSync(release, "");
      assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
      assert.deepEqual(order, expected.map(([id]) => id));
      const run: Run = JSON.parse(Deno.readTextFileSync(env.DS_WORKERS_HOME + "/runs/" + runId + "/run.json"));
      assert.equal(run.tasks.find((task) => task.id === "heavy")?.weight, 4);
      const done = await insights(true);
      assert.deepEqual(done.remainingPath, []);
      assert.equal(done.remainingWeight, 0);
      assert.deepEqual(done.timeline?.tasks, []);
    } finally {
      unsubscribe();
      await H.shutdown();
    }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(home, { recursive: true });
  }
});
