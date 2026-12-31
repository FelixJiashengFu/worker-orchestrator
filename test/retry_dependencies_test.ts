import { strict as assert } from "node:assert";

Deno.test("retry protects every ancestor of running work, but releases unrelated and completed paths", async () => {
  const home = Deno.makeTempDirSync({ prefix: "harness-retry-graph-" });
  const repo = home + "/project";
  const release = home + "/release";
  const worker = `
    const prompt = await new Response(Deno.stdin.readable).text();
    if (prompt.includes("# Task leaf:")) {
      while (!await Deno.stat(Deno.args[0]).catch((err) => {
        if (!(err instanceof Deno.errors.NotFound)) throw err;
      })) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    console.log("Ready");
  `;
  const env = {
    DS_WORKERS_HOME: home + "/state",
    DS_WORKERS_MAX_PARALLEL: "2",
    DS_WORKERS_NESTED: "off",
    DS_WORKERS_DEPTH: "0",
    DS_WORKERS_MODEL: "",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify({
      id: "retrygraph", label: "Fixture", kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", worker, release],
    }),
  };
  const saved = new Map(Object.keys(env).map((key) => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const H = await import("../server/harness.ts");
  const G = await import("../server/git.ts");
  const task = (id: string, dependsOn: string[] = []) => ({ id, dependsOn, prompt: "Read the project", role: "research" as const });
  try {
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const text = await H.dispatch({
      repo, engine: "retrygraph", quotaPolicy: "off",
      tasks: [task("leaf", ["middle"]), task("other"), task("middle", ["root"]), task("root")],
    });
    const runId = text.match(/run (\S+);/)![1];
    const current = (id: string) => H.inspectRun(runId)!.tasks.find((t) => t.id === id)!;
    const retry = (taskId: string) => H.retry({ runId, taskId, feedback: "Confirm the result" });
    assert.match(await H.wait({ runId, taskIds: ["middle", "other"], timeoutSec: 30 }), /have finished/);
    const deadline = Date.now() + 15_000;
    while (current("leaf").state === "preparing" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(current("leaf").state, "running", await H.status({ runId }));
    await assert.rejects(() => retry("middle"), /active downstream/i);
    await assert.rejects(() => retry("root"), /active downstream/i);
    assert.equal(current("root").state, "done");
    assert.equal(current("root").attempts.length, 1);
    await retry("other");
    assert.match(await H.wait({ runId, taskIds: ["other"], timeoutSec: 30 }), /have finished/);
    assert.equal(current("other").attempts.length, 2);
    assert.equal(current("leaf").state, "running");
    Deno.writeTextFileSync(release, "");
    assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
    assert.equal(current("leaf").state, "done");
    await retry("root");
    assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
    assert.equal(current("root").attempts.length, 2);
    assert.equal(current("root").state, "done");
  } finally {
    await H.shutdown();
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(home, { recursive: true });
  }
});
