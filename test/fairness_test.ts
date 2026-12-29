// The first worker cannot finish until both runs are ready, irrespective of Git/CLI startup time.
import { strict as assert } from "node:assert";

Deno.test("independent runs share a single worker slot", async (t) => {
  const home = Deno.makeTempDirSync({ prefix: "harness-fairness-" });
  const repo = home + "/project";
  const release = home + "/release";
  const worker = `
    await new Response(Deno.stdin.readable).text();
    while (!await Deno.stat(Deno.args[0]).catch((err) => {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
    })) await new Promise((resolve) => setTimeout(resolve, 20));
    console.log("Ready");
  `;
  const env = {
    DS_WORKERS_HOME: home + "/state",
    DS_WORKERS_MAX_PARALLEL: "1",
    DS_WORKERS_NESTED: "off",
    DS_WORKERS_DEPTH: "0",
    DS_WORKERS_MODEL: "",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify({
      id: "localqueue", label: "Fixture", kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", worker, release],
    }),
  };
  const saved = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const H = await import("../server/harness.ts");
  const G = await import("../server/git.ts");
  const order: string[] = [];
  const unsubscribe = H.onTaskEvent((event) => {
    if (event.state === "done") order.push(event.taskId);
  });
  const start = async (ids: string[]) => {
    const tasks = ids.map((id) => ({ id, priority: id === "urgent" ? 100 : 0, prompt: "Read the project", role: "research" as const }));
    const text = await H.dispatch({ repo, engine: "localqueue", quotaPolicy: "off", tasks });
    return text.match(/run (\S+);/)![1];
  };
  try {
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const first = await start(["a2", "urgent", "a3"]);
    const second = await start(["b1", "b2"]);
    const status = await H.status({ runId: second });
    const panel = H.panelSnapshot().runs.find((r) => r.id === second)!;
    Deno.writeTextFileSync(release, "");
    await Promise.all([first, second].map(async (runId) => {
      assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
    }));
    await t.step("ready runs alternate without losing priority inside the run", () => {
      assert.deepEqual(order, ["urgent", "b1", "a2", "b2", "a3"]);
    });
    await t.step("status distinguishes the shared cap from a local dependency", () => {
      assert.match(status, /^b1\s+queued\s+.*global/im);
    });
    await t.step("the panel explains that other runs occupy the shared slots", () => {
      assert.equal(panel.tasks[0].state, "queued");
      assert.match(panel.tasks[0].advice?.what ?? "", /全局|所有运行|其他运行/);
      assert.equal(panel.tasks[0].advice?.act, false);
    });
  } finally {
    unsubscribe();
    await H.shutdown();
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(home, { recursive: true });
  }
});
