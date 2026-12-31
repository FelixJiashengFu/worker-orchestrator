import { strict as assert } from "node:assert";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Run } from "../server/harness.ts";

const root = Deno.makeTempDirSync({ prefix: "wo-inbox-" });
const repo = join(root, "example-project");
const fixture = fileURLToPath(new URL("bridge-agent.ts", import.meta.url));
Deno.env.set("DS_WORKERS_HOME", root);
Deno.env.delete("DS_WORKERS_HERDR_SOCKET");
Deno.env.delete("DS_WORKERS_HERDR_CONTROL");
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify(["alpha", "beta"].map((id) => ({
    id,
    label: id,
    kind: "acp",
    bin: Deno.execPath(),
    prefixArgs: ["run", "--no-config", "--allow-read", "--allow-write=.", fixture],
  }))),
);
const { herdrRows } = await import("../server/herdr.ts");
const { STATE_HOME } = await import("../server/util.ts");
assert.equal(STATE_HOME, root);
const { inbox } = await import("../server/inbox.ts");
const { listInbox, threadDetail, question } = await import("../server/inbox-index.ts");
const { previewTurn, sendTurn } = await import("../server/inbox-send.ts");
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const P = await import("../server/panel.ts");
const panel = (input: Record<string, unknown>) => inbox(input, "panel", "panel");
const alpha = {
  id: "alpha",
  name: "小林",
  engine: "alpha",
  model: "fast",
  effort: "high",
  instructions: "Review only",
};
const beta = {
  id: "beta",
  name: "小周",
  engine: "beta",
  model: "slow",
  effort: "low",
  instructions: "Alternate opinion",
};
const read = (id: string): Run => JSON.parse(Deno.readTextFileSync(join(root, "runs", id, "run.json")));
Deno.mkdirSync(repo);
await G.git(repo, ["init", "-q"]);
await G.git(repo, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
const ask = { repo, mode: "ask", members: [alpha], text: "Review the output mapping" };
const wait = async (id: string) => {
  await H.wait({ runId: id, timeoutSec: 20 });
  assert(read(id).tasks.every((t) => t.state === "done"), JSON.stringify(read(id).tasks.map((t) => t.error)));
};
const runs: string[] = [];
async function send(args: Record<string, unknown>) {
  const ticket = await previewTurn(args, "panel");
  const result = await sendTurn(ticket.preview.token, "panel");
  runs.push(result.id);
  await wait(result.id);
  return result;
}
Deno.test("inbox preview does not dispatch; single-use confirmation and isolated follow-up leave accepted tasks intact", async () => {
  const preview = await previewTurn(ask, "panel");
  assert.equal(listInbox({}).total, 0);
  assert.equal(preview.preview.recipients.length, 1);
  await assert.rejects(sendTurn(preview.preview.token, "other"));
  const started = await sendTurn(preview.preview.token, "panel");
  runs.push(started.id);
  await assert.rejects(sendTurn(preview.preview.token, "panel"));
  await wait(started.id);
  const original = read(started.id).tasks[0];
  assert.equal(original.role, "research");
  assert.equal(original.sandbox, "on");
  const view = threadDetail(started.key);
  assert.equal(view.turns[0].tasks[0].message, ask.text);
  assert.equal(view.turns[0].tasks[0].steps.length, 1);
  assert.equal(view.row.unread, true);
  assert.equal(listInbox({ query: "fixture false", body: true }).total, 1);
  assert.equal(listInbox({ query: "fixture false" }).total, 0);
  await panel({
    action: "update",
    ref: started.ref,
    version: 0,
    patch: { pinned: true, alias: "导读", readRevision: "current", note: "private-inbox-note", draft: "draft-message" },
  });
  await assert.rejects(panel({ action: "update", ref: started.ref, version: 0, patch: { muted: true } }));
  assert.equal(listInbox({ filter: "pinned" }).items[0].title, "导读");
  assert.equal(listInbox({ filter: "unread" }).total, 0);
  const follow = {
    mode: "handoff",
    ref: started.ref,
    members: [beta],
    text: "What else?",
    quote: started.ref,
    shareContext: true,
  };
  const other = await previewTurn(follow, "panel");
  assert.match(other.preview.context!, /fixture false/);
  assert.doesNotMatch(JSON.stringify(other), /private-inbox-note|draft-message|session-fixture/);
  const res = await send(follow);
  await assert.rejects(sendTurn(other.preview.token, "panel"));
  assert.equal(res.key, started.key);
  assert.equal(read(res.id).tasks[0].engine, "beta");
  const detail = threadDetail(res.ref);
  assert.equal(detail.turns.length, 2);
  assert.equal(detail.turns[0].tasks[0].canDiscuss, false);
  await assert.rejects(previewTurn(follow, "panel"), /最新一轮/);
  await assert.rejects(previewTurn({ ...follow, ref: res.ref, useCheckpoint: true }, "panel"), /中间版本/);
  assert.equal(listInbox({ filter: "unread" }).total, 1);
  assert.deepEqual(read(started.id).tasks[0], original);
  const safe = await inbox({ action: "list" }, "mcp");
  assert.doesNotMatch(
    JSON.stringify(safe),
    /private-inbox-note|draft-message|session-fixture|example-project|导读|output mapping/,
  );
  const unshared = await previewTurn({ ...follow, ref: res.ref, shareContext: false, quote: undefined }, "panel");
  assert(!unshared.preview.context && !unshared.preview.quote);
  await assert.rejects(inbox({ action: "configure", repo, profile: {} }, "mcp"));
  await assert.rejects(inbox({ action: "thread", ref: res.ref, includeContent: true, badKey: true }, "mcp"));
});
Deno.test("workspace team, quoted group chat and explicit memory opt-in", async () => {
  const profile = { version: 0, name: "Demo", members: [alpha, beta], memory: "Only mention if explicitly shared" };
  await panel({ action: "configure", repo, profile });
  await assert.rejects(panel({ action: "configure", repo, profile }));
  const chat = { repo, mode: "room", text: "@小周 what changed?" };
  const t = await previewTurn(chat, "panel");
  assert.equal(t.preview.memory, undefined);
  assert.deepEqual(t.preview.recipients.map((m) => m.id), ["beta"]);
  const all = await send({ ...chat, text: "@all contrast these", shareMemory: true });
  const record = read(all.id);
  assert.equal(record.tasks.length, 2);
  for (const item of record.tasks) assert.match(item.prompt, /Only mention if explicitly/);
  assert.equal(threadDetail(all.ref).turns[0].tasks.length, 2);
  await assert.rejects(previewTurn({ ...chat, text: "No explicit recipient" }, "panel"));
  await assert.rejects(previewTurn({ ...ask, members: [{ ...alpha, engine: "cursor-cloud" }] }, "panel"));
  await assert.rejects(previewTurn({ ...ask, ref: all.ref, mode: "reply", quote: runs[0] + "/alpha" }, "panel"));
  const q = record.tasks[0];
  q.attempts[0].resultText = "Brief.\nQUESTION: Select?\nOPTION: A\nOPTION: B";
  assert.deepEqual(question(q), { text: "Select?", choices: ["A", "B"] });
  const now = Date.now();
  await panel({ action: "update", ref: all.ref, version: 0, patch: { laterUntil: now + 30000 } });
  assert.equal(listInbox({ filter: "later" }, now).total, 1);
  assert.equal(listInbox({ filter: "later" }, now + 30001).total, 0);
  const winning = await previewTurn(chat, "panel");
  await panel({ action: "configure", repo, profile: { ...profile, version: 1, memory: "changed" } });
  await assert.rejects(sendTurn(winning.preview.token, "panel"));
});
Deno.test("local view requires the panel session and host workers cannot access inbox", async () => {
  assert.equal((await P.panelRequest("/api/inbox", "POST", { action: "list" })).status, 200);
  const page = await P.ensurePanel({ port: 0, open: false });
  assert(page);
  try {
    const origin = new URL(page.baseUrl).origin;
    const response = await fetch(origin + "/api/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json", origin },
      body: '{"action":"list"}',
    });
    assert.equal(response.status, 403);
    await response.text();
    const html = await (await fetch(page.baseUrl)).text();
    assert.match(html, /id="desk-open"/);
    Deno.env.set("DS_WORKERS_DEPTH", "1");
    await assert.rejects(inbox({ action: "list" }, "nested"));
    Deno.env.delete("DS_WORKERS_DEPTH");
  } finally {
    await P.shutdownPanel();
  }
});
Deno.test("herdr projects local metadata only and cannot address remote screens", async () => {
  const items = herdrRows({
    terminals: [
      {
        address: "t11",
        state: "live",
        name: "Test",
        cwd: "not-shared",
        argv: ["private-value"],
        status: { state: "working", msg: "prompt" },
      },
      { address: "t22", state: "live", status: { state: "blocked", kind: "question", app: "agent" } },
      { address: "remote/t2", state: "finished" },
    ],
  });
  assert.deepEqual(items.map((i) => i.id), ["t22", "t11"]);
  assert.doesNotMatch(JSON.stringify(items), /prompt|not-shared|private-value/);
  await assert.rejects(inbox({ action: "screen", terminal: "t22" }, "mcp"));
  await assert.rejects(panel({ action: "screen", terminal: "t22", socket: "invalid" }));
});
Deno.test("workspace cards are separate, user-selected memory goes only to the previewed turn", async () => {
  const other = await panel({ action: "create", name: "隔离笔记" });
  assert("repo" in other && other.repo);
  const project = other.repo;
  assert.equal(await G.repoRoot(project), project);
  const saved = await panel({
    action: "collect",
    repo,
    card: { kind: "memory", title: "单位", text: "Only show ppm.", tags: ["units"] },
  });
  assert("card" in saved && saved.card);
  const again = await panel({ action: "cards", repo, kind: "memory", query: "ppm" });
  assert("items" in again && again.items?.length === 1);
  const blank = await panel({ action: "cards", repo: project, kind: "memory" });
  assert("items" in blank && blank.items?.length === 0);
  await assert.rejects(panel({ action: "preview", ...ask, repo: project, memoryIds: [saved.card.id] }));
  const shared = await panel({ action: "preview", ...ask, memoryIds: [saved.card.id] });
  assert("preview" in shared && shared.preview && "memory" in shared.preview);
  assert.match(shared.preview.memory!, /Only show ppm/);
  await assert.rejects(inbox({ action: "preview", ...ask, memoryIds: [saved.card.id] }, "mcp"));
  const unshared = await previewTurn(ask, "panel");
  assert.equal(unshared.preview.memory, undefined);
  await assert.rejects(panel({ action: "forget", repo, id: saved.card.id, version: 2 }));
  await panel({ action: "forget", repo, id: saved.card.id, version: 1 });
  const offered = await panel({ action: "preview", ...ask, repo: project });
  assert("preview" in offered && offered.preview);
  await G.git(project, ["commit", "--allow-empty", "-qm", "advance"], { env: G.IDENTITY });
  await assert.rejects(panel({ action: "send", token: offered.preview.token }));
});

Deno.test("one scoped edit writes only its worktree, exposes file and diff views and preserves a standalone artifact", async () => {
  const input = { ...ask, text: "create demo", files: ["demo"] };
  const made = await send(input);
  const entry = read(made.id).tasks[0];
  assert.equal(entry.role, "implement");
  assert.deepEqual(entry.changed, ["demo"]);
  assert.deepEqual(await G.changes(repo), "");
  assert.throws(() => Deno.statSync(join(repo, "demo")), Deno.errors.NotFound);
  const file = await panel({ action: "file", ref: made.ref, path: "demo" });
  assert("text" in file && file.text === "first");
  const diff = await panel({ action: "files", ref: made.ref });
  assert("diff" in diff && diff.diff.includes("+first"));
  const stored = await panel({
    action: "collect",
    repo,
    card: { kind: "artifact", title: "Demo", text: file.text, source: made.ref, language: "text", tags: [] },
  });
  assert("card" in stored && stored.card);
  await H.cleanup({ runId: made.id, force: true });
  runs.pop();
  const still = await panel({ action: "card", repo, id: stored.card.id });
  assert("card" in still && still.card?.text === "first");
  await assert.rejects(inbox({ action: "preview", ...input }, "mcp"));
  for (const files of [["../outside"], ["**"], ["/root"], [".env"], ["."], ["src/*.ts"], ["a\\b"], [".git/HEAD"]]) {
    await assert.rejects(previewTurn({ ...input, files }, "panel"));
  }
  await assert.rejects(previewTurn({ repo, mode: "room", text: "@all edit", files: ["demo"] }, "panel"));
});

Deno.test("failed tasks hand off from the original base and never silently forward raw errors or modifications", async () => {
  const ticket = await previewTurn({ ...ask, text: "simulate error" }, "panel");
  const failed = await sendTurn(ticket.preview.token, "panel");
  runs.push(failed.id);
  await H.wait({ runId: failed.id, timeoutSec: 20 });
  const source = read(failed.id).tasks[0];
  assert.equal(source.state, "failed");
  await assert.rejects(previewTurn({ ref: failed.ref, mode: "reply", members: [alpha], text: "again" }, "panel"));
  const preview = await previewTurn({
    ref: failed.ref,
    mode: "handoff",
    members: [beta],
    text: "try a different approach",
  }, "panel");
  assert.equal(preview.preview.base, source.baseSha);
  assert(preview.preview.recovery);
  assert.doesNotMatch(JSON.stringify(preview), /provider-private-error/);
  await assert.rejects(
    previewTurn({ ref: failed.ref, mode: "handoff", members: [beta], text: "restore", useCheckpoint: true }, "panel"),
  );
  const moved = await sendTurn(preview.preview.token, "panel");
  runs.push(moved.id);
  await wait(moved.id);
  assert.equal(moved.key, failed.key);
  assert.equal(threadDetail(moved.ref).row.phase, "done");
  assert.equal(read(failed.id).tasks[0].state, "failed");
});

Deno.test("saved outputs still open, edit and export after the source logs and Git folder are gone", async () => {
  const dir = await Deno.makeTempDir({ dir: root, prefix: "independent-" });
  await G.git(dir, ["init", "-q"]);
  await G.git(dir, ["commit", "--allow-empty", "-qm", "base"], { env: G.IDENTITY });
  const real = await G.repoRoot(dir);
  const r = await send({ ...ask, repo: real });
  const stored = await panel({
    action: "collect",
    repo: real,
    card: { kind: "artifact", title: "Tabular", text: "x,y\n1,2", language: "csv", tags: ["report"], source: r.ref },
  });
  assert("card" in stored && stored.card);
  const preview = await panel({ action: "preview", ...ask, repo: real, memoryIds: [stored.card.id] });
  assert("preview" in preview && preview.preview && "memory" in preview.preview);
  assert.match(preview.preview.memory!, /1,2/);
  const revised = await panel({
    action: "collect",
    repo: real,
    card: {
      id: stored.card.id,
      version: 1,
      kind: "artifact",
      title: "Tabular",
      text: "x,y\n1,3",
      tags: [],
      source: r.ref,
    },
  });
  assert("card" in revised && revised.card);
  await assert.rejects(sendTurn(preview.preview.token, "panel"));
  await H.cleanup({ runId: r.id, force: true, deleteLogs: true });
  runs.pop();
  await Deno.rename(dir, dir + "-offline");
  const workspaces = await panel({ action: "list" });
  assert("projects" in workspaces && workspaces.projects?.some((w) => "path" in w && w.path === real));
  const item = await panel({ action: "card", repo: real, id: stored.card.id });
  assert("card" in item && item.card?.text.includes("1,3"));
  await panel({
    action: "collect",
    repo: real,
    card: {
      id: stored.card.id,
      version: 2,
      kind: "artifact",
      title: "Report",
      text: "updated",
      tags: [],
      source: r.ref,
    },
  });
  await panel({ action: "forget", repo: real, id: stored.card.id, version: 3 });
  await assert.rejects(panel({ action: "card", repo: real, id: stored.card.id }));
});

Deno.test("unauthorized terminal launches fail before any model or program starts", async () => {
  await assert.rejects(inbox({ action: "terminalPreview", repo, agent: "pi" }, "mcp"));
  await assert.rejects(panel({ action: "terminalPreview", repo, agent: "pi" }));
  await assert.rejects(panel({ action: "terminalConfirm", token: "bad-token" }));
});

Deno.test("cleanup leaves the thread readable from the archive", async () => {
  for (const runId of runs) await H.cleanup({ runId, force: true });
  assert.equal(listInbox({ filter: "inbox" }).total, 0);
  assert.equal(listInbox({ filter: "archive" }).total, 4);
  await assert.rejects(
    previewTurn({ mode: "reply", ref: runs[0] + "/alpha", members: [alpha], text: "Again" }, "panel"),
  );
  await H.shutdown();
  Deno.removeSync(root, { recursive: true });
});
