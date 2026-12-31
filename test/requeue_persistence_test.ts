import { strict as assert } from "node:assert";

Deno.test("failed requeues preserve the last committed run", async (test) => {
  const home = Deno.makeTempDirSync({ prefix: "requeue-save-" });
  const repo = home + "/repo", branch = "dsh/proof/edit";
  const env = {
    DS_WORKERS_HOME: home, DS_WORKERS_DEPTH: "0", DS_WORKERS_NESTED: "off",
    DS_WORKERS_MODEL: "", DS_WORKERS_CLOUD: "on", CURSOR_API_KEY: "offline-test",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify({
      id: "journal", label: "Fixture", kind: "generic", bin: Deno.execPath(), promptDelivery: "stdin", eventFormat: "plain",
      prefixArgs: ["eval", "--no-config", "await new Response(Deno.stdin.readable).text(); console.log('Done');"],
    }),
  };
  const saved = new Map(Object.keys(env).map((key) => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const fetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls++; throw new Error("No provider calls expected"); };
  const H = await import("../server/harness.ts");
  const G = await import("../server/git.ts");
  try {
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "base"], { env: G.IDENTITY });
    const baseSha = await G.headSha(repo);
    await G.git(repo, ["switch", "-c", branch]);
    Deno.writeTextFileSync(repo + "/proof", "original");
    const headSha = await G.checkpoint(repo, "proof", []);
    const task = {
      id: "edit", title: "Edit", prompt: "Edit", files: ["proof"], branch, worktree: repo, baseSha, headSha,
      engine: "journal", model: "", state: "done", attempts: [{ startedAt: 1, endedAt: 2, resultText: "verified" }],
      changed: ["proof"], progress: { turns: 1, tools: 0 }, sessionId: "original", verifyResult: { ok: true },
    };
    const write = (runId: string, fields: object) => {
      const dir = home + "/runs/" + runId;
      Deno.mkdirSync(dir, { recursive: true });
      Deno.writeTextFileSync(dir + "/run.json", JSON.stringify({
        id: runId, repo, baseSha, createdAt: 1, maxParallel: 1, link: [], quotaPolicy: "off", ...fields,
      }));
    };
    // Reads still see the original file. Redirect just the replacement to an existing directory.
    const failSave = async (runId: string, action: () => Promise<unknown>, onWrite?: () => void) => {
      const dir = home + "/runs/" + runId, file = dir + "/run.json";
      const prior = Deno.readTextFileSync(file), rename = Deno.renameSync;
      Deno.renameSync = (from, to) => {
        if (String(to).replaceAll("\\", "/").endsWith("/" + runId + "/run.json")) {
          onWrite?.();
          return rename(from, dir);
        }
        rename(from, to);
      };
      try {
        await assert.rejects(action, onWrite ? /run\.json.*safely restore/ : /run\.json/);
      } finally {
        Deno.renameSync = rename;
      }
      assert.equal(Deno.readTextFileSync(file), prior);
      assert.equal(H.hasActiveRuns(), false);
      assert.equal(calls, 0);
    };
    const retry = (runId: string) => () => H.retry({ runId, taskId: "edit", feedback: "Check again", fresh: true, allowCloud: true });
    await test.step("retry leaves sessions, verified attempts and client acknowledgements intact", async () => {
      const runId = "local";
      write(runId, { tasks: [task] });
      const review = () => H.wait({ runId, format: "review" }, undefined, "reader");
      assert.match(await review(), /verified/);
      await failSave(runId, retry(runId));
      assert.match(await review(), /No new results/);
      assert.deepEqual(H.inspectRun(runId)!.tasks[0], task);
    });
    await test.step("a study resumes all untouched stages or none", async () => {
      const tasks = ["blocked", "interrupted"].map((state, i) => ({
        ...task, id: "stage" + i, state, attempts: [], error: "original error", waitingFor: "input",
      }));
      const runId = "study";
      write(runId, { study: { rounds: 0, sources: [] }, tasks });
      await failSave(runId, () => H.resumeStudy(runId, true));
      assert.deepEqual((await H.studyStatus(runId)).stages.map((s) => s.state), ["blocked", "interrupted"]);
    });
    const cloud = { ...task, engine: "cursor-cloud", cloud: { repo: "https://github.com/example/example", delivery: "patch", allowCloud: true } };
    await test.step("failed cloud retry restores the old checkout without sending feedback", async () => {
      write("proof", { tasks: [cloud] });
      await failSave("proof", retry("proof"));
      assert.equal((await G.git(repo, ["branch", "--show-current"])).stdout.trim(), branch);
      assert.equal(await G.headSha(repo), headSha);
      assert.equal(Deno.readTextFileSync(repo + "/proof"), "original");
    });
    await test.step("even ignored local edits cannot be overwritten by recovery", async () => {
      write("edited", { tasks: [cloud] });
      Deno.writeTextFileSync(repo + "/.git/info/exclude", "\nproof\n", { append: true });
      await failSave("edited", retry("edited"), () => Deno.writeTextFileSync(repo + "/proof", "keep"));
      assert.equal(Deno.readTextFileSync(repo + "/proof"), "keep");
      assert.equal(await G.headSha(repo), baseSha);
      assert.equal(await G.resolveCommit(repo, branch), headSha);
    });
  } finally {
    await H.shutdown();
    globalThis.fetch = fetch;
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(home, { recursive: true });
  }
});
