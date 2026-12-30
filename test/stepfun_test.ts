import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { Run, Task } from "../server/harness.ts";

const home = Deno.makeTempDirSync({ prefix: "step fixture " });
Deno.env.set("DS_WORKERS_HOME", home);
const { findStepfun, stepfunAcpModel, stepfunEngines, stepfunParser, stepfunWorkerArgs } = await import("../server/stepfun.ts");

const setup = () => {
  const t = { progress: { tools: 0, turns: 0 } } as Task;
  const a: Task["attempts"][number] = { n: 1, startedAt: 0 };
  const line = stepfunParser(t, a);
  const event = (data: unknown) => line(JSON.stringify(data));
  const message = (data: Record<string, unknown>) =>
    event({ type: "message_end", message: { role: "assistant", stopReason: "stop", ...data } });
  return { t, a, line, event, message };
};

Deno.test("Step Code uses the official CLI, distinct ACP override, stdin and role-specific file tools", () => {
  const [cli, acp] = stepfunEngines;
  assert.equal(cli.id, "stepfun");
  assert.equal(cli.promptDelivery, "stdin");
  assert.equal(cli.resumeFlag, "--session");
  assert.deepEqual(cli.prefixArgs, ["--mode", "json"]);
  assert.equal(acp.id, "stepfun-acp");
  assert.deepEqual(acp.prefixArgs, ["--mode", "acp"]);
  const saved = ["DS_WORKERS_STEPFUN", "DS_WORKERS_STEPFUN_ACP"].map((k) => [k, Deno.env.get(k)] as const);
  try {
    Deno.env.set("DS_WORKERS_STEPFUN", "main-entry");
    Deno.env.delete("DS_WORKERS_STEPFUN_ACP");
    assert.equal(findStepfun(cli), "main-entry");
    assert.equal(findStepfun(acp), "main-entry");
    Deno.env.set("DS_WORKERS_STEPFUN_ACP", "acp-entry");
    assert.equal(findStepfun(acp), "acp-entry");
    assert.equal(findStepfun(cli), "main-entry");
  } finally {
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
  for (const read of [true, false]) {
    const args = stepfunWorkerArgs(read);
    assert(args.includes("--no-approve"));
    assert(args.includes("--no-extensions"));
    assert(!args.includes("--api-key"));
    assert.equal(args[args.indexOf("--tools") + 1], read ? "read,grep,find,ls" : "read,grep,find,ls,edit,write");
    assert.equal(args[args.indexOf("--non-interactive-approval") + 1], "deny");
    assert.deepEqual(args.filter((v) => v.endsWith("=allow")), read ? [] : ["edit=allow", "write=allow"]);
  }
});

Deno.test("Step Code maps model labels only to unambiguous ACP options", () => {
  const values = ['["step","fast"]', '["other","fast"]', '["step","novel"]', "opaque"];
  assert.equal(stepfunAcpModel("step/fast", values), values[0]);
  assert.equal(stepfunAcpModel("novel", values), values[2]);
  assert.equal(stepfunAcpModel(values[1], values), values[1]);
  assert.equal(stepfunAcpModel("opaque", values), "opaque");
  assert.equal(stepfunAcpModel("unknown", values), "unknown");
  assert.throws(() => stepfunAcpModel("fast", values), /Ambiguous/);
});

Deno.test("Step Code projects final assistant text, tool progress, session and per-turn usage only once", () => {
  const { t, a, event, line, message } = setup();
  line("harmless startup banner");
  event({ type: "session", id: "session-123" });
  event({ type: "message_update", usage: { input: 1000 } });
  message({ model: "step-model", stopReason: "toolUse", content: [{ type: "text", text: "planning" }],
    usage: { input: 5, cacheRead: 3, cacheWrite: 2, output: 1 } });
  event({ type: "tool_execution_start", toolName: "read", args: { path: "private" } });
  event({ type: "message_end", message: { role: "toolResult", content: [{ type: "text", text: "secret" }] } });
  message({ content: [{ type: "thinking", thinking: "internal" }, { type: "text", text: "Evidence." },
    { type: "text", text: "VERDICT: PASS" }], usage: { input: 4, output: 2 } });
  event({ type: "agent_end", willRetry: false, messageCount: 4 });
  assert.equal(a.sessionId, "session-123");
  assert.equal(t.sessionId, a.sessionId);
  assert.equal(a.model, "step-model");
  assert.equal(a.isError, false);
  assert.equal(a.turns, 2);
  assert.deepEqual(a.usage, { input: 14, cacheRead: 3, output: 3 });
  assert.equal(a.resultText, "Evidence.\nVERDICT: PASS");
  assert.equal(t.progress.tools, 1);
  assert.equal(t.progress.last, "read");
});

Deno.test("Step Code fails closed on truncated output, errors, pending retries and unfinished calls", () => {
  for (const reason of ["toolUse", "length", "aborted", "error"]) {
    const { a, event, message } = setup();
    event({ type: "session", id: "../session-file" });
    message({ stopReason: reason, content: [{ type: "text", text: "VERDICT: PASS" }], errorMessage: "token=private" });
    event({ type: "agent_end", willRetry: false });
    assert(a.isError);
    assert(!a.sessionId);
    assert(!a.resultText?.includes("private"));
    assert(!a.resultText?.includes("PASS"));
  }
  const { a, message, event } = setup();
  assert(a.isError);
  message({ content: [{ type: "text", text: "first" }] });
  assert(a.isError);
  event({ type: "agent_end", willRetry: true });
  assert(a.isError);
  event({ type: "agent_start" });
  message({ content: [{ type: "text", text: "second" }] });
  event({ type: "agent_end", willRetry: false });
  assert.equal(a.resultText, "second");
  assert.equal(a.isError, false);
  event({ type: "agent_start" });
  assert(a.isError);
});

Deno.test("Step Code dispatch forwards stdin, records edits and restricts the ACP reader", async () => {
  const repo = home + "/sample";
  const env = {
    DS_WORKERS_STEPFUN: Deno.execPath(), DS_WORKERS_STEPFUN_ACP: Deno.execPath(), DS_WORKERS_MODEL: "",
    DS_WORKERS_HUB: "off", DS_WORKERS_NESTED: "off", DS_WORKERS_DEPTH: "0",
    STEP_API_KEY: "fixture-only", STEP_BASE_URL: "https://step.invalid", DEEPSEEK_API_KEY: "never-forward",
    GEMINI_API_KEY: "not-for-step", GOOGLE_API_KEY: "not-for-step",
  };
  const saved = new Map(Object.keys(env).map((key) => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const H = await import("../server/harness.ts");
  const G = await import("../server/git.ts");
  const { cleanEnv } = await import("../server/util.ts");
  const [cli, acp] = stepfunEngines;
  const cliArgs = cli.prefixArgs!;
  const acpArgs = acp.prefixArgs!;
  const worker = `
    const flag = name => Deno.args[Deno.args.indexOf(name) + 1];
    const prompt = await new Response(Deno.stdin.readable).text();
    if (!prompt.includes("stdin-only") || Deno.args.join(" ").includes("stdin-only")) throw Error("prompt");
    if (Deno.env.get("STEP_API_KEY") !== "fixture-only" || Deno.env.get("DEEPSEEK_API_KEY")) throw Error("environment");
    if (Deno.env.get("STEP_BASE_URL") !== "https://step.invalid") throw Error("base URL");
    if (Deno.env.get("GEMINI_API_KEY") || Deno.env.get("GOOGLE_API_KEY")) throw Error("unrelated provider settings");
    if (flag("--mode") !== "json" || flag("--thinking") !== "off" || flag("--model") !== "test/fixture") throw Error("model");
    if (flag("--tools") !== "read,grep,find,ls,edit,write" || !Deno.args.includes("write=allow")) throw Error("permissions");
    if (Deno.realPathSync(".") !== Deno.realPathSync(flag("--cwd"))) throw Error("cwd");
    Deno.writeTextFileSync("proof.txt", "written");
    const emit = value => console.log(JSON.stringify(value));
    emit({type:"session",id:"step-1"});
    emit({type:"message_end",message:{role:"assistant",stopReason:"stop",content:[{type:"text",text:"edited"}]}});
    emit({type:"agent_end",willRetry:false});
  `;
  let runId: string | undefined;
  try {
    assert(!("STEP_API_KEY" in cleanEnv()) && !("STEP_BASE_URL" in cleanEnv()));
    cli.prefixArgs = ["eval", "--no-config", worker, "--", ...cliArgs];
    acp.prefixArgs = ["run", "--no-config", "--allow-read", fileURLToPath(new URL("bridge-agent.ts", import.meta.url)), ...acpArgs];
    Deno.mkdirSync(repo);
    await G.git(repo, ["init", "-q"]);
    await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
    const started = await H.dispatch({
      repo, strictScope: true, quotaPolicy: "off", timeoutMin: 1,
      tasks: [
        { id: "edit", engine: cli.id, prompt: "stdin-only", model: "test/fixture", effort: "none", files: ["proof.txt"] },
        { id: "inspect", engine: acp.id, prompt: "inspect", role: "research", model: "fast", dependsOn: ["edit"] },
      ],
    });
    runId = started.match(/run (\S+);/)![1];
    assert.match(await H.wait({ runId, timeoutSec: 30 }), /have finished/);
    const run: Run = JSON.parse(Deno.readTextFileSync(home + "/runs/" + runId + "/run.json"));
    for (const task of run.tasks) assert.equal(task.state, "done", task.error + " " + task.attempts[0]?.stderr);
    const [edit, reader] = run.tasks;
    assert.equal(edit.sessionId, "step-1");
    assert.deepEqual(edit.changed, ["proof.txt"]);
    assert.equal(edit.attempts[0].resultText, "edited");
    assert.deepEqual(reader.changed, []);
    assert.equal(reader.attempts[0].permissionsDenied, 1);
    assert.equal((await G.git(repo, ["status", "--porcelain"])).stdout.trim(), "");
  } finally {
    cli.prefixArgs = cliArgs;
    acp.prefixArgs = acpArgs;
    if (runId) await H.cleanup({ runId, force: true });
    for (const [key, value] of saved) value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);
    Deno.removeSync(home, { recursive: true });
  }
});
