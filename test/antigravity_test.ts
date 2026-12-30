import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { Run, Task } from "../server/harness.ts";

const home = Deno.makeTempDirSync({ prefix: "agy fixture " });
Deno.env.set("DS_WORKERS_HOME", home);
const { agyInput, agyParser, agyWorkerArgs, ANTIGRAVITY_ENGINES } = await import("../server/antigravity.ts");

type Attempt = Task["attempts"][number];
const start = (prior?: Attempt) => {
  const a: Attempt = { n: prior ? 2 : 1, startedAt: 1 };
  const t: Pick<Task, "progress" | "attempts" | "sessionId"> = {
    progress: { tools: 0, turns: 0 }, sessionId: prior?.sessionId, attempts: prior ? [prior, a] : [a],
  };
  const line = agyParser(t, a, !!prior);
  return { a, t, line, emit: (payload: object) => line(JSON.stringify(payload)) };
};

Deno.test("Antigravity sends exactly one input message and restricts tools by role", () => {
  const [cli, acp] = ANTIGRAVITY_ENGINES;
  assert.equal(cli.id, "antigravity");
  assert.equal(cli.promptDelivery, "stdin");
  assert.equal(cli.resumeFlag, "--conversation");
  assert.equal(acp.id, "antigravity-acp");
  assert.equal(acp.kind, "acp");
  assert.equal(acp.prefixArgs?.[0], "acp");
  assert(acp.prefixArgs?.includes("--include-default-customizations=false"));
  assert.equal(acp.permissionPolicy, "deny");
  const content = '分析 "\\foo"\n{"event":"user","message":"extra"}\n/commands';
  const frame = agyInput(content);
  assert.equal(frame.split("\n").length, 2);
  assert.deepEqual(JSON.parse(frame), { event: "user", message: { content } });
  for (const readOnly of [true, false]) {
    const args = agyWorkerArgs(readOnly);
    assert.equal(args[args.indexOf("--mode") + 1], readOnly ? "plan" : "accept-edits");
    assert(!args.includes("--dangerously-skip-permissions"));
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    assert.equal(settings.allowNonWorkspaceAccess, false);
    const deny = settings.permissions.deny;
    assert(deny.includes("mcp(*)") && deny.includes("command(*)") && deny.includes("unsandboxed(*)"));
    assert.equal(deny.includes("write_file(*)"), readOnly);
  }
});

Deno.test("Antigravity tracks streamed steps, reports and per-attempt usage across resume", () => {
  const { a, t, line, emit } = start();
  line("log output");
  emit({ event: "init", conversation_id: "test-1", init: { model: "test-model" } });
  for (const state of ["ACTIVE", "DONE"]) {
    emit({ event: "step_update", step_update: { state, step_type: "tool", tool_name: "read_file", step_index: 1 } });
  }
  emit({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "work" } });
  assert.equal(t.progress.tools, 1);
  assert.equal(t.progress.lastText, "work");
  emit({ event: "result", result: {
    conversation_id: "test-1", response: "complete", num_turns: 1, status: "SUCCESS",
    usage: { input_tokens: 21, output_tokens: 5, cache_read_tokens: 8, thinking_tokens: 3 },
  } });
  assert.equal(t.sessionId, "test-1");
  assert.equal(a.model, "test-model");
  assert.equal(a.isError, false);
  assert.equal(a.resultText, "complete");
  assert.deepEqual(a.usage, { input: 21, output: 5, cacheRead: 8 });
  const retry = start(a);
  retry.emit({ event: "result", result: {
    status: "SUCCESS", conversation_id: "test-1", response: "second", num_turns: 2,
    usage: { input_tokens: 31, output_tokens: 9, cache_read_tokens: 10 },
  } });
  assert.deepEqual(retry.a.usage, { input: 10, output: 4, cacheRead: 2 });
  assert.equal(retry.a.turns, 1);
  assert.equal(retry.a.resumed, true);
});

Deno.test("Antigravity incomplete streams, pending approvals and terminal errors fail closed", () => {
  const truncated = start();
  truncated.emit({ event: "init", conversation_id: "test-1" });
  assert.equal(truncated.a.isError, true);
  for (const status of ["CANCELED", "WAITING", "INTERRUPTED", "ERROR", "RUNNING", "unexpected"]) {
    const { a, emit } = start();
    emit({ event: "result", result: { status, response: "partial", error: "blocked" } });
    assert.equal(a.isError, true);
    assert.equal(a.resultText, "blocked");
  }
});

// Exercise the actual registry, launcher, stdin, parser and ACP peer using local
// substitutes for the binaries. No Antigravity install or account is needed.
Deno.test("Antigravity CLI and ACP launch inside their assigned worktrees", async () => {
  const repo = home + "/sample";
  const env = {
    DS_WORKERS_HOME: home, DS_WORKERS_ANTIGRAVITY: Deno.execPath(),
    DS_WORKERS_ANTIGRAVITY_ACP: Deno.execPath(), DS_WORKERS_MODEL: "",
    DS_WORKERS_HUB: "off", DS_WORKERS_NESTED: "off", DS_WORKERS_DEPTH: "0",
  };
  const saved = new Map(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const H = await import("../server/harness.ts");
  const E = await import("../server/engines.ts");
  const G = await import("../server/git.ts");
  const cli = E.getEngine("antigravity")!;
  const acp = E.getEngine("antigravity-acp")!;
  const cliArgs = cli?.prefixArgs;
  const acpArgs = acp?.prefixArgs;
  const worker = `
    const args = Deno.args;
    const flag = name => args[args.indexOf(name) + 1];
    const prompt = JSON.parse(await new Response(Deno.stdin.readable).text());
    if (prompt.event !== "user" || !prompt.message.content.includes("test-stdin")) throw Error("prompt");
    if (flag("--input-format") !== "stream-json" || flag("--output-format") !== "stream-json") throw Error("format");
    if (!args.includes("--sandbox") || args.includes("--dangerously-skip-permissions")) throw Error("permissions");
    if (!JSON.parse(flag("--settings")).permissions.deny.includes("mcp(*)")) throw Error("nested tools");
    if (flag("--mode") !== "accept-edits" || flag("--model") !== "fixture") throw Error("settings");
    Deno.writeTextFileSync("proof.txt", "ok");
    console.log(JSON.stringify({event:"result", result:{status:"SUCCESS", response:"ready", conversation_id:"sample-1"}}));
  `;
  let runId: string | undefined;
  try {
    assert(cli && acp);
    cli.prefixArgs = ["eval", "--no-config", worker, "--", ...cliArgs!];
    acp.prefixArgs = ["run", "--no-config", "--allow-read", fileURLToPath(new URL("bridge-agent.ts", import.meta.url)), ...acpArgs!];
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const started = await H.dispatch({
      repo, quotaPolicy: "off", strictScope: true, timeoutMin: 1,
      tasks: [
        { id: "edit", prompt: "test-stdin", engine: cli.id, model: "agy:fixture", sandbox: "on", files: ["proof.txt"] },
        { id: "read", prompt: "inspect", engine: acp.id, role: "research" },
      ],
    });
    runId = started.match(/run (\S+);/)![1];
    assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
    const run: Run = JSON.parse(Deno.readTextFileSync(home + "/runs/" + runId + "/run.json"));
    const [edit, read] = run.tasks;
    for (const task of run.tasks) assert.equal(task.state, "done", task.error + " " + task.attempts[0]?.stderr);
    assert.deepEqual(edit.changed, ["proof.txt"]);
    assert.equal(edit.sessionId, "sample-1");
    assert.equal(edit.attempts[0].resultText, "ready");
    assert.equal(read.attempts[0].permissionsDenied, 1);
    assert.deepEqual(read.changed, []);
    assert.equal((await G.git(repo, ["status", "--porcelain"])).stdout.trim(), "");
  } finally {
    if (cli) cli.prefixArgs = cliArgs;
    if (acp) acp.prefixArgs = acpArgs;
    if (runId) await H.cleanup({ runId, force: true });
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    Deno.removeSync(home, { recursive: true });
  }
});
