// Local worker panel (调度与工人): a tiny loopback-only web page that pops open in the user's
// browser the first time a dispatch succeeds, then live-refreshes every second with each
// worker's working/resting state. Data comes from harness.panelSnapshot() (in-memory runs merged
// with the shared state folder, so one panel covers servers driven by other hosts too).
// Controlled by env: DS_WORKERS_PANEL=0 disables, DS_WORKERS_PANEL_OPEN=0 keeps it headless,
// DS_WORKERS_PANEL_OPEN=window|browser picks how it opens (otherwise the choice saved on the page),
// DS_WORKERS_PANEL_PORT picks the port (default 37421; 0 = ephemeral, for tests).

import { allEngines, BUILTIN_ENGINES, type EngineSpec } from "./engines.ts";
import { closeTerminalStreams } from "./terminal-stream.ts";
import { inbox } from "./inbox.ts";
import { assistant,stopAssistant } from "./assistant/core.ts";
import { InboxError } from "./inbox-index.ts";
import { BotError, sessionBot } from "./bot.ts";
import { botButton, botDialog, botScript } from "./bot-ui.ts";
import { plainError } from "./explain.ts";
import { readJson } from "./http.ts";
import { validQuery, type PanelQuery } from "./panel-query.ts";
import { cleanFromPanel, panelSnapshot, retryFromPanel, setPanelWorkerSettings, stopFromPanel } from "./harness.ts";
import { clearStudio, enableStudio, studioHandler } from "./studio.ts";
import { createHash } from "node:crypto";
import { EFFORT_TIERS, log, MUSE_MODEL_ALIASES, resolveWorkerModel, STATE_HOME } from "./util.ts";
import { openIn, type OpenIn, openPage, rememberOpenIn, visitHandler, windowAvailable } from "./window.ts";

export interface PanelInfo {
  port: number;
  baseUrl: string;
  opened: boolean;
  existed: boolean;
}

const DEFAULT_PORT = 37421;
const PANEL_LOGO = Deno.readTextFileSync(new URL("../icon.svg", import.meta.url));
let server: Deno.HttpServer | null = null;
let starting: Promise<PanelInfo | null> | null = null;

export function panelEnabled(): boolean {
  return Deno.env.get("DS_WORKERS_PANEL") !== "0";
}

function envPort(): number {
  const value = Deno.env.get("DS_WORKERS_PANEL_PORT")?.trim();
  const n = value ? Number(value) : DEFAULT_PORT;
  return Number.isFinite(n) && n >= 0 && n <= 65535 ? Math.floor(n) : DEFAULT_PORT;
}

function settingsError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

// The browser may only change things from this loopback page. Reject other origins and DNS rebinding.
function rejectForeign(req: Request, url: URL, method: string): Response | null {
  if (req.method !== method) return settingsError(405, `请使用 ${method} 提交。`);
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || req.headers.get("Origin") !== url.origin) {
    return settingsError(403, "请在本机的工人面板里操作。");
  }
  if (req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return settingsError(415, "设置必须以 JSON 提交。");
  }
  return null;
}

// {"action":"open"} pops the panel out into its own window, {"action":"remember","openIn":...} saves the choice.
async function windowSettings(req: Request, url: URL): Promise<Response> {
  const rejected = rejectForeign(req, url, "POST");
  if (rejected) return rejected;
  try {
    const raw = await req.text();
    const body = raw.length <= 256 ? JSON.parse(raw) : null;
    if (body?.action === "remember") {
      rememberOpenIn(body.openIn);
      return Response.json({ openIn: openIn() });
    }
    if(body?.action==="assistantBrowser"){
      if(req.headers.get("X-Panel-Session")!==CONTROL_KEY)return settingsError(403,"请通过本机独立窗口打开。");
      const opened=openPage(url.origin+"/","?inbox=1&view=assistant"+controlPage,"browser");
      return opened?Response.json({opened}):settingsError(500,"请检查默认浏览器。");
    }
    if (body?.action !== "open") return settingsError(400, "没看懂这个操作，请刷新页面再试。");
    // Hand the key on only to a page that already has it.
    const trusted = req.headers.get("X-Panel-Session") === CONTROL_KEY;
    const opened = openPage(url.origin + "/", trusted ? controlPage : "", "window");
    return opened ? Response.json({ opened }) : settingsError(500, "窗口没有打开。可以继续用这个标签页。");
  } catch (e) {
    log("panel window failed", String(e));
    return settingsError(400, "没有保存成功，请重试。");
  }
}

// Sending a worker back spends money and hands it new instructions, and cleaning up can delete work.
// Both take more than being on this computer: only a page we opened ourselves receives the key.
// Stopping is always allowed.
const CONTROL_KEY = crypto.randomUUID();
/** The panel's address, relative to its server, for a page allowed to retry. Never log or share it. */
export const controlPage = "#session=" + CONTROL_KEY;

async function taskAction(req: Request, url: URL, runId: string, taskId: string | undefined, action: string): Promise<Response> {
  const rejected = rejectForeign(req, url, "POST");
  if (rejected) return rejected;
  if (action !== "stop" && req.headers.get("X-Panel-Session") !== CONTROL_KEY) {
    return settingsError(403, "这个页面只能查看和停止。请点「复制给助手」，让助手来做。");
  }
  try {
    const raw = await req.text();
    if (raw.length > 8192) return settingsError(413, "内容太长，请精简一些。");
    if (action === "stop") return Response.json(await stopFromPanel(runId, taskId));
    if (action === "clean") {
      const { discard } = JSON.parse(raw) as { discard?: unknown };
      if (!Array.isArray(discard) || discard.some((id) => typeof id !== "string")) return settingsError(400, "没看懂这个操作，请刷新页面再试。");
      return Response.json(await cleanFromPanel(runId, discard));
    }
    const { feedback, evidence } = JSON.parse(raw) as { feedback?: unknown; evidence?: unknown };
    if (typeof feedback !== "string" || !feedback.trim() || feedback.length > 1600) {
      return settingsError(400, "请写一句想让它怎么改，1600 字以内。");
    }
    if (evidence !== undefined && (typeof evidence !== "string" || evidence.length > 1600)) {
      return settingsError(400, "核对到的情况请控制在 1600 字以内。");
    }
    await retryFromPanel(runId, taskId!, feedback, evidence);
    return Response.json({ retried: taskId });
  } catch (e) {
    log("panel action failed", action, runId, String(e));
    return settingsError(409, plainError((e as Error).message ?? String(e)));
  }
}

async function updateSettings(req: Request, url: URL, runId: string, taskId: string): Promise<Response> {
  const rejected = rejectForeign(req, url, "PUT");
  if (rejected) return rejected;
  let body: { model?: unknown; effort?: unknown; sandbox?: unknown } | null;
  try {
    const raw = await req.text();
    if (raw.length > 1024) return settingsError(413, "设置内容太长。");
    body = JSON.parse(raw);
  } catch {
    return settingsError(400, "设置格式无效。");
  }
  const model = typeof body?.model === "string" ? body.model.trim() : "";
  const effort = body?.effort;
  if (!model || model.length > 128 || typeof effort !== "string" || !(EFFORT_TIERS as readonly string[]).includes(effort)) {
    return settingsError(400, "请输入模型，并选择有效的推理档位。");
  }
  // Sandbox column: "on"/"off" set an override, "default" (or omitted) follows the permission mode.
  const sandboxRaw = body?.sandbox;
  if (sandboxRaw !== undefined && sandboxRaw !== "on" && sandboxRaw !== "off" && sandboxRaw !== "default" && sandboxRaw !== null) {
    return settingsError(400, "沙箱设置无效，请选择跟随默认、开启或关闭。");
  }
  const sandbox = sandboxRaw === "on" || sandboxRaw === "off" ? sandboxRaw : null;
  try {
    const result = setPanelWorkerSettings(runId, taskId, { model, effort, sandbox });
    return "error" in result ? settingsError(result.status, result.error) : Response.json(result);
  } catch (e) {
    log("panel settings save failed", String(e));
    return settingsError(500, "保存失败，请重试。");
  }
}

const ASSETS = new Map([
  ["/assets/xterm.css",{path:"./panel-assets/xterm.css",contentType:"text/css; charset=utf-8"}],
  ["/assets/xterm.js",{path:"./panel-assets/xterm.js",contentType:"text/javascript; charset=utf-8"}],
  ["/assets/panel.css", { path: "./panel.css", contentType: "text/css; charset=utf-8" }],
  ["/assets/liquid-glass.css", { path: "./panel-assets/liquid-glass.css", contentType: "text/css; charset=utf-8" }],
  ["/assets/liquid-glass.js", { path: "./panel-assets/liquid-glass.js", contentType: "text/javascript; charset=utf-8" }],
]);

async function serveAsset(asset: { path: string; contentType: string }): Promise<Response> {
  try {
    const file = await Deno.readFile(new URL(asset.path, import.meta.url));
    return new Response(file, { headers: { "content-type": asset.contentType, "cache-control": "no-cache" } });
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return new Response("not found", { status: 404 });
    throw e;
  }
}

const PANEL_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

// Identifies the state folder without revealing its path, so two servers can tell whether they
// show the same workers.
const HOME_ID = createHash("sha256").update(STATE_HOME).digest("hex").slice(0, 16);

/** Is the server on this port another worker panel for the same state folder? */
async function samePanel(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, { redirect: "error", signal: AbortSignal.timeout(1500) });
    const body = await r.json();
    // Panels from older versions do not send an id.
    return r.ok && Array.isArray(body?.runs) && typeof body.generatedAt === "number" && (body.home ?? HOME_ID) === HOME_ID;
  } catch {
    return false;
  }
}

async function statusResponse(req: Request, url: URL) {
  // Keep the original GET snapshot for older pages. The current UI requests
  // bounded pages over the same route, including inside a host's MCP frame.
  let query: PanelQuery | undefined;
  if (req.method !== "GET") {
    const rejected = rejectForeign(req, url, "POST");
    if (rejected) return rejected;
    const body = await readJson(req.body, 2048).catch(() => undefined);
    if (!validQuery(body)) return settingsError(400, "筛选条件或页码无效。");
    query = body;
  }
  return Response.json({ ...panelSnapshot(query), home: HOME_ID, hub: Deno.args[0] === "--hub", window: { available: windowAvailable(), openIn: openIn() } }, {
    headers: {
      "cache-control": "no-store",
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
    },
  });
}

async function botResponse(req: Request, url: URL, client: string) {
  const rejected = rejectForeign(req, url, "POST");
  if (rejected) return rejected;
  try {
    const args = await readJson(req.body, 16384);
    const trusted = req.headers.get("X-Panel-Session") === CONTROL_KEY;
    const result = await sessionBot(args, client, trusted);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return error instanceof BotError ? settingsError(error.status, error.message) : settingsError(400, "无法读取指令，请检查输入。");
  }
}

async function inboxResponse(req: Request, url: URL, client: string) {
  const rejected = rejectForeign(req, url, "POST");
  if (rejected) return rejected;
  if (req.headers.get("X-Panel-Session") !== CONTROL_KEY) return settingsError(403, "请从调度器打开会话中心。");
  try {
    if(url.pathname==="/api/assistant"){
      const input=await readJson(req.body,10*1024*1024);
      const result=await assistant(input,client);
      return Response.json(result,{headers:{"cache-control":"no-store","cross-origin-resource-policy":"same-origin","x-content-type-options":"nosniff"}});
    }
    const upload = url.pathname === "/api/inbox/attachment"?"terminalPreview":url.pathname === "/api/inbox/document" ? "documentText" : url.pathname === "/api/inbox/import" ? "projectImport" : "";
    const input = await readJson(req.body, upload ? (upload==="projectImport" ? 24 : 9) * 1024 * 1024 : 512 * 1024);
    if (upload && (input as { action?: string } | null)?.action !== upload) return settingsError(400,"请检查上传内容。");
    const result = await inbox(input, client, "panel");
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return e instanceof InboxError ? settingsError(e.status,e.message) : settingsError(400,"未能读取数据，请检查本机服务和请求内容。");
  }
}

/** Everything the panel page asks for. The web page gets here over HTTP, the embedded one over MCP. */
function api(req: Request, url: URL, client = "panel"): Response | Promise<Response> | null {
  if (["/api/inbox","/api/inbox/document","/api/inbox/import","/api/inbox/attachment","/api/assistant"].includes(url.pathname)) return inboxResponse(req, url, client);
  if (url.pathname === "/api/bot") return botResponse(req, url, client);
  const settings = /^\/api\/runs\/([a-z0-9][a-z0-9_-]{0,39})\/tasks\/([a-z0-9][a-z0-9_-]{0,39})\/settings$/i.exec(url.pathname);
  if (settings) return updateSettings(req, url, settings[1], settings[2]);
  if (url.pathname === "/api/window") return windowSettings(req, url);
  const action = /^\/api\/runs\/([A-Za-z0-9][\w-]{0,79})(?:\/tasks\/([A-Za-z0-9][\w-]{0,39}))?\/(stop|retry|clean)$/.exec(url.pathname);
  if (action && (action[3] === "stop" || (action[3] === "retry") === !!action[2])) return taskAction(req, url, action[1], action[2], action[3]);
  if (url.pathname === "/api/status") return statusResponse(req, url);
  return null;
}

function handler(req: Request, info: Deno.ServeHandlerInfo): Response | Promise<Response> {
  const url = new URL(req.url);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return new Response("Forbidden", { status: 403 });
  if (url.pathname === "/studio" || url.pathname.startsWith("/studio/")) return studioHandler(req, url, info);
  const answer = api(req, url);
  if (answer) return answer;
  if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
  const visit = visitHandler(url.pathname);
  if (visit) return visit;
  if (url.pathname === "/" || url.pathname === "/index.html") {
    return new Response(HTML, { headers: PANEL_HEADERS });
  }
  const asset = ASSETS.get(url.pathname);
  if (asset) return serveAsset(asset);
  return new Response("not found", { status: 404 });
}

// ---- the panel inside a host that shows MCP Apps, such as Antigravity's side pane ----

export const PANEL_APP_URI = "ui://deepseek-harness/panel.html";

/** One self-contained document: the host's frame may not load anything else. */
export async function panelAppPage(): Promise<string> {
  const read = (path: string) => Deno.readTextFile(new URL(path, import.meta.url));
  const [css, glassCss, glass, bridge] = await Promise.all(
    ["./panel.css", "./panel-assets/liquid-glass.css", "./panel-assets/liquid-glass.js", "./panel-assets/mcp-app-bridge.js"].map(read),
  );
  // Inside a script element these two sequences would end it early or change how it is parsed.
  const script = (code: string) =>
    `<script>${code.replace(/<\/(script)/gi, "<\\/$1").replaceAll("<!--", "<\\!--")}</script>`;
  return page({ head: `<style>${css}</style>\n<style>${glassCss}</style>`, tail: script(glass) + "\n" + script(bridge) });
}

/**
 * A request from the embedded panel. It arrives over the host's own MCP connection, which can already
 * dispatch and retry, so it needs no key of its own.
 */
export async function panelRequest(path: unknown, method: unknown, body: unknown): Promise<{ status: number; body: unknown }> {
  const unknown = { status: 404, body: { error: "没看懂这个操作，请重新打开面板再试。" } };
  if (typeof path !== "string" || !/^\/api\/[\w/-]{1,160}$/.test(path)) return unknown;
  const verb = method === "POST" || method === "PUT" ? method : "GET";
  let origin = "http://127.0.0.1";
  let key: string = CONTROL_KEY;
  if (path === "/api/window" && (body as { action?: unknown } | null)?.action === "open") {
    const info = await ensurePanel({ open: false });
    if (!info) return unknown;
    origin = info.baseUrl.slice(0, -1);
    if (!server) key = ""; // another server shows that page and has a key of its own
  }
  const request = new Request(origin + path, {
    method: verb,
    headers: { origin, "content-type": "application/json", "x-panel-session": key },
    ...(verb === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const answer = await api(request, new URL(request.url), "embedded");
  return answer ? { status: answer.status, body: await answer.json() } : unknown;
}

/**
 * Start the panel server if needed. Returns null when disabled via DS_WORKERS_PANEL=0.
 * If another harness server already shows the same state folder on that port, point at it. If the
 * port belongs to any other program, use a free one.
 */
export function ensurePanel(opts: { port?: number; open?: boolean } = {}): Promise<PanelInfo | null> {
  if (!panelEnabled() && opts.port === undefined && opts.open === undefined) return Promise.resolve(null);
  if (server) {
    const port = (server.addr as Deno.NetAddr).port;
    return Promise.resolve({ port, baseUrl: `http://127.0.0.1:${port}/`, opened: false, existed: true });
  }
  if (starting) return starting;
  const attempt = (async (): Promise<PanelInfo | null> => {
    const listen = (port: number) => server = Deno.serve({ hostname: "127.0.0.1", port, onListen: () => {} }, handler);
    const wanted = opts.port ?? envPort();
    try {
      listen(wanted);
    } catch (e) {
      if (await samePanel(wanted)) return { port: wanted, baseUrl: `http://127.0.0.1:${wanted}/`, opened: false, existed: true };
      // Some other program has the port. Never send the user there: take a free one.
      log("panel: port", String(wanted), "belongs to another program, using a free one:", String(e));
      listen(0);
    }
    const port = (server!.addr as Deno.NetAddr).port;
    const baseUrl = `http://127.0.0.1:${port}/`;
    log(`panel: 调度与工人 board at ${baseUrl}`);
    const wantOpen = opts.open ?? Deno.env.get("DS_WORKERS_PANEL_OPEN") !== "0";
    const opened = wantOpen ? openPage(baseUrl, controlPage) !== null : false;
    return { port, baseUrl, opened, existed: false };
  })();
  starting = attempt;
  // Only a running server is worth remembering. Later calls look again after anything else.
  const forget = () => { if (starting === attempt) starting = null; };
  attempt.then(forget, forget);
  return attempt;
}

/** Pass true to open it the way the user prefers, or name "window" / "browser" for this time. */
export async function openStudio(open: boolean | OpenIn = false) {
  let info=await ensurePanel({port:0,open:false});
  if (info?.existed && !server) info=await ensurePanel({port:0,open:false});
  if (!info || !server) throw new Error("Start a dedicated workbench with deno task studio.");
  const page="studio"+enableStudio();
  const opened=open?openPage(info.baseUrl,page,open===true?openIn():open):null;
  return {url:info.baseUrl+page,opened:opened??false};
}

export async function shutdownPanel(): Promise<void> {
  closeTerminalStreams();await stopAssistant();
  clearStudio();
  starting = null;
  const s = server;
  server = null;
  if (s) {
    try {
      await s.shutdown();
    } catch { /* already closed */ }
  }
}

// Per-engine model suggestions for the settings dialog, keyed by engine id. Legacy
// engines keep their exact historical lists; every other engine offers its default
// model plus its alias targets (the dialog always unions in the task's current
// model, so engines with neither simply show that). Built once at startup.
function buildModelOptions(): Record<string, string[]> {
  const options: Record<string, string[]> = {
    muse: Object.values(MUSE_MODEL_ALIASES),
    dsh: ["flash", "pro"].map((m) => resolveWorkerModel("dsh", m)),
    claude: ["flash", "pro"].map((m) => resolveWorkerModel("claude", m)),
  };
  let specs: EngineSpec[];
  try {
    specs = allEngines();
  } catch {
    specs = BUILTIN_ENGINES; // a broken custom-engine env must not take the panel down
  }
  for (const spec of specs) {
    if (spec.id in options) continue;
    const seen = new Set<string>();
    const list: string[] = [];
    for (const model of [spec.defaultModel, ...Object.values(spec.modelAliases ?? {})]) {
      if (model && !seen.has(model)) {
        seen.add(model);
        list.push(model);
      }
    }
    options[spec.id] = list;
  }
  return options;
}

const MODEL_OPTIONS = buildModelOptions();
const inboxAsset = (file: string) => Deno.readTextFileSync(new URL("./inbox/" + file, import.meta.url));
const inboxStyle = ["style.css", "workbench.css","assistant.css"].map(inboxAsset).join("\n");
const inboxMarkup = inboxAsset("index.html");
const inboxClient = ["../panel-assets/rich-text.js","format.js","previews.js","projects.js","composer.js","direct.js","agenda.js","direct-compose.js","direct-thread.js","artifacts.js","customize.js","web-view.js","terminal-view.js","../mobile/rtc.js","devices.js","app.js"].map(inboxAsset).join("\n").replaceAll(/<\/script/gi, "<\\/script");

/** The panel page. `app` holds the inlined assets when it runs inside a host instead of a browser. */
const page = (app?: { head: string; tail: string }) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>调度与工人 · 工人面板</title>
${app ? app.head : `<link rel="icon" href="/studio/icon.svg">
<link rel="stylesheet" href="/assets/panel.css">
<link rel="stylesheet" href="/assets/liquid-glass.css">
<script defer src="/assets/liquid-glass.js"></script>`}
<style>${inboxStyle}</style>
</head>
<body>
<header>
<div class="hrow">
<div class="brand"><span aria-hidden="true">${PANEL_LOGO}</span><div><h1>调度与工人</h1><div class="sub">DeepSeek Harness · <span id="connection-mode">本地会话</span></div></div></div>
<div class="tools">
<a class="star-project" href="https://github.com/FelixJiashengFu/worker-orchestrator" target="_blank" rel="noopener noreferrer" aria-label="在 GitHub 上给 Worker Orchestrator 点星"><span aria-hidden="true">★</span> GitHub 点星</a>
<a id="studio-link" href="/studio"${app ? " hidden" : ""} title="在这里可以预览计划和分析数据。要启动研究，请对助手说「打开研究工作台」。">研究工作台</a>
<button type="button" id="notify" aria-pressed="false" hidden>完成时提醒我</button>
<button type="button" id="pop-out" hidden>弹出独立窗口</button>
<label id="remember-window" hidden><input type="checkbox">以后都用独立窗口打开</label>
</div>
<div id="updated"><span class="conn" id="conn"></span><span id="conn-text" role="status">连接中…</span><time id="updated-time"></time><button id="reconnect" type="button" hidden>重新连接</button></div>
</div>
<p id="notice" role="status" hidden></p>
<div class="overview">
<div id="summary" role="group" aria-label="按任务状态筛选">
<button class="chip" data-phase="all" aria-pressed="true">全部 <b>0</b></button>
<button class="chip work" data-phase="working" aria-pressed="false">工作中 <b>0</b></button>
<button class="chip rest" data-phase="resting" aria-pressed="false">待命 <b>0</b></button>
<button class="chip fail" data-phase="failed" aria-pressed="false">需要处理 <b>0</b></button>
<button class="chip done" data-phase="done" aria-pressed="false">已完工 <b>0</b></button>
</div>
<div id="glass-stage"></div>
</div>
</header>
<div class="board-controls" id="board-controls">
<label class="search-box">
<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
<input id="task-search" type="search" autocomplete="off" maxlength="128" aria-label="搜索本组的项目、任务、引擎或模型" aria-keyshortcuts="/" placeholder="搜索项目、任务、引擎或模型">
<kbd aria-hidden="true">/</kbd>
</label>
<button type="button" id="clear-filters" hidden>清除筛选</button>
<nav aria-label="切换运行记录" class="pager" id="group-steps" hidden>
<button type="button" id="group-prev" aria-label="上一组运行">‹</button>
<span id="group-counter"></span>
<button type="button" id="group-next" aria-label="下一组运行">›</button>
</nav>
<button type="button" id="desk-open" aria-haspopup="dialog" aria-controls="desk" hidden>会话中心</button>
<button type="button" id="desk-open-projects" aria-haspopup="dialog" aria-controls="desk" hidden>项目</button>
${botButton}
<nav aria-label="切换任务页" class="pager" id="task-steps">
<button type="button" id="task-prev" aria-label="上一页任务" hidden>‹</button>
<span id="task-counter" role="status">正在读取任务…</span>
<button type="button" id="task-next" aria-label="下一页任务" hidden>›</button>
</nav>
</div>
<section id="workflow" aria-labelledby="flow-title" hidden>
<div class="flow-top">
<h2 id="flow-title">复盘与验收</h2>
<select id="flow-picker" aria-label="查看运行记录"></select>
<span id="flow-level"></span>
<span id="flow-state" role="status"></span>
</div>
<div class="flow-body">
<dl id="flow-metrics"></dl>
<div class="flow-evidence">
<div id="flow-gates"></div>
<div id="flow-guidance"></div>
</div>
</div>
</section>
<main id="runs"></main>
<div id="glass-runs" role="main" aria-label="任务列表"></div>
<div id="glass-dialog"></div>
<footer>面板只在你的电脑上运行，会自动更新。关掉它不影响工人干活，随时可以再打开。</footer>
${inboxMarkup}
${botDialog}
<dialog id="settings" aria-labelledby="settings-title" aria-describedby="settings-note">
<form id="settings-form">
<h2 id="settings-title">更换模型和档位</h2>
<p id="settings-note">正在跑的这一次不受影响，下次启动或重试时生效。</p>
<div class="settings-fields">
<label>模型<input name="model" list="worker-models" maxlength="128" required autofocus></label>
<datalist id="worker-models"></datalist>
<label>推理档位<select name="effort" required></select></label>
<label>沙箱<select name="sandbox"><option value="default">跟随默认</option><option value="on">开启（只能改自己的工作区）</option><option value="off">关闭（可以运行任何命令）</option></select></label>
</div>
<div class="settings-error" id="settings-error" role="alert"></div>
<div class="settings-actions">
<button id="settings-cancel" type="button">取消</button>
<button id="settings-save" type="submit">保存设置</button>
</div>
</form>
</dialog>
<dialog id="action" aria-labelledby="action-title" aria-describedby="action-note">
<form id="action-form">
<h2 id="action-title"></h2>
<p id="action-note"></p>
<div id="action-fields" class="settings-fields">
<label>想让它怎么改<textarea name="feedback" rows="3" maxlength="1600"></textarea></label>
<label><span>你核对到的情况 <small>选填，同样的问题出现两次后必填</small></span><textarea name="evidence" rows="2" maxlength="1600"></textarea></label>
</div>
<label id="action-agree" class="agree"><input type="checkbox"><span></span></label>
<div class="settings-error" id="action-error" role="alert"></div>
<div class="settings-actions">
<button id="action-cancel" type="button">取消</button>
<button id="action-copy" type="button">复制给助手</button>
<button id="action-go" type="button"></button>
</div>
</form>
</dialog>
<script>
// Inside a host there is no server to fetch from: the bridge script hands over a function that asks
// through the host instead. Until it is connected, requests wait.
var embedded=${!!app};
if(!embedded&&window.matchMedia){
  var systemTheme=matchMedia('(prefers-color-scheme: dark)');
  var themeChanged=function(){document.documentElement.dataset.theme=systemTheme.matches?'dark':'light';};
  themeChanged();
  systemTheme.addEventListener('change',themeChanged);
}
var bridge=embedded?new Promise(function(resolve){window.panelBridge=resolve;}):null;
window.panelRequest=async function(path,options){return embedded?(await bridge)(path,options):fetch(path,options);};
var connText=document.getElementById('conn-text');
var runsEl=document.getElementById('runs');
var dialog=document.getElementById('settings');
var form=document.getElementById('settings-form');
var modelField=form.elements.namedItem('model');
var effortField=form.elements.namedItem('effort');
var sandboxField=form.elements.namedItem('sandbox');
var saveButton=document.getElementById('settings-save');
var cancelButton=document.getElementById('settings-cancel');
var errorEl=document.getElementById('settings-error');
var latest, editor, previousMarkup, pollId=0, timer, busy=false;
var filters={phase:'all',search:'',group:0,index:0};
var searchBox=document.getElementById('task-search'), clearFilters=document.getElementById('clear-filters');
var controls=document.getElementById('board-controls'), reconnect=document.getElementById('reconnect');
var updatedTime=document.getElementById('updated-time');
var summarySignature='', boardSignature='';
var modelOptions=${safeInlineJson(MODEL_OPTIONS)};
var effortOptions=${safeInlineJson(EFFORT_TIERS)};
effortOptions.forEach(function(e){effortField.add(new Option(e,e));});
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function fmtMs(ms){var s=Math.round((ms||0)/1000);if(s<60)return s+' 秒';var m=Math.floor(s/60);if(m<60)return m+' 分'+(s%60?' '+s%60+' 秒':'');return Math.floor(m/60)+' 小时'+(m%60?' '+m%60+' 分':'');}
function fmtWhen(at){if(!at)return '';var d=new Date(at),now=new Date(),day=function(x){return new Date(x.getFullYear(),x.getMonth(),x.getDate()).getTime();};
  var gap=Math.round((day(now)-day(d))/864e5),time=d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  return (gap===0?'今天 ':gap===1?'昨天 ':(d.getMonth()+1)+' 月 '+d.getDate()+' 日 ')+time;}
function verifyLabel(v){return v==='passed'?' <span class="vok">检查通过</span>':v==='failed'?' <span class="vbad">检查没通过</span>':v==='skipped'?' <span class="vskip">没有运行检查</span>':'';}
function adviceHtml(a){return a?'<div class="advice'+(a.act?' act':'')+'"><b>'+esc(a.what)+'</b><span>'+esc(a.next)+'</span></div>':'';}
var picker=document.getElementById('flow-picker');
var flowSignature='',pickerSignature='';
var reasonNames={security:'权限与凭据',release:'发布',contract:'接口契约',dependencies:'依赖变更',
  payments:'支付',data:'数据变更',shared:'文件重叠',unknownCause:'原因未明',repeatedFailure:'重复失败',
  projectHistory:'历史问题',broadScope:'宽泛范围'};
function renderWorkflow(snap){
  var rows=snap.runs.filter(function(r){return r.workflow;});
  document.getElementById('workflow').hidden=!rows.length;
  if(!rows.length)return;
  var options=rows.map(function(r){return r.id;}).join('|');
  if(options!==pickerSignature){
    var old=picker.value;
    picker.replaceChildren();
    rows.forEach(function(r){picker.add(new Option(String(r.repo).split(String.fromCharCode(92)).join('/').split('/').pop()+' · '+r.id,r.id));});
    picker.value=rows.some(function(r){return r.id===old;})?old:rows[0].id;
    pickerSignature=options;
  }
  var r=rows.find(function(row){return row.id===picker.value;})||rows[0];
  var v=r.workflow;
  var signature=JSON.stringify([r.id,v,r.landed,r.counts]);
  if(signature===flowSignature)return;
  flowSignature=signature;
  var level=document.getElementById('flow-level');
  level.textContent=({high:'高风险',normal:'常规',low:'低风险'})[v.level]||'待评估';
  level.dataset.risk=v.level;
  var status=document.getElementById('flow-state');
  status.textContent=v.conflict?'合并冲突':v.failedCheck?'集成检查失败':v.stale?'证据已过期':
    r.landed?'已写回':!v.finished&&!r.canClean?'已完成 '+r.counts.done+' / '+r.taskCount:
    v.missing.includes('integration')?'待重新集成':v.required&&v.missing.length?'待验收':v.required?'三项通过':'本轮结束';
  var metrics=document.getElementById('flow-metrics');
  metrics.replaceChildren();
  metrics.hidden=!v.finished;
  document.getElementById('workflow').classList.toggle('flow-live',!v.finished);
  function metric(name,value){
    var item=document.createElement('div'),term=document.createElement('dt'),val=document.createElement('dd');
    term.textContent=name;val.textContent=value;
    item.append(term,val);metrics.append(item);
  }
  metric('返工率',v.retryRate==null?'—':Math.round(v.retryRate*100)+'%');
  metric('已验证修复',v.recovered==null?'—':String(v.recovered));
  metric('累计等待',v.queueMs==null?'—':fmtMs(v.queueMs));
  metric('耗时最长',v.slowest?v.slowest.taskId+' · '+fmtMs(v.slowest.workerMs):'—');
  var gates=document.getElementById('flow-gates');
  gates.replaceChildren();
  if(v.required){
    [['audit','代码复核'],['ci','CI'],['smoke','运行验证']].forEach(function(it){
      var item=document.createElement('span'),ok=!v.missing.includes(it[0]);
      item.textContent=(ok?'✓ ':'○ ')+it[1];
      item.className=ok?'passed':'pending';gates.append(item);
    });
  } else gates.textContent='按当前任务的检查要求验收';
  var text=(v.reasons||[]).map(function(k){return reasonNames[k]||k;});
  if(v.head)text.unshift(v.head);
  if(v.lessonCount)text.push(v.lessonCount+' 个任务匹配经验');
  if(v.blocked)text.push(v.blocked+' 个任务阻塞');
  if(v.repeated&&v.repeated.length)text.push('需调整方案：'+v.repeated.join('、'));
  document.getElementById('flow-guidance').textContent=text.join(' · ')||'暂无额外风险信号';
}
picker.addEventListener('change',function(){if(latest)renderWorkflow(latest);});
function updatePages(page){
  var group=document.getElementById('group-steps');
  group.hidden=page.groups<=1;
  searchBox.placeholder=group.hidden?'搜索项目、任务、引擎或模型':'在本组搜索项目、任务、引擎或模型';
  document.getElementById('group-prev').disabled=page.group===0;
  document.getElementById('group-next').disabled=page.group+1>=page.groups;
  document.getElementById('group-counter').textContent='运行组 '+(page.group+1)+' / '+page.groups;
  var prev=document.getElementById('task-prev'),next=document.getElementById('task-next');
  prev.hidden=next.hidden=page.pages<=1;
  prev.disabled=page.index===0;
  next.disabled=page.index+1>=page.pages;
  var range=(page.pages>1?page.first+'–'+page.last+' / ':'')+page.matches+' 个任务';
  var counter=document.getElementById('task-counter');
  if(counter.textContent!==range)counter.textContent=range;
  clearFilters.hidden=filters.phase==='all'&&!filters.search;
}
function showTotals(totals){
  totals.all=totals.working+totals.resting+totals.done+totals.failed;
  totals.phase=filters.phase;
  var signature=JSON.stringify(totals);
  if(signature===summarySignature)return;
  summarySignature=signature;
  document.querySelectorAll('#summary [data-phase]').forEach(function(button){
    button.querySelector('b').textContent=totals[button.dataset.phase];
    button.setAttribute('aria-pressed',String(filters.phase===button.dataset.phase));
  });
  document.dispatchEvent(new CustomEvent('worker-panel-summary',{detail:totals}));
}
function repaintBoard(){
  if(!latest)return;
  summarySignature=boardSignature='';
  render(latest);
}
function usageLabel(u){
  if(!u||(!u.limit&&!u.covered))return '';
  var used=u.covered?'已报 '+u.reported.toLocaleString('zh-CN')+' tokens':'暂无用量读数';
  var budget=u.limit?' · 预算 '+u.limit.toLocaleString('zh-CN')+(u.reported>=u.limit?'（已达上限）':''):'';
  var coverage=u.attempts&&u.covered<u.attempts?' · '+u.covered+'/'+u.attempts+' 次尝试有读数':'';
  return used+budget+coverage;
}
document.addEventListener('worker-panel-ready',repaintBoard);
function render(snap){
  latest=snap;
  updatePages(snap.page);
  renderWorkflow(snap);
  renderTools(snap);
  announce(snap);
  document.getElementById('connection-mode').textContent=snap.hub?'共享 Hub':'本地会话';
  var totals={working:0,resting:0,done:0,failed:0};
  (snap.runs||[]).forEach(function(r){['working','resting','done','failed'].forEach(function(k){totals[k]+=r.counts[k]||0;});});
  showTotals(totals);
  if(dialog.open||actionDialog.open)return;
  var view={runs:snap.runs.filter(function(r){return r.tasks.length;}).map(function(r){
    return Object.assign({},r,{usageLabel:usageLabel(r.tokens)});
  }),filtered:!!(filters.search||filters.phase!=='all')};
  var nextSignature=JSON.stringify(view);
  if(nextSignature!==boardSignature){
    boardSignature=nextSignature;
    document.dispatchEvent(new CustomEvent('worker-panel-snapshot',{detail:view}));
  }
  if(document.body.classList.contains('glass-runs-ready')){
    if(runsEl.childElementCount){runsEl.replaceChildren();previousMarkup=null;}
    return;
  }
  var markup=view.runs.map(function(r){
    var repoBase=String(r.repo||'').replace(/\\\\/g,'/').replace(/\\/+$/,'').split('/').pop()||r.repo;
    var head='<div class="run-head"><span class="run-id">'+esc(repoBase)+'</span><span class="repo">'+esc(fmtWhen(r.createdAt))+' · '+esc(r.id)+'</span><span class="tag">'+esc(r.engineLabel)+'</span>'+(r.landed?'<span class="tag ok">已写回项目</span>':'')+'<span class="rhs">用时 '+fmtMs(r.wallMs)+(r.ratio>1.05?' · 一个一个做要 '+fmtMs(r.workerMs):'')+'</span></div>'+
      (r.usageLabel?'<div class="usage-label">'+esc(r.usageLabel)+'</div>':'')+
      (r.summary?'<div class="run-summary'+(r.summary.act?' act':'')+'"><b>'+esc(r.summary.what)+'</b><span>'+esc(r.summary.next)+'</span></div>':'')+
      (r.canClean?'<div class="run-actions"><button type="button" class="task-action" data-action="clean" data-run="'+esc(r.id)+'" aria-label="清理 '+esc(repoBase)+' '+esc(r.id)+'">清理</button></div>':
      r.stoppable>1?'<div class="run-actions"><button type="button" class="task-action" data-action="stop" data-run="'+esc(r.id)+'">全部停止（'+r.stoppable+'）</button></div>':'');
    var rows=r.tasks.map(function(t){
      var meta=[];
      if(t.attempts)meta.push((t.attempts>1?'第 '+t.attempts+' 次 · ':'')+fmtMs(t.elapsedMs));
      if(t.turns)meta.push(t.turns+' 步');
      if(t.tools)meta.push(t.tools+' 次工具');
      if(t.changed)meta.push(t.changed+' 文件');
      if(t.engineLabel||t.engine)meta.push(esc(t.engineLabel||t.engine));
      if(t.model)meta.push(esc(t.model));
      if(t.effort)meta.push('推理档位 '+esc(t.effort));
      if(t.sandbox&&t.sandbox!=='default')meta.push('沙箱'+(t.sandbox==='on'?'开':'关'));
      var next=t.nextSettings;
      var pending=next?'<div class="next-settings">下次启动：'+esc(next.model)+' · '+esc(next.effort)+(next.sandbox?' · 沙箱'+(next.sandbox==='on'?'开':next.sandbox==='off'?'关':'跟随默认'):'')+'</div>':'';
      var act=function(kind,label){return '<button type="button" class="task-action" data-action="'+kind+'" data-run="'+esc(r.id)+'" data-task="'+esc(t.id)+'" aria-label="'+label+' '+esc(t.id)+'">'+label+'</button>';};
      var edit=(t.canRetry?act('retry','重试'):'')+(t.canStop?act('stop','停止'):'')+'<button type="button" class="settings-open" data-run="'+esc(r.id)+'" data-task="'+esc(t.id)+'" aria-label="'+esc(t.id)+' 更换模型和档位">更换模型和档位</button>';
      return '<div class="task phase-'+esc(t.phase)+'"><span class="dot"></span><div><div class="tline"><span class="pill">'+esc(t.phaseLabel)+'</span><b>'+esc(t.id)+'</b><span class="ttitle">'+esc(t.title)+'</span></div><div class="tnow">'+esc(t.now)+'</div>'+adviceHtml(t.advice)+(t.lastText&&!t.error?'<div class="tlast">'+esc(t.lastText)+'</div>':'')+(t.error?'<div class="terr">原始信息：'+esc(t.error)+'</div>':'')+'</div><div class="tmeta">'+meta.join(' · ')+verifyLabel(t.verify)+(t.outOfScope?' · <span class="vbad">'+t.outOfScope+' 越界文件</span>':'')+pending+'<div>'+edit+'</div></div></div>';
    }).join('');
    return '<section class="run" data-run-id="'+esc(r.id)+'">'+head+rows+'</section>';
  }).join('');
  if(!markup&&view.filtered)markup='<div class="empty"><div class="empty-title">没有匹配的任务</div>试试其他关键词，或清除筛选查看本组全部任务。</div>';
  if(!markup)markup='<div class="empty"><div class="empty-title">还没有工人开工</div><div>回到助手的对话里，说清楚要做什么就行，例如：</div><p class="empty-example">「派两个工人，一个修登录报错，一个补测试，做完复核再合并。」</p><div>工人一开工，这里就会显示进展。</div></div>';
  if(markup===previousMarkup)return;
  var active=document.activeElement?.closest('.settings-open,.task-action');
  var focus=active&&active.dataset;
  runsEl.innerHTML=markup;
  previousMarkup=markup;
  if(focus)Array.from(runsEl.querySelectorAll('.settings-open,.task-action')).find(function(b){
    return b.dataset.run===focus.run&&b.dataset.task===focus.task&&b.dataset.action===focus.action;
  })?.focus({preventScroll:true});
}
// ---- stop and retry ----
var actionDialog=document.getElementById('action'),actionForm=document.getElementById('action-form');
var actionGo=document.getElementById('action-go'),actionError=document.getElementById('action-error');
var feedbackField=actionForm.elements.namedItem('feedback'),evidenceField=actionForm.elements.namedItem('evidence');
var agree=document.getElementById('action-agree'),agreeBox=agree.querySelector('input');
var pending=null;
// Deleting unlanded work takes a deliberate tick first.
function allowGo(){actionGo.disabled=!agree.hidden&&!agreeBox.checked;}
agreeBox.addEventListener('change',allowGo);
var controlKey=new URLSearchParams(location.hash.slice(1)).get('session');
try{
  if(controlKey)sessionStorage.setItem('panel-session',controlKey);
  else controlKey=sessionStorage.getItem('panel-session');
}catch(e){}
// Keep the key out of the address bar, where it could be copied along with the link.
if(embedded)controlKey='host'; // the host's connection is trusted, there is no key to hold
else if(location.hash)history.replaceState(null,'',location.pathname+location.search);
var firstWords={login:'已经重新登录，请继续完成任务。',quota:'额度已经恢复，请继续完成任务。',network:'网络已经恢复，请继续完成任务。',
  model:'已经换了模型，请继续完成任务。',version:'已经更新命令行，请继续完成任务。',interrupted:'请接着上次的进度做完。',cancelled:'请接着上次的进度做完。',
  timeout:'请接着上次的进度做完，先完成最重要的部分。',check:'检查没有通过。请看清报错，找到原因后再改，改完自己先跑一遍检查。',
  scope:'只改约定范围内的文件，撤销其他改动。',setup:'准备步骤已经修好，请重新开始。'};
function startAction(kind,runId,taskId){
  var run=latest&&latest.runs.find(function(r){return r.id===runId;});
  var task=run&&taskId&&run.tasks.find(function(t){return t.id===taskId;});
  if(!run||(taskId&&!task))return;
  var retry=kind==='retry',clean=kind==='clean',lost=clean&&run.unlanded||[];
  pending={kind:kind,runId:runId,taskId:taskId,discard:lost,opener:document.activeElement};
  document.getElementById('action-title').textContent=retry?'重试 '+taskId:clean?'清理这条记录？':taskId?'停止 '+taskId+'？':'停止这次运行？';
  document.getElementById('action-note').textContent=retry
    ?(controlKey?'它会带着你的话重新开始，沿用原来的引擎和模型，可能产生费用。':'这个页面是直接打开的，不能启动工人。写好要求后复制给助手，由它来重试。')
    :clean?(lost.length?lost.join('、')+' 的改动还没写回项目，清理后找不回来。':'工人用过的临时工作区会删除，记录从面板上移除。你的项目文件不受影响，运行日志会保留。')+
      (run.missing?' 现在找不到项目文件夹，如果只是磁盘没接上，建议接上后再清理。':'')+
      (controlKey?'':' 这个页面是直接打开的，不能清理。可以复制一句话给助手，由它来做。')
    :(taskId?'':'将停止这次运行中全部 '+run.stoppable+' 个未完成任务，包括其他页或已被筛掉的任务。')+'已经做的改动都会留着，之后可以重试。';
  document.getElementById('action-fields').hidden=!retry;
  feedbackField.required=retry;
  feedbackField.value=retry&&task.advice?firstWords[task.advice.code]||'':'';
  evidenceField.value='';
  actionError.textContent='';
  agree.hidden=!lost.length;
  agreeBox.checked=false;
  agree.querySelector('span').textContent='这些改动我不要了';
  document.getElementById('action-copy').hidden=!(retry||clean&&!controlKey)||embedded;
  actionGo.hidden=(retry||clean)&&!controlKey;
  actionGo.textContent=retry?'重试':clean?'清理':taskId?'停止':'全部停止';
  allowGo();
  actionDialog.showModal();
  (retry?feedbackField:document.getElementById('action-cancel')).focus();
}
document.getElementById('action-cancel').addEventListener('click',function(){actionDialog.close();});
// 'close' arrives late. If the next question is already on screen, it is not about that one.
actionDialog.addEventListener('close',function(){if(actionDialog.open)return;if(pending&&pending.opener&&pending.opener.isConnected)pending.opener.focus();pending=null;});
document.getElementById('action-copy').addEventListener('click',async function(){
  var lost=pending.discard||[];
  if(pending.kind==='clean'&&!agree.hidden&&!agreeBox.checked){actionError.textContent='请先勾选，确认这些改动不要了。';agreeBox.focus();return;}
  if(pending.kind==='retry'&&!feedbackField.value.trim()){actionError.textContent='请写一句想让它怎么改。';feedbackField.focus();return;}
  var text=pending.kind==='clean'?'请清理运行 '+pending.runId+(lost.length?'。'+lost.join('、')+' 没写回的改动可以丢弃。':'。'):'请重试运行 '+pending.runId+' 里的任务 '+pending.taskId+'。要求：'+feedbackField.value.trim()+
    (evidenceField.value.trim()?'\\n我核对到的情况：'+evidenceField.value.trim():'');
  try{await navigator.clipboard.writeText(text);actionDialog.close();say('已经复制，粘贴到助手的对话里发送就行。');}
  catch(e){actionError.textContent='没有复制成功，请手动复制上面的文字。';}
});
// A plain click: a host's frame may not allow forms, and then 'submit' never fires.
actionForm.addEventListener('submit',function(event){event.preventDefault();});
actionGo.addEventListener('click',async function(){
  if(actionGo.disabled||actionGo.hidden||!pending)return;
  var job=pending;
  actionGo.disabled=true;actionError.textContent='';
  try{
    var url='/api/runs/'+encodeURIComponent(job.runId)+(job.taskId?'/tasks/'+encodeURIComponent(job.taskId):'')+'/'+job.kind;
    var body=job.kind==='clean'?{discard:job.discard}:job.kind==='retry'?{feedback:feedbackField.value,evidence:evidenceField.value.trim()||undefined}:{};
    var r=await panelRequest(url,{method:'POST',headers:{'Content-Type':'application/json','X-Panel-Session':controlKey||''},body:JSON.stringify(body)});
    var reply=await r.json();
    if(r.status===403){controlKey=null;actionGo.hidden=true;}
    if(!r.ok){actionError.textContent=reply.error;return;}
    actionDialog.close();
    say(job.kind==='retry'?job.taskId+' 已经重新排队。':job.kind==='clean'?'已经清理。'+(reply.missing?'项目文件夹找不到，里面可能还留有临时分支，可以不管。':''):reply.stopped.length?'正在停止 '+reply.stopped.join('、')+'，几秒内生效。':'已经没有在进行的任务了。');
    setTimeout(tick,600);
  }catch(e){actionError.textContent='没有成功，面板可能断开了。等上方显示已连接后再试一次。';}
  finally{allowGo();}
});
document.addEventListener('worker-action',function(event){var d=event.detail||{};startAction(d.kind,d.runId,d.taskId);});
runsEl.addEventListener('click',function(event){
  var act=event.target.closest('.task-action');
  if(act){startAction(act.dataset.action,act.dataset.run,act.dataset.task);return;}
  var button=event.target.closest('.settings-open');
  if(!button||!latest)return;
  var run=latest.runs.find(function(item){return item.id===button.dataset.run;});
  var task=run?.tasks.find(function(item){return item.id===button.dataset.task;});
  if(!task)return;
  var values=task.nextSettings||task;
  editor={runId:run.id,taskId:task.id};
  document.getElementById('settings-title').textContent=task.id+' · 更换模型和档位';
  var engine=task.engine||run.engine||(task.model&&task.model.startsWith('muse-')?'muse':'dsh');
  var options=new Set([values.model].concat(modelOptions[engine]||[]));
  document.getElementById('worker-models').replaceChildren(...Array.from(options,function(model){
    return new Option(model,model);
  }));
  modelField.value=values.model;
  effortField.value=values.effort;
  sandboxField.value=values.sandbox||'default';
  errorEl.textContent='';
  dialog.showModal();
});
cancelButton.addEventListener('click',function(){dialog.close();});
dialog.addEventListener('cancel',function(event){if(saveButton.disabled)event.preventDefault();});
form.addEventListener('submit',async function(event){
  event.preventDefault();
  if(saveButton.disabled)return;
  saveButton.disabled=true;
  cancelButton.disabled=true;
  errorEl.textContent='';
  try{
    var url='/api/runs/'+encodeURIComponent(editor.runId)+'/tasks/'+encodeURIComponent(editor.taskId)+'/settings';
    var r=await panelRequest(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      model:modelField.value,effort:effortField.value,sandbox:sandboxField.value
    })});
    var reply=await r.json();
    if(!r.ok){errorEl.textContent=reply.error;return;}
    dialog.close();
    await tick();
  }catch(e){errorEl.textContent='没有保存成功，面板可能断开了。等上方显示已连接后再试一次。';}
  finally{saveButton.disabled=false;cancelButton.disabled=false;}
});
// Changing filters invalidates the previous result immediately, including
// during IME input. A delayed reply can never move the user back a page.
var inProgress;
function scheduleTick(ms){
  clearTimeout(timer);
  if(embedded&&document.hidden)return;
  timer=setTimeout(tick,ms);
}
function requestView(change, delay){
  Object.assign(filters,change);
  pollId++;
  inProgress?.abort();
  controls.setAttribute('aria-busy','true');
  scheduleTick(delay||0);
}
function resetFilters(){
  searchBox.value='';
  requestView({index:0,phase:'all',search:''});
}
searchBox.addEventListener('input',function(e){
  if(!e.isComposing)requestView({search:searchBox.value.trim(),index:0},120);
});
searchBox.addEventListener('compositionend',function(){requestView({search:searchBox.value.trim(),index:0},120);});
searchBox.addEventListener('keydown',function(e){
  if(e.key==='Escape'&&!e.isComposing){e.preventDefault();resetFilters();}
});
document.addEventListener('keydown',function(e){
  if(e.key!=='/'||e.metaKey||e.ctrlKey||e.altKey||e.isComposing||e.defaultPrevented||document.querySelector('dialog[open],[aria-modal=true]'))return;
  if(e.target.closest('input,textarea,select,[contenteditable]'))return;
  e.preventDefault();searchBox.focus();searchBox.select();
});
clearFilters.addEventListener('click',function(){resetFilters();searchBox.focus();});
document.querySelector('.overview').addEventListener('click',function(e){
  var key=e.target.closest('[data-phase]')?.dataset.phase;
  if(key)requestView({phase:filters.phase===key?'all':key,index:0});
});
document.getElementById('group-prev').onclick=function(){requestView({group:Math.max(0,filters.group-1),index:0});};
document.getElementById('group-next').onclick=function(){requestView({group:filters.group+1,index:0});};
document.getElementById('task-prev').onclick=function(){requestView({index:Math.max(0,filters.index-1)});};
document.getElementById('task-next').onclick=function(){requestView({index:filters.index+1});};
reconnect.onclick=function(){tick();};
async function tick(focus){
  clearTimeout(timer);
  var poll=++pollId;
  inProgress?.abort();
  inProgress=new AbortController();
  try{
    var r=await panelRequest('/api/status',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(Object.assign({},filters,{focus:focus})),
      signal:AbortSignal.any([inProgress.signal,AbortSignal.timeout(10000)])});
    if(!r.ok)throw new Error('status unavailable');
    var s=await r.json();
    if(poll!==pollId)return;
    filters.group=s.page.group;filters.index=s.page.index;
    render(s);
    document.getElementById('conn').className='conn ok';
    if(failures)say('');
    failures=0;
    reconnect.hidden=true;
    if(connText.textContent!=='已连接')connText.textContent='已连接';
    updatedTime.textContent=' · '+new Date().toLocaleTimeString('zh-CN',{hour12:false});
    return true;
  }catch(e){
    if(poll!==pollId)return;
    document.getElementById('conn').className='conn bad';
    if(!failures)connText.textContent='连接断开，正在重试';
    reconnect.hidden=false;
    if(++failures===5)say('面板断开了，多半是助手的会话已经关闭。下面是断开前的情况。重新打开会话并派一次工，这里会自动恢复。');
  }finally{
    if(poll===pollId){
      inProgress=null;
      controls.removeAttribute('aria-busy');
      scheduleTick(failures?Math.min(15000,1000*Math.pow(2,failures-1)):document.hidden?5000:busy?1000:3000);
    }
  }
}
var failures=0;
var notice=document.getElementById('notice');
function say(text){notice.textContent=text;notice.hidden=!text;}

// The assistant can point the embedded panel at one run.
document.addEventListener('worker-panel-focus',async function(event){
  var id=(event.detail||{}).runId;
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(id))return;
  searchBox.value='';filters.search='';filters.phase='all';filters.index=0;
  if(!await tick(id))return;
  await new Promise(function(done){requestAnimationFrame(function(){requestAnimationFrame(done);});});
  var cards=Array.from(document.querySelectorAll('[data-run-id]'));
  var card=cards.find(function(el){return el.dataset.runId===id&&el.offsetParent;});
  if(card)card.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  else say('找不到这次运行，可能已经清理。');
});

// ---- its own window ----
var standalone=new URLSearchParams(location.search).has('window');
var popOut=document.getElementById('pop-out');
var remember=document.getElementById('remember-window');
var rememberBox=remember.querySelector('input');
if(standalone)document.getElementById('studio-link').href='/studio?window=1';
function renderTools(snap){
  var w=snap.window||{};
  popOut.hidden=standalone||!w.available;
  remember.hidden=!w.available;
  if(document.activeElement!==rememberBox)rememberBox.checked=w.openIn==='window';
}
async function windowApi(body){
  var r=await panelRequest('/api/window',{method:'POST',headers:{'Content-Type':'application/json','X-Panel-Session':controlKey||''},body:JSON.stringify(body)});
  var reply=await r.json();
  if(!r.ok)throw new Error(reply.error);
  return reply;
}
popOut.addEventListener('click',async function(){
  popOut.disabled=true;
  try{
    var reply=await windowApi({action:'open'});
    say(reply.opened==='window'?'已经在独立窗口打开，这个标签页可以关掉了。':'没有找到能弹出独立窗口的浏览器，已改用标签页打开。');
  }catch(e){say(e.message||'窗口没有打开，请重试。');}
  finally{popOut.disabled=false;}
});
rememberBox.addEventListener('change',async function(){
  try{
    var reply=await windowApi({action:'remember',openIn:rememberBox.checked?'window':'browser'});
    var kept=(reply.openIn==='window')===rememberBox.checked;
    say(!kept?'环境变量 DS_WORKERS_PANEL_OPEN 已经指定了打开方式，这里的选择暂时不起作用。':rememberBox.checked?'记住了，下次会直接弹出独立窗口。':'记住了，下次会在浏览器标签页里打开。');
    rememberBox.checked=reply.openIn==='window';
  }catch(e){rememberBox.checked=!rememberBox.checked;say(e.message||'没有保存成功，请重试。');}
});

// ---- tell the user when it is their turn, even from another tab ----
var notifyButton=document.getElementById('notify');
var wantsNotice=false,lastSummaries=null;
try{wantsNotice=localStorage.getItem('panel-notify')==='on';}catch(e){}
function notifyReady(){return wantsNotice&&'Notification' in window&&Notification.permission==='granted';}
function renderNotify(){
  notifyButton.hidden=embedded||!('Notification' in window)||Notification.permission==='denied';
  notifyButton.setAttribute('aria-pressed',String(notifyReady()));
  notifyButton.textContent=notifyReady()?'✓ 完成时提醒我':'完成时提醒我';
}
notifyButton.addEventListener('click',async function(){
  if(notifyReady())wantsNotice=false;
  else{
    wantsNotice=await Notification.requestPermission()==='granted';
    say(wantsNotice?'好的。工人做完或需要你处理时，会弹出系统提醒。':'浏览器没有允许提醒。可以在地址栏左侧的网站设置里打开。');
  }
  try{localStorage.setItem('panel-notify',wantsNotice?'on':'off');}catch(e){}
  renderNotify();
});
renderNotify();
function announce(snap){
  var now={},working=0,waiting=0;
  (snap.runs||[]).forEach(function(r){
    if(!r.summary)return;
    now[r.id]=r.summary.code;
    if(r.summary.code==='working'||r.summary.code==='mixed')working++;
    else if(['stuck','conflict','joint-check'].includes(r.summary.code))waiting++;
    var before=lastSummaries&&lastSummaries[r.id];
    if(before&&before!==r.summary.code&&r.summary.act&&notifyReady()&&!document.hasFocus()){
      new Notification(r.summary.what,{body:r.summary.next,tag:'run-'+r.id});
    }
  });
  busy=working>0;
  lastSummaries=now;
  document.title=(working?'工作中 · ':waiting?'需要处理 · ':'')+'调度与工人';
}
document.addEventListener('worker-settings-open',function(event){
  var d=event.detail||{};
  if(!latest)return;
  var run=latest.runs.find(function(item){return item.id===d.runId;});
  var task=run?.tasks.find(function(item){return item.id===d.taskId;});
  if(!run||!task)return;
  var values=task.nextSettings||task;
  var engine=task.engine||run.engine||(task.model&&task.model.startsWith('muse-')?'muse':'dsh');
  var options=Array.from(new Set([values.model].concat(modelOptions[engine]||[])));
  document.dispatchEvent(new CustomEvent('worker-settings-dialog',{detail:{
    runId:run.id,taskId:task.id,title:task.id+' · 更换模型和档位',
    model:values.model,effort:values.effort,sandbox:values.sandbox||'default',
    modelOptions:options,effortOptions:effortOptions
  }}));
});
document.addEventListener('worker-panel-refresh',function(){tick();});
document.addEventListener('visibilitychange',function(){
  if(!document.hidden)tick();
  else if(embedded)clearTimeout(timer);
});
// In the background, look less often but keep looking: reminders and the tab title depend on it.
// Embedded, every look passes through the host, so look only while visible and rest when nobody works.
${botScript}
if (controlKey) {
  (function(){
${inboxClient}
  })();
}
tick();
</script>
${app ? app.tail : ""}
</body>
</html>
`;

const HTML = page();
