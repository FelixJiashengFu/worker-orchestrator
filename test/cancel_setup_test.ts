import { strict as assert } from "node:assert";

Deno.test("retry completes cancelled setup before the first worker starts", async () => {
  const home = Deno.makeTempDirSync({ prefix: "harness-cancel-setup-" });
  const repo = home + "/project";
  const env = {
    DS_WORKERS_HOME: home + "/state",
    DS_WORKERS_DEPTH: "0",
    DS_WORKERS_NESTED: "off",
    DS_WORKERS_MODEL: "",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify({
      id: "setupcheck", label: "Fixture", kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", `
        await new Response(Deno.stdin.readable).text();
        console.log(Deno.readTextFileSync(Deno.args[0]));
      `, home + "/ready"],
    }),
  };
  const saved = new Map(Object.keys(env).map((key) => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  try {
    const H = await import("../server/harness.ts");
    const G = await import("../server/git.ts");
    const { exists, IS_WIN } = await import("../server/util.ts");
    Deno.mkdirSync(repo);
    // A real setup command signals that it has started and waits for a gate outside the worktree.
    Deno.writeTextFileSync(repo + "/setup.js", `
      const home = ${JSON.stringify(home)};
      Deno.writeTextFileSync(home + "/started", "");
      const deadline = Date.now() + 30000;
      while (!await Deno.stat(home + "/release").catch((err) => {
        if (!(err instanceof Deno.errors.NotFound)) throw err;
      })) {
        if (Date.now() > deadline) Deno.exit(2);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      Deno.writeTextFileSync(home + "/ready", "prepared", { createNew: true });
    `);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["add", "setup.js"]);
    await G.git(repo, ["commit", "-qm", "initial"], { env: G.IDENTITY });
    try {
      const started = await H.dispatch({
        repo, engine: "setupcheck", quotaPolicy: "off",
        setup: (IS_WIN ? "" : "exec ") + "deno run --no-config --allow-read --allow-write setup.js",
        tasks: [{ id: "read", prompt: "Check preparation", role: "research" }],
      });
      const runId = started.match(/run (\S+);/)![1];
      const task = () => H.panelSnapshot().runs.find((r) => r.id === runId)!.tasks[0];
      const deadline = Date.now() + 15000;
      while (!exists(home + "/started") && Date.now() < deadline && task().state === "preparing") {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert(exists(home + "/started"), await H.status({ runId }));
      await H.cancel({ runId });
      await H.wait({ runId, timeoutSec: 15 });
      assert.equal(task().state, "cancelled");
      assert.equal(task().attempts, 0);
      assert(!exists(home + "/ready"));

      Deno.writeTextFileSync(home + "/release", "");
      await H.retry({ runId, taskId: "read", feedback: "Complete the setup and check the environment." });
      await H.wait({ runId, timeoutSec: 15 });
      assert(exists(home + "/ready"), "retry skipped the cancelled setup");
      assert.equal(task().state, "done", task().error);
      assert.equal(task().attempts, 1);
      assert.equal(Deno.readTextFileSync(home + "/ready"), "prepared");

      // Creating the marker twice would fail. Once setup succeeds, a normal retry should reuse it.
      await H.retry({ runId, taskId: "read", feedback: "Check the prepared environment again." });
      await H.wait({ runId, timeoutSec: 15 });
      assert.equal(task().state, "done", task().error);
      assert.equal(task().attempts, 2);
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
