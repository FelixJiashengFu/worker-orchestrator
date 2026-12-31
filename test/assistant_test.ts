import { strict as assert } from "node:assert";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Fields } from "../server/assistant/common.ts";
import type { Chat } from "../server/assistant/threads.ts";

const root = await Deno.makeTempDir({ prefix: "wo-native-assistant-" });
Deno.env.set("DS_WORKERS_HOME", root);
Deno.env.set("DS_WORKERS_DEPTH", "0");
Deno.env.delete("DS_WORKERS_MCP_FILE");
Deno.env.delete("DS_WORKERS_SKILL_DIRS");
const { STATE_HOME } = await import("../server/util.ts");
assert.equal(STATE_HOME, root);
const { assistant, stopAssistant } = await import("../server/assistant/core.ts");
const { getThread, details, readImages } = await import("../server/assistant/threads.ts");
const { saveProvider, listProviders, resolveRoute } = await import("../server/assistant/providers.ts");
const { previewConversation, sendConversation } = await import("../server/assistant/chat.ts");
const S = await import("../server/project-store.ts");
const { item, libraryAction } = await import("../server/assistant/library.ts");
const { generate } = await import("../server/assistant/protocol.ts");
const { panelRequest, ensurePanel, shutdownPanel } = await import("../server/panel.ts");
const { fields, rows } = await import("../server/assistant/common.ts");
const ask = async (action: string, p: Fields = {}) => fields(await assistant({ action, ...p }, "panel"));
const title = "资料与模型";
const key = "only-here-do-not-echo-this-value";
const calls: { path: string; headers: Headers; body: Fields }[] = [];
let hang = false;
function response(route: string) {
  switch (route) {
    case "chat":
      return [{ choices: [{ delta: { content: "Hello " } }] }, {
        choices: [{ delta: { content: "测试" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 2 },
      }];
    case "responses":
      return [{ type: "response.output_text.delta", delta: "Hello " }, {
        type: "response.output_text.delta",
        delta: "测试",
      }, { type: "response.completed", response: { usage: { input_tokens: 8, output_tokens: 2 } } }];
    case "gemini":
      return [{ candidates: [{ content: { parts: [{ text: "Hidden", thought: true }, { text: "Hello " }] } }] }, {
        candidates: [{ content: { parts: [{ text: "测试" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2 },
      }];
    default:
      return [
        { type: "message_start", message: { usage: { input_tokens: 8 } } },
        { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Hidden" } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "Hello 测试" } },
        { type: "message_delta", usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ];
  }
}
async function serve(fn: (base: string) => Promise<void>) {
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const u = new URL(req.url);
    if (u.pathname.endsWith("/models")) return Response.json({ data: [{ id: "sample" }, { id: "vision" }] });
    if (u.pathname.startsWith("/redirect")) return Response.redirect(new URL("/unexpected", u), 307);
    if (u.pathname.startsWith("/failure")) return Response.json({ error: key }, { status: 401 });
    const body = await req.json();
    calls.push({ path: u.pathname, headers: req.headers, body });
    if (hang) {
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"start"}}]}\n\n'));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    if (body.model === "tool") {
      return Response.json({
        choices: [{ message: { tool_calls: [{ function: { name: "current_time", arguments: "{}" } }] } }],
      });
    }
    if (body.model === "secret") return Response.json({ choices: [{ message: { content: "Response " + key } }] });
    if (body.stream === false) return Response.json({ choices: [{ message: { content: "complete" } }] });
    const protocol = u.pathname.split("/")[1];
    const chunks = response(protocol).map((v) => "data: " + JSON.stringify(v) + "\r\n\r\n").join("");
    const bytes = new TextEncoder().encode(chunks);
    return new Response(
      new ReadableStream({
        start(c) {
          for (let at = 0; at < bytes.length; at += 5) c.enqueue(bytes.slice(at, at + 5));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream; charset=utf-8" } },
    );
  });
  try {
    await fn("http://127.0.0.1:" + server.addr.port);
  } finally {
    hang = false;
    await server.shutdown();
  }
}
async function settled(id: string) {
  const until = Date.now() + 8000;
  while (getThread(id).busy && Date.now() < until) await new Promise((r) => setTimeout(r, 30));
  const result = details(id);
  assert(!result.chat.busy);
  return result;
}
const photo = {
  title: "image.png",
  mime: "image/png" as const,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZqQAAAAASUVORK5CYII=",
};
Deno.test("native adapters normalize four wire protocols, images and usage; keys stay bound to the selected route", () =>
  serve(async (base) => {
    for (const protocol of ["chat", "responses", "anthropic", "gemini"]) {
      const saved = await saveProvider({
        source: "custom",
        name: protocol,
        protocol,
        base: base + "/" + protocol,
        key,
        models: ["sample"],
      });
      const probe = await ask("providerProbe", { id: saved.id, revision: saved.revision });
      assert.deepEqual(probe.models, ["sample", "vision"]);
      const output = await generate(
        resolveRoute(saved.id, "sample"),
        {
          system: "system",
          lines: [{ role: "user", text: "Test", images: [photo] }],
          tools: [],
          stream: true,
          effort: "auto",
        },
        new AbortController().signal,
        () => {},
      );
      assert.deepEqual(output, { text: "Hello 测试", input: 8, output: 2, tools: [], partial: false });
      const c = calls.at(-1)!;
      assert(JSON.stringify(c.body).includes(photo.data));
      assert(!JSON.stringify(c.body).includes(key));
      assert(
        c.headers.get("authorization") === "Bearer " + key || c.headers.get("x-api-key") === key ||
          c.headers.get("x-goog-api-key") === key,
      );
      assert(!JSON.stringify(saved).includes(key));
    }
    const p = await saveProvider({
      source: "custom",
      base: base + "/chat",
      key,
      models: ["secret"],
      password: "A passphrase only for testing",
    });
    const route = resolveRoute(p.id, "secret");
    const result = await generate(
      route,
      { system: "", lines: [{ role: "user", text: "Hi" }], tools: [], stream: false, effort: "auto" },
      new AbortController().signal,
      () => {},
    );
    assert(!result.text.includes(key));
    const params = { id: p.id, revision: p.revision };
    await ask("providerLock", params);
    assert.throws(() => resolveRoute(p.id, "secret"));
    await assert.rejects(ask("providerUnlock", { ...params, password: "wrong-password" }), /解锁/);
    await ask("providerUnlock", { ...params, password: "A passphrase only for testing" });
    assert(resolveRoute(p.id, "secret"));
    const next = await saveProvider({
      ...params,
      source: "custom",
      name: "new",
      base: base + "/responses",
      models: ["abc"],
    });
    assert(!next.hasKey && !next.protected);
    assert(!JSON.stringify(listProviders()).includes(key));
    assert(!Deno.readTextFileSync(join(root, "assistant.sqlite")).includes(key));
    await assert.rejects(saveProvider({ source: "custom", base: "http://example.com/v1", models: [] }));
    for (const path of ["failure", "redirect"]) {
      const s = await saveProvider({ source: "custom", base: base + "/" + path, models: ["sample"] });
      await assert.rejects(
        generate(
          resolveRoute(s.id, "sample"),
          { system: "", lines: [], stream: true, effort: "auto", tools: [] },
          new AbortController().signal,
          () => {},
        ),
        (e) => e instanceof Error && !e.message.includes(key),
      );
    }
  }));
function extra(kind: string, data: Fields) {
  const value = libraryAction("librarySave", { kind, data });
  assert("item" in value && value.item);
  return value.item;
}
Deno.test("project conversations include reviewed text, guard against edits, fork with images and move without stale context", () =>
  serve(async (base) => {
    const p = await saveProvider({ source: "custom", base: base + "/chat", models: ["sample", "vision"] });
    const project = S.createProject(root, { name: title, instructions: "speak softly", memory: "project data" });
    S.saveItems(project.id, 1, [{ title: "intro", kind: "knowledge", text: "morning" }, {
      title: "unused",
      kind: "knowledge",
      text: "hiddenitem",
      enabled: false,
    }]);
    const remembered = extra("memory", { title: "terms", body: "ppm preferred" });
    const skill = extra("skill", { title: "speak", body: "cite primary sources" });
    const data = {
      provider: p.id,
      model: "sample",
      text: "test message",
      project: project.id,
      skills: [skill.id],
      memories: [remembered.id],
      images: [photo],
    };
    const before = calls.length;
    const preview = () => previewConversation(data, "panel").preview;
    const old = preview();
    assert.equal(calls.length, before);
    assert(!JSON.stringify(old).includes(photo.data));
    S.editProject(project.id, 2, { instructions: "Use references" });
    assert.throws(() => sendConversation(old.token, "panel"), /更新/);
    const fresh = preview();
    assert.throws(() => sendConversation(fresh.token, "other"));
    const { id } = sendConversation(fresh.token, "panel");
    assert.throws(() => sendConversation(fresh.token, "panel"));
    const d = await settled(id);
    const payload = JSON.stringify(calls.at(-1)!.body);
    for (
      const marker of ["ppm preferred", "Use references", "project data", "morning", "cite primary sources", photo.data]
    ) assert(payload.includes(marker));
    assert(!payload.includes("hiddenitem"));
    assert.equal(d.messages[1].text, "Hello 测试");
    assert.equal(readImages(d.messages[0].id).length, 1);
    const fork = await ask("fork", { id, revision: d.chat.revision, message: d.messages[1].id });
    assert.equal(details(fork.id).messages.length, 2);
    assert.equal(readImages(details(fork.id).messages[0].id).length, 1);
    const follow = { ...data, model: "vision", id, revision: d.chat.revision, images: [], text: "second message" };
    const movedPreview = previewConversation(follow, "panel").preview;
    assert.equal(movedPreview.history.length, 2);
    const newChat = (await ask("editChat", {
      id,
      revision: d.chat.revision,
      project: "",
      patch: { folder: "testing", pinned: true },
    })).chat as Chat;
    assert.throws(() => sendConversation(movedPreview.token, "panel"));
    const again =
      previewConversation({ ...follow, revision: newChat.revision, project: "", skills: [], memories: [] }, "panel")
        .preview;
    sendConversation(again.token, "panel");
    await settled(id);
    const body = JSON.stringify(calls.at(-1)?.body);
    for (const marker of ["project data", "morning", "ppm preferred", photo.data]) assert(!body.includes(marker));
    assert(body.includes("Hello 测试"));
    assert.equal((await ask("chats", { query: "second message", folder: "testing", filter: "pinned" })).total, 1);
    assert.equal((await ask("chats", { project: project.id })).total, 1);
    assert.equal(fields((await ask("usage")).summary).measured, 2);
    const saved = await ask("draft", { id, text: "draft" });
    assert.equal(saved.draft, "draft");
    await assert.rejects(ask("draft", { id, text: "stale" }));
  }));
Deno.test("rooms address only named roles; one-shot tool approval; stop and archive", () =>
  serve(async (base) => {
    const p = await saveProvider({ source: "custom", base: base + "/chat", name: "Test", models: ["sample", "tool"] });
    const first = extra("bot", { title: "小甲", provider: p.id, model: "sample", body: "Role A" });
    const second = extra("bot", { title: "小乙", provider: p.id, model: "sample", body: "Role B" });
    const room = extra("room", { title: "Group", members: [first.id, second.id], body: "Shared room" });
    const q = { room: room.id, text: "@小甲 复核" };
    assert.equal(previewConversation(q, "panel").preview.members.length, 1);
    assert.throws(() => previewConversation({ ...q, text: "none" }, "panel"));
    const all = previewConversation({ ...q, text: "@全体 复核" }, "panel").preview;
    const group = sendConversation(all.token, "panel");
    assert.equal((await settled(group.id)).messages.length, 3);
    assert(calls.slice(-2).every((c) => JSON.stringify(c.body).includes("Shared room")));
    const tool =
      previewConversation({ provider: p.id, model: "tool", text: "time?", tools: ["current_time"] }, "panel").preview;
    const result = await settled(sendConversation(tool.token, "panel").id);
    const msg = result.messages[1];
    assert.equal(rows(msg.meta.tools)[0].name, "current_time");
    const offered = fields(
      (await ask("toolPreview", { name: "current_time", args: {}, message: msg.id, index: 0 })).preview,
    );
    const duplicate = fields(
      (await ask("toolPreview", { name: "current_time", args: {}, message: msg.id, index: 0 })).preview,
    );
    assert.equal(rows((await ask("pulse")).chats).find((c) => c.id === msg.chat)?.pending, 1);
    await assert.rejects(assistant({ action: "toolConfirm", token: offered.token }, "embedded"));
    assert((await ask("toolConfirm", { token: offered.token })).text);
    await assert.rejects(ask("toolConfirm", { token: offered.token }));
    await assert.rejects(ask("toolConfirm", { token: duplicate.token }));
    assert.equal(rows((await ask("pulse")).chats).find((c) => c.id === msg.chat)?.pending, 0);
    hang = true;
    const hold = previewConversation({ provider: p.id, text: "hold turn" }, "panel").preview;
    const id = sendConversation(hold.token, "panel").id;
    await new Promise((r) => setTimeout(r, 80));
    await ask("stop", { id, revision: getThread(id).revision });
    const stopped = await settled(id);
    assert.equal(stopped.messages[1].state, "stopped");
    const archived = (await ask("editChat", { id, revision: stopped.chat.revision, patch: { archived: true } }))
      .chat as Chat;
    await assert.rejects(ask("deleteChat", { id, revision: archived.revision, confirm: "no" }));
    await ask("deleteChat", { id, revision: archived.revision, confirm: archived.title });
    assert.throws(() => getThread(id));
  }));
Deno.test("MCP connects only to operator-configured stdio servers and revalidates before use", async () => {
  const p = S.createProject(root, { name: "MCP" });
  S.saveItems(p.id, 1, [{ kind: "knowledge", title: "records", text: "spectroscopy lesson 5" }]);
  const grant = S.projectAccess(p.id, 2, "enable").connection!;
  const path = join(root, "assistant-mcp.json");
  Deno.writeTextFileSync(path, JSON.stringify({ mcpServers: { trusted: grant.config } }));
  const data = await ask("discover", { id: "trusted" });
  const tool = rows(data.tools).find((t) => t.server === "trusted" && t.original === "project_search")!;
  assert(tool);
  const args = { name: tool.name, args: { query: "spectroscopy" } };
  const ticket = fields((await ask("toolPreview", args)).preview);
  const text = String((await ask("toolConfirm", { token: ticket.token })).text);
  assert.match(text, /lesson 5/);
  const expired = fields((await ask("toolPreview", args)).preview);
  Deno.writeTextFileSync(path, '{"mcpServers":{}}');
  await assert.rejects(ask("toolConfirm", { token: expired.token }));
  await assert.rejects(ask("discover", { id: "unknown", command: fileURLToPath(import.meta.url) }));
  const skill = extra("skill", { title: "test", body: "Do math." });
  assert.equal(item("skill", skill.id).data.title, "test");
});
Deno.test("untrusted windows cannot read assistant data; embedded panels cannot accept secrets", async () => {
  const panel = await ensurePanel({ port: 0, open: false });
  assert(panel);
  try {
    const origin = new URL(panel.baseUrl).origin;
    const req = await fetch(origin + "/api/assistant", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: '{"action":"chats"}',
    });
    assert.equal(req.status, 403);
    await req.text();
    assert.equal((await panelRequest("/api/assistant", "POST", { action: "home" })).status, 200);
    assert.equal((await panelRequest("/api/assistant", "POST", { action: "providerSave", data: {} })).status, 403);
    await assert.rejects(assistant({ action: "chats" }, "mcp"));
    Deno.env.set("DS_WORKERS_DEPTH", "1");
    await assert.rejects(ask("chats"));
  } finally {
    Deno.env.set("DS_WORKERS_DEPTH", "0");
    await shutdownPanel();
  }
});
Deno.test("remove assistant fixtures", async () => {
  await stopAssistant();
  Deno.removeSync(root, { recursive: true });
});
