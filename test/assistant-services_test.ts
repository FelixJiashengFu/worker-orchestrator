import { strict as assert } from "node:assert";
import { join } from "node:path";
import type { Fields } from "../server/assistant/common.ts";

const root = await Deno.makeTempDir({ prefix: "wo-services-" });
for (const name of Object.keys(Deno.env.toObject())) {
  if (
    name.startsWith("WO_MOBILE_") || ["DS_WORKERS_MCP_FILE", "WO_LLAMA_SERVER", "DS_WORKERS_SKILL_DIRS"].includes(name)
  ) Deno.env.delete(name);
}
Deno.env.set("DS_WORKERS_HOME", root);
Deno.env.set("DS_WORKERS_DEPTH", "0");
const { STATE_HOME } = await import("../server/util.ts");
assert.equal(STATE_HOME, root);
const { assistant, stopAssistant } = await import("../server/assistant/core.ts");
const { inbox } = await import("../server/inbox.ts");
const { fields, rows } = await import("../server/assistant/common.ts");
const { git, headSha, IDENTITY } = await import("../server/git.ts");
const { remoteServer } = await import("../server/assistant/mcp-http.ts");
const act = async (action: string, p: Fields = {}) => fields(await assistant({ action, ...p }, "panel"));
const panel = async (action: string, p: Fields = {}) => fields(await inbox({ action, ...p }, "panel", "panel"));
async function action(project: unknown, name: string, args: Fields) {
  const { preview } = await act("toolPreview", { project, name, args });
  return fields(preview);
}
const execute = (p: Fields) => act("toolConfirm", { token: p.token });

Deno.test("personal projects start without Git and can acquire a workspace exactly once", async () => {
  const p = fields((await panel("projectCreate", { data: { name: "Readings" }, repo: null })).project);
  assert.equal(p.repo, "");
  assert(!rows((await panel("list")).projects).some((r) => !r.path));
  await assert.rejects(action(p.id, "read_file", { path: "main.ts" }));
  const params = { projectId: p.id, version: p.version };
  await assert.rejects(inbox({ action: "projectWorkspace", ...params }, "mcp", "mcp"));
  const bound = fields((await panel("projectWorkspace", params)).project);
  assert(Deno.realPathSync(String(bound.repo)).startsWith(Deno.realPathSync(root)));
  await assert.rejects(panel("projectWorkspace", { ...params, version: bound.version }));
  const repo = String(bound.repo);
  await git(repo, ["config", "core.autocrlf", "false"]);
  Deno.writeTextFileSync(join(repo, "guide.md"), "Hello\nContents\n");
  Deno.writeTextFileSync(join(repo, ".env"), "private fixture");
  await git(repo, ["add", "guide.md", ".env"]);
  await git(repo, ["commit", "-qm", "seed"], { env: IDENTITY });
  const start = await headSha(repo);
  Deno.writeTextFileSync(join(repo, "guide.md"), "My own staged contents\n");
  await git(repo, ["add", "guide.md"]);
  Deno.writeTextFileSync(join(repo, "guide.md"), "My unstaged changes\n");
  const before = (await git(repo, ["status", "--porcelain"])).stdout;
  const list = await execute(await action(p.id, "list_files", {}));
  assert.match(String(list.text), /guide.md/);
  assert(!String(list.text).includes(".env"));
  const guide = await execute(await action(p.id, "read_file", { path: "guide.md" }));
  assert.match(String(guide.text), /Hello/);
  assert(!String(guide.text).includes("My own"));
  const match = JSON.parse(String((await execute(await action(p.id, "find_in_files", { query: "Contents" }))).text));
  assert.equal(match.matches[0].line, 2);
  for (const path of ["../external", ".env", "src/../a", "/abs", "secret.txt"]) {
    await assert.rejects(action(p.id, "read_file", { path }));
    await assert.rejects(action(p.id, "write_file", { path, text: "rejected" }));
  }
  await assert.rejects(action(p.id, "write_file", { path: "guide.md", text: "replacement" }));
  const edit = await action(p.id, "edit_file", { path: "guide.md", find: "Hello", replace: "Bonjour" });
  assert.equal(fields(edit.workspace).after, "Bonjour\nContents\n");
  assert.equal((await git(repo, ["branch", "--list", "dsh/proposal-*"])).stdout.trim(), "");
  const reply = JSON.parse(String((await execute(edit)).text));
  assert.equal((await git(repo, ["show", reply.branch + ":guide.md"])).stdout, "Bonjour\nContents\n");
  await assert.rejects(execute(edit));
  assert.equal((await git(repo, ["show", ":guide.md"])).stdout, "My own staged contents\n");
  assert.equal(Deno.readTextFileSync(join(repo, "guide.md")), "My unstaged changes\n");
  assert.equal((await git(repo, ["status", "--porcelain"])).stdout, before);
  const write = await action(p.id, "write_file", { path: "next.md", text: "new\n" });
  const proposal = JSON.parse(String((await execute(write)).text));
  assert.equal((await git(repo, ["show", proposal.branch + ":next.md"])).stdout, "new\n");
  assert.equal(await headSha(repo), start);
  const stale = await action(p.id, "write_file", { path: "stale.md", text: "old" });
  await git(repo, ["commit", "-qm", "another commit"], { env: IDENTITY });
  await assert.rejects(execute(stale));
});

Deno.test("Streamable HTTP MCP negotiates a new connection, parses SSE and requires one-shot approval", async () => {
  const key = "only-for-the-test-service";
  Deno.env.set("WO_MCP_FIXTURE", key);
  const calls: string[] = [];
  let closed = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    if (req.headers.get("Authorization") !== "Bearer " + key) return new Response(null, { status: 403 });
    const session = req.headers.get("Mcp-Session-Id");
    if (req.method === "DELETE") {
      if (session === "fixture") closed++;
      return new Response(null, { status: 204 });
    }
    const { method, id } = await req.json();
    calls.push(method);
    if (method === "initialize") {
      return Response.json({
        id,
        jsonrpc: "2.0",
        result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
      }, { headers: { "Mcp-Session-Id": "fixture" } });
    }
    if (session !== "fixture" || req.headers.get("MCP-Protocol-Version") !== "2025-06-18") {
      return new Response(null, { status: 403 });
    }
    if (!id) return new Response(null, { status: 202 });
    const result = method === "tools/list"
      ? { tools: [{ name: "demo", inputSchema: { type: "object", properties: {} } }] }
      : { content: [{ type: "text", text: "ok " + key }] };
    const data = JSON.stringify({ jsonrpc: "2.0", id, result });
    return new Response(": wait\r\n\r\ndata: " + data + "\r\n\r\n", {
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  });
  const url = "http://127.0.0.1:" + server.addr.port + "/mcp";
  const config = join(root, "assistant-mcp.json");
  try {
    assert.throws(() => remoteServer({ url: "http://example.org/mcp" }));
    assert.throws(() => remoteServer({ url, tokenEnv: "OTHER_KEY" }));
    Deno.writeTextFileSync(config, JSON.stringify({ mcpServers: { demo: { url, tokenEnv: "WO_MCP_FIXTURE" } } }));
    assert(!(JSON.stringify(await act("tools"))).includes(key));
    assert.equal(calls.length, 0);
    const tools = await act("discover", { id: "demo" });
    const name = String(rows(tools.tools).find((t) => t.original === "demo")!.name);
    const ticket = await action("", name, {});
    assert.equal(calls.filter((m) => m === "tools/call").length, 0);
    const result = await execute(ticket);
    assert(!String(result.text).includes(key));
    assert.match(String(result.text), /ok/);
    await assert.rejects(execute(ticket));
    assert.equal(calls.filter((m) => m === "tools/call").length, 1);
    assert.equal(closed, 2);
  } finally {
    await server.shutdown();
    Deno.env.delete("WO_MCP_FIXTURE");
    await Deno.remove(config).catch(() => {});
  }
});
Deno.test("pairing has a separate listener, one-use handoff and no access to panel routes", async () => {
  const offer = "v=0\r\na=fingerprint:sha-256 fixture\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
  const args = { mode: "offer", sdp: offer };
  await assert.rejects(assistant({ action: "device", ...args }, "embedded"));
  Deno.env.set("WO_MOBILE_HOST", "0.0.0.0");
  await assert.rejects(act("device", args));
  Deno.env.delete("WO_MOBILE_HOST");
  try {
    const invited = await act("device", args);
    const { origin, hash } = new URL(String(invited.url));
    const token = hash.slice(1);
    const request = async (body: Fields, source = origin) => {
      const reply = await fetch(origin + "/pair", {
        method: "POST",
        headers: { origin: source, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: reply.status, ...fields(await reply.json()) };
    };
    assert.equal((await request({ token }, "https://invalid.example")).status, 410);
    const one = fields(await request({ token }));
    assert.equal(one.offer, offer);
    assert.equal((await request({ token })).status, 410);
    assert.equal((await request({ token, claim: one.claim, answer: offer })).status, 200);
    assert.equal((await act("device", { mode: "poll", id: invited.id })).answer, offer);
    assert.equal((await act("device", { mode: "poll", id: invited.id })).ended, true);
    const response = await fetch(origin + "/api/assistant");
    assert.equal(response.status, 410);
    await response.body?.cancel();
    const fresh = await act("device", args);
    await act("device", { mode: "cancel", id: fresh.id });
    assert.equal((await request({ token: new URL(String(fresh.url)).hash.slice(1) })).status, 410);
  } finally {
    await stopAssistant();
  }
});
Deno.test("bundled model options cannot be replaced with arbitrary downloads or started by an embedded surface", async () => {
  const status = await act("local", { mode: "status" });
  assert.equal(status.phase, "off");
  for (const model of rows(status.models)) {
    assert.match(String(model.sha256), /^[0-9a-f]{64}$/);
    await assert.rejects(act("local", { mode: "start", id: model.id, sha256: model.sha256 }));
    await assert.rejects(act("local", { mode: "download", id: model.id, sha256: "wrong" }));
  }
  await assert.rejects(act("local", { mode: "download", url: "https://example.org" }));
  await assert.rejects(assistant({ action: "local", mode: "status" }, "embedded"));
});
Deno.test("bulk archive restores only visible messages, preserves saved replies and excludes model credentials", async () => {
  const imported = fields(
    (await act("importPreview", {
      title: "Tide",
      content: JSON.stringify({
        messages: [{ role: "user", text: "A" }, { role: "assistant", text: "B", author: "Harbour" }],
      }),
    })).preview,
  );
  const { id } = await act("importConfirm", { token: imported.token });
  const detail = await act("chat", { id });
  await act("starMessage", { id, message: rows(detail.messages)[1].id, saved: true });
  await act("providerSave", {
    data: {
      name: "portable",
      models: ["example"],
      source: "custom",
      base: "http://127.0.0.1:58880/v1",
      key: "only-in-this-test",
    },
  });
  const archive = await act("exportArchive", { archived: true });
  assert(!JSON.stringify(archive).includes("only-in-this-test"));
  assert.equal(archive.count, 1);
  const copy = fields(archive.copy);
  const { preview } = await act("restorePreview", { copy });
  await assert.rejects(assistant({ action: "restoreConfirm", token: fields(preview).token }, "embedded"));
  assert.equal((await act("restoreConfirm", { token: fields(preview).token })).restored, 1);
  await assert.rejects(act("restoreConfirm", { token: fields(preview).token }));
  const list = rows((await act("chats", { query: "from:harbour is:saved after:2000-01-01" })).items);
  assert.equal(list.length, 2);
  const other = fields((await act("chat", { id: list.find((c) => c.id !== id)?.id })).chat);
  assert.equal(other.project, "");
  assert.equal(fields(other.settings).historyChars, 0);
  assert.equal((await act("chats", { query: "before:2001-01-01 model:none" })).total, 0);
  await assert.rejects(
    act("restorePreview", {
      copy: { ...copy, chats: [{ title: "X", messages: [{ role: "system", text: "not permitted" }] }] },
    }),
  );
});
Deno.test("preference defaults stay local; optional matching is visible in the outgoing preview", async () => {
  const data = { name: "A", notify: true, autoTools: true, autoSkills: true, recall: true };
  const settings = await act("savePreferences", { data });
  assert.equal(fields(fields((await act("home")).preferences).data).name, "A");
  await assert.rejects(act("savePreferences", { data, id: settings.id, revision: 0 }));
  await assert.rejects(assistant({ action: "savePreferences", data }, "embedded"));
  await act("librarySave", { kind: "skill", data: { title: "format_notes", body: "Use headings.", tags: ["摘要"] } });
  const { providers } = await act("providers");
  const provider = rows(providers)[0].id;
  const { preview } = await act("preview", {
    data: { provider, model: "example", text: "今天的论文摘要", autoTools: true, autoSkills: true },
  });
  assert.match(String(fields(preview).system), /Use headings/);
  assert.match(String(fields(preview).toolNames), /current_time/);
  assert.match(String(fields(preview).toolNames), /literature/);
  const ordinary = fields(
    (await act("preview", {
      data: { provider, model: "example", text: "普通消息", autoTools: true, autoSkills: true },
    })).preview,
  );
  assert.equal(ordinary.system, "");
  assert.deepEqual(ordinary.toolNames, []);
});
Deno.test("queued text survives a new preview, stays scoped to one chat and can be removed once", async () => {
  const items = rows((await act("chats")).items);
  const { id } = items[0];
  const added = rows((await act("queued", { id, text: "Next" })).items);
  assert.equal(added[0].text, "Next");
  assert.equal((await act("chat", { id })).queued, 1);
  const remove = added[0].id;
  await assert.rejects(act("queued", { id: items[1].id, remove }));
  const p = rows((await act("providers")).providers)[0];
  const chat = fields((await act("chat", { id })).chat);
  const preview = fields(
    (await act("preview", {
      data: { id, revision: chat.revision, provider: p.id, model: "example", text: "Next", queued: remove },
    })).preview,
  );
  assert.equal((await act("chat", { id })).queued, 1);
  await act("queued", { id, remove });
  await assert.rejects(act("queued", { id, remove }));
  await assert.rejects(act("send", { token: preview.token }));
  assert.equal((await act("chat", { id })).queued, 0);
});
Deno.test("release service fixtures", async () => {
  await stopAssistant();
  Deno.removeSync(root, { recursive: true });
});
