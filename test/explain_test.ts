// Words a person reads: status, errors, and how the pages open.
import { strict as assert } from "node:assert";
import type { Run, Task } from "../server/harness.ts";

const home = Deno.makeTempDirSync({ prefix: "harness-words-" });
Deno.env.set("DS_WORKERS_HOME", home);
Deno.env.delete("DS_WORKERS_PANEL_OPEN");
const { explainRun, explainTask, plainError, QUIET_MS } = await import("../server/explain.ts");
const { redact } = await import("../server/util.ts");
const W = await import("../server/window.ts");
const P = await import("../server/panel.ts");

const task = (over: Partial<Task> = {}): Task =>
  ({ id: "t", files: [], attempts: [], progress: { turns: 0, tools: 0 }, state: "queued", timeoutMin: 30, ...over }) as unknown as Task;
const failed = (stderr: string) =>
  task({ state: "failed", error: "Worker exited with code 1 and no result.", attempts: [{ n: 1, startedAt: 1, exitCode: 1, stderr }] });
const run = (tasks: Task[], over: Partial<Run> = {}): Run => ({ id: "r", tasks, ...over }) as unknown as Run;

Deno.test("a stale input calls for refreshing the producer before retrying its consumer", () => {
  const advice = explainTask(task({ state: "blocked", error: "Dependency check is stale. Refresh it before retrying." }), "cli")!;
  assert.equal(advice.code, "stale");
  assert.equal(advice.act, true);
  assert.match(advice.zh.what, /check.*过期/);
  assert.match(advice.en.next, /schedule\.stale.*check.*retry/i);
});

Deno.test("each way to stop has its own reason and next step", () => {
  const blocked = task({ state: "blocked", error: "Dependency base failed or was blocked" });
  const cases: [Task, string][] = [
    [failed("Error: Not logged in. Run codex login"), "login"],
    [failed("HTTP 429 Too Many Requests"), "quota"],
    [failed("400: you have no active step plan subscription"), "step-plan"],
    [failed('inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com/pricing?client=qoder"}'), "qoder-model"],
    [failed("The model `gpt-9` does not exist"), "model"],
    [failed("getaddrinfo ENOTFOUND api.example.com"), "network"],
    [failed("error: unexpected argument '--json' found"), "version"],
    [failed("Segmentation fault"), "worker"],
    [task({ state: "timeout" }), "timeout"],
    [task({ state: "interrupted" }), "interrupted"],
    [blocked, "blocked"],
    [task({ state: "blocked", error: "maxTokens reached (9 tokens reported)" }), "budget"],
    [task({ state: "failed", error: "Files outside scope: x.ts", outOfScope: ["x.ts"] }), "scope"],
    [task({ state: "failed", error: "Check `npm test` failed (exit 1).", verify: "npm test" }), "check"],
    [task({ state: "failed", role: "review", error: "Review requests changes. Read the findings." }), "review"],
  ];
  for (const [t, code] of cases) {
    const advice = explainTask(t, "Codex CLI")!;
    assert.equal(advice.code, code, t.error);
    assert.equal(advice.act, code !== "blocked", code);
    assert(advice.en.what && advice.en.next);
    assert.match(advice.zh.what + advice.zh.next, /\p{Script=Han}/u);
  }
  assert.match(explainTask(failed("Segmentation fault"), "Codex CLI")!.zh.what, /Segmentation fault/);
  // Names in paths and topics in a report are not causes.
  const crash = task({
    id: "rate-limit", worktree: "/wt/r/rate-limit", state: "failed",
    error: "Worker exited with code 139 and no result. See /runs/r/rate-limit.stderr.txt",
    attempts: [{ n: 1, startedAt: 1, exitCode: 139, stderr: "at /wt/r/rate-limit/a.ts", resultText: "Please log in first, then run the login tests." }],
  });
  assert.equal(explainTask(crash, "x")!.code, "worker");
  const script = task({ state: "failed", error: "Check `x` failed (exit 1).", verify: "python3 - <<'PY'\n" + "import os\n".repeat(40) });
  assert(explainTask(script, "x")!.zh.what.length < 90, "a long check command must not fill the page");
  const silent = (exitCode: number) =>
    explainTask(task({ state: "failed", error: `Worker exited with code ${exitCode} and no result. See /r/t.stderr.txt`, attempts: [{ n: 1, startedAt: 1, exitCode }] }), "Codex CLI")!;
  assert.equal(silent(139).zh.what, "Codex CLI 中途退出了，没有留下说明（退出码 139）");
  assert.match(silent(137).zh.what, /内存不够/);
  assert.match(explainTask(blocked, "x")!.zh.next, /先修好 base/);
});

Deno.test("waiting needs no action, silence is only mentioned after a while", () => {
  const waiting = explainTask(task({ waitingFor: "Shared files with login" }), "x")!;
  assert.equal(waiting.act, false);
  assert.match(waiting.zh.what, /login 重叠/);
  const now = Date.now();
  const running = (at: number) => task({ state: "running", progress: { turns: 1, tools: 1, at } });
  assert.equal(explainTask(running(now - 1000), "x", now), null);
  assert.match(explainTask(running(now - 2 * QUIET_MS), "x", now)!.zh.what, /10 分钟没有新动静/);
  assert.equal(explainTask(task({ state: "done" }), "x"), null);
});

Deno.test("a run says whose move it is, from start to landing", () => {
  const code = (r: Run, gate?: { missing: string[] }) => explainRun(r, gate).code;
  const done = (over: Partial<Task> = {}) => task({ state: "done", changed: ["a"], ...over });
  assert.equal(code(run([task({ state: "running" }), task()])), "working");
  const stuck = explainRun(run([task({ id: "a", state: "failed" }), task({ id: "b", state: "blocked" })]));
  assert.equal(stuck.zh.what, "a 没有完成，后面 1 个任务因此没开始");
  const many = explainRun(run(["a", "b", "c", "d"].map((id) => task({ id, state: "failed" }))));
  assert.equal(many.zh.what, "a、b、c 等 4 个没有完成");
  assert.equal(code(run([task({ state: "done", role: "research" })])), "reports");
  assert.equal(code(run([done()])), "integrate");
  const integration = { merged: ["t"], headSha: "h", verifyResult: { ok: true } } as Run["integration"];
  const merged = [done({ merged: true })];
  assert.equal(code(run(merged, { integration })), "land");
  assert.equal(code(run(merged, { integration: { ...integration!, verifyResult: undefined } })), "unchecked", "nothing was checked");
  const half = [done({ id: "a", landed: true }), done({ id: "b" })];
  assert.equal(code(run(half)), "integrate", "one of two changes is still outside the project");
  assert.equal(explainRun(run(half)).zh.what, "a 已经写进你的项目，b 还没有");
  assert.equal(code(run([half[0]])), "landed");
  const partly = explainRun(run([...merged, task({ id: "x", state: "failed" })], { integration, landedSha: "h" }));
  assert.equal(partly.zh.what, "改动已经写进你的项目，但 x 没有完成");
  assert.equal(partly.act, false, "we never learn that the user committed, so do not nag");
  const pending = explainRun(run(merged, { integration, requireAcceptance: true }), { missing: ["ci"] });
  assert.match(pending.zh.what, /还差：CI/);
  assert.equal(code(run(merged, { integration: { ...integration!, conflict: { taskId: "t", files: ["a"] } } })), "conflict");
  assert.equal(code(run(merged, { integration, landedSha: "h" })), "landed");
});

Deno.test("workbench errors are in Chinese and keep unknown messages searchable", () => {
  assert.match(plainError("Invalid DOI"), /DOI 不对/);
  assert.match(plainError("Codex CLI CLI not found (looked for 'codex')."), /没有找到可用的 Codex CLI/);
  assert.match(plainError("Repeated verify failure. Reproduce it."), /连续出现两次/);
  assert.equal(plainError("请填写指标和单位。"), "请填写指标和单位。");
  assert.match(plainError("weird internal thing"), /原始信息：weird internal thing/);
});

Deno.test("credentials are hidden, ordinary words are not", () => {
  const out = redact("key sk-abcdefghijklmnop Bearer abc.def api_key=12345 on task-scheduler-refactor npm_config_registry");
  for (const secret of ["abcdefghijklmnop", "abc.def", "12345"]) assert(!out.includes(secret), out);
  const more = redact("unable to access 'https://bob:s3cret@git.example.com/x.git' Authorization: Basic Ym9iOnB3 eyJhbGciOiJIUzI1NiJ9.e30.abc");
  for (const secret of ["s3cret", "Ym9iOnB3", "eyJhbGci"]) assert(!more.includes(secret), more);
  assert(more.includes("git.example.com/x.git"));
  assert(out.includes("task-scheduler-refactor") && out.includes("npm_config_registry"));
});

Deno.test("a standalone window uses whichever Chromium browser is installed", () => {
  const url = "http://127.0.0.1:1/";
  const [open, args] = W.windowCommand(url, "darwin", (p) => p === "/Applications/Microsoft Edge.app")!;
  assert.equal(open, "open");
  assert.deepEqual(args.slice(0, 4), ["-na", "/Applications/Microsoft Edge.app", "--args", "--app=" + url]);
  assert.equal(W.windowCommand(url, "linux", undefined, (n) => n === "chromium" ? "/usr/bin/chromium" : null)![0], "/usr/bin/chromium");
  assert.equal(W.windowCommand(url, "darwin", () => false), null);
});

Deno.test("the panel remembers how to open, only for its own page", async () => {
  try {
    const { baseUrl } = (await P.ensurePanel({ port: 0, open: false }))!;
    const post = (body: unknown, origin = baseUrl.slice(0, -1)) =>
      fetch(baseUrl + "api/window", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
    const saved = () => fetch(baseUrl + "api/status").then((r) => r.json()).then((s) => s.window.openIn);
    // The page's script lives inside a template string, where one wrong escape stops the whole page.
    const script = /<script>\n([\s\S]*?)<\/script>/.exec(await (await fetch(baseUrl)).text())![1];
    new Function(script);
    assert.equal(await saved(), "browser");
    assert.equal((await post({ action: "remember", openIn: "window" }, "http://evil.example")).status, 403);
    assert.equal((await post({ action: "remember", openIn: "elsewhere" })).status, 400);
    assert.equal(await saved(), "browser");
    assert.equal((await (await post({ action: "remember", openIn: "window" })).json()).openIn, "window");
    assert.equal(await saved(), "window");
    // An unknown or used address leads to the panel and never reveals a session.
    const visit = await fetch(baseUrl + "open/" + crypto.randomUUID(), { redirect: "manual" });
    assert.equal(visit.status, 302);
    assert.equal(visit.headers.get("location"), "/");
    await visit.body?.cancel();
  } finally {
    await P.shutdownPanel();
  }
});

Deno.test("remove the wording fixtures", () => Deno.removeSync(home, { recursive: true }));
