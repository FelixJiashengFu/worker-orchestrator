import { dirname, isAbsolute, join } from "node:path";
import { digest, InboxError } from "../inbox-index.ts";
import { containsSecret } from "../inbox-catalog.ts";
import { findSources } from "../sources.ts";
import { STATE_HOME } from "../util.ts";
import { listProjects, projectDocuments } from "../project-store.ts";
import { retrieve } from "../project-search.ts";
import { type Peer, withPeer } from "../rpc.ts";
import { Confirmations, fail, type Fields, fields, identifier, obj, rows, scrub, stale, string } from "./common.ts";
import type { ToolSpec } from "./protocol.ts";
import { getMessage, handleTool } from "./threads.ts";
import { webTool } from "./browser.ts";
import { files, runWorkspace, type WorkspacePlan, workspacePreview } from "./workspace.ts";
import { type Remote, remoteServer, withRemote } from "./mcp-http.ts";

interface Server {
  id: string;
  remote?: Remote;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  version: string;
}
interface Definition extends ToolSpec {
  server: string;
  original: string;
  version: string;
}
const config = () => Deno.env.get("DS_WORKERS_MCP_FILE") || join(STATE_HOME, "assistant-mcp.json");
function servers(): Server[] {
  const path = config();
  let raw: Fields;
  try {
    const s = Deno.lstatSync(path);
    if (!s.isFile || s.size > 256000) throw new Error();
    raw = fields(JSON.parse(Deno.readTextFileSync(path)));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    fail("请检查本机 assistant-mcp.json，配置必须为小型常规 JSON 文件。", 409);
  }
  const all = Object.entries(fields(raw.mcpServers));
  if (all.length > 32) fail("最多配置 32 个 MCP 服务。");
  return all.flatMap<Server>(([id, row]) => {
    const r = fields(row);
    if (r.disabled === true) return [];
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/i.test(id) || id === "builtin") fail("请检查服务名。");
    if (r.url !== undefined) {
      fields(r, ["url", "tokenEnv", "disabled", "type"]);
      const remote = remoteServer(r);
      return [{ id, remote, command: "", args: [], cwd: "", env: {}, version: digest([id, r]) }];
    }
    const command = string(r.command, "服务程序", 2048);
    const cwd = string(r.cwd ?? dirname(path), "目录", 2048);
    if (!isAbsolute(command) || !isAbsolute(cwd) || /\.(bat|cmd)$/i.test(command)) {
      fail("MCP 需要本机程序和目录的绝对路径。");
    }
    const args = r.args ?? [];
    if (!Array.isArray(args) || args.length > 64) fail("请检查启动参数。");
    const env: Record<string, string> = {};
    for (const key of ["HOME", "USERPROFILE", "SystemRoot", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "PATH", "LANG"]) {
      const v = Deno.env.get(key);
      if (v) env[key] = v;
    }
    for (const [k, v] of Object.entries(fields(r.env ?? {}))) {
      if (!/^[A-Z_][A-Z_0-9]*$/i.test(k) || typeof v !== "string" || v.includes("\0")) fail("请检查 MCP 环境变量。");
      env[k] = v;
    }
    return [{
      id,
      command,
      cwd,
      env,
      args: args.map((x) => string(x, "MCP 参数", 3000, true)),
      version: digest([id, r]),
    }];
  });
}
async function session<T>(s: Server, run: (peer: Peer) => Promise<T>) {
  try {
    const start = async (peer: Peer) => {
      await peer.request("initialize", {
        protocolVersion: "2025-06-18",
        clientInfo: { name: "worker-orchestrator", version: "1" },
        capabilities: {},
      });
      await peer.notify("notifications/initialized");
      return run(peer);
    };
    if (s.remote) return await withRemote(s.remote, start);
    return await withPeer(
      { cmd: s.command, args: s.args, cwd: s.cwd, env: s.env, signal: AbortSignal.timeout(40000) },
      start,
    );
  } catch {
    fail("MCP 连接未完成，请检查本机配置、服务状态或执行权限。不会自动重试。", 409);
  }
}
const discovered = new Map<string, Definition[]>();
const querySchema = {
  type: "object",
  properties: { query: { type: "string" } },
  required: ["query"],
  additionalProperties: false,
};
const builtin: Definition[] = [
  ...files,
  {
    name: "ask_user",
    description: "提出一个需要用户确认的问题，并给出 2 至 9 个简短选项，等待对方回复。",
    schema: {
      type: "object",
      properties: {
        question: { type: "string" },
        choices: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 9 },
      },
      required: ["question", "choices"],
      additionalProperties: false,
    },
  },
  { name: "search_web", description: "在隔离浏览器中用公开搜索词查找网页", schema: querySchema },
  {
    name: "read_web",
    description: "打开一个公开 HTTPS 网页，读取标题、正文和链接",
    schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
  },
  {
    name: "current_time",
    description: "显示本机日期、时间和所在时区",
    schema: { type: "object", properties: {}, additionalProperties: false },
  },
  { name: "project_search", description: "在当前项目的已启用文档中搜索，仅返回匹配的摘录", schema: querySchema },
  { name: "literature", description: "通过 Crossref 和 DataCite 按公开的查询词检索文献", schema: querySchema },
  { name: "repositories", description: "在公开的 GitHub 项目中搜索", schema: querySchema },
].map((x) => ({ ...x, original: x.name, server: "builtin", version: "1" }));
export function availableTools() {
  const tools = [...builtin];
  for (const s of servers()) for (const t of discovered.get(s.id) || []) if (t.version === s.version) tools.push(t);
  return tools;
}
export function connectorList() {
  return {
    servers: servers().map((s) => ({
      id: s.id,
      origin: s.remote ? new URL(s.remote.url).origin : undefined,
      ready: discovered.get(s.id)?.every((d) => d.version === s.version) ?? false,
    })),
    tools: availableTools(),
  };
}
export async function discover(id: unknown) {
  const s = servers().find((s) => s.id === id);
  if (!s) fail("请先在本机配置此服务。");
  const found = await session(s, async (peer) => {
    const defs: Definition[] = [];
    let cursor: unknown;
    for (let i = 0; i < 6 && defs.length < 120; i++) {
      const result = await peer.request("tools/list", cursor ? { cursor } : {});
      for (const tool of rows(result.tools).slice(0, 120 - defs.length)) {
        const original = identifier(tool.name);
        const schema = fields(tool.inputSchema);
        const name = "mcp_" + digest([s.id, original]).slice(0, 12) + "_" +
          original.replace(/[^a-z0-9_-]/gi, "_").slice(0, 42);
        const description = scrub(tool.description, 600) || original;
        if (JSON.stringify(schema).length > 24000 || containsSecret(JSON.stringify(schema))) continue;
        defs.push({ server: s.id, original, name, description, version: s.version, schema });
      }
      cursor = result.nextCursor;
      if (typeof cursor !== "string" || !cursor) break;
    }
    return defs;
  });
  discovered.set(s.id, found);
  return connectorList();
}
export function specs(ids: string[], project: string) {
  if (!ids.length) return [];
  const defs = availableTools();
  return ids.map((id) => {
    const d = defs.find((t) => t.name === id);
    if (!d || (id === "project_search" || files.some((f) => f.name === id)) && !project) {
      fail("工具已不可用，请检查服务和当前项目。");
    }
    if (files.some((f) => f.name === id) && !listProjects().projects.get(project)?.repo) {
      fail("请为项目关联 Git 工作区后再选择文件工具。");
    }
    return d;
  });
}
type Plan = {
  tool: Definition;
  args: Fields;
  project: string;
  revision?: number;
  workspace?: WorkspacePlan;
  message?: string;
  index?: number;
};
const grants = new Confirmations<Plan>();
export async function previewTool(p: Fields, client: string) {
  const project = p.project ? identifier(p.project) : "";
  const [tool] = specs([identifier(p.name)], project);
  const args = fields(p.args);
  const packed = JSON.stringify(args);
  if (packed.length > 24000 || containsSecret(packed)) fail("工具参数过长或疑似包含密钥。");
  const source = p.message ? getMessage(p.message) : null;
  if (source) {
    const call = rows(source.meta.tools)[Number(p.index)];
    if (!call || call.name !== tool.name || digest(call.args) !== digest(args)) stale();
  }
  const revision = project ? listProjects().projects.get(project)?.version : undefined;
  if (project && !revision) stale();
  const workspace = files.some((f) => f.name === tool.name)
    ? await workspacePreview(tool.name, project, args)
    : undefined;
  const grant = grants.preview(client, {
    tool,
    args,
    project,
    revision,
    workspace,
    message: source?.id,
    index: source ? Number(p.index) : undefined,
  });
  const origin = servers().find((s) => s.id === tool.server)?.remote?.url;
  return {
    preview: {
      ...grant,
      name: tool.original,
      server: tool.server,
      args,
      workspace,
      origin: origin ? new URL(origin).origin : undefined,
    },
  };
}
export async function runTool(token: unknown, client: string) {
  const { tool, args, project, revision, workspace, message, index } = grants.take(client, token);
  if (digest(specs([tool.name], project)[0]) !== digest(tool)) stale();
  if (project && listProjects().projects.get(project)?.version !== revision) stale();
  if (message) handleTool(message, index, project, "confirmed");
  let text: string;
  try {
    if (workspace) text = await runWorkspace(workspace, args);
    else if (tool.server !== "builtin") {
      const server = servers().find((s) => s.id === tool.server && s.version === tool.version);
      if (!server) stale();
      const result = await session(
        server,
        (peer) => peer.request("tools/call", { name: tool.original, arguments: args }),
      );
      if (result.isError) fail("工具执行失败，请在服务端查看详情。", 409);
      const lines = rows(result.content).filter((c) => c.type === "text" && typeof c.text === "string").map((c) =>
        c.text
      );
      text = scrub(lines.join("\n") || JSON.stringify(obj(result.structuredContent)), 16000);
      if (server.remote?.token) text = text.replaceAll(server.remote.token, "[hidden]");
      for (const [key, value] of Object.entries(server.env)) {
        if (value && /key|secret|token|password|auth/i.test(key)) text = text.replaceAll(value, "[hidden]");
      }
    } else if (tool.name === "search_web" || tool.name === "read_web") {
      text = JSON.stringify(await webTool(tool.name, args), null, 2);
    } else if (tool.name === "ask_user") {
      fields(args, ["question", "choices"]);
      if (!Array.isArray(args.choices) || args.choices.length < 2 || args.choices.length > 9) {
        fail("请提供 2 至 9 个选项。");
      }
      text = [string(args.question, "问题", 800), ...args.choices.map((v) => string(v, "选项", 280))].join("\n");
    } else if (tool.name === "current_time") {
      fields(args, []);
      text = new Date().toLocaleString() + " · " + Intl.DateTimeFormat().resolvedOptions().timeZone;
    } else {
      const query = string(fields(args, ["query"]).query, "检索词", 240);
      if (tool.name === "project_search") {
        const docs = projectDocuments(project, revision!, true);
        text = JSON.stringify(retrieve(docs.items, query, "search").excerpts, null, 2);
      } else {
        const providers = tool.name === "literature" ? ["crossref", "datacite"] : ["github"];
        text = JSON.stringify(await findSources({ query, providers, allowNetwork: true, limit: 4 }), null, 2);
      }
    }
  } catch (e) {
    if (e instanceof InboxError) throw e;
    fail("工具未返回有效结果，请检查服务或输入。", 409);
  }
  return { name: tool.original, text: scrub(text, 16000) };
}
export function clearTools() {
  grants.clear();
  discovered.clear();
}
