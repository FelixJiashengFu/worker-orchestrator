import { Confirmations, fail, type Fields, obj, rows, scrub, string, uid } from "./common.ts";
import { database } from "./db.ts";
import { newChat } from "./threads.ts";

interface Visible {
  role: "user" | "assistant";
  author: string;
  text: string;
  time: number;
}
const imports = new Confirmations<{ title: string; messages: Visible[] }>();
const userRoles = new Set(["user", "human"]);
const assistantRoles = new Set(["assistant", "bot", "model"]);
function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.flatMap((v) => {
      if (typeof v === "string") return [v];
      const part = obj(v);
      if (
        ["text", "input_text", "output_text"].includes(String(part.type)) && typeof part.text === "string" &&
        !part.thought
      ) return [part.text];
      return [];
    }).join("\n");
  }
  if (value && typeof value === "object") return asText(obj(value).parts);
  return "";
}
function visible(input: unknown): Visible | undefined {
  const row = obj(input);
  if (row.isMeta === true || row.isSidechain === true || row.type === "event_msg") return;
  const message = row.type === "response_item" ? obj(row.payload) : row.message ? obj(row.message) : row;
  if (
    message.phase === "commentary" || row.type === "response_item" && message.type !== "message" ||
    message.hidden === true || obj(message.metadata).is_visually_hidden_from_conversation === true
  ) return;
  const who = String(message.role || obj(message.author).role || message.sender || row.type);
  const role = userRoles.has(who) ? "user" : assistantRoles.has(who) ? "assistant" : null;
  if (!role) return;
  const raw = asText(message.content ?? message.parts ?? message.text).trim();
  if (
    !raw || /^<(?:environment_context|permissions instructions|user_instructions)>/.test(raw) ||
    /^# AGENTS\.md instructions/.test(raw)
  ) return;
  if (raw.length > 120000) fail("单条消息超过 120,000 字，请分段导入。");
  const text = scrub(raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim(), 120000);
  if (!text) return;
  const created = message.create_time ?? message.created_at ?? row.timestamp ?? row.time;
  const time = typeof created === "number" ? (created < 1e11 ? created * 1000 : created) : Date.parse(String(created));
  const author = typeof message.author === "string" ? scrub(message.author, 72) : role === "user" ? "我" : "导入的助手";
  return { role, text, author, time: time > 0 && time <= Date.now() + 86400000 ? Math.floor(time) : 0 };
}
function pathFromGraph(value: Fields) {
  const mapping = obj(value.mapping), result: Fields[] = [];
  let at = value.current_node;
  const seen = new Set();
  while (typeof at === "string" && Object.hasOwn(mapping, at) && !seen.has(at) && seen.size < 6000) {
    seen.add(at);
    const v = obj(mapping[at]);
    result.unshift(v);
    at = v.parent;
  }
  return result;
}
function messages(raw: unknown): Visible[] {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8_000_000) fail("请提供不超过 8 MB 的单个会话。");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    try {
      data = raw.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
    } catch {
      fail("无法识别 JSON 或 JSONL 会话文件。");
    }
  }
  const root = obj(data);
  const values = Array.isArray(data)
    ? data
    : root.mapping
    ? pathFromGraph(root)
    : rows(root.messages ?? root.chat_messages ?? root.contents);
  const result: Visible[] = [];
  let total = 0;
  for (const entry of values) {
    const row = visible(entry);
    if (!row) continue;
    if (result.length >= 2000 || (total += row.text.length) > 2000000) fail("单次最多导入 2,000 条消息和 200 万字。");
    result.push(row);
  }
  if (!result.length) fail("没有可以导入的用户或助手消息，请选择单个会话文件。");
  return result;
}
export function transfer(action: string, p: Fields, client: string) {
  if (action === "transcript") {
    const parsed = messages(p.content);
    const selection: Visible[] = [];
    let used = 0;
    for (const m of parsed.reverse()) {
      if (selection.length >= 80 || used >= 220000) break;
      selection.push(m);
      used += m.text.length;
    }
    return { messages: selection.reverse(), total: parsed.length };
  }
  if (action === "importPreview") {
    const parsed = messages(p.content);
    const title = string(p.title || "导入的对话", "名称", 100);
    const ticket = imports.preview(client, { title, messages: parsed });
    return {
      preview: {
        ...ticket,
        title,
        count: parsed.length,
        first: parsed.slice(0, 4).map((v) => ({ ...v, text: v.text.slice(0, 420) })),
      },
    };
  }
  const plan = imports.take(client, p.token);
  return database(true, (db) => {
    const id = newChat(db, plan.title, "", { historyChars: 0 }, "导入");
    const add = db.prepare(`INSERT INTO message(id,chat,role,author,route,model,text,state,created,updated,meta)
     VALUES(?,?,?,?, '导入','',?,'done',?,?,'{}')`);
    for (const m of plan.messages) {
      const at = m.time || Date.now();
      add.run(uid(), id, m.role, m.author, m.text, at, at);
    }
    return { id, count: plan.messages.length };
  });
}
export function clearImports() {
  imports.clear();
}
