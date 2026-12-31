import { strict as assert } from "node:assert";
import type { Plan } from "../server/core.ts";
import type { Run, TaskSpecInput } from "../server/harness.ts";

Deno.test("balanced dispatch and stale inputs use the same live graph as insights", async (t) => {
  const home = Deno.makeTempDirSync({ prefix: "harness-core-graph-" });
  const repo = home + "/repo", release = home + "/release";
  const worker = `
    await new Response(Deno.stdin.readable).text();
    while (!await Deno.stat(Deno.args[0]).catch((err) => {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
    })) await new Promise((resolve) => setTimeout(resolve, 20));
    console.log("Inspected the checkout.\\nVERDICT: PASS");
  `;
  const env = {
    DS_WORKERS_HOME: home + "/state", DS_WORKERS_NESTED: "off", DS_WORKERS_DEPTH: "0",
    DS_WORKERS_MAX_PARALLEL: "2", DS_WORKERS_MODEL: "",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify(["localone", "localtwo"].map((id) => ({
      id, label: id, kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", worker, release],
    }))),
  };
  const saved = new Map(Object.keys(env).map((key) => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  try {
    const H = await import("../server/harness.ts");
    const G = await import("../server/git.ts");
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const example = JSON.parse(Deno.readTextFileSync(new URL("../examples/weighted-plan.json", import.meta.url)));
    const tasks: TaskSpecInput[] = example.tasks.map((task: TaskSpecInput) => ({
      ...task, engine: task.engine === "codex" ? "localone" : "localtwo", model: "",
    }));
    const request = { tasks, engineLimits: { localone: 1, localtwo: 1 }, maxParallel: 2, scheduling: "balanced" as const };
    await t.step("only named strategies are accepted", async () => {
      for (const value of ["auto", "", false, null]) {
        const scheduling = value as "balanced";
        assert.throws(() => H.plan({ ...request, scheduling }), /scheduling/);
        await assert.rejects(() => H.dispatch({ repo, ...request, scheduling }), /scheduling/);
        await assert.rejects(() => H.insights({ runId: "unknown", scheduling }), /scheduling/);
      }
    });
    await t.step("balanced shortens the example and respects explicit priority", () => {
      const plan = H.plan({ ...example, scheduling: "balanced" });
      assert.deepEqual(plan.start, ["spec", "docs"]);
      assert.deepEqual(plan.optimization, { strategy: "downstream", baselineMakespan: 11, makespan: 9, lowerBound: 9 });
      assert.equal(plan.timeline?.makespan, 9);
      assert.equal(H.plan(example).optimization, undefined);
      const urgent = tasks.map((task) => task.id === "bench" ? { ...task, priority: 100 } : task);
      assert.deepEqual(H.plan({ ...request, tasks: urgent }).start, ["bench", "docs"]);
    });
    await t.step("older runs without workflow metadata still use topology alone", async () => {
      const dir = env.DS_WORKERS_HOME + "/runs/legacy";
      Deno.mkdirSync(dir, { recursive: true });
      const tasks = ["a", "b"].map((id, i) => ({
        id, state: "done", dependsOn: i ? ["a"] : [], headSha: "old", attempts: [{ startedAt: 1, endedAt: 2 }],
      }));
      Deno.writeTextFileSync(dir + "/run.json", JSON.stringify({ id: "legacy", tasks, maxParallel: 2 }));
      assert.deepEqual(JSON.parse(await H.insights({ runId: "legacy" })).schedule.stale, []);
    });
    try {
      const started = await H.dispatch({ repo, ...request, quotaPolicy: "off" });
      const runId = started.match(/run (\S+);/)![1];
      const snapshot = (): Run => JSON.parse(Deno.readTextFileSync(env.DS_WORKERS_HOME + "/runs/" + runId + "/run.json"));
      const current = (id: string) => H.inspectRun(runId)!.tasks.find((task) => task.id === id)!;
      const schedule = async (): Promise<Plan> => JSON.parse(await H.insights({ runId })).schedule;
      const wait = async () => assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
      const retry = async (taskId: string, refreshInputs = false) => {
        await H.retry({ runId, taskId, refreshInputs, feedback: "Confirm the current evidence." });
        await wait();
        assert.equal(current(taskId).state, "done", current(taskId).error);
      };
      await t.step("the real first batch matches the preview and retains the strategy", async () => {
        const active = H.inspectRun(runId)!.tasks.filter((task) => ["preparing", "running"].includes(task.state));
        assert.deepEqual(active.map((task) => task.id), ["spec", "docs"]);
        assert.equal(snapshot().scheduling, "balanced");
        const alt = JSON.parse(await H.insights({ runId, scheduling: "critical" }));
        assert.equal(alt.schedule.optimization, undefined);
        assert((await schedule()).optimization);
      });
      Deno.writeTextFileSync(release, "");
      await wait();
      assert(snapshot().tasks.every((task) => task.state === "done"));
      const original = current("spec").headSha;
      await retry("spec");
      assert.equal(current("spec").headSha, original);
      assert.equal(current("spec").attempts.length, 2);
      await t.step("a new attempt at the same commit invalidates even indirect consumers", async () => {
        assert.deepEqual((await schedule()).stale.map((entry) => entry.id), ["edit", "review"]);
        assert.equal(current("review").state, "done");
      });
      await H.dispatch({ repo, runId, engine: "localone",
        tasks: [{ id: "leaf", prompt: "Read the report", role: "research", dependsOn: ["review"] }] });
      await wait();
      await t.step("a new consumer stays blocked without starting preparation", () => {
        assert.equal(current("leaf").state, "blocked");
        assert.match(current("leaf").error!, /stale/i);
        assert.equal(current("leaf").attempts.length, 0);
        assert.equal(current("leaf").finishedAt, undefined);
        assert.equal(snapshot().scheduling, "balanced");
      });
      await t.step("explicit refresh restores current pins in dependency order", async () => {
        await retry("edit", true);
        assert.deepEqual((await schedule()).stale.map((entry) => entry.id), ["review"]);
        await retry("review", true);
        assert.deepEqual((await schedule()).stale, []);
        await retry("leaf");
        assert.equal(current("leaf").pins?.[0].attempt, 2);
      });
    } finally {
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
