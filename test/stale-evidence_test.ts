// A no-op author retry changes the attempt but leaves both Git commits intact.
import { strict as assert } from "node:assert";
import type { Run } from "../server/harness.ts";

Deno.test("landing requires a new integration check after an identical retry without mandatory review", async () => {
  const scratch = Deno.makeTempDirSync({ prefix: "harness-stale-" });
  const repo = scratch + "/repo";
  const counter = scratch + "/checks";
  const check = 'test -f proof.txt && echo checked >> "$STALE_CHECK_LOG"';
  const fixture = {
    id: "proof-writer",
    label: "Local deterministic writer",
    kind: "generic",
    bin: Deno.execPath(),
    prefixArgs: [
      "eval",
      "--no-config",
      'await new Response(Deno.stdin.readable).text(); Deno.writeTextFileSync("proof.txt", "unchanged\\n"); console.log("done")',
    ],
    promptDelivery: "stdin",
    eventFormat: "plain",
  };
  const env = {
    DS_WORKERS_HOME: scratch,
    DS_WORKERS_ENGINE: fixture.id,
    DS_WORKERS_MODEL: "",
    DS_WORKERS_NESTED: "off",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify([fixture]),
    STALE_CHECK_LOG: counter.replaceAll("\\", "/"),
  };
  const saved = Object.keys(env).map((key) => [key, Deno.env.get(key)] as const);
  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
    const H = await import("../server/harness.ts");
    const G = await import("../server/git.ts");
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["config", "core.autocrlf", "false"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "base"], { env: G.IDENTITY });
    const started = await H.dispatch({
      repo,
      engine: fixture.id,
      requireReview: false,
      tasks: [{ id: "author", prompt: "Write the same file on every attempt.", files: ["proof.txt"] }],
    });
    const runId = started.match(/run (\S+);/)![1];
    const snapshot = (): Run => JSON.parse(Deno.readTextFileSync(scratch + "/runs/" + runId + "/run.json"));
    try {
      assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
      await H.integrate({ runId, verify: check });
      const first = snapshot();
      assert.equal(first.tasks[0].state, "done");
      assert.deepEqual(first.tasks[0].changed, ["proof.txt"]);
      assert.equal(first.integration?.verifyResult?.ok, true);
      assert.match(await H.land({ runId, dryRun: true }), /proof\.txt/);
      assert.equal(Deno.readTextFileSync(counter).trim(), "checked");

      await H.retry({ runId, taskId: "author", feedback: "Confirm the same implementation." });
      assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
      const second = snapshot();
      assert.equal(second.tasks[0].state, "done");
      assert.equal(second.tasks[0].attempts.length, 2);
      assert.equal(second.tasks[0].headSha, first.tasks[0].headSha);
      assert.equal(second.integration?.headSha, first.integration?.headSha);
      const refusal = await H.land({ runId, dryRun: true }).then(() => null, (error: Error) => error);
      await assert.rejects(
        () => H.land({ runId, source: "author", dryRun: true }),
        /stale|recheck|integrat|evidence|invalidat/i,
      );

      // Check the recovery path even when the old implementation mistakenly permits the preview.
      await H.integrate({ runId, taskIds: [] });
      assert.deepEqual(Deno.readTextFileSync(counter).trim().split(/\r?\n/), ["checked", "checked"]);
      assert.equal(snapshot().integration?.verifyResult?.ok, true);
      assert.match(await H.land({ runId, dryRun: true }), /proof\.txt/);
      assert.equal(await G.isDirty(repo), false);
      assert(
        refusal instanceof Error,
        "A retry must invalidate the previous integration check even if the SHA is unchanged",
      );
      assert.match(refusal.message, /stale|recheck|integrat|evidence|invalidat/i);
    } finally {
      await H.cleanup({ runId, force: true, deleteLogs: true });
    }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(scratch, { recursive: true });
  }
});
