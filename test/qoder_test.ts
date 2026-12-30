import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { Run } from "../server/harness.ts";

Deno.test("Qoder CLI and ACP workers respect scope, retries, permission limits and failed streams", async () => {
  const home = Deno.makeTempDirSync({ prefix: "qoder test " });
  const repo = home + "/example";
  const shim = home + "/qoder.sh";
  const fixture = fileURLToPath(new URL("./qoder-fixture.ts", import.meta.url)).replaceAll("\\", "/");
  Deno.writeTextFileSync(shim, "#!/bin/sh\nexec deno run --no-config --allow-read --allow-env --allow-write=. '" +
    fixture.replaceAll("'", "'\\''") + "' \"$@\"\n", { mode: 0o700 });
  const env = {
    DS_WORKERS_HOME: home, DS_WORKERS_HUB: "off", DS_WORKERS_QODER: shim,
    DS_WORKERS_QODER_ACP: "", DS_WORKERS_MODEL: "", DS_WORKERS_ENGINE: "qoder",
    DS_WORKERS_QODER_MODEL: "",
    QODER_PERSONAL_ACCESS_TOKEN: "fixture-only", QODER_SERVICE_ACCOUNT_KEY: "",
    DEEPSEEK_API_KEY: "not-for-qoder",
  };
  const saved = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const H = await import("../server/harness.ts");
  const G = await import("../server/git.ts");
  const E = await import("../server/engines.ts");
  const U = await import("../server/util.ts");
  let runId: string | undefined;
  try {
    const clean = U.cleanEnv();
    assert(!("QODER_PERSONAL_ACCESS_TOKEN" in clean || "QODER_SERVICE_ACCOUNT_KEY" in clean));
    assert.equal(E.resolveEngineModel("qoder"), "");
    Deno.env.set("DS_WORKERS_QODER_MODEL", "local-choice");
    for (const id of ["qoder", "qoder-acp"]) assert.equal(E.resolveEngineModel(id), "local-choice");
    assert.equal(E.resolveEngineModel("qoder", "explicit"), "explicit");
    assert.equal(E.resolveEngineModel("codex"), "");
    Deno.env.delete("DS_WORKERS_QODER_MODEL");
    for (const id of ["qoder", "qoder-acp"]) assert.equal(E.requireEngineBinary(E.getEngine(id)!), shim);
    Deno.env.set("DS_WORKERS_QODER_ACP", Deno.execPath());
    assert.equal(E.requireEngineBinary(E.getEngine("qoder-acp")!), Deno.execPath());
    Deno.env.delete("DS_WORKERS_QODER_ACP");
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const started = await H.dispatch({
      repo, engine: "qoder", strictScope: true, quotaPolicy: "off", timeoutMin: 1,
      tasks: [
        { id: "edit", prompt: "fixture-edit", model: "qoder:fast", files: ["greeting.txt"], maxTurns: 3 },
        { id: "read", prompt: "fixture-read", role: "research" },
        { id: "acp", prompt: "fixture-acp", role: "research", engine: "qoder-acp", effort: "high" },
        { id: "fail", prompt: "fixture-fail" },
        { id: "truncate", prompt: "fixture-truncate" },
      ],
    });
    runId = started.match(/run (\S+);/)![1];
    const read = (): Run => JSON.parse(Deno.readTextFileSync(home + "/runs/" + runId + "/run.json"));
    assert.match(await H.wait({ runId, timeoutSec: 40 }), /have finished/);
    const [edit, report, acp, failed, incomplete] = read().tasks;
    for (const task of [edit, report, acp]) {
      assert.equal(task.state, "done", [task.id, task.error, task.attempts[0]?.stderr].join(" "));
    }
    assert.deepEqual(edit.changed, ["greeting.txt"]);
    assert.equal(edit.sessionId, "q-session");
    assert.equal(edit.attempts[0].model, "fast");
    assert.equal(edit.attempts[0].turns, 2);
    assert.deepEqual(edit.attempts[0].usage, { input: 11, output: 5, cacheRead: 3 });
    assert.equal(report.progress.tools, 1);
    assert.equal(report.attempts[0].resultText, "reviewed");
    assert.equal(acp.attempts[0].resultText, "fixture false deny slow high");
    assert.equal(acp.attempts[0].permissionsDenied, 1);
    assert.equal(failed.state, "failed");
    assert.match(failed.error!, /error_max_turns.*turn limit/);
    assert.equal(incomplete.state, "failed");
    assert.match(incomplete.error!, /missing.*result/i);
    await H.retry({ runId, taskId: "edit", feedback: "fixture-retry" });
    assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
    const retried = read().tasks[0];
    assert.equal(retried.state, "done", retried.error);
    assert.equal(Deno.readTextFileSync(retried.worktree + "/greeting.txt").trim(), "second");
    assert(!U.exists(repo + "/greeting.txt"));
  } finally {
    if (runId) await H.cleanup({ runId, force: true });
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    Deno.removeSync(home, { recursive: true });
  }
});
