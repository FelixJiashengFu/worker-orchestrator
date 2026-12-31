// Offline unit tests: pure helpers (server/util.ts), git plumbing in a temp repo
// (server/git.ts), and dispatch input validation that must throw before any worker
// spawns (server/harness.ts). No DeepSeek credit is spent: a fake key satisfies the
// presence check, and a scratch DS_WORKERS_HOME keeps the real state folder untouched.
// Usage: deno test -A --no-config test/unit.ts

import { fileURLToPath } from "node:url";

const scratch = await Deno.makeTempDir({ prefix: "deepseek-harness-unit-" });
Deno.env.set("DS_WORKERS_HOME", `${scratch}/home`);
Deno.env.set("DEEPSEEK_API_KEY", "sk-test-fake-not-real");

const U = await import("../server/util.ts");
const G = await import("../server/git.ts");
const H = await import("../server/harness.ts");
const E = await import("../server/engines.ts");

function eq(actual: unknown, expected: unknown, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} expected ${e}, got ${a}`);
}
function ok(cond: unknown, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}
async function throws(fn: () => Promise<unknown>, pattern: RegExp) {
  try {
    await fn();
  } catch (e) {
    const m = String((e as Error).message ?? e);
    if (pattern.test(m)) return;
    throw new Error(`wrong error (wanted ${pattern}): ${m}`);
  }
  throw new Error(`expected a throw matching ${pattern}, got success`);
}
function throwsSync(fn: () => unknown, pattern: RegExp) {
  try {
    fn();
  } catch (e) {
    const m = String((e as Error).message ?? e);
    if (pattern.test(m)) return;
    throw new Error(`wrong error (wanted ${pattern}): ${m}`);
  }
  throw new Error(`expected a throw matching ${pattern}, got success`);
}
async function sh(args: string[], cwd: string): Promise<string> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output();
  const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${out}`);
  return out.trim();
}

// A small committed repo shared by the git and dispatch-validation tests.
const repo = `${scratch}/repo`;
Deno.mkdirSync(`${repo}/src`, { recursive: true });
await sh(["init", "-q"], repo);
await sh(["config", "core.autocrlf", "false"], repo);
Deno.writeTextFileSync(`${repo}/src/a.ts`, "export const a = 1;\n");
await sh(["add", "-A"], repo);
await sh(["-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "init"], repo);
const head = await sh(["rev-parse", "HEAD"], repo);

Deno.test("positiveEnvInt falls back on garbage", () => {
  Deno.env.delete("DH_TEST_INT");
  eq(U.positiveEnvInt("DH_TEST_INT", 12), 12);
  Deno.env.set("DH_TEST_INT", "7");
  eq(U.positiveEnvInt("DH_TEST_INT", 12), 7);
  Deno.env.set("DH_TEST_INT", "7.9");
  eq(U.positiveEnvInt("DH_TEST_INT", 12), 7);
  for (const bad of ["abc", "0", "-3", "", "0.25", "1e45"]) {
    Deno.env.set("DH_TEST_INT", bad);
    eq(U.positiveEnvInt("DH_TEST_INT", 12), 12, bad);
  }
  Deno.env.delete("DH_TEST_INT");
});

Deno.test("formatting helpers", () => {
  eq(U.fmtMs(undefined), "-");
  eq(U.fmtMs(0), "0s");
  eq(U.fmtMs(65_000), "1m05s");
  eq(U.fmtMs(3_661_000), "1h01m");
  eq(U.fmtTokens(999), "999");
  eq(U.fmtTokens(1500), "1.5k");
  eq(U.fmtTokens(2_500_000), "2.50M");
  eq(U.clip("short", 100), "short");
  ok(U.clip("x".repeat(50), 10).includes("40 more characters"));
  eq(U.tailText("a\nb\nc\nd", 2, 100), "c\nd");
});

Deno.test("scope globs", () => {
  ok(U.inScope("src/api/users.ts", ["src/api/**"]));
  ok(!U.inScope("src/api.ts", ["src/api/**"]));
  ok(U.inScope("tests/a_test.ts", ["tests/*.ts"]));
  ok(!U.inScope("tests/sub/a.ts", ["tests/*.ts"]), "* must not cross folders");
  ok(U.inScope("vendor/x/y.js", ["vendor"]), "a bare folder covers everything under it");
  ok(U.inScope("README.md", ["README.md"]));
  ok(!U.inScope("src/other.ts", ["README.md"]));
  ok(U.inScope("a/b/c.ts", ["**/*.ts"]));
  ok(U.inScope("c.ts", ["**/*.ts"]), "**/ also matches zero folders");
  ok(U.inScope("src/api/a.ts", ["./src//./api/**"]), "check the same path as the planner");
  ok(U.inScope("src/api/a.ts", ["src/./api//."]), "a normalized directory includes its children");
  ok(!U.inScope("src/api2/a.ts", ["src/./api//."]), "literal scope ends at a path boundary");
  ok(U.inScope("src/api/data.js", ["src\\api\\**\\*.js"]));
});

Deno.test("line-ending helpers are byte based", () => {
  const enc = new TextEncoder();
  const crlf = enc.encode("a\r\nb\r\n");
  ok(U.eolOf(crlf) === "crlf");
  eq([...U.toLF(crlf)], [...enc.encode("a\nb\n")]);
  eq([...U.withEol(U.toLF(crlf), "crlf")], [...crlf]);
  eq([...U.withEol(crlf, "lf")], [...enc.encode("a\nb\n")]);
  ok(U.isBinary(new Uint8Array([65, 0, 66])));
  ok(!U.isBinary(enc.encode("plain text")));
});

Deno.test("git snapshot carries uncommitted work; rawDiff and hashing agree", async () => {
  Deno.writeTextFileSync(`${repo}/src/a.ts`, "export const a = 2;\n");
  Deno.writeTextFileSync(`${repo}/src/b.ts`, "export const b = 1;\n");
  const snap = await G.snapshot(repo, `${scratch}/snap.index`);
  ok(snap !== head && snap.length === 40, "snapshot is its own commit");
  const changes = await G.rawDiff(repo, head, snap);
  eq(changes.map((c) => c.path).sort(), ["src/a.ts", "src/b.ts"]);
  const hashed = await G.hashWorkingFiles(repo, ["src/a.ts"]);
  const aChange = changes.find((c) => c.path === "src/a.ts")!;
  eq(hashed.get("src/a.ts"), aChange.newBlob, "hash-object of the working file equals the snapshot blob");
});

Deno.test("worktree checkpoint records worker edits, then is a no-op", async () => {
  const wt = `${scratch}/wt1`;
  await G.worktreeAdd(repo, wt, "dsh/unit/wt1", head);
  try {
    eq(await sh(["rev-parse", "HEAD"], wt), head);
    Deno.writeTextFileSync(`${wt}/src/a.ts`, "export const a = 3;\n");
    const sha = await G.checkpoint(wt, "worker edit", []);
    ok(sha && sha !== head, "checkpoint made a commit");
    const changes = await G.rawDiff(repo, head, sha!);
    eq(changes.map((c) => c.path), ["src/a.ts"]);
    eq(await G.checkpoint(wt, "nothing new", []), null, "a second checkpoint with no edits is a no-op");
  } finally {
    await sh(["worktree", "remove", "--force", wt], repo).catch(() => {});
  }
});

Deno.test("dispatch rejects invalid input before spawning anything", async () => {
  const one = { id: "t1", prompt: "do a thing" };
  await throws(() => H.dispatch({ repo, tasks: [] }), /at least one task/);
  await throws(() => H.dispatch({ repo, tasks: [{ ...one, id: "../evil" }] }), /Bad task id/);
  await throws(() => H.dispatch({ repo, tasks: [one, one] }), /Duplicate task id/);
  await throws(() => H.dispatch({ repo, tasks: [one], effort: "turbo" }), /effort must be one of/);
  await throws(() => H.dispatch({ repo, tasks: [one], sandbox: "maybe" }), /sandbox must be "on" or "off"/);
  await throws(() => H.dispatch({ repo, tasks: [{ ...one, sandbox: "disabled" }] }), /sandbox must be "on" or "off"/);
  await throws(() => H.dispatch({ repo, tasks: [{ id: "t1", prompt: "  " }] }), /has no prompt/);
  await throws(() => H.dispatch({ repo, tasks: [one], timeoutMin: 0 }), /timeoutMin must be a positive/);
  await throws(() => H.dispatch({ repo, tasks: [one], timeoutMin: -5 }), /timeoutMin must be a positive/);
  await throws(() => H.dispatch({ repo, tasks: [one], maxParallel: 0 }), /maxParallel must be a positive/);
});

Deno.test("preview and dispatch agree on task shape, scope and parallelism before launching", async () => {
  const one = { id: "t1", prompt: "work", engine: "codex" };
  for (const [bad, reason] of [
    [{ tasks: [null] }, /task must be an object/i],
    [{ tasks: [{ ...one, files: ["../no"] }] }, /repository-relative/],
    [{ tasks: [{ ...one, files: Array(65).fill("a") }] }, /64/],
    [{ tasks: [{ ...one, dependsOn: "one" }] }, /dependsOn/],
    [{ tasks: [one], maxParallel: 1.5 }, /maxParallel/],
    [{ tasks: [one], maxParallel: "4" }, /maxParallel/],
  ] as const) {
    const input = { ...bad, repo, engine: "unavailable" } as unknown as Parameters<typeof H.dispatch>[0];
    throwsSync(() => H.plan(input), reason);
    await throws(() => H.dispatch(input), reason);
  }
  // A plan does not need prompts.
  eq(H.plan({ tasks: [{ id: "ok", engine: "codex" }] } as Parameters<typeof H.plan>[0]).start, ["ok"]);
});

Deno.test("worker model resolution across engines", () => {
  eq(U.resolveWorkerModel("dsh"), "deepseek-flash");
  eq(U.resolveWorkerModel("dsh", "flash"), "deepseek-flash");
  eq(U.resolveWorkerModel("dsh", "pro"), "deepseek-v4-pro");
  eq(U.resolveWorkerModel("dsh", "deepseek-v4-pro[1m]"), "deepseek-v4-pro");
  eq(U.resolveWorkerModel("dsh", "deepseek:pro"), "deepseek-v4-pro");
  eq(U.resolveWorkerModel("dsh", "claude:flash"), "deepseek-flash");
  eq(U.resolveWorkerModel("claude", "flash"), "deepseek-flash[1m]");
  eq(U.resolveWorkerModel("claude", "pro"), "deepseek-v4-pro[1m]");
  eq(U.resolveWorkerModel("claude", "deepseek-chat"), "deepseek-chat");
  eq(U.resolveWorkerModel("muse"), "muse-ember-1.1");
  eq(U.resolveWorkerModel("muse", "spark"), "muse-spark-1.3");
  eq(U.resolveWorkerModel("muse", "spark-1.2"), "muse-spark-1.2");
  eq(U.resolveWorkerModel("muse", "spark-contributor"), "muse-spark-1.3-contributor");
  eq(U.resolveWorkerModel("muse", "spark-1.2-contributor"), "muse-spark-1.2-contributor");
  eq(U.resolveWorkerModel("muse", "ember-1.0"), "muse-ember-1.0");
  eq(U.resolveWorkerModel("muse", "wonder"), "muse-wonder-1.0");
  eq(U.resolveWorkerModel("muse", "muse:muse-wonder-1.0"), "muse-wonder-1.0");
  throwsSync(() => U.resolveWorkerModel("muse", "flash"), /is a DeepSeek model/);
  throwsSync(() => U.resolveWorkerModel("muse", "deepseek-v4-pro"), /is a DeepSeek model/);
  throwsSync(() => U.resolveWorkerModel("dsh", "spark"), /is a Muse model/);
  throwsSync(() => U.resolveWorkerModel("claude", "muse-ember-1.1"), /is a Muse model/);
  throwsSync(() => U.resolveWorkerModel("muse", "deepseek:spark"), /targets deepseek models/);
  throwsSync(() => U.resolveWorkerModel("dsh", "muse:wonder"), /targets muse models/);
  throwsSync(() => U.resolveWorkerModel("muse", "gpt-whatever"), /Unknown Muse model/);
});

Deno.test("engine registry: builtin ids, lookup and families", () => {
  eq(
    E.BUILTIN_ENGINES.map((e) => e.id).sort(),
    ["antigravity", "antigravity-acp", "claude", "claude-acp", "codex", "cursor-acp", "cursor-cloud", "devin-acp", "devin-cloud",
      "dsh", "dsh-acp", "gemini", "grok-acp", "kimi", "kimi-acp", "minimax", "minimax-acp", "muse", "muse-acp",
      "opencode", "opencode-acp", "qoder", "qoder-acp", "stepfun", "stepfun-acp", "zcode", "zcode-acp"],
  );
  eq(E.getEngine("codex")?.label, "Codex CLI");
  eq(E.getEngine("nope"), undefined);
  ok(E.isKnownEngine("codex"));
  ok(!E.isKnownEngine("nope"));
  eq(E.familyOf("dsh"), "deepseek");
  eq(E.familyOf("claude"), "deepseek");
  eq(E.familyOf("muse"), "muse");
  eq(E.familyOf("codex"), "other");
});

Deno.test("engine model resolution via resolveEngineModel", () => {
  // Generic engines: pass-through, declared-qualifier stripping, foreign-qualifier rejection.
  eq(E.resolveEngineModel("codex", "gpt-5-codex"), "gpt-5-codex");
  eq(E.resolveEngineModel("codex", "openai:gpt-5"), "gpt-5");
  eq(E.resolveEngineModel("codex", ""), "", "empty spec means the CLI's own default");
  throwsSync(() => E.resolveEngineModel("codex", "deepseek:pro"), /targets engine/);
  eq(E.resolveEngineModel("kimi", "moonshot:kimi-k2"), "kimi-k2");
  eq(E.resolveEngineModel("qoder", "qoder:fast"), "fast");
  eq(E.resolveEngineModel("qoder-acp", ""), Deno.env.get("DS_WORKERS_QODER_MODEL")?.trim() ?? "");
  throwsSync(() => E.resolveEngineModel("qoder", "deepseek:pro"), /targets engine/);
  eq(E.resolveEngineModel("opencode", "anthropic/claude-sonnet-4-5"), "anthropic/claude-sonnet-4-5", "provider/model ids stay whole");
  // claude-api: the spec default and its case-insensitive aliases.
  eq(E.resolveEngineModel("minimax", ""), "MiniMax-M2.5");
  eq(E.resolveEngineModel("minimax", "m2.1"), "MiniMax-M2.1");
  eq(E.resolveEngineModel("minimax", "minimax:MiniMax-M2"), "MiniMax-M2");
  throwsSync(() => E.resolveEngineModel("bogus", "x"), /Unknown engine/);
  // Legacy engines delegate to resolveWorkerModel unchanged.
  eq(E.resolveEngineModel("muse", "ember"), "muse-ember-1.1");
  eq(E.resolveEngineModel("dsh", "flash"), "deepseek-flash");
});

Deno.test("engine effort values per engine spec", () => {
  const codex = E.getEngine("codex")!;
  eq(E.engineEffortValue(codex, "max"), "xhigh");
  eq(E.engineEffortValue(codex, "none"), "minimal");
  eq(E.engineEffortValue(codex, "high"), "high");
  eq(E.engineEffortValue(E.getEngine("gemini")!, "high"), null, "gemini takes no effort flag");
  eq(E.engineEffortValue(E.getEngine("zcode")!, "high"), null, "zcode takes no effort flag");
});

Deno.test("engine registry: custom engines from DS_WORKERS_CUSTOM_ENGINES", () => {
  const saved = Deno.env.get("DS_WORKERS_CUSTOM_ENGINES");
  const spec = (over: Record<string, unknown>) =>
    JSON.stringify([{ id: "aiderx", label: "AiderX", kind: "generic", bin: "aiderx", promptDelivery: "arg", eventFormat: "plain", ...over }]);
  try {
    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", spec({}));
    const found = E.getEngine("aiderx");
    ok(found, "custom engine is registered");
    eq(found!.custom, true);
    ok(E.isKnownEngine("aiderx"));
    ok(E.customEngines().some((c) => c.id === "aiderx"));
    eq(E.resolveEngineModel("aiderx", "some-model"), "some-model");
    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", spec({ eventFormat: "stepfun" }));
    eq(E.getEngine("aiderx")?.eventFormat, "stepfun");
    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", spec({ id: "codex" }));
    throwsSync(() => E.customEngines(), /collides/);
    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", spec({ id: "badx", kind: "weird" }));
    throwsSync(() => E.customEngines(), /kind must be/);
  } finally {
    // The custom-engine cache is keyed by the raw env value, so deleting the env reads clean again.
    Deno.env.delete("DS_WORKERS_CUSTOM_ENGINES");
    if (saved !== undefined) Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", saved);
  }
  if (saved === undefined) eq(E.customEngines(), []);
});

Deno.test("present engines: every builtin reported with an availability flag", () => {
  const present = E.presentEngines();
  for (const spec of E.BUILTIN_ENGINES) {
    const row = present.find((p) => p.id === spec.id);
    ok(row, `presentEngines includes ${spec.id}`);
    eq(typeof row!.available, "boolean", `${spec.id} availability is a boolean`);
  }
  const codex = present.find((p) => p.id === "codex")!;
  ok(codex.path === undefined || typeof codex.path === "string", "codex path is a string or absent (machine-dependent)");
});

Deno.test("effort tiers map onto each engine", () => {
  eq(U.engineFamily("muse"), "muse");
  eq(U.engineFamily("dsh"), "deepseek");
  eq(U.engineFamily("claude"), "deepseek");
  eq(U.dshEffort("none"), "off");
  eq(U.dshEffort("minimal"), "low");
  eq(U.dshEffort("medium"), "high");
  eq(U.dshEffort("ultra"), "max");
  eq(U.dshEffort("bogus"), "max");
  eq(U.claudeEffort("none"), "low");
  eq(U.claudeEffort("minimal"), "low");
  eq(U.claudeEffort("ultra"), "max");
  eq(U.claudeEffort("xhigh"), "xhigh");
  eq(U.museEffort("ultra"), "ultra");
  eq(U.museEffort("none"), "none");
  eq(U.museEffort("bogus"), "max");
});

Deno.test("sandbox setting resolves against the permission mode", () => {
  eq(U.sandboxOn("acceptEdits"), true);
  eq(U.sandboxOn("acceptEdits", "on"), true);
  eq(U.sandboxOn("acceptEdits", "off"), false);
  eq(U.sandboxOn("bypassPermissions"), false);
  eq(U.sandboxOn("bypassPermissions", "on"), true);
  eq(U.sandboxOn("bypassPermissions", "off"), false);
  eq(U.sandboxOn("bypassPermissions", null), false);
  eq(U.sandboxOn("acceptEdits", null), true);
  // Muse flag mapping: approvals always off headless; --yolo only for bypass + sandbox off.
  eq(H.museSandboxArgs({ permissionMode: "acceptEdits" }, {}), ["--disable-approval"]);
  eq(H.museSandboxArgs({ permissionMode: "acceptEdits" }, { sandbox: "on" }), ["--disable-approval"]);
  eq(H.museSandboxArgs({ permissionMode: "acceptEdits" }, { sandbox: "off" }), ["--disable-approval", "--disable-sandbox"]);
  eq(H.museSandboxArgs({ permissionMode: "bypassPermissions" }, {}), ["--yolo"]);
  eq(H.museSandboxArgs({ permissionMode: "bypassPermissions" }, { sandbox: "off" }), ["--yolo"]);
  eq(H.museSandboxArgs({ permissionMode: "bypassPermissions" }, { sandbox: "on" }), ["--disable-approval"]);
});

Deno.test("env defaults for engine, model and muse binary", () => {
  try {
    for (const e of ["dsh", "claude", "muse"] as const) {
      Deno.env.set("DS_WORKERS_ENGINE", e);
      eq(U.defaultEngine(), e);
    }
    Deno.env.set("DS_WORKERS_MODEL", " spark ");
    eq(U.envDefaultModel(), "spark");
    Deno.env.set("DS_WORKERS_EFFORT", "low");
    eq(U.envDefaultEffort(), "low");
    Deno.env.set("DS_WORKERS_SANDBOX", " OFF ");
    eq(U.envDefaultSandbox(), "off");
    Deno.env.set("DS_WORKERS_MUSE", "/somewhere/fake-muse");
    eq(U.findMuse(), "/somewhere/fake-muse");
    eq(U.findMuseOpt(), "/somewhere/fake-muse");
  } finally {
    Deno.env.delete("DS_WORKERS_ENGINE");
    Deno.env.delete("DS_WORKERS_MODEL");
    Deno.env.delete("DS_WORKERS_EFFORT");
    Deno.env.delete("DS_WORKERS_SANDBOX");
    Deno.env.delete("DS_WORKERS_MUSE");
  }
  eq(U.envDefaultModel(), undefined);
  eq(U.envDefaultEffort(), undefined);
  eq(U.envDefaultSandbox(), undefined);
});

Deno.test("muse event parsing (session, turns, tools, usage, terminal)", () => {
  type TTask = Parameters<typeof H.onMuseEvent>[0];
  type TAttempt = Parameters<typeof H.onMuseEvent>[1];
  const t = { id: "m1", worktree: "/wt", progress: { turns: 0, tools: 0 } } as unknown as TTask;
  const a: TAttempt = { n: 1, startedAt: Date.now() };
  const feed = (payload_type: string, payload: unknown, id = "sess-1") =>
    H.onMuseEvent(t, a, JSON.stringify({ payload_type, stream: { kind: "session", id }, payload }));
  feed("run.model.configured", { model_id: "muse-spark-1.3" });
  feed("task.lifecycle.proposed", { event: { task_kind: "model.meta.response" } });
  feed("task.lifecycle.proposed", { event: { task_kind: "reminder.agent.goal-reminder" } });
  feed("run.output.delta", { text: "reading " });
  feed("tool.result", {
    correlation_facts: { tool_name: "read_file", outcome: "success" },
    text: "Read text file `num.txt`.\n1|the-answer-is-42",
  });
  feed("run.usage", { models: [{ model: "muse-spark-1.3", input_tokens: 100, output_tokens: 20, cached_tokens: 30 }] });
  feed("run.terminal.completed", { terminal: "completed", text: "final answer" });
  eq(t.sessionId, "sess-1");
  eq(a.sessionId, "sess-1");
  eq(a.model, "muse-spark-1.3");
  eq(a.turns, 1, "only model.* proposals count as turns");
  eq(t.progress.tools, 1);
  ok(t.progress.last?.startsWith("read_file:"), t.progress.last);
  eq(a.usage, { input: 100, output: 20, cacheRead: 30 });
  feed("run.usage", { models: [
    { input_tokens: "101", output_tokens: "21", cached_tokens: "32" },
    { input_tokens: 9, output_tokens: 3, cached_tokens: "n/a" },
  ] });
  eq(a.usage, { input: 110, output: 24, cacheRead: 32 }, "numeric snapshots replace prior totals");
  eq(a.resultText, "final answer");
  eq(a.isError, false);
  eq(a.subtype, "completed");
  const a2: TAttempt = { n: 1, startedAt: Date.now() };
  H.onMuseEvent(t, a2, JSON.stringify({
    payload_type: "run.terminal.failed",
    stream: { kind: "session", id: "sess-1" },
    payload: { terminal: "failed", reason: "boom" },
  }));
  eq(a2.isError, true);
  eq(a2.subtype, "failed");
});

// The generic-engine parsers share onMuseEvent's (task, attempt, line) shape. They are looked
// up by name (not statically) because this worktree's harness.ts may predate the multi-engine
// core change; without the export each test fails loudly instead of passing empty.
type FakeTask = {
  id: string;
  worktree: string;
  sessionId?: string;
  progress: { turns: number; tools: number; last?: string; lastText?: string; at?: number };
};
type FakeAttempt = {
  n: number;
  startedAt: number;
  sessionId?: string;
  model?: string;
  resultText?: string;
  isError?: boolean;
  subtype?: string;
  turns?: number;
  usage?: { input: number; output: number; cacheRead: number };
};
type ParserFn = (t: FakeTask, a: FakeAttempt, line: string) => void;
function parser(name: string): ParserFn {
  const fn = (H as unknown as Record<string, unknown>)[name];
  if (typeof fn !== "function") {
    throw new Error(`harness.ts does not export ${name} yet (core multi-engine change not in this worktree)`);
  }
  return fn as ParserFn;
}
const fakeTask = (id: string): FakeTask => ({ id, worktree: "/wt", progress: { turns: 0, tools: 0 } });
const fakeAttempt = (): FakeAttempt => ({ n: 1, startedAt: Date.now() });

Deno.test("engine parsers: onPlainEvent tolerates garbage and JSON text lines", () => {
  const onPlainEvent = parser("onPlainEvent");
  const t = fakeTask("p1");
  const a = fakeAttempt();
  onPlainEvent(t, a, "plain hello from nowhere {{{");
  ok(t.progress.lastText?.includes("plain hello"), `garbage line became progress text, got ${JSON.stringify(t.progress.lastText)}`);
  onPlainEvent(t, a, JSON.stringify({ type: "text", text: "json text line", content: "json text line", message: "json text line" }));
  ok(t.progress.lastText?.includes("json text line"), t.progress.lastText);
  ok(a.resultText?.includes("json text line"), a.resultText);
});

Deno.test("engine parsers: onCodexEvent session, agent message and usage", () => {
  const onCodexEvent = parser("onCodexEvent");
  const t = fakeTask("cx1");
  const a = fakeAttempt();
  onCodexEvent(t, a, JSON.stringify({ type: "thread.started", thread_id: "thr-42", session_id: "thr-42" }));
  eq(t.sessionId, "thr-42");
  eq(a.sessionId, "thr-42");
  onCodexEvent(t, a, JSON.stringify({
    type: "item.completed",
    item: { id: "i1", type: "agent_message", text: "codex says hi", content: "codex says hi" },
  }));
  eq(a.resultText, "codex says hi");
  onCodexEvent(t, a, JSON.stringify({
    type: "turn.completed",
    usage: {
      input_tokens: 120, output_tokens: 30, cached_input_tokens: 12, cache_read_input_tokens: 12, cached_tokens: 12,
      inputTokens: 120, outputTokens: 30, cachedInputTokens: 12, cacheReadTokens: 12, cachedTokens: 12,
      input: 120, output: 30, cacheRead: 12,
    },
  }));
  eq(a.usage, { input: 120, output: 30, cacheRead: 12 });
});

Deno.test("engine parsers: onGeminiEvent result event completes the attempt text", () => {
  const onGeminiEvent = parser("onGeminiEvent");
  const t = fakeTask("gm1");
  const a = fakeAttempt();
  onGeminiEvent(t, a, JSON.stringify({
    type: "result", status: "success", response: "gemini done", text: "gemini done", result: "gemini done", content: "gemini done",
  }));
  eq(a.resultText, "gemini done");
  eq(a.isError, false);
});

Deno.test("dispatch rejects models from the other family", async () => {
  const one = { id: "m1", prompt: "do a thing" };
  await throws(() => H.dispatch({ repo, engine: "muse", tasks: [{ ...one, model: "flash" }] }), /is a DeepSeek model/);
  await throws(() => H.dispatch({ repo, engine: "muse", tasks: [{ ...one, model: "gpt-whatever" }] }), /Unknown Muse model/);
  await throws(() => H.dispatch({ repo, engine: "dsh", tasks: [{ ...one, model: "spark" }] }), /is a Muse model/);
  await throws(() => H.dispatch({ repo, engine: "claude", tasks: [{ ...one, model: "muse:wonder" }] }), /targets muse models/);
});

Deno.test("engine dispatch: mixed codex+gemini run, second wave, guards", async () => {
  // Needs the core multi-engine harness (per-task engine, exported parsers, depth guard).
  // Fail loudly without it instead of dispatching against the old fixed-per-run harness.
  for (const name of ["onCodexEvent", "onGeminiEvent", "onPlainEvent"]) parser(name);
  const dispatchAny = H.dispatch as unknown as (a: Record<string, unknown>) => Promise<string>;
  const savedEnv = {
    codex: Deno.env.get("DS_WORKERS_CODEX"),
    gemini: Deno.env.get("DS_WORKERS_GEMINI"),
    depth: Deno.env.get("DS_WORKERS_DEPTH"),
  };
  const restoreEnv = (name: string, v: string | undefined) => {
    if (v === undefined) Deno.env.delete(name);
    else Deno.env.set(name, v);
  };
  let runId = "";
  // A silent exit-0 stand-in binary ("/bin/true" does not exist on macOS).
  const fakeBin = `${scratch}/fake-cli.sh`;
  Deno.writeTextFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
  if (!U.IS_WIN) Deno.chmodSync(fakeBin, 0o755);
  Deno.env.set("DS_WORKERS_CODEX", fakeBin);
  Deno.env.set("DS_WORKERS_GEMINI", fakeBin);
  Deno.env.delete("DS_WORKERS_DEPTH");
  try {
    await throws(
      () => dispatchAny({ repo, tasks: [{ id: "badeng", engine: "bogus", prompt: "noop" }] }),
      /Unknown engine/,
    );
    await throws(
      () => dispatchAny({ repo, tasks: [{ id: "mixmodel", engine: "codex", model: "deepseek:pro", prompt: "noop" }] }),
      /targets engine/,
    );
    Deno.env.set("DS_WORKERS_DEPTH", "3");
    await throws(
      () => dispatchAny({ repo, tasks: [{ id: "deep1", engine: "codex", prompt: "noop" }] }),
      /depth/i,
    );
    Deno.env.delete("DS_WORKERS_DEPTH");

    // The fake CLI exits 0 and says nothing, so the run completes on the exit code alone.
    const started = await dispatchAny({
      repo,
      tasks: [
        { id: "cx1", engine: "codex", prompt: "noop" },
        { id: "gm1", engine: "gemini", prompt: "noop" },
      ],
    });
    runId = started.match(/run (\S+);/)![1];
    const w = await H.wait({ runId, timeoutSec: 60 });
    ok(w.includes("have finished"), w);
    const stateOf = (id: string) =>
      H.panelSnapshot().runs.find((r) => r.id === runId)!.tasks.find((t) => t.id === id)!.state;
    eq(stateOf("cx1"), "done", "codex task in a mixed run finishes");
    eq(stateOf("gm1"), "done", "gemini task in a mixed run finishes");
    const savedRun = JSON.parse(Deno.readTextFileSync(U.join(U.STATE_HOME, "runs", runId, "run.json"))) as {
      tasks: { id: string; engine: string }[];
    };
    eq(savedRun.tasks.find((t) => t.id === "cx1")!.engine, "codex", "per-task engine persisted");
    eq(savedRun.tasks.find((t) => t.id === "gm1")!.engine, "gemini", "per-task engine persisted");

    // A second wave may add tasks of either engine: the run is not locked to one engine.
    await dispatchAny({ repo, runId, tasks: [{ id: "cx2", engine: "codex", prompt: "noop" }] });
    ok((await H.wait({ runId, timeoutSec: 60 })).includes("have finished"));
    eq(stateOf("cx2"), "done", "second-wave codex task finishes");
  } finally {
    restoreEnv("DS_WORKERS_CODEX", savedEnv.codex);
    restoreEnv("DS_WORKERS_GEMINI", savedEnv.gemini);
    restoreEnv("DS_WORKERS_DEPTH", savedEnv.depth);
    if (runId) await H.cleanup({ runId }).catch(() => {});
  }
});

Deno.test({
  name: "muse engine runs a fake muse binary and lands new files",
  fn: async () => {
    const script = `${scratch}/fake-muse.sh`;
    Deno.writeTextFileSync(script, `#!/bin/sh
prompt_file=""
workspace=""
model=""
effort=""
sandbox="on"
session="fresh"
while [ $# -gt 0 ]; do
  case "$1" in
    --prompt-file) prompt_file="$2"; shift 2;;
    --workspace) workspace="$2"; shift 2;;
    --model) model="$2"; shift 2;;
    --reasoning-effort) effort="$2"; shift 2;;
    --disable-sandbox) sandbox="off"; shift;;
    --session-id) session="$2"; shift 2;;
    *) shift;;
  esac
done
cat "$prompt_file" > "$workspace/prompt-seen.txt"
mkdir -p "$workspace/src"
printf 'export const made = true;\\n' > "$workspace/src/made.ts"
printf 'root marker\\n' > "$workspace/marker.txt"
mkdir -p "$workspace/new"
printf 'nested marker\\n' > "$workspace/new/marker.txt"
emit() { printf '%s\\n' "$1"; }
emit '{"payload_type":"run.model.configured","stream":{"kind":"session","id":"fake-session-1"},"payload":{"model_id":"muse-spark-1.3"}}'
emit '{"payload_type":"task.lifecycle.proposed","stream":{"kind":"session","id":"fake-session-1"},"payload":{"event":{"task_kind":"model.meta.response"}}}'
printf '{"payload_type":"run.output.delta","payload":{"text":"settings: %s %s %s %s"}}\\n' "$model" "$effort" "$session" "$sandbox"
emit '{"payload_type":"run.output.delta","stream":{"kind":"session","id":"fake-session-1"},"payload":{"text":"fake report"}}'
emit '{"payload_type":"tool.result","stream":{"kind":"session","id":"fake-session-1"},"payload":{"correlation_facts":{"tool_name":"write_file","outcome":"success"},"text":"wrote src/made.ts"}}'
emit '{"payload_type":"run.usage","stream":{"kind":"session","id":"fake-session-1"},"payload":{"models":[{"model":"muse-spark-1.3","input_tokens":100,"output_tokens":20,"cached_tokens":30}]}}'
emit '{"payload_type":"run.terminal.completed","stream":{"kind":"session","id":"fake-session-1"},"payload":{"terminal":"completed","text":"fake report done"}}'
`);
    if (!U.IS_WIN) Deno.chmodSync(script, 0o755);
    const savedKey = Deno.env.get("DEEPSEEK_API_KEY");
    const P = await import("../server/panel.ts");
    Deno.env.set("DS_WORKERS_MUSE", script);
    Deno.env.set("DS_WORKERS_MODEL", "spark");
    Deno.env.set("DS_WORKERS_EFFORT", "low");
    Deno.env.delete("DEEPSEEK_API_KEY"); // muse workers must not need a DeepSeek key
    try {
      const d = await H.dispatch({
        repo,
        engine: "muse",
        verify: "test -f src/made.ts && test -f marker.txt && test -f new/marker.txt",
        tasks: [{
          id: "fakemuse", title: "fake", prompt: "Create src/made.ts exporting made=true.",
          files: ["src/made.ts", "marker.txt", "new/marker.txt"],
        }],
      });
      const runId = d.match(/run (\S+);/)![1];
      const w = await H.wait({ runId, timeoutSec: 30 });
      ok(w.includes("have finished"), w);
      const res = await H.result({ runId, taskIds: ["fakemuse"], includeDiff: false });
      ok(res.includes("fake report done"), res);
      ok(res.includes("src/made.ts"), res);
      ok(res.includes("fake-session-1"), res);
      const saved = JSON.parse(Deno.readTextFileSync(U.join(U.STATE_HOME, "runs", runId, "run.json"))) as {
        tasks: { model: string; effort: string }[];
      };
      eq(saved.tasks[0].model, "muse-spark-1.3", "env default model resolved to the catalog id");
      eq(saved.tasks[0].effort, "low", "env default effort applied");
      const promptSeen = Deno.readTextFileSync(U.join(U.STATE_HOME, "runs", runId, "fakemuse.prompt.txt"));
      ok(promptSeen.startsWith("You are worker"), "worker rules are prepended to the muse prompt file");
      ok(promptSeen.includes("Create src/made.ts"), "task prompt present in the prompt file");

      const panel = (await P.ensurePanel({ port: 0, open: false }))!;
      const endpoint = `${panel.baseUrl}api/runs/${runId}/tasks/fakemuse/settings`;
      const saveSettings = (model: string, effort: string, origin = new URL(panel.baseUrl).origin, sandbox?: string) =>
        fetch(endpoint, {
          method: "PUT",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify(sandbox === undefined ? { model, effort } : { model, effort, sandbox }),
        });
      for (const [response, expected] of [
        [await saveSettings("ember", "high", "https://another-origin.example"), 403],
        [await saveSettings("deepseek-v4-pro", "high"), 400],
        [await saveSettings("ember", "invalid"), 400],
        [await saveSettings("ember", "high", undefined, "maybe"), 400],
      ] as const) {
        eq(response.status, expected);
        await response.json();
      }
      const submitted = await saveSettings("ember", "high", undefined, "off");
      eq(submitted.status, 200);
      eq(await submitted.json(), { settings: { model: "muse-ember-1.1", effort: "high", sandbox: "off" } });
      const pending = H.panelSnapshot().runs.find((item) => item.id === runId)!.tasks[0];
      eq(pending.model, "muse-spark-1.3", "saving does not alter the completed attempt");
      eq(pending.sandbox, "default", "completed attempt keeps following the permission mode");
      eq(pending.nextSettings, { model: "muse-ember-1.1", effort: "high", sandbox: "off" });
      const retry = await H.retry({ runId, taskId: "fakemuse", feedback: "Test the selected settings." });
      ok(retry.includes("fresh session"), retry);
      ok((await H.wait({ runId, timeoutSec: 30 })).includes("have finished"));
      const updated = H.panelSnapshot().runs.find((item) => item.id === runId)!.tasks[0];
      eq([updated.model, updated.effort, updated.state, updated.nextSettings], ["muse-ember-1.1", "high", "done", undefined]);
      eq(updated.sandbox, "off", "panel sandbox applied on retry");
      const log = Deno.readTextFileSync(U.join(U.STATE_HOME, "runs", runId, "fakemuse.jsonl"));
      ok(log.includes("settings: muse-ember-1.1 high fresh off"), "fake CLI received the selected model, effort, a fresh session and --disable-sandbox");

      await H.integrate({ runId });
      const dryRun = await H.land({ runId, dryRun: true });
      ok(dryRun.includes("A marker.txt") && dryRun.includes("A new/marker.txt"), dryRun);
      ok(!U.exists(`${repo}/marker.txt`) && !U.exists(`${repo}/new`), "dry run leaves the working tree alone");
      await H.land({ runId });
      eq(Deno.readTextFileSync(`${repo}/marker.txt`), "root marker\n");
      eq(Deno.readTextFileSync(`${repo}/new/marker.txt`), "nested marker\n");
      eq(Deno.readTextFileSync(`${repo}/src/made.ts`), "export const made = true;\n");
      eq(await sh(["rev-parse", "HEAD"], repo), head, "landing leaves HEAD unchanged");
      await H.cleanup({ runId, deleteLogs: true });
    } finally {
      await P.shutdownPanel();
      Deno.env.delete("DS_WORKERS_MUSE");
      Deno.env.delete("DS_WORKERS_MODEL");
      Deno.env.delete("DS_WORKERS_EFFORT");
      if (savedKey !== undefined) Deno.env.set("DEEPSEEK_API_KEY", savedKey);
    }
  },
});

Deno.test("host plugin manifests stay parseable and version-aligned", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const read = (rel: string) => Deno.readTextFileSync(`${root}/${rel}`);
  const pkg = JSON.parse(read("package.json")) as { version: string };
  const step = JSON.parse(read("step.plugin.json"));
  eq(step.version, pkg.version, "Step Code plugin version");
  eq(step.id, "deepseek-harness");
  eq(step.skills, ["skills"]);
  eq(step.mcpServers.harness.cwd, ".");
  const claude = JSON.parse(read(".claude-plugin/plugin.json")) as { version: string };
  const qoder = JSON.parse(read(".qoder-plugin/plugin.json"));
  eq(qoder.version, pkg.version, "Qoder plugin version");
  eq(qoder.name, "deepseek-harness");
  eq(qoder.mcpServers, "./.qoder-plugin/mcp.json");
  const qoderServer = JSON.parse(read(qoder.mcpServers)).mcpServers.harness;
  ok(qoderServer.timeout >= 3600000, "Qoder MCP must outlast a 3600s wait");
  eq(qoderServer.args.at(-1), "${QODER_PLUGIN_ROOT}/server/main.ts");
  const antigravity = JSON.parse(read(".antigravity-plugin/plugin.json")) as { version: string };
  const codex = JSON.parse(read(".codex-plugin/plugin.json")) as { version: string; skills: string; mcpServers: string };
  const marketplace = JSON.parse(read(".agents/plugins/marketplace.json")) as {
    plugins: { name: string; version: string; source: { source: string; path: string } }[];
  };
  const codexMcp = JSON.parse(read(".codex-plugin/mcp.json")) as {
    mcpServers: { harness: { command: string; cwd: string; tool_timeout_sec: number; default_tools_approval_mode: string } };
  };
  eq(claude.version, pkg.version, "claude plugin version");
  eq(antigravity.version, pkg.version, "antigravity plugin version");
  eq(codex.version, pkg.version, "codex plugin version");
  eq(marketplace.plugins[0].version, pkg.version, "codex marketplace version");
  eq(marketplace.plugins[0].source.path, "./");
  eq(codex.skills, "./skills/");
  ok(read("server/main.ts").includes(`const VERSION = "${pkg.version}"`), "server VERSION matches package.json");
  ok(read("server/math-engine.ts").includes(`version: "${pkg.version}"`), "math-engine clientInfo version matches package.json");
  const mm = pkg.version.split(".").slice(0, 2).join(".");
  ok(read("server/studio/index.html").includes(`Worker Orchestrator ${mm}`), "studio footer version matches package.json");
  const srv = codexMcp.mcpServers.harness;
  eq(srv.command, "deno");
  eq(srv.cwd, ".");
  ok(srv.tool_timeout_sec >= 3600, "codex tool timeout must outlast a 3600s wait");
  ok(typeof srv.default_tools_approval_mode === "string" && srv.default_tools_approval_mode.length > 0);
});

Deno.test("panel snapshot maps worker states to work/rest phases", () => {
  const runId = "panelrun1";
  const dir = U.join(U.STATE_HOME, "runs", runId);
  U.ensureDir(dir);
  const now = Date.now();
  const task = (over: Record<string, unknown>) => ({
    id: "t", title: "t", prompt: "p", files: [], engine: "muse", model: "muse-ember-1.1", effort: "max",
    timeoutMin: 30, branch: `dsh/${runId}/t`, worktree: "/wt", baseSha: head, attempts: [],
    progress: { turns: 0, tools: 0 }, ...over,
  });
  Deno.writeTextFileSync(U.join(dir, "run.json"), JSON.stringify({
    id: runId, repo: "/some/repo/demo", createdAt: now, baseSha: head, baseLabel: "HEAD",
    link: [], allowedTools: [], permissionMode: "acceptEdits", maxParallel: 6, engine: "muse",
    tasks: [
      task({ id: "queued1", title: "waiting", state: "queued" }),
      task({
        id: "running1", title: "busy", state: "running",
        attempts: [{ n: 1, startedAt: now - 5000 }],
        progress: { turns: 3, tools: 7, last: "Edit src/a.ts", lastText: "working on it" },
      }),
      task({
        id: "done1", title: "finished", state: "done", verify: "deno test",
        attempts: [{ n: 1, startedAt: now - 9000, endedAt: now - 4000, turns: 5 }],
        progress: { turns: 5, tools: 9 }, changed: ["src/a.ts"],
        verifyResult: { ok: true, code: 0, ms: 10, tail: "", file: "f", command: "deno test" },
      }),
      task({
        id: "failed1", title: "broken", state: "failed", error: "boom\nsecond line",
        attempts: [{ n: 1, startedAt: now - 3000, endedAt: now - 1000 }],
        progress: { turns: 1, tools: 2 },
      }),
    ],
  }));
  try {
    const snap = H.panelSnapshot();
    const run = snap.runs.find((r) => r.id === runId)!;
    ok(run, "fixture run present in snapshot");
    eq(run.engineLabel, "Muse Code");
    eq(run.counts, { working: 1, resting: 1, done: 1, failed: 1 });
    const byId = Object.fromEntries(run.tasks.map((t) => [t.id, t]));
    eq(byId.queued1.phase, "resting");
    eq(byId.queued1.phaseLabel, "休息待命");
    eq(byId.running1.phase, "working");
    eq(byId.running1.phaseLabel, "工作中");
    eq(byId.running1.now, "Edit src/a.ts");
    eq(byId.running1.turns, 3);
    eq(byId.running1.tools, 7);
    eq(byId.done1.phase, "done");
    eq(byId.done1.verify, "passed");
    eq(byId.done1.changed, 1);
    eq(byId.failed1.phase, "failed");
    eq(byId.failed1.error, "boom");
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("panel defaults to port 37421 when the port variable is unset or blank", async () => {
  const P = await import("../server/panel.ts");
  const savedPort = Deno.env.get("DS_WORKERS_PANEL_PORT");
  try {
    Deno.env.delete("DS_WORKERS_PANEL_PORT");
    eq((await P.ensurePanel({ open: false }))?.port, 37421, "unset port");
    await P.shutdownPanel();
    Deno.env.set("DS_WORKERS_PANEL_PORT", "  ");
    eq((await P.ensurePanel({ open: false }))?.port, 37421, "blank port");
    await P.shutdownPanel();
    Deno.env.set("DS_WORKERS_PANEL_PORT", "0");
    const info = await P.ensurePanel({ open: false });
    ok(info && info.port > 0 && !info.existed, "explicit zero starts on an available port");
  } finally {
    await P.shutdownPanel();
    if (savedPort === undefined) Deno.env.delete("DS_WORKERS_PANEL_PORT");
    else Deno.env.set("DS_WORKERS_PANEL_PORT", savedPort);
  }
});

Deno.test("panel http serves the board page and status json", async () => {
  const P = await import("../server/panel.ts");
  const runId = "panelrun2";
  const dir = U.join(U.STATE_HOME, "runs", runId);
  U.ensureDir(dir);
  Deno.writeTextFileSync(U.join(dir, "run.json"), JSON.stringify({
    id: runId, repo: "/some/repo/demo", createdAt: Date.now(), baseSha: head, baseLabel: "HEAD",
    link: [], allowedTools: [], permissionMode: "acceptEdits", maxParallel: 6, engine: "dsh",
    tasks: [{
      id: "w1", title: "panel task", prompt: "p", files: [], engine: "dsh", model: "deepseek-flash",
      effort: "max", timeoutMin: 30, branch: "b", worktree: "/wt", baseSha: head, state: "running",
      attempts: [{ n: 1, startedAt: Date.now() - 2000 }], progress: { turns: 2, tools: 4, last: "running tests" },
    }],
  }));
  try {
    const info = await P.ensurePanel({ port: 0, open: false });
    ok(info && info.port > 0, "panel bound an ephemeral port");
    const page = await (await fetch(info!.baseUrl)).text();
    ok(page.includes("调度与工人"), "board page carries the project name");
    ok(page.includes("/api/status"), "board page polls the status endpoint");
    const status = await (await fetch(`${info!.baseUrl}api/status`)).json() as {
      runs: { id: string; tasks: { id: string; phase: string }[] }[];
    };
    const run = status.runs.find((r) => r.id === runId);
    ok(run, "status json contains the fixture run");
    eq(run!.tasks[0].phase, "working");
    const notFound = await fetch(`${info!.baseUrl}nope`);
    eq(notFound.status, 404);
  } finally {
    await P.shutdownPanel();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("remote URL normalization handles ssh, scp, credentials and case", () => {
  eq(G.normalizeRemoteUrl("git@github.com:Owner/Repo.git"), "https://github.com/Owner/Repo");
  eq(G.normalizeRemoteUrl("ssh://git@github.com:22/Owner/Repo.git/"), "https://github.com/Owner/Repo");
  eq(G.normalizeRemoteUrl("https://user:pass@GitHub.com/Owner/Repo/"), "https://github.com/Owner/Repo");
});

Deno.test("onCodexEvent and onMuseEvent distinguish transient errors from terminal failures", () => {
  const codex = parser("onCodexEvent");
  const ct = fakeTask("cx");
  const ca = fakeAttempt();
  codex(ct, ca, JSON.stringify({ type: "error", message: "Reconnecting... 1/5" }));
  eq(ca.isError, true);
  codex(ct, ca, JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }));
  eq(ca.isError, false, "completed turn clears transient reconnect error");
  const ca2 = fakeAttempt();
  codex(ct, ca2, JSON.stringify({ type: "turn.failed", error: { message: "boom" } }));
  codex(ct, ca2, JSON.stringify({ type: "turn.completed" }));
  eq(ca2.isError, true, "explicit turn.failed stays failed");

  const muse = parser("onMuseEvent");
  const mt = fakeTask("mu");
  const ma = fakeAttempt();
  muse(mt, ma, JSON.stringify({ payload_type: "tool.error.recovered", payload: { text: "retried" } }));
  eq(ma.isError, undefined, "recovered non-terminal event must not fail attempt");
  muse(mt, ma, JSON.stringify({ payload_type: "run.terminal.failed", payload: { text: "fatal" } }));
  eq(ma.isError, true);
});

Deno.test("customEngines supports single object JSON, reloads edited files and validates arg arrays", async () => {
  const saved = Deno.env.get("DS_WORKERS_CUSTOM_ENGINES");
  const dir = Deno.makeTempDirSync({ prefix: "custom-eng-" });
  const cfg = U.join(dir, "engines.json");
  try {
    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", JSON.stringify({
      id: "solo-custom",
      label: "Solo",
      kind: "generic",
      bin: "echo",
      promptDelivery: "stdin",
    }));
    eq(E.getEngine("solo-custom")?.label, "Solo");

    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", JSON.stringify({
      id: "bad-args",
      label: "Bad",
      kind: "generic",
      bin: "echo",
      promptDelivery: "stdin",
      prefixArgs: "not-an-array",
    }));
    await throws(() => Promise.resolve().then(() => E.customEngines()), /prefixArgs/);

    Deno.writeTextFileSync(cfg, JSON.stringify([{
      id: "file-custom",
      label: "First",
      kind: "generic",
      bin: "echo",
      promptDelivery: "stdin",
    }]));
    Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", cfg);
    eq(E.getEngine("file-custom")?.label, "First");

    // Change both content and size so mtime/size cache key refreshes even on coarse FS clocks.
    Deno.writeTextFileSync(cfg, JSON.stringify([{
      id: "file-custom",
      label: "Second Label Updated",
      kind: "generic",
      bin: "echo",
      promptDelivery: "stdin",
    }]));
    eq(E.getEngine("file-custom")?.label, "Second Label Updated");
  } finally {
    if (saved === undefined) Deno.env.delete("DS_WORKERS_CUSTOM_ENGINES");
    else Deno.env.set("DS_WORKERS_CUSTOM_ENGINES", saved);
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("dispatch rejects unsafe file scopes and exec caps output while draining", async () => {
  for (const bad of ["../outside", "/etc/passwd", ".git/config", "src/../../x"]) {
    let err = "";
    try {
      await H.dispatch({ repo, tasks: [{ id: "t1", prompt: "go", files: [bad] }] });
    } catch (e) {
      err = (e as Error).message;
    }
    ok(/repository-relative/.test(err), `expected scope rejection for ${bad}, got: ${err}`);
  }
  const big = await U.exec(
    Deno.execPath(),
    ["eval", "console.log('A'.repeat(4000)); console.log('TAIL_MARKER');"],
    { maxOutputBytes: 512 },
  );
  eq(big.code, 0);
  ok(big.stdout.includes("output truncated"), "truncation marker present");
  ok(big.stdout.includes("TAIL_MARKER"), "tail preserved");
});

Deno.test("panel recovers from bind conflict and sets security headers", async () => {
  const P = await import("../server/panel.ts");
  const busy = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, () => new Response("busy"));
  try {
    const own = await P.ensurePanel({ port: busy.addr.port, open: false });
    ok(own && !own.existed && own.port !== busy.addr.port, "another program's page is never offered as the panel");
    ok((await (await fetch(own!.baseUrl)).text()).includes("调度与工人"));
    await P.shutdownPanel();
    const studio = await P.openStudio(false);
    ok(studio.url.includes("/studio#session="), "openStudio recovers on ephemeral port");
    const htmlResp = await fetch(new URL("/", studio.url));
    // Finish the response before graceful shutdown waits for the connection.
    await htmlResp.arrayBuffer();
    eq(htmlResp.headers.get("x-content-type-options"), "nosniff");
    ok((htmlResp.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
  } finally {
    await P.shutdownPanel();
    await busy.shutdown();
  }
});

Deno.test("land creates missing parent directories for .harness-incoming and keeps partial runs unlanded", async () => {
  const tmp = Deno.makeTempDirSync({ prefix: "land-partial-" });
  const r = U.join(tmp, "repo");
  const home = U.join(tmp, "home");
  Deno.mkdirSync(r);
  Deno.mkdirSync(home);
  try {
    await sh(["init", "-q"], r);
    await sh(["config", "core.autocrlf", "false"], r);
    Deno.mkdirSync(U.join(r, "nested"));
    Deno.writeTextFileSync(U.join(r, "nested", "file.txt"), "base\n");
    await sh(["add", "-A"], r);
    await G.git(r, ["commit", "-qm", "init"], { env: G.IDENTITY });
    const script = `
      const H = await import(${JSON.stringify(new URL("../server/harness.ts", import.meta.url).href)});
      const repo = ${JSON.stringify(r)};
      const started = await H.dispatch({
        repo,
        workflow: "advisory",
        tasks: [{ id: "edit", prompt: "update nested file", files: ["nested/file.txt"] }],
      });
      const runId = started.match(/run (\\S+);/)[1];
      const waited = await H.wait({ runId, timeoutSec: 20 });
      if (!/have finished/.test(waited)) throw new Error("wait failed: " + waited);
      Deno.removeSync(repo + "/nested", { recursive: true });
      const landed = await H.land({ runId, source: "edit" });
      if (!landed.includes("Partially landed")) throw new Error("expected partial land: " + landed);
      if (!Deno.statSync(repo + "/nested/file.txt.harness-incoming").isFile) throw new Error("missing incoming copy");
      let cleanupBlocked = false;
      try { await H.cleanup({ runId }); } catch (e) { cleanupBlocked = /not landed/i.test(e.message); }
      if (!cleanupBlocked) throw new Error("cleanup should refuse deleting partially landed task");
      await H.cleanup({ runId, force: true, deleteLogs: true });
      console.log("PARTIAL_LAND_OK");
    `;
    const engine = JSON.stringify([{
      id: "writer",
      label: "Writer",
      kind: "generic",
      bin: Deno.execPath(),
      eventFormat: "plain",
      promptDelivery: "stdin",
      prefixArgs: ["eval", "--no-config", "Deno.writeTextFileSync('nested/file.txt', 'changed\\n'); console.log('done');"],
    }]);
    const out = await U.exec(Deno.execPath(), ["eval", "--no-config", script], {
      env: {
        ...U.cleanEnv(),
        DS_WORKERS_HOME: home,
        DS_WORKERS_ENGINE: "writer",
        DS_WORKERS_CUSTOM_ENGINES: engine,
        DS_WORKERS_NESTED: "off",
        DS_WORKERS_PANEL: "0",
      },
      timeoutMs: 30_000,
    });
    eq(out.code, 0, out.stdout + "\n" + out.stderr);
    ok(out.stdout.includes("PARTIAL_LAND_OK"));
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

Deno.test("killTree terminates POSIX grandchildren so exec returns promptly", async () => {
  if (U.IS_WIN) return;
  const script = `
    const child = new Deno.Command("/bin/sh", { args: ["-c", "sleep 30"], stdout: "inherit", stderr: "inherit" }).spawn();
    console.log("READY:" + child.pid);
    await child.status;
  `;
  const started = Date.now();
  const res = await U.exec(Deno.execPath(), ["eval", "--no-config", script], { timeoutMs: 400 });
  const elapsed = Date.now() - started;
  eq(res.timedOut, true);
  ok(elapsed < 5000, `expected prompt termination, took ${elapsed}ms`);
});

Deno.test("cleanup scratch home", async () => {
  await sh(["worktree", "prune"], repo).catch(() => {});
  await Deno.remove(scratch, { recursive: true });
});

Deno.test("engine contracts: approval before Codex exec and complete Gemini streaming report", () => {
  const codex = E.getEngine("codex")!;
  eq(codex.prefixArgs, ["-a", "never", "exec"]);
  const t = fakeTask("judge");
  const a = fakeAttempt();
  const gemini = parser("onGeminiEvent");
  for (const line of [
    { type:"message",role:"user",content:"PRIVATE" },
    { type:"message",role:"assistant",content:"evidence\n",delta:true },
    { type:"message",role:"assistant",content:"VERDICT: PASS",delta:true },
    { type:"result",status:"success",stats:{input_tokens:100,output_tokens:22,cached:10} },
  ]) gemini(t,a,JSON.stringify(line));
  eq(a.resultText,"evidence\nVERDICT: PASS");
  eq(a.usage,{input:100,output:22,cacheRead:10});
  gemini(t,a,JSON.stringify({type:"result",status:"error"}));
  eq(a.isError,true);
});

Deno.test("PATH-only engine discovery works without a binary override variable", () => {
  eq(U.findOnPath("", "harness-missing-test-binary-91"), null);
  const bare = { ...E.getEngine("codex")!, binEnv: undefined, bin: "harness-missing-test-binary-91" };
  eq(E.findEngineBinary(bare), null);
});
