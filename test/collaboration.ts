// Paid providers are never used. These deterministic CLIs really edit and verify Git worktrees.
import { strict as assert } from "node:assert";
import type { DispatchInput, Run } from "../server/harness.ts";
const scratch = Deno.makeTempDirSync({ prefix: "harness-graph-" });
Deno.env.set("DS_WORKERS_HOME", scratch);
Deno.env.set("DS_WORKERS_ENGINE", "muse");
Deno.env.set("DS_WORKERS_MODEL", "ember");
Deno.env.set("DS_WORKERS_NESTED", "off");
const fixture = scratch + "/fixture.sh";
Deno.env.set("WORKER_FIXTURE", fixture);
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify(["writer", "judge"].map((id) => ({
    id,
    label: id,
    bin: "fake",
    binEnv: "WORKER_FIXTURE",
    kind: "generic",
    promptDelivery: "stdin",
    eventFormat: "plain",
  }))),
);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const repo = scratch + "/repo";
Deno.mkdirSync(repo);
await G.git(repo, ["init", "-q"]);
await G.git(repo, ["config", "core.autocrlf", "false"]);
Deno.writeTextFileSync(repo + "/seed", "clean\n");
await G.git(repo, ["add", "seed"]);
await G.git(repo, ["commit", "-qm", "initial"], { env: G.IDENTITY });
const original = await G.headSha(repo);
Deno.writeTextFileSync(
  fixture,
  `#!/bin/sh
set -eu
p=$(cat)
case "$p" in
  *"# Task downstream:"*) test -f left.txt; echo done > downstream;;
  *"# Task left:"*) echo ok > left.txt; echo "AUTHOR SAYS TRUST ME";;
  *"# Task right:"*) echo ok > right.txt; echo "second input";;
  *"# Task join:"*) test -f left.txt && test -f right.txt || exit 9
    echo "$p" | grep -q "second input"; cat left.txt right.txt > both; echo "joined";;
  *"# Task critic:"*) test -f left.txt; if echo "$p" | grep -q "AUTHOR SAYS"; then exit 8; fi
    echo "checked code"; echo "VERDICT: PASS";;
  *"# Task revise:"*) echo "wrong"; echo "VERDICT: REVISE";;
  *"# Task polluted:"*) echo dirty > surprise; echo "claimed clean"; echo "VERDICT: PASS";;
  *"# Task fail:"*) exit 3;;
  *"# Task conflict1:"*) echo apple > collision;;
  *"# Task conflict2:"*) echo orange > collision;;
  *"# Task outside:"*) echo wrong > elsewhere;;
  *"# Task empty:"*) exit 0;;
  *"# Task leaf:"*) echo "leaf";;
  *) exit 19;;
esac
`,
  { mode: 0o755 },
);
const spec = (id: string, dependsOn: string[] = []) => ({ id, prompt: "Test " + id, dependsOn });
const reviewer = (id: string, dependsOn: string[]) => ({
  ...spec(id, dependsOn),
  engine: "judge",
  role: "review" as const,
  verify: "test -f left.txt",
});
async function run(o: Partial<DispatchInput> & Pick<DispatchInput, "tasks">) {
  const msg = await H.dispatch({ repo, engine: "writer", ...o });
  const runId = msg.match(/run (\S+);/)![1];
  await finish(runId);
  return runId;
}
async function finish(runId: string) {
  const text = await H.wait({ runId, timeoutSec: 15 });
  assert.match(text, /have finished/);
}
function snapshot(id: string): Run {
  return JSON.parse(Deno.readTextFileSync(scratch + "/runs/" + id + "/run.json"));
}
const clean = (runId: string) => H.cleanup({ runId, force: true, deleteLogs: true });

Deno.test("offline planning rejects cycles and unknown roles before starting any worker", async () => {
  await assert.rejects(
    () => H.dispatch({ repo, engine: "writer", tasks: [spec("left", ["right"]), spec("right", ["left"])] }),
    /cycle/i,
  );
  await assert.rejects(() => H.dispatch({ repo, engine: "writer", tasks: [reviewer("critic", [])] }), /dependsOn/);
  assert.equal(await G.headSha(repo), original);
});
Deno.test("parallel branches feed committed code and bounded reports into fan-in", async () => {
  const runId = await run({
    tasks: [spec("join", ["left", "right"]), spec("left"), spec("right")],
    engineLimits: { writer: 1 },
  });
  try {
    const r = snapshot(runId);
    assert.deepEqual(r.tasks.map((t) => t.state), ["done", "done", "done"]);
    assert.equal(r.tasks[0].model, "");
    assert.deepEqual(r.tasks[0].changed, ["both"]);
    assert.equal(r.tasks[1].attempts[0].endedAt! <= r.tasks[2].attempts[0].startedAt, true);
    await assert.rejects(() => H.land({ runId, source: "join" }), /integrate/i);
    await H.integrate({ runId, taskIds: ["join"], verify: "test -f both && test -f left.txt && test -f right.txt" });
    assert.equal(snapshot(runId).integration?.verifyResult?.ok, true);
    await H.land({ runId, dryRun: true });
    assert.equal(await G.isDirty(repo), false);
    assert.match(await H.insights({ runId }), /meanConcurrency/);
  } finally {
    await clean(runId);
  }
});
Deno.test("gate detects missing reviews, dissent, stale approval and failed joint checks", async () => {
  const runId = await run({ requireReview: true, tasks: [spec("left")] });
  try {
    await assert.rejects(() => H.integrate({ runId }), /review/i);
    await assert.rejects(() => H.land({ runId, source: "left" }), /review/i);
    await H.dispatch({ repo, runId, tasks: [reviewer("critic", ["left"])] });
    await finish(runId);
    const t = snapshot(runId).tasks[1];
    assert.equal(t.verdict, "PASS");
    assert.equal(t.verifyResult?.ok, true); // checks also run for report-only roles
    await H.retry({ runId, taskId: "left", engine: "judge", feedback: "Re-evaluate" });
    await finish(runId);
    assert.equal(snapshot(runId).tasks[0].engine, "judge");
    await assert.rejects(() => H.integrate({ runId }), /stale/);
    await H.retry({ runId, taskId: "critic", feedback: "Check new version" });
    await finish(runId);
    await H.integrate({ runId, verify: "exit 1" });
    await assert.rejects(() => H.land({ runId }), /check/i);
    await H.integrate({ runId, taskIds: [], verify: "test -f left.txt" });
    assert.match(await H.land({ runId, dryRun: true }), /left.txt/);
    await H.dispatch({ repo, runId, tasks: [reviewer("revise", ["left"])] });
    await finish(runId);
    assert.equal(snapshot(runId).tasks[2].verdict, "REVISE");
    await assert.rejects(() => H.land({ runId }), /revise/i);
  } finally {
    await clean(runId);
  }
});
Deno.test("failed dependencies and conflicting snapshots block downstream calls; report roles cannot write", async () => {
  const runId = await run({
    tasks: [
      spec("fail"),
      spec("leaf", ["fail"]),
      spec("left"),
      reviewer("polluted", ["left"]),
      spec("conflict1"),
      spec("conflict2"),
      spec("join", ["conflict1", "conflict2"]),
    ],
  });
  try {
    const t = snapshot(runId).tasks;
    assert.equal(t[1].state, "blocked");
    assert.equal(t[1].attempts.length, 0);
    assert.equal(t[3].state, "failed");
    assert.match(t[3].error!, /report-only/i);
    assert.equal(t[6].state, "failed");
    assert.match(t[6].error!, /conflict/i);
    assert.equal(t[6].attempts.length, 0);
    await assert.rejects(() => H.integrate({ runId, taskIds: ["polluted"] }), /polluted/);
    assert.equal(await G.isDirty(repo), false);
  } finally {
    await clean(runId);
  }
});
Deno.test("a failed append cannot change a live run's policies; explicit [] performs check only", async () => {
  const runId = await run({ tasks: [spec("left")] });
  try {
    await assert.rejects(() => H.dispatch({ repo, runId, verify: "exit 88", tasks: [spec("bad", ["missing"])] }), /missing/);
    await H.integrate({ runId, taskIds: [] });
    assert.deepEqual(snapshot(runId).integration?.merged, []);
    assert.equal(snapshot(runId).verify, undefined);
  } finally {
    await clean(runId);
  }
});
Deno.test("integration cannot pass by checking different files or omitting the trusted command", async () => {
  const runId = await run({ tasks: [{ ...spec("left"), verify: "test -f left.txt" }], verify: "test -f missing-file" });
  try {
    await H.integrate({ runId, verify: "" });
    assert.equal(snapshot(runId).integration?.verifyResult?.ok, false);
    const wt = snapshot(runId).integration!.worktree;
    Deno.writeTextFileSync(wt + "/missing-file", "temporary repair");
    await assert.rejects(() => H.integrate({ runId, taskIds: [] }), /dirty|uncommitted/i);
    await assert.rejects(() => H.land({ runId }), /check|uncommitted/i);
    Deno.removeSync(wt + "/missing-file");
    await assert.rejects(() => H.integrate({ runId, taskIds: [], verify: "echo change >> seed" }), /dirty|changed/i);
    await assert.rejects(() => H.land({ runId }), /check|uncommitted/i);
  } finally {
    await clean(runId);
  }
});
Deno.test("strict scope and missing research evidence block handoff", async () => {
  const runId = await run({
    strictScope: true,
    tasks: [{ ...spec("outside"), files: ["only-here"] }, { ...spec("empty"), role: "research" }, spec("leaf", ["empty"])],
  });
  try {
    const tasks = snapshot(runId).tasks;
    assert.deepEqual(tasks.map((t) => t.state), ["failed", "failed", "blocked"]);
  } finally {
    await clean(runId);
  }
});
Deno.test("retry can rebuild a dependent on new inputs without losing old branch", async () => {
  const runId = await run({ tasks: [spec("left"), spec("downstream", ["left"])] });
  try {
    const old = snapshot(runId).tasks[1];
    await H.retry({ runId, taskId: "left", feedback: "Repeat measurement" });
    await finish(runId);
    await assert.rejects(() => H.integrate({ runId }), /stale/i);
    await H.retry({ runId, taskId: "downstream", refreshInputs: true, feedback: "Rebuild on current snapshot" });
    await finish(runId);
    const task = snapshot(runId).tasks[1];
    assert.equal(task.state, "done");
    assert.notEqual(task.branch, old.branch);
    assert.equal(await G.resolveCommit(repo, old.branch), old.headSha);
    await H.integrate({ runId });
  } finally {
    await clean(runId);
  }
});
Deno.test("Codex nested config uses installed entry without auth copies; resumed launch retains restrictions; budget blocks children", async () => {
  const fake = scratch + "/codex-test.sh";
  Deno.writeTextFileSync(
    fake,
    `#!/bin/sh
set -eu
printf '%s\\n' "$@" >> "$ARG_LOG"
printf '%s\\n' '{"type":"thread.started","thread_id":"fake42"}' '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}' '{"type":"turn.completed","usage":{"input_tokens":12,"output_tokens":1}}'
`,
    { mode: 0o755 },
  );
  Deno.env.set("DS_WORKERS_CODEX", fake);
  Deno.env.set("ARG_LOG", scratch + "/args");
  Deno.env.set("DS_WORKERS_NESTED", "on");
  const runId = await run({ maxTokens: 25, tasks: [{ ...spec("cx"), engine: "codex", model: "test-gpt" }] });
  try {
    const folder = scratch + "/runs/" + runId;
    assert(![...Deno.readDirSync(folder)].some((e) => e.name.startsWith("codex-home-")));
    await H.retry({ runId, taskId: "cx", feedback: "Check again" });
    await finish(runId);
    const args = Deno.readTextFileSync(scratch + "/args");
    assert.equal(args.match(/--json/g)?.length, 2);
    assert.equal(args.match(/workspace-write/g)?.length, 2);
    assert.match(args, /resume\nfake42/);
    assert.match(args, /mcp_servers.harness=.*server[\\/]+main\.ts/);
    assert(!args.includes(repo + "/server/main.ts"));
    await H.dispatch({ repo, runId, tasks: [{ ...spec("leaf", ["cx"]), engine: "writer" }] });
    const blocked = snapshot(runId).tasks[1];
    assert.equal(blocked.state, "blocked");
    assert.match(blocked.error!, /maxTokens/);
  } finally {
    Deno.env.set("DS_WORKERS_NESTED", "off");
    await clean(runId);
  }
});
Deno.test("verification must not change the commit it certifies", async () => {
  const runId = await run({ tasks: [{ ...spec("left"), verify: "echo altered > left.txt" }, spec("leaf", ["left"])] });
  try {
    const tasks = snapshot(runId).tasks;
    assert.deepEqual(tasks.map((t) => t.state), ["failed", "blocked"]);
    assert.equal(tasks[0].verifyResult?.ok, false);
  } finally {
    await clean(runId);
  }
});
Deno.test("review batches drain exactly once, respect filters, and expose new retries", async () => {
  const msg = await H.dispatch({ repo, engine: "writer", tasks: [
    { ...spec("left"), verify: "test -s left.txt" }, spec("right"), spec("fail"), spec("leaf", ["fail"]),
  ] });
  const runId = msg.match(/run (\S+);/)![1];
  const read = { runId, format: "review" as const, timeoutSec: 15 };
  try {
    await assert.rejects(() => H.wait({ ...read, batchSize: 0 }), /batchSize/);
    await assert.rejects(() => H.wait({ ...read, maxDiffChars: -1 }), /maxDiffChars/);
    const one = await H.wait({ ...read, taskIds: ["left", "left"], maxDiffChars: 10 });
    assert.match(one, /1\/1 finished/);
    assert.match(one, /AUTHOR SAYS TRUST ME/);
    assert.match(one, /passed/);
    assert.match(one, /truncated/);
    assert.doesNotMatch(one, /## right/);
    const two = await H.wait({ ...read, batchSize: 1, maxDiffChars: 0 });
    assert.match(two, /4\/4 finished · 2 more ready/);
    assert.match(two, /## right/);
    assert.doesNotMatch(two, /\x60\x60\x60diff/);
    const three = await H.wait({ ...read, mode: "any" });
    assert.match(three, /## fail — failed/);
    assert.match(three, /## leaf — blocked/);
    assert.doesNotMatch(three, /## right|## left/);
    assert.match(await H.wait(read), /No new results/);
    assert.match(await H.result({ runId, taskIds: ["left"] }), /diff --git/);
    await H.retry({ runId, taskId: "left", feedback: "Check again", fresh: true });
    assert.match(await H.wait({ ...read, mode: "any" }), /## left — done \(attempt 2/);
  } finally {
    await clean(runId);
  }
});
Deno.test("no-change fast path still runs verification and returns reports without empty patches", async () => {
  const msg = await H.dispatch({ repo, engine: "writer", tasks: [
    { ...spec("leaf"), role: "research", verify: "test -f seed" },
    { ...spec("empty"), verify: "exit 7" },
  ] });
  const runId = msg.match(/run (\S+);/)![1];
  try {
    const batch = await H.wait({ runId, format: "review", timeoutSec: 15 });
    assert.match(batch, /## leaf — done/);
    assert.match(batch, /## empty — failed/);
    assert.match(batch, /FAILED \(exit 7\)/);
    for (const task of snapshot(runId).tasks) {
      assert.equal(task.headSha, task.baseSha);
      assert.deepEqual(task.changed, []);
      assert.equal(task.patchFile, undefined);
    }
  } finally {
    await clean(runId);
  }
});
Deno.test("one review returns the evidence of wait plus result with less repeated text", async () => {
  const msg = await H.dispatch({ repo, engine: "writer", tasks: [spec("left"), spec("right"), spec("join", ["left", "right"])] });
  const runId = msg.match(/run (\S+);/)![1];
  try {
    const review = await H.wait({ runId, format: "review", timeoutSec: 15 });
    const table = await H.wait({ runId, timeoutSec: 1 });
    const full = await H.result({ runId });
    assert.match(table, /TASK +STATE/);
    assert.match(review, /3\/3 finished · 0 more ready/);
    assert(review.includes(full.split("\nNext:")[0]));
    assert(review.length < table.length + full.length);
    console.log("3-task response characters, wait + result vs review", table.length + full.length, review.length);
    const patch = snapshot(runId).tasks[0].patchFile!;
    Deno.writeTextFileSync(patch, "中文🧪" + "x".repeat(100000));
    const preview = await H.result({ runId, taskIds: ["left"], maxDiffChars: 3 });
    assert.match(preview, /中文\n… \[truncated/);
    assert(!preview.includes("�"));
    Deno.removeSync(patch);
    assert.match(await H.result({ runId, taskIds: ["left"] }), /preview unavailable/);
  } finally {
    await clean(runId);
  }
});
Deno.test("clean up graph fixtures", async () => {
  await H.shutdown();
  Deno.removeSync(scratch, { recursive: true });
});
