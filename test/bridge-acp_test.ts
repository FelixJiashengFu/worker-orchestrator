import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { Run } from "../server/harness.ts";

const home = Deno.makeTempDirSync({ prefix: "bridge acp " });
Deno.env.set("DS_WORKERS_HOME", home);
const args = [
  "run",
  "--no-config",
  "--allow-read",
  "--allow-write=.",
  fileURLToPath(new URL("bridge-agent.ts", import.meta.url)),
];
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify(["fixture", "permit", "bad", "forgetful"].map((id) => ({
    id,
    label: id,
    kind: "acp",
    bin: Deno.execPath(),
    prefixArgs: [...args, id],
    permissionPolicy: id === "permit" ? "allow-once" : undefined,
  }))),
);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const repo = home + "/project";
Deno.mkdirSync(repo);
await G.git(repo, ["init", "-q"]);
await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
const read = (id: string): Run => JSON.parse(Deno.readTextFileSync(home + "/runs/" + id + "/run.json"));
const idOf = (text: string) => text.match(/run (\S+);/)![1];
const wait = async (runId: string) => assert.match(await H.wait({ runId, timeoutSec: 20 }), /have finished/);

Deno.test("ACP supports model selection, explicit grants, history-free retries and real Git integration", async () => {
  const runId = idOf(
    await H.dispatch({
      repo,
      engine: "permit",
      requireReview: true,
      strictScope: true,
      tasks: [{ id: "edit", prompt: "create demo", files: ["demo"], model: "fast", effort: "high" }],
    }),
  );
  try {
    await wait(runId);
    const edit = read(runId).tasks[0];
    assert.equal(edit.state, "done", edit.error);
    assert.equal(edit.sessionId, "session-fixture");
    assert.deepEqual(edit.attempts[0].usage, { input: 30, output: 4, cacheRead: 2 });
    assert.equal(edit.attempts[0].resultText, "fixture false once fast high");
    assert.deepEqual(edit.changed, ["demo"]);
    await H.retry({ runId, taskId: "edit", feedback: "try again" });
    await wait(runId);
    assert.equal(read(runId).tasks[0].attempts[1].resultText, "fixture true once fast high");
    await H.dispatch({
      repo,
      runId,
      tasks: [
        { id: "review", engine: "permit", role: "review", prompt: "review demo", dependsOn: ["edit"] },
      ],
    });
    await wait(runId);
    const review = read(runId).tasks[1];
    assert.equal(review.state, "done", review.error);
    assert.equal(review.verdict, "PASS");
    assert.equal(review.attempts[0].permissionsDenied, 1);
    await H.integrate({ runId, verify: "test -f demo" });
    await H.land({ runId });
    assert.equal(Deno.readTextFileSync(repo + "/demo"), "retry");
  } finally {
    await H.cleanup({ runId, force: true });
  }
});

Deno.test("ACP denies by default, validates configuration, and fails closed on errors", async () => {
  const runId = idOf(
    await H.dispatch({
      repo,
      engine: "fixture",
      tasks: [
        { id: "ok", prompt: "research", role: "research" },
        { id: "version", engine: "bad", prompt: "no" },
        { id: "missing", model: "unsupported", prompt: "no" },
        { id: "rpc", prompt: "simulate error" },
        { id: "reason", prompt: "refuse task" },
      ],
    }),
  );
  try {
    await wait(runId);
    const [ok, version, missing, rpc, reason] = read(runId).tasks;
    assert.equal(ok.attempts[0].resultText, "fixture false deny slow low");
    assert.match(version.error!, /protocol version/);
    assert.match(missing.error!, /not advertised/);
    assert.match(rpc.error!, /-32001/);
    assert(!JSON.stringify(read(runId)).includes("provider-private-error"));
    assert.match(reason.error!, /refusal/);
  } finally {
    await H.cleanup({ runId, force: true });
  }
});

Deno.test("ACP retry starts over when the agent no longer has the session", async () => {
  const runId = idOf(await H.dispatch({ repo, engine: "forgetful", tasks: [{ id: "t", prompt: "look around" }] }));
  try {
    await wait(runId);
    await H.retry({ runId, taskId: "t", feedback: "look again" });
    await wait(runId);
    const task = read(runId).tasks[0];
    assert.equal(task.state, "done", task.error);
    assert.equal(task.attempts[1].resumed, false);
  } finally {
    await H.cleanup({ runId, force: true });
  }
});

Deno.test("ACP cancellation sends session/cancel, stops the worker and protects partial work", async () => {
  const runId = idOf(await H.dispatch({ repo, engine: "fixture", tasks: [{ id: "waiting", prompt: "hold turn" }] }));
  try {
    for (let i = 0; i < 200 && read(runId).tasks[0].progress.last !== "waiting"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(read(runId).tasks[0].progress.last, "waiting");
    await H.cancel({ runId });
    await wait(runId);
    const task = read(runId).tasks[0];
    assert.equal(task.state, "cancelled");
    assert.equal(task.attempts[0].model, "slow");
    assert.equal(task.attempts[0].observedEffort, "low");
    assert.equal((await H.sessions({runId})).items[0].modelReported, true);
    assert.deepEqual(task.changed, ["cancelled"]);
    assert(task.headSha && task.headSha !== task.baseSha);
    assert.equal(Deno.readTextFileSync(task.worktree + "/cancelled"), "session-fixture");
  } finally {
    await H.cleanup({ runId, force: true });
  }
});
Deno.test("remove temporary ACP repositories", () => Deno.removeSync(home, { recursive: true }));

Deno.test("only the DSH ACP preset accepts an optional operator-selected profile overlay", async () => {
  const { acpArgs } = await import("../server/acp.ts");
  const { getEngine } = await import("../server/engines.ts");
  const { cleanEnv } = await import("../server/util.ts");
  const dsh = getEngine("dsh-acp")!;
  const saved = Deno.env.get("DS_WORKERS_DSH_ACP_PATCH");
  const patch = Deno.makeTempFileSync({prefix:"dsh test ", suffix:".yml"});
  try {
    Deno.env.delete("DS_WORKERS_DSH_ACP_PATCH");
    assert.deepEqual(acpArgs(dsh, []), ["--profile", "acp"]);
    Deno.env.set("DS_WORKERS_DSH_ACP_PATCH", patch);
    assert.deepEqual(acpArgs(dsh, []), ["--profile", "acp", "--patch", patch]);
    assert.equal(cleanEnv().DS_WORKERS_DSH_ACP_PATCH, undefined);
    Deno.env.set("DS_WORKERS_DSH_ACP_PATCH", "relative.yml");
    assert.throws(() => acpArgs(dsh, []), /absolute path/);
    const other = getEngine("muse-acp")!;
    assert.deepEqual(acpArgs(other, []), other.prefixArgs);
  } finally {
    Deno.removeSync(patch);
    if (saved === undefined) Deno.env.delete("DS_WORKERS_DSH_ACP_PATCH");
    else Deno.env.set("DS_WORKERS_DSH_ACP_PATCH", saved);
  }
});
