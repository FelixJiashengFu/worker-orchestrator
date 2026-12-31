import { database, type DB } from "./db.ts";
import { fail, type Fields, fields, flag, identifier, number, stale, string, uid } from "./common.ts";
import { listProjects } from "../project-store.ts";
import type { Completion, ImagePart, Line } from "./protocol.ts";

export interface Chat {
  id: string;
  title: string;
  folder: string;
  project: string;
  pinned: boolean;
  archived: boolean;
  muted: boolean;
  draft: string;
  notes: string;
  settings: Fields;
  created: number;
  updated: number;
  unread: boolean;
  revision: number;
  busy: boolean;
}
interface Message {
  seq: number;
  id: string;
  chat: string;
  role: "user" | "assistant";
  text: string;
  created: number;
  updated: number;
  state: string;
  author: string;
  route: string;
  model: string;
  input: number | null;
  output: number | null;
  meta: Fields;
  saved: boolean;
  images?: number;
}
const expires = 75000;
function parsed(v: Fields): Chat {
  const { owner, heartbeat, cancelled: _c, settings, ...rest } = v;
  return {
    ...rest,
    pinned: !!v.pinned,
    archived: !!v.archived,
    muted: !!v.muted,
    unread: !!v.unread,
    busy: !!owner && Number(heartbeat) > Date.now() - expires,
    settings: JSON.parse(String(settings)),
  } as Chat;
}
function message(v: Fields): Message {
  return { ...v, meta: JSON.parse(String(v.meta)), saved: !!v.saved } as Message;
}
function thread(db: DB, id: unknown) {
  const row = db.prepare("SELECT * FROM chat WHERE id=?").get(identifier(id));
  if (!row) fail("对话已被移除，请刷新。", 404);
  return parsed(row);
}
function checked(db: DB, id: unknown, version: unknown) {
  const t = thread(db, id);
  if (t.busy) fail("此对话仍在生成，请先停止或等待完成。", 409);
  if (t.revision !== version) stale();
  return t;
}
export function getThread(id: unknown) {
  return database(false, (db) => thread(db, id));
}
export function clearExpired() {
  database(true, (db) => {
    const now = Date.now();
    for (const { id } of db.prepare("SELECT id FROM chat WHERE owner!='' AND heartbeat<?").all(now - expires)) {
      db.prepare("UPDATE message SET state='interrupted',updated=? WHERE chat=? AND state IN ('queued','running')").run(
        now,
        id,
      );
      db.prepare("UPDATE chat SET owner='',cancelled=0,revision=revision+1,unread=1,updated=? WHERE id=?").run(now, id);
    }
  });
}
export function listThreads(p: Fields) {
  let q = string(p.query ?? "", "搜索词", 150, true).toLowerCase();
  const offset = number(p.offset, 1000000), limit = number(p.limit, 100, 40, 1);
  const folder = string(p.folder ?? "", "分组", 80, true), project = string(p.project ?? "", "项目", 80, true);
  const mode = p.filter ?? "all";
  const condition: Record<string, string> = {
    all: "c.archived=0",
    archive: "c.archived=1",
    pinned: "c.pinned=1 AND c.archived=0",
    unread: "c.unread=1 AND c.archived=0",
    busy: "c.owner!=''",
    saved: "EXISTS(SELECT 1 FROM message WHERE chat=c.id AND saved=1)",
  };
  if (typeof mode !== "string" || !Object.hasOwn(condition, mode)) fail("无效的会话筛选。");
  const where = [condition[mode]], args: string[] = [];
  q = q.replace(/(?:^|\s)(model|before|after|from|is):(\S+)/gi, (match, kind, value) => {
    if (kind === "model" || kind === "from") {
      where.push(
        "EXISTS (SELECT 1 FROM message m WHERE m.chat=c.id AND instr(lower(m." +
          (kind === "model" ? "model" : "author") + "),?)>0)",
      );
      args.push(value);
      return " ";
    }
    if (
      (kind === "before" || kind === "after") && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    ) {
      where.push("date(c.updated/1000,'unixepoch','localtime')" + (kind === "before" ? "<" : ">=") + "?");
      args.push(value);
      return " ";
    }
    if (kind === "is" && ["unread", "saved", "pinned", "busy"].includes(value)) {
      where.push(condition[value]);
      return " ";
    }
    return match;
  }).trim().replace(/\s+/g, " ");
  if (project) {
    where.push("c.project=?");
    args.push(project);
  }
  if (folder) {
    where.push("c.folder=?");
    args.push(folder);
  }
  if (q) {
    where.push(
      "(instr(lower(c.title||' '||c.notes||' '||c.folder),?)>0 OR EXISTS(SELECT 1 FROM message m WHERE m.chat=c.id AND instr(lower(m.text||' '||m.author||' '||m.model),?)>0))",
    );
    args.push(q, q);
  }
  const filter = where.join(" AND ");
  return database(false, (db) => {
    const total = Number(db.prepare("SELECT count(*) AS n FROM chat c WHERE " + filter).get(...args)?.n);
    const rows = db.prepare(
      `SELECT c.id,c.title,c.folder,c.project,c.pinned,c.archived,c.muted,c.unread,c.updated,c.revision,c.owner!='' AS busy,
      (SELECT count(*) FROM message m WHERE chat=c.id AND role='user') AS turns,
      (SELECT substr(text,1,130) FROM message WHERE chat=c.id ORDER BY seq DESC LIMIT 1) AS preview
     FROM chat c WHERE ` + filter + " ORDER BY c.pinned DESC,c.updated DESC,c.id LIMIT ? OFFSET ?",
    ).all(...args, limit, offset);
    const folders = db.prepare("SELECT DISTINCT folder FROM chat WHERE folder!='' ORDER BY folder").all().map((r) =>
      r.folder
    );
    return { items: rows, folders, total, limit, offset };
  });
}
export function queuedDrafts(p: Fields) {
  const id = identifier(p.id);
  return database(p.text !== undefined || p.remove !== undefined, (db) => {
    const chat = thread(db, id);
    if (p.remove !== undefined) {
      if (
        p.text !== undefined ||
        !db.prepare("DELETE FROM outbox WHERE id=? AND chat=?").run(identifier(p.remove), id).changes
      ) stale();
    } else if (p.text !== undefined) {
      if (chat.archived) stale();
      const text = string(p.text, "待发消息", 12000, false, true).trim();
      if (Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE chat=?").get(id)?.n) >= 8) {
        fail("待发列表最多保留 8 条。");
      }
      db.prepare("INSERT INTO outbox VALUES(?,?,?,?)").run(uid(), id, text, Date.now());
      if (chat.draft.trim() === text) db.prepare("UPDATE chat SET draft='' WHERE id=?").run(id);
    }
    return { items: db.prepare("SELECT id,text,created FROM outbox WHERE chat=? ORDER BY created,id").all(id) };
  });
}
export function details(id: unknown, before?: unknown) {
  return database(false, (db) => {
    const chat = thread(db, id);
    const cursor = number(before, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
    const messages: Message[] = [];
    let size = 0, more = false;
    for (
      const row of db.prepare(`SELECT m.*, (SELECT count(*) FROM image WHERE message=m.id) AS images
        FROM message m WHERE chat=? AND seq<? ORDER BY seq DESC LIMIT 41`).iterate(chat.id, cursor)
    ) {
      if (messages.length >= 40 || size >= 380000) {
        more = true;
        break;
      }
      const m = message(row);
      messages.push(m);
      size += m.text.length + String(row.meta).length;
    }
    messages.reverse();
    const queued = Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE chat=?").get(chat.id)?.n);
    return { chat, messages, before: more ? messages[0].seq : null, queued };
  });
}
export function getMessage(id: unknown) {
  return database(false, (db) => {
    const row = db.prepare("SELECT * FROM message WHERE id=?").get(identifier(id));
    if (!row) fail("消息不存在。", 404);
    return message(row);
  });
}
export function handleTool(
  messageId: unknown,
  position: unknown,
  project: unknown,
  decision: "confirmed" | "dismissed",
) {
  return database(true, (db) => {
    const id = identifier(messageId), index = number(position, 100, -1);
    const row = db.prepare(
      "SELECT m.meta,c.project,c.archived,c.owner,m.chat FROM message m JOIN chat c ON c.id=m.chat WHERE m.id=? AND m.state='done' AND m.role='assistant'",
    ).get(id);
    if (!row || row.archived || row.owner || row.project !== (project ?? "")) stale();
    const meta = JSON.parse(String(row.meta));
    const handled = meta.handled || [];
    if (!meta.tools?.[index] || handled.some((s: { index: number }) => s.index === index)) stale();
    meta.handled = [...handled, { index, decision, at: Date.now() }];
    db.prepare("UPDATE message SET meta=?,updated=? WHERE id=?").run(JSON.stringify(meta), Date.now(), id);
    return { ok: true };
  });
}
export function readImages(id: unknown) {
  return database(
    false,
    (db) =>
      db.prepare("SELECT title,mime,data FROM image WHERE message=? ORDER BY idx").all(
        identifier(id),
      ) as unknown as ImagePart[],
  );
}
export function history(id: string, maxChars: number) {
  return database(false, (db) => {
    const lines: Line[] = [];
    let left = maxChars;
    for (
      const v of db.prepare(
        "SELECT role,text,author FROM message WHERE chat=? AND state='done' AND text!='' ORDER BY seq DESC LIMIT 80",
      ).iterate(id)
    ) {
      const role = v.role as Line["role"];
      const text = (role === "assistant" && v.author ? "[" + v.author + "] " : "") + v.text;
      if (left < text.length && lines.length) break;
      const value = text.slice(-left);
      if (lines[0]?.role === role) lines[0].text = value + "\n\n" + lines[0].text;
      else lines.unshift({ role, text: value });
      left -= value.length;
      if (left < 1) break;
    }
    if (lines[0]?.role === "assistant") lines.shift();
    return lines;
  });
}
export function newChat(db: DB, title: string, project: string, settings: Fields, folder = "") {
  const now = Date.now(), id = uid();
  db.prepare(
    `INSERT INTO chat(id,title,folder,project,pinned,archived,muted,unread,draft,notes,settings,created,updated,revision)
  VALUES (?,?,?,?,0,0,0,0,'','',?,?,?,1)`,
  ).run(id, title, folder, project, JSON.stringify(settings), now, now);
  return id;
}
export function editThread(action: string, p: Fields) {
  if (action === "image") return { images: readImages(p.message) };
  if (action === "read") {
    return database(true, (db) => {
      db.prepare("UPDATE chat SET unread=0 WHERE id=?").run(identifier(p.id));
      return { ok: true };
    });
  }
  if (action === "starMessage") {
    return database(true, (db) => {
      if (
        !db.prepare("UPDATE message SET saved=? WHERE id=? AND chat=?").run(
          +flag(p.saved),
          identifier(p.message),
          identifier(p.id),
        ).changes
      ) fail("消息不存在。", 404);
      return { saved: p.saved };
    });
  }
  if (action === "draft") {
    const draft = string(p.text, "草稿", 12000, true, true);
    return database(true, (db) => {
      if (
        !db.prepare("UPDATE chat SET draft=? WHERE id=? AND draft=?").run(
          draft,
          identifier(p.id),
          string(p.expected ?? "", "原草稿", 12000, true, true),
        ).changes
      ) stale();
      return { draft };
    });
  }
  const project = p.project ? identifier(p.project) : "";
  if (project) {
    const found = listProjects().projects.get(project);
    if (!found || found.archived) fail("请选择未归档的项目。");
  }
  return database(true, (db) => {
    if (action === "fork") {
      const original = thread(db, p.id);
      if (original.revision !== p.revision) stale();
      const at = db.prepare("SELECT seq FROM message WHERE chat=? AND id=?").get(original.id, identifier(p.message));
      if (!at) fail("请选择要分支的消息。");
      const id = newChat(
        db,
        ("分支 · " + original.title).slice(0, 100),
        original.project,
        original.settings,
        original.folder,
      );
      const until = Number(at.seq) - (flag(p.exclude) ? 1 : 0);
      for (
        const source of db.prepare("SELECT id FROM message WHERE chat=? AND seq<=? AND state='done' ORDER BY seq").all(
          original.id,
          until,
        )
      ) {
        const key = uid();
        db.prepare(`INSERT INTO message(id,chat,role,author,route,model,text,state,created,updated,meta)
        SELECT ?,?,role,author,route,model,text,state,created,updated,meta FROM message WHERE id=?`).run(
          key,
          id,
          source.id,
        );
        db.prepare("INSERT INTO image SELECT ?,idx,title,mime,data FROM image WHERE message=?").run(key, source.id);
      }
      return { id };
    }
    const t = checked(db, p.id, p.revision);
    if (action === "deleteChat") {
      if (!t.archived || p.confirm !== t.title) fail("请先归档并核对会话标题。");
      db.prepare("DELETE FROM chat WHERE id=?").run(t.id);
      return { removed: true };
    }
    const d = fields(p.patch ?? {}, ["title", "folder", "pinned", "archived", "notes", "muted"]);
    const title = string(d.title ?? t.title, "会话标题", 100);
    const folder = string(d.folder ?? t.folder, "分组", 80, true);
    const notes = string(d.notes ?? t.notes, "笔记", 4000, true, true);
    db.prepare(
      "UPDATE chat SET title=?,project=?,folder=?,notes=?,pinned=?,archived=?,muted=?,revision=revision+1 WHERE id=?",
    )
      .run(
        title,
        p.project === undefined ? t.project : project,
        folder,
        notes,
        +flag(d.pinned, t.pinned),
        +flag(d.archived, t.archived),
        +flag(d.muted, t.muted),
        t.id,
      );
    return { chat: thread(db, t.id) };
  });
}

type Target = { author: string; route: string; model: string };
export function beginTurn(
  p: {
    thread?: string;
    revision?: number;
    project: string;
    title: string;
    text: string;
    settings: Fields;
    images: ImagePart[];
    meta: Fields;
    targets: Target[];
    queued?: string;
  },
) {
  return database(true, (db) => {
    const chat = p.thread ? checked(db, p.thread, p.revision) : null;
    if (chat && (chat.archived || chat.project !== p.project)) stale();
    const id = chat?.id || newChat(db, p.title, p.project, p.settings);
    if (
      p.queued && !db.prepare("DELETE FROM outbox WHERE id=? AND chat=? AND text=?").run(p.queued, id, p.text).changes
    ) stale();
    const owner = uid(), start = Date.now();
    db.prepare(
      `UPDATE chat SET owner=?,heartbeat=?,cancelled=0,revision=revision+1,updated=?,unread=0,settings=?,draft=CASE WHEN draft=? THEN '' ELSE draft END WHERE id=?`,
    )
      .run(owner, start, start, JSON.stringify(p.settings), p.text, id);
    const add = db.prepare(
      `INSERT INTO message(id,chat,role,author,route,model,text,state,created,updated,meta) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const request = uid();
    add.run(request, id, "user", "", "", "", p.text, "done", start, start, JSON.stringify(p.meta));
    for (const [i, img] of p.images.entries()) {
      db.prepare("INSERT INTO image VALUES(?,?,?,?,?)").run(request, i, img.title, img.mime, img.data);
    }
    const replies = p.targets.map((t) => {
      const key = uid();
      add.run(key, id, "assistant", t.author, t.route, t.model, "", "queued", start, start, "{}");
      return key;
    });
    return { id, owner, replies, start };
  });
}
export type Work = ReturnType<typeof beginTurn>;
export function updateStream(job: Work, key: string, text: string) {
  return database(true, (db) => {
    const row = db.prepare("SELECT owner,cancelled FROM chat WHERE id=?").get(job.id);
    if (row?.owner !== job.owner || row.cancelled) return false;
    const now = Date.now();
    db.prepare("UPDATE chat SET heartbeat=? WHERE id=?").run(now, job.id);
    db.prepare("UPDATE message SET text=?,updated=?,state='running' WHERE id=? AND state IN ('running','queued')").run(
      text,
      now,
      key,
    );
    return true;
  });
}
export function heartbeat(job: Work) {
  return database(
    true,
    (db) =>
      !!db.prepare("UPDATE chat SET heartbeat=? WHERE id=? AND owner=? AND cancelled=0").run(
        Date.now(),
        job.id,
        job.owner,
      ).changes,
  );
}
export function interrupt(id: unknown, revision: unknown) {
  return database(true, (db) => {
    if (
      !db.prepare("UPDATE chat SET cancelled=1 WHERE id=? AND revision=? AND owner!=''").run(
        identifier(id),
        number(revision, Number.MAX_SAFE_INTEGER),
      ).changes
    ) stale();
    return { stopped: true };
  });
}
export function complete(job: Work, key: string, result?: Completion, error?: string) {
  database(true, (db) => {
    const owner = db.prepare("SELECT owner,cancelled FROM chat WHERE id=?").get(job.id);
    if (owner?.owner !== job.owner) return;
    const now = Date.now(),
      state = owner.cancelled ? "stopped" : error ? "failed" : result?.partial ? "partial" : "done";
    const props = { error, tools: state === "done" ? result?.tools : [], ms: now - job.start };
    db.prepare("UPDATE message SET text=coalesce(?,text),updated=?,state=?,input=?,output=?,meta=? WHERE id=?")
      .run(result?.text ?? null, now, state, result?.input ?? null, result?.output ?? null, JSON.stringify(props), key);
    db.prepare(
      `INSERT OR IGNORE INTO receipt SELECT id,route,model,chat,updated,input,output,state,updated-created FROM message WHERE id=?`,
    ).run(key);
  });
}
export function finish(job: Work) {
  database(true, (db) => {
    const now = Date.now();
    if (
      db.prepare(
        "UPDATE chat SET owner='',heartbeat=0,cancelled=0,revision=revision+1,unread=1,updated=? WHERE id=? AND owner=?",
      ).run(now, job.id, job.owner).changes
    ) {
      db.prepare("UPDATE message SET state='interrupted',updated=? WHERE chat=? AND state IN ('queued','running')").run(
        now,
        job.id,
      );
    }
  });
}
export function usage(days: unknown) {
  const start = Date.now() - number(days, 3650, 30, 1) * 86400000;
  const totals =
    "count(*) AS calls,count(input) AS measured,coalesce(sum(input),0) AS input,coalesce(sum(output),0) AS output,sum(status='failed') AS failures,sum(ms) AS ms";
  return database(false, (db) => ({
    summary: db.prepare("SELECT " + totals + " FROM receipt WHERE date>=?").get(start),
    models: db.prepare(
      "SELECT route,model," + totals + " FROM receipt WHERE date>=? GROUP BY route,model ORDER BY calls DESC",
    ).all(start),
    days: db.prepare(
      "SELECT strftime('%Y-%m-%d',date/1000,'unixepoch','localtime') AS day," + totals +
        " FROM receipt WHERE date>=? GROUP BY day ORDER BY day",
    ).all(start),
    activity: db.prepare(
      "SELECT c.id,c.title,c.updated,c.unread,c.owner!='' AS busy,c.project FROM chat c WHERE updated>=? ORDER BY updated DESC LIMIT 80",
    ).all(start),
  }));
}
