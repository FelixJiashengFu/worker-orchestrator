import { strict as assert } from "node:assert";

Deno.test("a wave is visible to workers only after run.json is replaced", async (test) => {
  const home = Deno.makeTempDirSync({ prefix: "dispatch-save-" });
  const repo = home + "/project", root = home + "/runs";
  const engine = "journal";
  const barrier = `
    const home = Deno.args[0];
    async function waitFor(path) {
      while (!await Deno.stat(home + path).catch(() => false)) await new Promise(r => setTimeout(r, 20));
    }
  `;
  const worker = barrier + `
    const prompt = await new Response(Deno.stdin.readable).text();
    if (prompt.includes("# Task hold:")) {
      Deno.writeTextFileSync(home + "/started", "");
      await waitFor("/release");
      Deno.writeTextFileSync("kept.txt", "original");
    } else if (prompt.includes("# Task discover:")) {
      await waitFor("/writing");
      Deno.mkdirSync("src");
      Deno.writeTextFileSync("src/auth.ts", "// needs review");
    } else {
      Deno.writeTextFileSync(home + "/extra", "started");
    }
    console.log("Done");
  `;
  const env = {
    DS_WORKERS_HOME: home, DS_WORKERS_DEPTH: "0", DS_WORKERS_NESTED: "off",
    DS_WORKERS_MODEL: "", DS_WORKERS_QUOTA_COMMANDS: "{}",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify({
      id: engine, label: "Fixture", kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", worker, home],
    }),
  };
  const saved = new Map(Object.keys(env).map((key) => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const H = await import("../server/harness.ts");
  const G = await import("../server/git.ts");
  const { exists } = await import("../server/util.ts");
  const noTempFiles = (dir: string) => assert(![...Deno.readDirSync(dir)].some((entry) => entry.name.endsWith(".tmp")));
  try {
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const base = (await G.headSha(repo))!;
    await test.step("first dispatch fails before publishing a run or creating a worktree", async () => {
      let dir = "";
      await assert.rejects(() => H.dispatchConversation(repo, base, [{ id: "chat", engine, prompt: "Read" }], {
        text: "Read", mode: "ask", agents: [engine],
        guard() {
          // A directory at the final path makes the atomic rename fail on every OS, even as root.
          dir = root + "/" + [...Deno.readDirSync(root)][0].name;
          Deno.mkdirSync(dir + "/run.json");
        },
      }), /run\.json/);
      noTempFiles(dir);
      assert.equal(H.hasActiveRuns(), false);
      assert.deepEqual(H.knownRuns(), []);
      assert(!exists(home + "/wt"));
      assert(!exists(home + "/extra"));
    });
    await test.step("failed append preserves the active worker, policy and task IDs", async () => {
      const started = await H.dispatch({
        repo, engine, maxParallel: 1, tasks: [{ id: "hold", prompt: "Write", files: ["kept.txt"] }],
      });
      const runId = started.match(/run (\S+);/)![1];
      const dir = root + "/" + runId, file = dir + "/run.json";
      const deadline = Date.now() + 15_000;
      while (!exists(home + "/started") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      assert(exists(home + "/started"), await H.status({ runId }));
      const extra = { repo, runId, engine, tasks: [{ id: "extra", prompt: "Read", role: "research" as const }] };
      Deno.renameSync(file, file + ".saved");
      Deno.mkdirSync(file);
      try {
        await assert.rejects(() => H.dispatch({ ...extra, maxParallel: 2, requireReview: true }), /run\.json/);
        const live = H.inspectRun(runId)!;
        assert.deepEqual(live.tasks.map((t) => t.id), ["hold"]);
        assert.equal(live.maxParallel, 1);
        assert(!live.requireReview);
        noTempFiles(dir);
      } finally {
        Deno.removeSync(file);
        Deno.renameSync(file + ".saved", file);
        Deno.writeTextFileSync(home + "/release", "");
        await H.wait({ runId, timeoutSec: 20 });
      }
      const original = H.inspectRun(runId)!.tasks[0];
      assert.equal(original.state, "done", original.error);
      assert.equal((await G.git(repo, ["show", original.headSha + ":kept.txt"])).stdout, "original");
      assert(!exists(home + "/extra"));
      await H.dispatch(extra);
      await H.wait({ runId, timeoutSec: 20 });
      const tasks = H.inspectRun(runId)!.tasks;
      assert.deepEqual(tasks.map((t) => t.state), ["done", "done"]);
      assert.equal(tasks[0].headSha, original.headSha);
      assert(exists(home + "/extra"));
    });
    await test.step("a worker finding risk during append preflight cannot lose its escalation", async () => {
      const started = await H.dispatch({
        repo, engine, workflow: "advisory", quotaPolicy: "off",
        tasks: [{ id: "discover", prompt: "Write", files: ["src/**"] }],
      });
      const runId = started.match(/run (\S+);/)![1];
      // The offline quota command holds the append between its initial preview and its commit.
      const probe = barrier + `
        Deno.writeTextFileSync(home + "/writing", "");
        await waitFor("/done");
        console.log(JSON.stringify({status: "ok"}));
      `;
      Deno.env.set("DS_WORKERS_QUOTA_COMMANDS", JSON.stringify({ [engine]: [Deno.execPath(), "eval", "--no-config", probe, home] }));
      const { invalidateQuota } = await import("../server/quota.ts");
      invalidateQuota(engine);
      const unsubscribe = H.onTaskEvent((event) => {
        if (event.runId === runId && event.taskId === "discover") Deno.writeTextFileSync(home + "/done", "");
      });
      try {
        await assert.rejects(() => H.dispatch({
          repo, engine, runId, quotaPolicy: "warn", workflow: "adaptive",
          tasks: [{ id: "unscoped", prompt: "Write" }],
        }), /Acceptance requires files/);
        const live = H.inspectRun(runId)!;
        assert.deepEqual(live.tasks.map((t) => t.id), ["discover"]);
        assert.equal(live.workflow, "advisory");
        assert.equal(live.tasks[0].state, "done");
        assert(live.risk?.reasons.includes("security"));
        const accepted = await H.dispatch({
          repo, engine, runId, workflow: "adaptive", tasks: [{ id: "scoped", prompt: "Write", files: ["notes.txt"] }],
        });
        assert.match(accepted, /final audit/);
        await H.wait({ runId, timeoutSec: 20 });
        const updated = H.inspectRun(runId)!;
        assert(updated.requireAcceptance && updated.strictScope);
        assert.deepEqual(updated.tasks.map((t) => t.state), ["done", "done"]);
        assert.equal(updated.tasks[0].headSha, live.tasks[0].headSha);
      } finally {
        unsubscribe();
      }
    });
  } finally {
    await H.shutdown();
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(home, { recursive: true });
  }
});
