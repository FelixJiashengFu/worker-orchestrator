import {
  Confirmations,
  fail,
  type Fields,
  fields,
  flag,
  identifier,
  number,
  rows,
  scrub,
  string,
  uid,
} from "./common.ts";
import { database } from "./db.ts";
import { newChat } from "./threads.ts";

const format = "worker-orchestrator.chat-archive.v1";
const partLimit = 6_500_000;
type Line = { role: string; author: string; text: string; created: number; saved: boolean; model: string };
type Copy = { title: string; folder: string; pinned: boolean; archived: boolean; updated: number; messages: Line[] };
const pending = new Confirmations<Copy[]>();

export function exportArchive(p: Fields) {
  const project = p.project ? identifier(p.project) : "";
  const archived = flag(p.archived);
  const offset = number(p.offset, 1_000_000);
  return database(false, (db) => {
    const chats: Copy[] = [];
    const where = ["owner=''"];
    const args = [];
    if (project) {
      where.push("project=?");
      args.push(project);
    }
    if (!archived) where.push("archived=0");
    const filter = where.join(" AND ");
    const count = Number(db.prepare("SELECT count(*) AS n FROM chat WHERE " + filter).get(...args)?.n);
    let size = 0;
    const query = db.prepare(
      "SELECT id,title,folder,pinned,archived,updated FROM chat WHERE " + filter +
        " ORDER BY created,id LIMIT 150 OFFSET ?",
    );
    const messages = db.prepare(
      "SELECT role,author,text,created,saved,model FROM message WHERE chat=? AND text!='' AND state='done' ORDER BY seq",
    );
    for (const row of query.iterate(...args, offset)) {
      const contents: Line[] = [];
      let weight = 1024;
      for (const line of messages.iterate(row.id)) {
        const item = {
          role: String(line.role),
          author: String(line.author),
          text: String(line.text),
          created: Number(line.created),
          saved: !!line.saved,
          model: String(line.model),
        };
        weight += new TextEncoder().encode(JSON.stringify(item)).length + 1;
        if (weight > partLimit || contents.length >= 8000) fail("单条对话过长，请从对话菜单单独导出并调整筛选范围。");
        contents.push(item);
      }
      if (size + weight > partLimit) break;
      size += weight;
      chats.push({
        title: String(row.title),
        folder: String(row.folder),
        pinned: !!row.pinned,
        archived: !!row.archived,
        updated: Number(row.updated),
        messages: contents,
      });
    }
    return {
      count,
      offset,
      next: offset + chats.length < count ? offset + chats.length : null,
      copy: { format, created: Date.now(), chats },
    };
  });
}
function parseCopy(input: unknown) {
  const value = fields(input, ["format", "created", "chats"]);
  if (value.format !== format || !Array.isArray(value.chats) || !value.chats.length || value.chats.length > 150) {
    fail("请提供本应用的对话备份。");
  }
  return rows(value.chats).map((row) => {
    const title = string(row.title, "标题", 140);
    if (!Array.isArray(row.messages) || row.messages.length > 8000) fail("消息列表无效。");
    const messages = rows(row.messages).map((m) => {
      if (
        m.role !== "user" && m.role !== "assistant" || typeof m.text !== "string" || !m.text.trim() ||
        m.text.length > 140000
      ) fail("消息格式无效。");
      return {
        role: m.role,
        author: scrub(m.author, 80),
        text: scrub(m.text, 140000),
        model: scrub(m.model, 240),
        saved: flag(m.saved),
        created: number(m.created, Date.now() + 86400000, Date.now()),
      };
    });
    return {
      title,
      folder: string(row.folder, "分组", 80, true),
      pinned: flag(row.pinned),
      archived: flag(row.archived),
      updated: number(row.updated, Date.now() + 86400000, Date.now()),
      messages,
    };
  });
}
export function backup(action: string, p: Fields, client: string) {
  if (client !== "panel") fail("请在独立窗口导入和导出数据。", 403);
  if (action === "exportArchive") return exportArchive(p);
  if (action === "restorePreview") {
    const items = parseCopy(p.copy);
    return {
      preview: {
        ...pending.preview(client, items),
        titles: items.map((i) => i.title),
        count: items.reduce((a, b) => a + b.messages.length, 0),
      },
    };
  }
  const chats = pending.take(client, p.token);
  return database(true, (db) => {
    const add = db.prepare(
      "INSERT INTO message(id,chat,role,author,route,model,text,state,created,updated,meta,saved) VALUES(?,?,?,?,'导入',?,?,'done',?,?,'{}',?)",
    );
    const update = db.prepare("UPDATE chat SET archived=?,pinned=?,updated=? WHERE id=?");
    for (const item of chats) {
      const id = newChat(
        db,
        item.title,
        "",
        { historyChars: 0, autoTools: false, autoSkills: false, recall: false },
        item.folder,
      );
      for (const m of item.messages) {
        add.run(uid(), id, m.role, m.author, m.model, m.text, m.created, m.created, +m.saved);
      }
      update.run(+item.archived, +item.pinned, item.updated, id);
    }
    return { restored: chats.length };
  });
}
export function clearBackup() {
  pending.clear();
}
