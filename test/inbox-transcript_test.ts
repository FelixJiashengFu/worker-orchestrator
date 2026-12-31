import { strict as assert } from "node:assert";
import type { Run, Task } from "../server/harness.ts";
import { recap, transcript } from "../server/inbox-transcript.ts";

type Attempt = Task["attempts"][number];

function baseTask(o: Partial<Task> & Record<string, unknown> = {}): Task {
  return {
    id: "t1",
    title: "task",
    prompt: "实现功能",
    files: [],
    engine: "codex",
    model: "m",
    effort: "high",
    timeoutMin: 30,
    branch: "b",
    worktree: "/Users/alice/wt/project/t1",
    baseSha: "abc",
    state: "done",
    attempts: [],
    progress: { turns: 0, tools: 0 },
    ...o,
  } as Task;
}
function baseRun(task: Task): Run {
  return {
    id: "r1",
    repo: "/Users/alice/project",
    createdAt: 1000,
    baseSha: "abc",
    baseLabel: "HEAD",
    link: [],
    allowedTools: [],
    permissionMode: "acceptEdits",
    maxParallel: 2,
    tasks: [task],
  };
}
function attempt(n: number, startedAt: number, extra: Partial<Attempt> & Record<string, unknown> = {}): Attempt {
  return { n, startedAt, ...extra } as unknown as Attempt;
}
const textOf = (lines: { text: string }[]) => lines.map((l) => l.text).join("\n");
const noLeak = (text: string, hidden: string[]) => {
  for (const item of hidden) assert.ok(!text.includes(item), `leaked ${item}`);
};

Deno.test("old task: request, plain errors, code-fence answers and verification", () => {
  const task = baseTask({
    prompt: "请修复登录并解释原因",
    attempts: [
      attempt(1, 1000, {
        endedAt: 1500,
        isError: true,
        resultText: "API Error: raw-private-error",
        stderr: "stderr-private",
        sessionId: "sess-private-123",
      }),
      attempt(2, 2000, { endedAt: 3000, resultText: "已修复：\n\n```ts\nconst ok = true;\n```\n完成。" }),
    ],
    sessionId: "sess-private-123",
    pendingInput: "pending-private",
    error: "task-error-private /Users/alice/wt/project/t1",
    verify: "deno test secret-verify-command",
    verifyResult: {
      ok: true,
      code: 0,
      ms: 1250,
      tail: "verify-tail-private",
      file: "/Users/alice/run.verify.txt",
      command: "deno test secret-verify-command",
    },
    changed: ["a.ts", "b.ts"],
    progress: { turns: 4, tools: 2 },
    queuedAt: 900,
    finishedAt: 4000,
  });
  const lines = transcript(baseRun(task), task);
  assert.equal(lines[0].kind, "request");
  assert.equal(lines[0].attempt, 1);
  assert.equal(lines[0].text, "请修复登录并解释原因");
  assert.deepEqual(lines.map((l) => l.kind), ["request", "error", "answer", "check"]);
  assert.ok(lines[1].text.includes("未成功完成"));
  assert.ok(lines[2].text.includes("```ts\nconst ok = true;\n```"));
  assert.equal(lines[3].text, "验证通过，用时 1s。");
  assert.ok(lines.every((l, i) => Number.isFinite(l.at) && (i === 0 || l.at >= lines[i - 1].at)));
  noLeak(textOf(lines), [
    "raw-private-error",
    "stderr-private",
    "sess-private-123",
    "pending-private",
    "task-error-private",
    "verify-tail-private",
    "secret-verify-command",
    "/Users/alice/wt/project/t1",
    "/Users/alice/project",
  ]);
});

Deno.test("optional conversation request and retry feedback", () => {
  const task = baseTask({
    prompt: "旧提示词",
    conversation: { text: "会话中的原始请求", thread: "hidden-conv-meta", agent: "worker", mode: "ask" },
    attempts: [
      attempt(1, 100, { endedAt: 200, resultText: "第一次回复" }),
      attempt(2, 300, { endedAt: 400, resultText: "第二次回复", feedback: "请修复测试用例" }),
    ],
  });
  const lines = transcript(baseRun(task), task);
  assert.equal(lines[0].text, "会话中的原始请求");
  assert.ok(!lines[0].text.includes("旧提示词"));
  assert.equal(lines.find((l) => l.kind === "request" && l.attempt === 2)?.text, "请修复测试用例");
  assert.ok(lines.some((l) => l.kind === "answer" && l.attempt === 2 && l.text === "第二次回复"));
  noLeak(textOf(lines), ["hidden-conv-meta"]);
  const fallback = baseTask({
    prompt: "旧提示词",
    conversation: { text: "  ", thread: "r1/t1", agent: "worker", mode: "ask" },
  });
  assert.equal(transcript(baseRun(fallback), fallback)[0].text, "旧提示词");
});

Deno.test("last ten attempts, long payloads and the 64k ceiling", () => {
  const attempts = Array.from({ length: 12 }, (_, i) =>
    attempt(i + 1, (i + 1) * 1000, {
      endedAt: (i + 1) * 1000 + 500,
      resultText: `第 ${i + 1} 次回复 ` + "内容".repeat(4000) + "\n```ts\nconst x = 1;\n```\n结尾标记",
    }));
  const task = baseTask({
    prompt: "长任务".repeat(3000),
    attempts,
    queuedAt: 0,
    finishedAt: 13000,
    progress: { turns: 12, tools: 3 },
  });
  const lines = transcript(baseRun(task), task);
  const answers = lines.filter((l) => l.kind === "answer");
  assert.equal(answers.length, 10);
  assert.deepEqual(answers.map((l) => l.attempt), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.ok(answers.every((l) => l.truncated === true && l.text.length <= 6000 && l.text.includes("已省略")));
  assert.ok(answers.every((l) => (l.text.match(/^```/gm) ?? []).length % 2 === 0));
  assert.equal(lines[0].truncated, true);
  assert.ok(lines[0].text.length <= 8000);
  assert.ok(lines.reduce((n, l) => n + l.text.length, 0) <= 64_000);
  assert.ok(JSON.stringify(lines).length <= 64_000);
  const summary = recap(baseRun(task), task);
  assert.match(summary, /^已完成/);
  assert.match(summary, /尝试 12 次.*最近 10 次.*用时 6s/);
  assert.ok(!summary.includes("内容"));
});

Deno.test("failures use plain guidance and live progress must be current", () => {
  const failedTask = baseTask({
    state: "failed",
    attempts: [
      attempt(1, 500, {
        endedAt: 800,
        isError: true,
        resultText: "raw-error",
        stderr: "raw-stderr",
        sessionId: "session-123456",
      }),
    ],
    error: "raw-task-error /Users/alice/project",
    pendingInput: "raw-pending",
    progress: { turns: 2, tools: 1, at: 900, lastText: "raw-progress" },
  });
  const failed = transcript(baseRun(failedTask), failedTask);
  const errs = failed.filter((l) => l.kind === "error");
  assert.equal(errs.length, 1);
  assert.ok(errs[0].text.includes("重试"));
  noLeak(textOf(failed), [
    "raw-error",
    "raw-stderr",
    "raw-task-error",
    "raw-pending",
    "raw-progress",
    "session-123456",
    "/Users/alice",
  ]);
  assert.ok(!failed.some((l) => l.kind === "event"));
  const blocked = baseTask({ state: "blocked", attempts: [] });
  const blockedLines = transcript(baseRun(blocked), blocked);
  assert.equal(blockedLines.filter((l) => l.kind === "error").length, 1);
  assert.match(blockedLines.find((l) => l.kind === "error")!.text, /受阻/);

  const liveTask = baseTask({
    state: "running",
    attempts: [attempt(1, 1000, { endedAt: 1800, resultText: "已完成部分" }), attempt(2, 2000, { resultText: "" })],
    progress: { turns: 1, tools: 1, at: 2100, lastText: "正在运行 " + "x".repeat(500) },
  });
  const events = transcript(baseRun(liveTask), liveTask).filter((l) => l.kind === "event");
  assert.equal(events.length, 1);
  assert.equal(events[0].attempt, 2);
  assert.equal(events[0].truncated, true);
  assert.ok(events[0].text.length <= 400 && events[0].text.includes("已省略"));
  const staleTask: Task = {
    ...liveTask,
    attempts: [attempt(1, 1000, { endedAt: 1500, resultText: "a" }), attempt(2, 2000, { resultText: "" })],
    progress: { turns: 0, tools: 0, at: 1200, lastText: "stale progress" },
  };
  assert.ok(!transcript(baseRun(staleTask), staleTask).some((l) => l.kind === "event"));
  const doneTask: Task = { ...liveTask, state: "done" };
  assert.ok(!transcript(baseRun(doneTask), doneTask).some((l) => l.kind === "event"));
});

Deno.test("redact before truncation and hide private paths and sessions", () => {
  const secret = "sk-" + "a".repeat(40);
  const task = baseTask({
    state: "running",
    prompt: `看这里 ${secret} 以及 /Users/alice/project/secret.ts 和 /Users/alice/wt/project/t1/file.ts`,
    attempts: [attempt(1, 100, {
      resultText:
        `结果 Authorization: Bearer ${secret} password=hunter2 文件 /Users/alice/other/private.txt 以及 /Users/alice/project/secret.ts\n\`\`\`sh\necho ${secret}\n\`\`\``,
      sessionId: "sess-abcdef123456",
    })],
    progress: { turns: 1, tools: 1, at: 250, lastText: "x".repeat(390) + " " + secret },
  });
  const lines = transcript(baseRun(task), task);
  const text = textOf(lines);
  assert.ok(!text.includes(secret) && !text.includes("hunter2") && !text.includes("sk-"));
  assert.ok(text.includes("[hidden]"));
  noLeak(text, [
    "/Users/alice/project",
    "/Users/alice/wt/project/t1",
    "/Users/alice/other",
    "alice",
    "sess-abcdef123456",
  ]);
  const event = lines.find((l) => l.kind === "event");
  assert.ok(event && event.text.includes("[hidden]"));
  assert.ok(lines.find((l) => l.kind === "answer")?.text.includes("```sh"));
});

Deno.test("recap reports counts, duration and verification from task metadata only", () => {
  const task = baseTask({
    prompt: "不要复述任务提示",
    attempts: [
      attempt(1, 1000, { endedAt: 2000, turns: 3, resultText: "raw report" }),
      attempt(2, 3000, { endedAt: 5000, turns: 2 }),
    ],
    changed: ["a.ts", "b.ts"],
    outOfScope: ["x.ts"],
    sessionId: "secret-session",
    error: "raw-failure /Users/alice/project",
    verifyResult: {
      ok: false,
      code: 1,
      ms: 1250,
      tail: "verify-tail-raw",
      file: "/Users/alice/verify.txt",
      command: "deno test secret",
    },
  });
  const summary = recap(baseRun(task), task);
  assert.match(summary, /^已完成/);
  assert.match(summary, /尝试 2 次.*用时 3s.*共 2 轮.*改动 2 个文件.*验证未通过.*退出码 1/);
  assert.ok(summary.length <= 120);
  noLeak(summary, ["不要复述任务提示", "raw report", "raw-failure", "verify-tail-raw", "secret", "/Users/alice"]);
  const running = baseTask({
    state: "running",
    attempts: [attempt(1, 1000, { endedAt: 2000 }), attempt(2, 3000)],
    progress: { turns: 2, tools: 1, at: 5000, lastText: "x" },
  });
  const live = recap(baseRun(running), running);
  assert.match(live, /^运行中/);
  assert.match(live, /尝试 2 次.*已记录用时 3s/);
  assert.ok(!live.includes("x"));
});
