import { strict as assert } from "node:assert";
import { parseBotCommand, type BotCommand } from "../server/bot-command.ts";

/** Assert input is rejected with a short Chinese Error and return it. */
function rejects(input: unknown): Error {
  let caught: unknown;
  try {
    parseBotCommand(input);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, "expected parseBotCommand to throw an Error");
  assert.match(caught.message, /[\u4e00-\u9fff]/u);
  assert.ok(caught.message.length > 0 && caught.message.length <= 40, `message not concise: ${caught.message}`);
  assert.ok(!/[\p{Cc}\p{Zl}\p{Zp}]/u.test(caught.message), "message must be one line");
  return caught;
}

const accept = (input: string, expected: BotCommand) => {
  assert.deepStrictEqual(parseBotCommand(input), expected, input);
};

Deno.test("English verbs parse with or without a slash", () => {
  accept("/help", { kind: "help" });
  accept("help", { kind: "help" });
  accept("/summary", { kind: "summary" });
  accept("summary", { kind: "summary" });
  for (const kind of ["list", "active", "attention", "archive"] as const) {
    accept(`/${kind}`, { kind, query: "" });
    accept(kind, { kind, query: "" });
  }
  accept("/run r1", { kind: "run", runId: "r1" });
  accept("run r1", { kind: "run", runId: "r1" });
  accept("/show r1/t1", { kind: "show", runId: "r1", taskId: "t1" });
  accept("show r1/t1", { kind: "show", runId: "r1", taskId: "t1" });
  accept("/stop r1/t1", { kind: "stop", runId: "r1", taskId: "t1" });
  accept("stop r1/t1", { kind: "stop", runId: "r1", taskId: "t1" });
  accept("/retry r1/t1 fix it", { kind: "retry", runId: "r1", taskId: "t1", feedback: "fix it" });
  accept("retry r1/t1 fix it", { kind: "retry", runId: "r1", taskId: "t1", feedback: "fix it" });
});

Deno.test("Chinese verbs parse with or without a slash", () => {
  accept("/帮助", { kind: "help" });
  accept("帮助", { kind: "help" });
  accept("/概览", { kind: "summary" });
  accept("概览", { kind: "summary" });
  accept("/列表", { kind: "list", query: "" });
  accept("列表", { kind: "list", query: "" });
  accept("/进行中 登录", { kind: "active", query: "登录" });
  accept("进行中 登录", { kind: "active", query: "登录" });
  accept("/待处理 复核", { kind: "attention", query: "复核" });
  accept("待处理 复核", { kind: "attention", query: "复核" });
  accept("/归档 旧任务", { kind: "archive", query: "旧任务" });
  accept("归档 旧任务", { kind: "archive", query: "旧任务" });
  accept("/运行 abc", { kind: "run", runId: "abc" });
  accept("运行 abc", { kind: "run", runId: "abc" });
  accept("/详情 run-1/task_2", { kind: "show", runId: "run-1", taskId: "task_2" });
  accept("详情 run-1/task_2", { kind: "show", runId: "run-1", taskId: "task_2" });
  accept("/停止 run-1/task_2", { kind: "stop", runId: "run-1", taskId: "task_2" });
  accept("停止 run-1/task_2", { kind: "stop", runId: "run-1", taskId: "task_2" });
  accept("/重试 run-1/task_2 修复测试", { kind: "retry", runId: "run-1", taskId: "task_2", feedback: "修复测试" });
  accept("重试 run-1/task_2 修复测试", { kind: "retry", runId: "run-1", taskId: "task_2", feedback: "修复测试" });
});

Deno.test("filters are optional, outer-trimmed and kept as literal substrings", () => {
  accept("/list 登录", { kind: "list", query: "登录" });
  accept("list 登录", { kind: "list", query: "登录" });
  accept("/active fix tests", { kind: "active", query: "fix tests" });
  accept("/attention 需要 复核", { kind: "attention", query: "需要 复核" });
  accept("/archive old-run", { kind: "archive", query: "old-run" });
  accept("/list api/runs 失败", { kind: "list", query: "api/runs 失败" });
  accept("/list   fix   me  ", { kind: "list", query: "fix   me" });
  accept("  /list   ", { kind: "list", query: "" });
  assert.deepStrictEqual(parseBotCommand(" /list   fix   me  "), { kind: "list", query: "fix   me" });
});

Deno.test("run, show, stop and retry parse trim, targets and feedback", () => {
  accept("  /help  ", { kind: "help" });
  accept("/run    abc_1-2   ", { kind: "run", runId: "abc_1-2" });
  accept("/show   run-1/task_2  ", { kind: "show", runId: "run-1", taskId: "task_2" });
  accept("/stop run-1/task_2", { kind: "stop", runId: "run-1", taskId: "task_2" });
  accept("/retry run-1/task_2   请修复   日志  ", {
    kind: "retry",
    runId: "run-1",
    taskId: "task_2",
    feedback: "请修复   日志",
  });
  accept("/retry r/t /api/runs/x 失败: 重试 (a & b)", {
    kind: "retry",
    runId: "r",
    taskId: "t",
    feedback: "/api/runs/x 失败: 重试 (a & b)",
  });
  accept("/retry r/t fix  it", { kind: "retry", runId: "r", taskId: "t", feedback: "fix  it" });
  accept("/retry r/t 1", { kind: "retry", runId: "r", taskId: "t", feedback: "1" });
});

Deno.test("run ids match [A-Za-z0-9_-]{1,80}", () => {
  accept("/run A-z_0-9", { kind: "run", runId: "A-z_0-9" });
  accept("/run -lead", { kind: "run", runId: "-lead" });
  accept("/run _lead", { kind: "run", runId: "_lead" });
  for (const runId of ["r".repeat(80), "A".repeat(40) + "-" + "9".repeat(39)]) {
    accept(`/run ${runId}`, { kind: "run", runId });
  }
  rejects(`/run ${"r".repeat(81)}`);
  for (const bad of ["a.b", "a/b", "a:b", "a@b", "a b", "任务", "a+b", "a,b", "a%20"]) {
    rejects(`/run ${bad}`);
  }
});

Deno.test("task ids follow harness task rules: alphanumeric first, max 40", () => {
  accept("/show r/1task", { kind: "show", runId: "r", taskId: "1task" });
  accept("/show r/A-z_0", { kind: "show", runId: "r", taskId: "A-z_0" });
  accept(`/show r/${"t".repeat(40)}`, { kind: "show", runId: "r", taskId: "t".repeat(40) });
  rejectTaskRule("show");
  rejectTaskRule("stop");
  rejectTaskRule("retry");
});

function rejectTaskRule(kind: "show" | "stop" | "retry") {
  const tail = kind === "retry" ? " feedback" : "";
  rejects(`/${kind} r/${"t".repeat(41)}${tail}`);
  for (const bad of ["-task", "_task", "a.b", "a/b", "任务", "a+b"]) {
    rejects(`/${kind} r/${bad}${tail}`);
  }
  // A space ends the target token: show/stop see an extra argument; retry treats the rest as feedback.
  if (kind !== "retry") rejects(`/${kind} r/a b`);
}

Deno.test("targets require exactly RUN/TASK and no implicit target", () => {
  for (const verb of ["/show", "show", "/详情", "详情", "/stop", "stop", "/停止", "停止"]) {
    rejects(verb);
    rejects(`${verb} r1`);
    rejects(`${verb} /t1`);
    rejects(`${verb} r1/`);
    rejects(`${verb} r1/t1/x`);
    rejects(`${verb} r1//t1`);
    rejects(`${verb} r1/t1 extra`);
    rejects(`${verb} r1 / t1`);
    rejects(`${verb} r1 /t1`);
    rejects(`${verb} r1/ t1`);
    rejects(`${verb} R1/T1/T2`);
  }
  for (const verb of ["/run", "run", "/运行", "运行"]) {
    rejects(verb);
    rejects(`${verb} r1 t1`);
    rejects(`${verb} r1/t1`);
  }
  for (const verb of ["/retry", "retry", "/重试", "重试"]) {
    rejects(verb);
    rejects(`${verb} r1`);
    rejects(`${verb} r1/t1`);
    rejects(`${verb} r1/t1    `);
    rejects(`${verb} r1/t1/x feedback`);
    rejects(`${verb} r1 feedback`);
    rejects(`${verb} r1 / t1 feedback`);
  }
});

Deno.test("plain help and summary accept no arguments", () => {
  for (const verb of ["/help", "help", "/帮助", "帮助", "/summary", "summary", "/概览", "概览"]) {
    rejects(`${verb} extra`);
    rejects(`${verb} /list`);
  }
});

Deno.test("only exact verbs are recognized and there is no confirm command", () => {
  for (const input of [
    "",
    "   ",
    "/",
    "//help",
    "/ help",
    "/help/",
    "/helpme",
    "/helps",
    "Help",
    "/HELP",
    "/Summary",
    "/List",
    "/RUN r1",
    "/list-all",
    "/running",
    "/status",
    "/foo",
    "foo",
    "/confirm r1/t1",
    "confirm r1/t1",
    "/confirm",
    "确认",
    "/确认",
    "/运行中",
    "运行中。",
    "/概览x",
    "/重试一下 r1/t1 x",
    "/constructor",
    "toString",
    "/__proto__",
    "/hasOwnProperty",
  ]) {
    rejects(input);
  }
});

Deno.test("line breaks, control characters and chained input are rejected", () => {
  for (const input of [
    "/help\n/list",
    "/list\n/help",
    "/run a\n/stop b",
    "/run a\r\n/stop b",
    "\r/help",
    "/help\r",
    "/list a\u2028/list b",
    "/list a\u2029",
    "/list a\u0085b",
    "/list a\tb",
    "\t/help",
    "/help\0",
    "/list \x1b",
    "/list \x7f",
    "/help /list",
    "/help /run abc",
    "/help; /list",
    "/help && /list",
    "/run a && /stop b",
    "/run a; /stop b",
    "/run a /stop b",
    "/run a | /stop b",
    "/show r/t /stop r/t",
  ]) {
    rejects(input);
  }
  // Semicolons and ampersands inside a filter are literal text, not chaining.
  accept("/list a;b", { kind: "list", query: "a;b" });
  // Feedback is the rest of the line, so slash-prefixed words inside it are text.
  accept("/retry r/t feedback /help", { kind: "retry", runId: "r", taskId: "t", feedback: "feedback /help" });
});

Deno.test("length limits: input 2000, filter 128, feedback 1600", () => {
  assert.match(rejects(" ".repeat(2001)).message, /2000/);
  assert.match(rejects("x".repeat(2001)).message, /2000/);
  assert.match(rejects("/help" + " ".repeat(2000)).message, /2000/);
  // Exactly 2000 characters still reaches input parsing.
  assert.match(rejects(" ".repeat(2000)).message, /为空/);
  assert.match(rejects("/list " + "a".repeat(129)).message, /128/);
  assert.match(rejects("/list " + "a".repeat(2000)).message, /2000/);

  for (const kind of ["list", "active", "attention", "archive"]) {
    for (const prefix of [`/${kind} `, `${kind} `]) {
      assert.deepStrictEqual(parseBotCommand(prefix + "列".repeat(128)), { kind, query: "列".repeat(128) });
      rejects(prefix + "列".repeat(129));
      rejects(prefix + "a".repeat(200));
    }
  }
  // 128 filter characters plus surrounding spaces are fine.
  accept("/list " + " ".repeat(5) + "a".repeat(128) + " ".repeat(5), { kind: "list", query: "a".repeat(128) });

  const maxFeedback = "修".repeat(1600);
  accept(`/retry r/t ${maxFeedback}`, { kind: "retry", runId: "r", taskId: "t", feedback: maxFeedback });
  assert.match(rejects(`/retry r/t ${"修".repeat(1601)}`).message, /1600/);
  assert.match(rejects(`/retry r/t ${"a".repeat(1601)}`).message, /1600/);
  // Feedback of exactly 1600 characters with trailing spaces stays under the input limit.
  accept(`/retry r/t ${"a".repeat(1600)}   `, { kind: "retry", runId: "r", taskId: "t", feedback: "a".repeat(1600) });
});

Deno.test("non-string input is rejected", () => {
  for (const input of [
    undefined,
    null,
    0,
    123,
    true,
    {},
    [],
    ["/help"],
    new String("/help"),
    () => "/help",
    Symbol("help"),
  ]) {
    rejects(input);
  }
});

Deno.test("errors are concise Chinese and never echo the input", () => {
  const sentinel = "SECRET_令牌_42";
  for (const input of [
    `/${sentinel}`,
    `${sentinel} x`,
    `/show ${sentinel}/t`,
    `/show r/${sentinel}`,
    `/run ${sentinel}`,
    `/retry r/t ${"x".repeat(1601)}${sentinel}`,
    `/list ${"x".repeat(129)}${sentinel}`,
  ]) {
    const message = rejects(input).message;
    assert.ok(!message.includes(sentinel), `error echoed input: ${message}`);
    assert.ok(!message.includes("SECRET"), `error echoed input: ${message}`);
  }
  // Every valid command kind passes through unchanged and returns plain objects.
  const kinds = [
    parseBotCommand("/help"),
    parseBotCommand("/summary"),
    parseBotCommand("/list"),
    parseBotCommand("/active q"),
    parseBotCommand("/attention q"),
    parseBotCommand("/archive q"),
    parseBotCommand("/run r"),
    parseBotCommand("/show r/t"),
    parseBotCommand("/stop r/t"),
    parseBotCommand("/retry r/t f"),
  ];
  assert.deepStrictEqual(
    kinds.map((command) => command.kind),
    ["help", "summary", "list", "active", "attention", "archive", "run", "show", "stop", "retry"],
  );
});

Deno.test("Chinese IME separators preserve feedback and filter text", () => {
  assert.deepEqual(parseBotCommand("／进行中　dsh"), {kind:"active", query:"dsh"});
  assert.deepEqual(parseBotCommand("重试　run/task　修复　错误"), {
    kind:"retry", runId:"run", taskId:"task", feedback:"修复　错误",
  });
});
