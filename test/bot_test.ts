import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const home = Deno.makeTempDirSync({ prefix: "session-bot-" });
Deno.env.set("DS_WORKERS_HOME", home);
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify([{
    id: "localbot",
    label: "Test worker",
    kind: "acp",
    bin: Deno.execPath(),
    prefixArgs: [
      "run",
      "--no-config",
      "--allow-read",
      "--allow-write=.",
      fileURLToPath(new URL("bridge-agent.ts", import.meta.url)),
    ],
  }]),
);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const P = await import("../server/panel.ts");
const { sessionBot, BotError } = await import("../server/bot.ts");
const repo = join(home, "repository");
Deno.mkdirSync(repo);
await G.git(repo, ["init", "-q"]);
await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });

async function start(prompt: string) {
  const text = await H.dispatch({
    repo,
    engine: "localbot",
    model: "fast",
    effort: "high",
    tasks: [{ id: "read", title: "Hidden title", prompt: "secret text " + prompt }],
  });
  return text.match(/in run ([\w-]+);/)![1];
}
const ask = (command: string, confirm?: string, client = "test") => sessionBot({ command, confirm }, client);
async function preview(command: string) {
  const result = await ask(command);
  assert(result.preview);
  return result.preview.token;
}

Deno.test("Bot: metadata, ownership, single-use stop and retry, retained archive", async () => {
  const id = await start("hold turn");
  const ref = id + "/read";
  const command = "/stop " + ref;
  const show = "/show " + ref;
  try {
    for (let i = 0; i < 200; i++) {
      if (H.panelSnapshot().runs[0]?.tasks[0].tools) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const detail = await ask(show);
    assert.equal(detail.items?.[0].state, "running");
    assert(detail.detail?.canStop);
    assert.doesNotMatch(JSON.stringify(detail), /secret text|Hidden title|session-fixture|repository|feedback/);
    const token = await preview(command);
    assert.equal((await ask("进行中 localbot")).total, 1);
    await assert.rejects(ask(command, token, "other"), BotError);
    await assert.rejects(ask("/stop " + id + "/wrong", token), BotError);
    await assert.rejects(sessionBot({ command, confirm: token }, "test", false), BotError);
    {
      using lock = Deno.openSync(join(home, "runs", id, ".bot.lock"), { create: true, read: true, write: true });
      assert(lock.tryLockSync(true));
      await assert.rejects(ask(command, token), /其他窗口/);
    }
    const spare = await preview(command);
    const replies = await Promise.allSettled([ask(command, token), ask(command, token)]);
    assert.equal(replies.filter((result) => result.status === "fulfilled").length, 1);
    await H.wait({ runId: id, timeoutSec: 15 });
    await assert.rejects(ask(command, spare), BotError);
    assert.equal((await ask("/attention")).items?.[0].state, "cancelled");
    const retry = "/retry " + ref + " respond now";
    const approval = await preview(retry);
    await assert.rejects(ask(retry + " different", approval), BotError);
    assert.equal((await ask(retry, approval)).kind, "retry");
    await assert.rejects(ask(retry, approval), BotError);
    await H.wait({ runId: id, timeoutSec: 15 });
    const updated = await ask(show);
    assert.equal(updated.detail?.attempts.length, 2);
    assert.equal(updated.items?.[0].state, "done");
    await assert.rejects(ask(retry), BotError);
  } finally {
    await H.cleanup({ runId: id, force: true });
  }
  assert.equal((await ask("/archive " + id)).total, 1);
  assert.equal((await ask("/list " + id)).total, 0);
  assert.equal((await ask("/run " + id)).items?.[0].cleaned, true);
  assert.equal((await ask(show)).detail?.canRetry, false);
  assert.equal((await ask("/summary")).counts?.archived, 1);
});

Deno.test("Bot: permissions and bounded API input across web and embedded panels", async () => {
  const info = await P.ensurePanel({ port: 0, open: false });
  assert(info);
  const origin = new URL(info.baseUrl).origin;
  const api = origin + "/api/bot";
  async function post(body: unknown, source = origin) {
    const result = await fetch(api, {
      method: "POST",
      headers: { origin: source, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await result.json();
    return result.status;
  }
  try {
    assert.equal(await post({ command: "/help" }), 200);
    assert.equal(await post({ command: "/stop run/task" }), 403);
    assert.equal(await post({ command: "/summary" }, "https://example.org"), 403);
    assert.equal(await post({ command: "/summary", unexpected: true }), 400);
    assert.equal(await post({ command: "/list", limit: 100 }), 400);
    assert.equal(await post({ command: "x".repeat(17000) }), 400);
    const r = await P.panelRequest("/api/bot", "POST", { command: "概览" });
    assert.equal(r.status, 200);
    assert.match(JSON.stringify(r.body), /archived/);
    Deno.env.set("DS_WORKERS_DEPTH", "1");
    await assert.rejects(ask("/retry a/b restart"), (e) => e instanceof BotError && e.status === 403);
  } finally {
    Deno.env.delete("DS_WORKERS_DEPTH");
    await P.shutdownPanel();
  }
});

Deno.test("Bot: an old confirmation cannot retry after panel settings change", async () => {
  const id = await start("simulate error");
  try {
    await H.wait({ runId: id, timeoutSec: 15 });
    const command = "/retry " + id + "/read check results";
    const ticket = await preview(command);
    const expiring = await preview(command);
    const clock = Date.now;
    try {
      Date.now = () => clock() + 61_000;
      await assert.rejects(ask(command, expiring), BotError);
    } finally {
      Date.now = clock;
    }
    await assert.rejects(ask(command, ticket), BotError);
    const beforeChange = await preview(command);
    const result = H.setPanelWorkerSettings(id, "read", { model: "slow", effort: "low", sandbox: "off" });
    assert("settings" in result);
    await assert.rejects(ask(command, beforeChange), BotError);
    await assert.rejects(ask(command), BotError);
    assert.equal((await ask("/show " + id + "/read")).items?.[0].attempts, 1);
  } finally {
    await H.cleanup({ runId: id, force: true });
  }
});
Deno.test("remove Bot fixtures", () => Deno.removeSync(home, { recursive: true }));
