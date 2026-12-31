// The worker panel embedded in a host (MCP App): who gets it, what it is made of, what it may do.
import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { list, object, type Peer, withPeer } from "../server/rpc.ts";
import { cleanEnv } from "../server/util.ts";

const home = Deno.makeTempDirSync({ prefix: "harness-app-" });
const uri = "ui://deepseek-harness/panel.html";
const ui = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
const task = (id: string, over: Record<string, unknown>) => ({
  id, title: id, prompt: "p", files: [], engine: "codex", model: "m", effort: "high", timeoutMin: 30, branch: "b", worktree: "/w",
  baseSha: "a", attempts: [{ n: 1, startedAt: 1, endedAt: 2, exitCode: 1 }], progress: { turns: 0, tools: 0 }, ...over,
});
Deno.mkdirSync(home + "/runs/app-1", { recursive: true });
Deno.writeTextFileSync(home + "/runs/app-1/run.json", JSON.stringify({
  id: "app-1", repo: home + "/demo", createdAt: Date.now(), baseSha: "a", baseLabel: "HEAD", link: [], allowedTools: [],
  permissionMode: "acceptEdits", maxParallel: 2, engine: "codex",
  tasks: [task("bad", { state: "failed", error: "Worker exited with code 1 and no result." }), task("study-like", { state: "failed", cloud: {} })],
}));

function connect<T>(capabilities: unknown, use: (peer: Peer) => Promise<T>, env: Record<string, string> = {}) {
  return withPeer({
    cmd: Deno.execPath(),
    args: ["run", "-A", "--no-config", "--quiet", fileURLToPath(new URL("../server/main.ts", import.meta.url))],
    env: { ...cleanEnv(), DS_WORKERS_HOME: home, DS_WORKERS_HUB: "off", DS_WORKERS_PANEL: "0", DS_WORKERS_PANEL_APP: "", DS_WORKERS_DEPTH: "0", ...env },
    signal: AbortSignal.timeout(20_000),
    shutdownMs: 3000,
  }, async (peer) => {
    const init = await peer.request("initialize", { protocolVersion: "2025-06-18", capabilities });
    assert.equal("resources" in object(init.capabilities), (await names(peer)).includes("panel"));
    return await use(peer);
  });
}
const names = async (peer: Peer) => list((await peer.request("tools/list")).tools).map((t) => String(t.name));
const ask = async (peer: Peer, args: Record<string, unknown>) =>
  (await peer.request("tools/call", { name: "panel_request", arguments: args })).structuredContent as { status: number; body: Record<string, unknown> };

Deno.test("only hosts that can show it get the embedded panel", async () => {
  const [plain, able, configured, worker] = await Promise.all([
    connect({}, names),
    connect(ui, names),
    connect({}, names, { DS_WORKERS_PANEL_APP: "1" }),
    connect(ui, names, { DS_WORKERS_DEPTH: "1" }),
  ]);
  assert(!plain.some((n) => n.startsWith("panel")));
  assert.deepEqual(able.filter((n) => !plain.includes(n)), ["panel", "panel_request"]);
  assert.deepEqual(configured, able);
  assert.deepEqual(worker, plain, "a worker must not reach other people's runs through the panel");
  await connect({}, async (peer) => {
    await assert.rejects(() => peer.request("resources/list"), /-32601/);
    assert.equal((await peer.request("tools/call", { name: "panel_request", arguments: { path: "/api/status" } })).isError, true);
  });
  const config = JSON.parse(Deno.readTextFileSync(new URL("../mcp_config.json", import.meta.url)));
  assert.equal(config.mcpServers.harness.env.DS_WORKERS_PANEL_APP, "1", "Antigravity's configuration turns it on");
});

Deno.test("the embedded page is one document with scripts that parse", async () => {
  await connect(ui, async (peer) => {
    const tools = list((await peer.request("tools/list")).tools);
    const meta = object(tools.find((t) => t.name === "panel")!._meta);
    assert.equal(object(meta.ui).resourceUri, uri);
    assert.deepEqual(list(object(meta["com.google.antigravity/ui"]).entrypoints).map((e) => e.type), ["aux_pane", "global"]);
    assert.deepEqual(object(object(tools.find((t) => t.name === "panel_request")!._meta).ui).visibility, ["app"]);
    assert.equal(list((await peer.request("resources/list")).resources)[0].uri, uri);
    const page = list((await peer.request("resources/read", { uri })).contents)[0];
    assert.equal(page.mimeType, "text/html;profile=mcp-app");
    const html = String(page.text);
    assert(html.length < 2_000_000);
    assert.doesNotMatch(html.replace(/<script>[\s\S]*?<\/script>/g, ""), /<script|<link|src="\//, "nothing to load from elsewhere");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.equal(scripts.length, 3);
    assert.match(html,/id="desk-title">会话中心/);
    for (const code of scripts) new Function(code);
    await assert.rejects(() => peer.request("resources/read", { uri: "ui://other/page.html" }), /-32002/);
  });
});

Deno.test("the embedded page sees and does what the web page can, and nothing else", async () => {
  await connect(ui, async (peer) => {
    const opened = await peer.request("tools/call", { name: "panel", arguments: { runId: "app-1" } });
    assert.match(String(list(opened.content)[0].text), /app-1/);
    assert.deepEqual(opened.structuredContent, { runId: "app-1" }, "the data comes later: hosts cap this result");

    const queue = await ask(peer, {path:"/api/inbox",method:"POST",body:{action:"list",filter:"attention"}});
    assert.equal(queue.status,200);
    assert(list(queue.body.items).some(item=>item.key==="app-1/bad"));
    const status = await ask(peer, { path: "/api/status" });
    const run = list(status.body.runs)[0];
    assert.equal(run.id, "app-1");
    assert.equal(run.missing, true, "its project folder does not exist");
    assert.equal(list(run.tasks)[0].canRetry, false, "nothing to retry in without the project");
    assert.equal(list(run.tasks)[1].canRetry, false, "cloud work needs its own authorization");

    const settings = { path: "/api/runs/app-1/tasks/bad/settings", method: "PUT" };
    assert.equal((await ask(peer, { ...settings, body: { model: "m", effort: "nonsense" } })).status, 400);
    assert.equal((await ask(peer, { ...settings, body: { model: "other", effort: "low", sandbox: "on" } })).status, 200);
    const next = list(list((await ask(peer, { path: "/api/status" })).body.runs)[0].tasks)[0].nextSettings;
    assert.deepEqual(next, { model: "other", effort: "low", sandbox: "on" });

    const retry = { path: "/api/runs/app-1/tasks/bad/retry", method: "POST" };
    assert.match(String((await ask(peer, { ...retry, body: { feedback: " " } })).body.error), /想让它怎么改/);
    assert.deepEqual((await ask(peer, { path: "/api/runs/app-1/stop", method: "POST", body: {} })).body, { stopped: [] });
    assert.deepEqual((await ask(peer, { path: "/api/runs/app-1/clean", method: "POST", body: { discard: [] } })).body, { cleaned: "app-1", missing: true });
    assert.deepEqual((await ask(peer, { path: "/api/status" })).body.runs, []);
    for (const path of ["/", "/studio", "/studio/api/info", "/assets/panel.css", "/api/../studio", "/api/nothing", "http://example.com/api/status", 7]) {
      assert.equal((await ask(peer, { path })).status, 404, String(path));
    }
  });
});

Deno.test("remove the embedded panel fixtures", () => Deno.removeSync(home, { recursive: true }));
