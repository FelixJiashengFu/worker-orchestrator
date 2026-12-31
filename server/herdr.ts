// The operator selects the local herdr-core endpoint. UI requests never supply a path, command or RPC name.
import { connect } from "node:net";
import { Buffer } from "node:buffer";
import { checkPath } from "./inbox-tree.ts";
import { isAbsolute } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { findOnPath, HOME, join, redact } from "./util.ts";
import { digest, InboxError } from "./inbox-index.ts";
import { workspace } from "./inbox-send.ts";

type Dict = Record<string, unknown>;
function record(value: unknown): Dict {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("herdr-core 返回了无法识别的数据。");
  return value as Dict;
}

function label(s: unknown, max: number) {
  if (typeof s !== "string") return "";
  return redact(stripVTControlCharacters(s)).replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, max);
}

export function herdrEndpoint() {
  let socket = Deno.env.get("DS_WORKERS_HERDR_SOCKET")?.trim();
  if (socket === "auto") {
    const session = Deno.env.get("HC_SESSION")?.trim() || "default";
    if (!/^[A-Za-z0-9_.-]+$/.test(session) || session === "." || session === "..") return;
    const windows = Deno.build.os === "windows";
    const runtime = Deno.env.get("XDG_RUNTIME_DIR") || (windows ? "" : "/run/user/" + Deno.uid());
    const state = Deno.env.get("XDG_STATE_HOME") || join(HOME, ".local", "state");
    const account = (Deno.env.get("USERNAME") || "").replace(/[^A-Za-z0-9]/g, "");
    const candidates = [
      Deno.env.get("HC_SOCKET"),
      ...(windows ? ["\\\\.\\pipe\\herdr-core-" + account + "-" + session + ".sock"] : [
        join(runtime, "herdr-core", session + ".sock"),
        join(state, "herdr-core", session, session + ".sock"),
        join(runtime, "herdr-core", session, session + ".sock"),
      ]),
    ];
    socket = candidates.find((p) => {
      try {
        return !!p && (windows || Deno.lstatSync(p).isSocket);
      } catch {
        return false;
      }
    });
  }
  if (!socket) return;
  if (Deno.build.os === "windows") {
    if (!/^\\\\\.\\pipe\\[a-z0-9._-]+$/i.test(socket)) throw new Error("请选择本机 herdr-core 命名管道。");
  } else if (!isAbsolute(socket) || !Deno.lstatSync(socket).isSocket) {
    throw new Error("请选择本机 herdr-core 套接字。");
  }
  return socket;
}

async function request(
  path: string,
  method: "terminal.list" | "terminal.read" | "terminal.get" | "terminal.send" | "terminal.run" | "terminal.put",
  params: Dict,
) {
  return await new Promise<Dict>((resolve, reject) => {
    const socket = connect({ path });
    let settled = false;
    const chunks: Uint8Array[] = [];
    let length = 0;
    const fail = () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error("无法读取 herdr-core。请检查本机服务和终端是否仍在运行。"));
    };
    const timer = setTimeout(fail, method === "terminal.send" ? 70000 : 6000);
    socket.once("close", () => {
      clearTimeout(timer);
      fail();
    });
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
    });
    socket.on("data", (chunk) => {
      const eol = chunk.indexOf(10);
      const part = eol < 0 ? chunk : chunk.subarray(0, eol);
      length += part.byteLength;
      if (length > 2 * 1024 * 1024) return fail();
      chunks.push(part);
      if (eol < 0) return;
      try {
        const decoder = new TextDecoder("utf-8", { fatal: true });
        const text = chunks.map((c) => decoder.decode(c, { stream: true })).join("") + decoder.decode();
        const reply = record(JSON.parse(text));
        if (reply.id !== 1 || reply.error) return fail();
        resolve(record(reply.result));
        settled = true;
        socket.destroy();
      } catch {
        fail();
      }
    });
  });
}

const localId = /^t[a-z0-9]{1,32}$/i;
export function herdrRows(result: Dict) {
  if (!Array.isArray(result.terminals)) throw new Error("无法识别终端列表。");
  const children = new Map<string, string[]>();
  for (const r of result.terminals) {
    if (typeof r?.parent !== "string" || !localId.test(r.parent) || !localId.test(r.address)) continue;
    const group = children.get(r.parent) || [];
    if (group.length < 30) group.push(r.address);
    children.set(r.parent, group);
  }
  return result.terminals.flatMap((v) => {
    const t = record(v);
    const id = t.address;
    if (typeof id !== "string" || !localId.test(id)) return [];
    const status = t.status ? record(t.status) : {};
    const live = t.state === "live";
    const state = live ? label(status.state, 32) || "live" : "finished";
    return [{
      id,
      name: label(t.name, 80) || label(t.title, 80) || label(status.title, 80) || id,
      agent: label(status.app, 60) || label(t.template, 60) || label((t.labels as Dict | undefined)?.["wo-agent"], 60),
      progress: typeof status.progress === "number" && status.progress >= 0 && status.progress <= 100
        ? Math.round(status.progress)
        : null,
      state,
      reason: label(status.kind, 32),
      parent: typeof t.parent === "string" && localId.test(t.parent) ? t.parent : undefined,
      children: children.get(id) || [],
      steps: t.records && typeof t.records === "object"
        ? Object.values(t.records as Dict).filter((r) => r && typeof r === "object").slice(0, 40).map((r) => ({
          app: label((r as Dict).app, 50),
          title: label((r as Dict).title, 100),
          state: label((r as Dict).state, 32),
        }))
        : [],
      managed: typeof (t.labels as Dict | undefined)?.["wo-agent"] === "string",
      attention: live && (state === "blocked" || state === "error"),
      turn: Number(t.turn) || 0,
      at: Number(t.finished_ms ?? t.status_ms ?? t.created_ms) || 0,
      exit: !live && typeof t.exit_code === "number" ? t.exit_code : null,
    }];
  }).sort((a, b) => Number(b.attention) - Number(a.attention) || b.at - a.at || a.id.localeCompare(b.id));
}

export async function herdr(action: "terminals" | "screen", terminal?: unknown) {
  const socket = herdrEndpoint();
  if (!socket) return { connected: false, terminals: [] };
  if (action === "terminals") {
    const rows = herdrRows(await request(socket, "terminal.list", { all: true }));
    for (const row of rows) if (row.state === "finished") owners.delete(row.id);
    return {
      connected: true,
      total: rows.length,
      terminals: rows.slice(0, 200),
      agents: agentPrograms().map((p) => p.name),
    };
  }
  if (typeof terminal !== "string" || !localId.test(terminal)) throw new Error("请选择本地终端。");
  const program = await request(socket, "terminal.get", { terminal });
  const r = await request(socket, "terminal.read", { terminal, lines: 80 });
  if (typeof r.text !== "string") throw new Error("无法读取终端画面。");
  const text = redact(stripVTControlCharacters(r.text)).replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, "");
  return {
    connected: true,
    terminal,
    status: label((program.status as Dict | null)?.state, 32),
    reason: label((program.status as Dict | null)?.kind, 32),
    message: label((program.status as Dict | null)?.msg, 600),
    canReply: canReply(program),
    text: text.slice(-32000),
    truncated: text.length > 32000 || r.complete === false,
  };
}

function agentPrograms() {
  if (Deno.env.get("DS_WORKERS_HERDR_CONTROL") !== "1") return [];
  return ["codex", "claude", "pi", "omp", "amp", "opencode", "agy", "grok", "devin", "hermes", "codebuddy", "dsh"]
    .flatMap((name) => {
      const bin = findOnPath("", name);
      if (!bin || !isAbsolute(bin) || /\.(cmd|bat)$/i.test(bin)) return [];
      return [{ name, argv: name === "dsh" ? [bin, "--profile", "tui"] : [bin] }];
    });
}

// Only an idle coding program launched here can receive messages. Never force an approval or type in a shell.
const owners = new Map<string, string>();
const identity = (t: Dict) => digest([t.address, t.created_ms, t.pid, t.argv]);
function canReply(t: Dict) {
  if (owners.get(String(t.address)) !== identity(t)) return false;
  if (t.state !== "live" || !t.reported || !Array.isArray(t.argv)) return false;
  const agent = agentPrograms().find((a) => a.name === (t.labels as Dict | undefined)?.["wo-agent"]);
  if (!agent || JSON.stringify(agent.argv) !== JSON.stringify(t.argv)) return false;
  const status = t.status as Dict | null;
  const foreground = t.foreground as Dict | null;
  const exe = label(foreground?.name, 64).replace(/\.exe$/i, "").toLowerCase();
  return !!status && status.state === "idle" &&
    !!foreground &&
    (exe === agent.name || exe === "node" && Array.isArray(foreground.argv) && foreground.argv.includes(agent.argv[0]));
}

type Ticket = {
  client: string;
  until: number;
  socket: string;
  plan:
    | { action: "start"; repo: string; argv: string[]; agent: string }
    | { action: "put"; terminal: string; stamp: string; name: string; data: string; bytes: number }
    | { action: "reply"; terminal: string; text: string; stamp: string; status: string };
};
const pending = new Map<string, Ticket>();
const stamp = (t: Dict) =>
  digest([t.address, t.created_ms, t.pid, t.turn, t.status_ms, t.foreground, t.state, t.labels, t.status]);
export async function herdrPreview(p: Dict, client: string) {
  const socket = herdrEndpoint();
  if (!socket || Deno.env.get("DS_WORKERS_HERDR_CONTROL") !== "1") throw new InboxError("当前连接只读。", 403);
  let plan: Ticket["plan"];
  if (p.file !== undefined) {
    if (
      client !== "panel" || typeof p.terminal !== "string" || !localId.test(p.terminal) || p.text !== undefined ||
      p.agent !== undefined || p.repo !== undefined
    ) throw new InboxError("请选择本机受管终端。");
    const file = record(p.file);
    if (
      typeof file.name !== "string" || !/^[\p{L}\p{N}_][\p{L}\p{N}_ .()-]{0,154}\.[a-z0-9]{1,10}$/iu.test(file.name) ||
      !/\.(txt|csv|tsv|md|json|png|jpg|jpeg|webp|pdf|docx|xlsx|pptx)$/i.test(file.name) ||
      typeof file.data !== "string" || !file.data || file.data.length > 8388608
    ) throw new InboxError("请检查文件类型、名称和大小。");
    const name = checkPath(file.name, false), raw = Buffer.from(file.data, "base64");
    if (raw.toString("base64") !== file.data) throw new InboxError("无法读取附件。");
    const t = await request(socket, "terminal.get", { terminal: p.terminal });
    if (!canReply(t)) throw new InboxError("仅可向已就绪的受管助手传输文件。", 409);
    plan = { action: "put", terminal: p.terminal, stamp: stamp(t), name, bytes: raw.length, data: file.data };
  } else if (p.terminal !== undefined) {
    if (
      typeof p.terminal !== "string" || !localId.test(p.terminal) || typeof p.text !== "string" || !p.text.trim() ||
      p.text.length > 2000 || /\p{Cc}|\p{Cf}/u.test(p.text) || /^[!/$]/.test(p.text.trim()) ||
      redact(p.text) !== p.text || p.agent !== undefined || p.repo !== undefined
    ) throw new InboxError("请发送单行普通消息。");
    const t = await request(socket, "terminal.get", { terminal: p.terminal });
    if (!canReply(t)) throw new InboxError("只可向本面板创建且已就绪的编程助手发送消息。", 409);
    plan = { action: "reply", terminal: p.terminal, text: p.text, stamp: stamp(t), status: "idle" };
  } else {
    const program = agentPrograms().find((e) => e.name === p.agent);
    if (!program || p.text !== undefined) throw new InboxError("请选择本机已安装的助手。");
    const { repo } = await workspace(p.repo);
    plan = { action: "start", repo, argv: program.argv, agent: program.name };
  }
  for (const [k, v] of pending) if (v.until <= Date.now()) pending.delete(k);
  if (pending.size >= 32) throw new InboxError("预览过多，请稍后再试。", 429);
  const token = crypto.randomUUID(), until = Date.now() + 60000;
  pending.set(token, { client, socket, plan, until });
  if (plan.action === "put") {
    const { data: _, ...safe } = plan;
    return { preview: { ...safe, until, token } };
  }
  return { preview: { ...structuredClone(plan), until, token } };
}

export async function herdrConfirm(token: unknown, client: string) {
  const ticket = typeof token === "string" ? pending.get(token) : undefined;
  const old = () => new InboxError("目标已变化或确认已过期，请先刷新。", 409);
  if (!ticket || ticket.client !== client || ticket.until <= Date.now() || ticket.socket !== herdrEndpoint()) {
    throw old();
  }
  pending.delete(token as string);
  const { socket, plan } = ticket;
  if (plan.action === "start") {
    const program = agentPrograms().find((p) => p.name === plan.agent);
    if (
      !program || JSON.stringify(program.argv) !== JSON.stringify(plan.argv) ||
      (await workspace(plan.repo)).repo !== plan.repo
    ) throw old();
    const result = await request(socket, "terminal.run", {
      argv: plan.argv,
      cwd: plan.repo,
      no_notify: true,
      no_parent: true,
      wait: false,
      labels: { "wo-agent": plan.agent },
    });
    if (typeof result.address !== "string" || !localId.test(result.address)) throw old();
    owners.set(result.address, identity(result));
    return { terminal: result.address, message: "已启动，请在终端中查看状态。" };
  }
  const t = await request(socket, "terminal.get", { terminal: plan.terminal });
  if (!canReply(t) || stamp(t) !== plan.stamp || ticket.until <= Date.now()) throw old();
  if (plan.action === "put") {
    const delivered = await request(socket, "terminal.put", {
      terminal: plan.terminal,
      name: plan.name,
      data: plan.data,
    });
    if (delivered.bytes !== plan.bytes || typeof delivered.path !== "string") throw old();
    return { terminal: plan.terminal, path: label(delivered.path, 2000), message: "已传输文件，尚未向助手发送消息。" };
  }
  await request(socket, "terminal.send", {
    terminal: plan.terminal,
    text: plan.text,
    if: plan.status,
    force: false,
    wait: false,
  });
  return { terminal: plan.terminal, message: "消息已提交，请在终端中查看回复。" };
}
