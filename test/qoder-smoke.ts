// Opt in with deno run -A --no-config test/qoder-smoke.ts --live [CLI model] [ACP model]
// Uses two Qoder tasks (may spend credits). Only a temporary sample repo is selected.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import type { Run } from "../server/harness.ts";

if (Deno.args[0] !== "--live") throw new Error("Pass --live to authorize two Qoder tasks on synthetic data.");
const [, model = "", acpModel = ""] = Deno.args;
const home = Deno.makeTempDirSync({ prefix: "qoder smoke " });
const repo = join(home, "sample");
for (const [key, value] of Object.entries({
  DS_WORKERS_HOME: home, DS_WORKERS_HUB: "off", DS_WORKERS_PANEL: "0",
  DS_WORKERS_MODEL: "", DS_WORKERS_NESTED: "off", DS_WORKERS_CUSTOM_ENGINES: "",
})) Deno.env.set(key, value);
const G = await import("../server/git.ts");
const H = await import("../server/harness.ts");
const read = (id: string): Run => JSON.parse(Deno.readTextFileSync(join(home, "runs", id, "run.json")));
let runId: string | undefined;
try {
  Deno.mkdirSync(repo);
  await G.git(repo, ["init", "-q"]);
  Deno.writeTextFileSync(join(repo, "sample.txt"), "pending\n");
  await G.git(repo, ["add", "sample.txt"]);
  await G.git(repo, ["commit", "-qm", "sample"], { env: G.IDENTITY });
  const started = await H.dispatch({
    repo, engine: "qoder", requireReview: true, strictScope: true, quotaPolicy: "off", timeoutMin: 2,
    tasks: [
      { id: "edit", files: ["sample.txt"], maxTurns: 6, model,
        prompt: "Read sample.txt and change its only line from pending to QODER_OK. Use only file tools. Reply briefly." },
      { id: "audit", engine: "qoder-acp", role: "review", dependsOn: ["edit"], model: acpModel,
        prompt: "Read sample.txt. Pass only if the sole line is QODER_OK. Report evidence briefly and end with VERDICT: PASS or VERDICT: REVISE." },
    ],
  });
  runId = started.match(/run (\S+);/)![1];
  console.log("Testing two workers in", home);
  await H.wait({ runId, timeoutSec: 275 });
  const { tasks: [edit, audit] } = read(runId);
  for (const t of [edit, audit]) {
    const a = t.attempts.at(-1);
    console.log(t.engine, t.state, t.changed, a?.model, a?.usage, t.progress.tools, t.verdict);
    if (t.state !== "done") console.error(t.error?.slice(0, 240), a?.stderr?.slice(0, 240));
    assert.equal(t.state, "done");
  }
  assert.deepEqual(edit.changed, ["sample.txt"]);
  assert.equal(audit.verdict, "PASS");
  assert.equal(Deno.readTextFileSync(join(repo, "sample.txt")).trim(), "pending");
  await H.integrate({ runId });
  await H.land({ runId });
  assert.equal(Deno.readTextFileSync(join(repo, "sample.txt")).trim(), "QODER_OK");
  console.log("Verified Qoder edit, independent ACP review, integration and land.");
} finally {
  if (runId) await H.cleanup({ runId, force: true });
  Deno.removeSync(home, { recursive: true });
}
