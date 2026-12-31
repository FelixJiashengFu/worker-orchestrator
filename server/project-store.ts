// Projects group chats without moving their repositories, worktrees or stored runs.
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { join, STATE_HOME } from "./util.ts";
import { containsSecret } from "./inbox-catalog.ts";
import { InboxError } from "./inbox-index.ts";

type Input = Record<string, unknown>;
export type Project = {
  id: string;
  repo: string;
  name: string;
  description: string;
  instructions: string;
  memory: string;
  useMemory: boolean;
  pinned: boolean;
  archived: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
};
export type ProjectItem = {
  id: string;
  kind: "knowledge" | "prompt" | "task" | "decision";
  title: string;
  text: string;
  enabled: boolean;
  pinned: boolean;
  lane: "todo" | "doing" | "review" | "done";
  updatedAt: number;
};
export type ProjectSummary = Omit<Project, "memory" | "instructions"> & {
  hasInstructions: boolean;
  hasMemory: boolean;
  knowledge: number;
  enabled: number;
  tasks: number;
  chats: number;
  lastChat: number;
};
type Link = { projectId: string | null; revision: number };
export type Directory = { projects: Map<string, ProjectSummary>; links: Map<string, Link> };
const file = join(STATE_HOME, "inbox-projects.sqlite");
const schema = `
  CREATE TABLE IF NOT EXISTS project (
    id TEXT PRIMARY KEY, repo TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
    instructions TEXT NOT NULL, memory TEXT NOT NULL, useMemory INTEGER NOT NULL,
    pinned INTEGER NOT NULL, archived INTEGER NOT NULL, version INTEGER NOT NULL,
    createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS projectItem (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, enabled INTEGER NOT NULL,
    pinned INTEGER NOT NULL, lane TEXT NOT NULL, updatedAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS contents ON projectItem(projectId,kind);
  CREATE TABLE IF NOT EXISTS binding (
    thread TEXT PRIMARY KEY, projectId TEXT REFERENCES project(id) ON DELETE SET NULL,
    revision INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS projectAccess (
    projectId TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
    connection TEXT NOT NULL UNIQUE, createdAt INTEGER NOT NULL
  ) STRICT;
`;

function store<T>(write: boolean, fn: (db: DatabaseSync) => T): T {
  try {
    if (write) {
      Deno.mkdirSync(STATE_HOME, { recursive: true, mode: 0o700 });
      Deno.openSync(file, { create: true, write: true, mode: 0o600 }).close();
    }
    using db = new DatabaseSync(file, { readOnly: !write });
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=350;");
    if (write) db.exec(schema);
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    const value = fn(db);
    db.exec("COMMIT");
    return value;
  } catch (e) {
    if (e instanceof InboxError) throw e;
    throw new InboxError("项目资料暂时无法读写。请关闭正在编辑它的窗口，检查存储空间后重试。", 409);
  }
}

function exists() {
  try {
    return Deno.statSync(file).isFile;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw new InboxError("无法打开项目资料，请检查本机目录权限。", 409);
  }
}
function requiredId(id: unknown): string {
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) throw new InboxError("请选择项目或条目。");
  return id;
}
function object(v: unknown, keys: string[]): Input {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k))) {
    throw new InboxError("请检查要保存的字段。");
  }
  return v as Input;
}
function field(v: unknown, max: number, label: string, required = false) {
  if (
    typeof v !== "string" || v.length > max || /[^\P{Cc}\n\r\t]/u.test(v) ||
    (required && (!v.trim() || /[\r\n\t]/.test(v)))
  ) {
    throw new InboxError("请检查" + label + "，上限为 " + max + " 字。");
  }
  if (containsSecret(v)) throw new InboxError(label + "可能包含密钥，请移除后再保存。");
  return required ? v.trim() : v;
}
function flag(value: unknown) {
  if (typeof value !== "boolean") throw new InboxError("请检查开关设置。");
  return value;
}
export function projectFields(input: unknown) {
  const p = object(input, ["name", "description", "instructions", "memory", "useMemory", "pinned", "archived"]);
  return {
    name: field(p.name, 80, "项目名称", true),
    description: field(p.description ?? "", 1500, "项目描述"),
    instructions: field(p.instructions ?? "", 4000, "项目指令"),
    memory: field(p.memory ?? "", 4000, "项目记忆"),
    useMemory: flag(p.useMemory ?? true),
    pinned: flag(p.pinned ?? false),
    archived: flag(p.archived ?? false),
  };
}

function project(db: DatabaseSync, id: unknown) {
  const row = db.prepare("SELECT * FROM project WHERE id=?").get(requiredId(id));
  if (!row) throw new InboxError("此项目已不存在，请刷新列表。", 404);
  return { ...row, pinned: !!row.pinned, archived: !!row.archived, useMemory: !!row.useMemory } as Project;
}
function versioned(db: DatabaseSync, id: unknown, version: unknown, archivedAllowed = false) {
  const p = project(db, id);
  if (p.version !== version) throw new InboxError("项目已在其他窗口更新，请刷新后再试。", 409);
  if (p.archived && !archivedAllowed) throw new InboxError("此项目已归档，请先恢复。", 409);
  return p;
}
function bump(db: DatabaseSync, p: Project) {
  db.prepare("UPDATE project SET version=version+1, updatedAt=? WHERE id=?").run(
    Math.max(Date.now(), p.updatedAt + 1),
    p.id,
  );
}

export function listProjects(): Directory {
  const projects = new Map<string, ProjectSummary>(), links = new Map<string, Link>();
  if (!exists()) return { projects, links };
  return store(false, (db) => {
    const rows = db.prepare(`SELECT p.id, repo, name, description, useMemory, p.pinned, archived, version,
      createdAt,p.updatedAt, length(instructions)>0 AS hasInstructions,length(memory)>0 AS hasMemory,
      count(i.id) FILTER (WHERE i.kind='knowledge') AS knowledge,
      count(i.id) FILTER (WHERE i.kind='knowledge' AND enabled=1) AS enabled,
      count(i.id) FILTER (WHERE i.kind='task' AND lane!='done') AS tasks
      FROM project p LEFT JOIN projectItem i ON i.projectId=p.id GROUP BY p.id ORDER BY p.pinned DESC,p.updatedAt DESC`)
      .all();
    for (const row of rows) {
      const summary = {
        ...row,
        pinned: !!row.pinned,
        archived: !!row.archived,
        useMemory: !!row.useMemory,
        hasInstructions: !!row.hasInstructions,
        hasMemory: !!row.hasMemory,
        chats: 0,
        lastChat: 0,
      } as ProjectSummary;
      projects.set(summary.id, summary);
    }
    for (const row of db.prepare("SELECT * FROM binding").all()) {
      links.set(String(row.thread), { projectId: row.projectId as string | null, revision: Number(row.revision) });
    }
    return { projects, links };
  });
}
export function assignment(directory: Directory, thread: string, original?: string) {
  const link = directory.links.get(thread);
  const project = directory.projects.get((link ? link.projectId : original) ?? "");
  return { project, revision: link?.revision ?? 0 };
}

export function createProject(repo: string, input: unknown, initial: ReturnType<typeof itemFields>[] = []) {
  const p = projectFields(input);
  return store(true, (db) => {
    const id = crypto.randomUUID(), now = Date.now();
    db.prepare("INSERT INTO project VALUES(?,?,?,?,?,?,?,?,0,1,?,?)").run(
      id,
      repo,
      p.name,
      p.description,
      p.instructions,
      p.memory,
      Number(p.useMemory),
      Number(p.pinned),
      now,
      now,
    );
    for (const item of initial) insertItem(db, id, item, now);
    return project(db, id);
  });
}
export function attachWorkspace(id: unknown, version: unknown, repo: string) {
  return store(true, (db) => {
    const p = versioned(db, id, version);
    if (p.repo || !repo) throw new InboxError("该项目已关联工作区，请刷新后再试。", 409);
    db.prepare("UPDATE project SET repo=? WHERE id=?").run(repo, p.id);
    bump(db, p);
    return project(db, id);
  });
}
export function editProject(id: unknown, version: unknown, patch: unknown) {
  return store(true, (db) => {
    const old = versioned(db, id, version, true);
    const { name, description, instructions, memory, useMemory, pinned, archived } = old;
    const prev = { name, description, instructions, memory, useMemory, pinned, archived };
    const delta = object(patch, archived ? ["archived"] : Object.keys(prev));
    const p = projectFields({ ...prev, ...delta });
    db.prepare(
      `UPDATE project SET name=?,description=?,instructions=?,memory=?,useMemory=?,pinned=?,archived=? WHERE id=?`,
    )
      .run(
        p.name,
        p.description,
        p.instructions,
        p.memory,
        Number(p.useMemory),
        Number(p.pinned),
        Number(p.archived),
        old.id,
      );
    if (p.archived) db.prepare("DELETE FROM projectAccess WHERE projectId=?").run(old.id);
    bump(db, old);
    return project(db, id);
  });
}
export function deleteProject(id: unknown, version: unknown, confirmName: unknown) {
  return store(true, (db) => {
    const p = versioned(db, id, version, true);
    if (!p.archived || p.name !== confirmName) throw new InboxError("请先归档，再输入完整名称确认移除。");
    db.prepare("DELETE FROM project WHERE id=?").run(p.id);
    return { removed: true };
  });
}

export function moveChat(thread: string, original: string | undefined, revision: unknown, target: unknown) {
  return store(true, (db) => {
    const row = db.prepare("SELECT * FROM binding WHERE thread=?").get(thread);
    if ((row?.revision ?? 0) !== revision) throw new InboxError("会话所属项目已变化，请先刷新。", 409);
    const prev = row ? row.projectId : original;
    const next = target === null ? null : project(db, target);
    if (next?.archived) throw new InboxError("请先恢复目标项目。", 409);
    if ((prev ?? null) !== (next?.id ?? null)) {
      db.prepare(`INSERT INTO binding VALUES(?,?,1) ON CONFLICT(thread)
        DO UPDATE SET projectId=excluded.projectId, revision=revision+1`).run(thread, next?.id ?? null);
    }
    return { projectId: next?.id ?? null };
  });
}

export function projectAccess(id: unknown, version: unknown, action: unknown) {
  if (action !== "read" && action !== "enable" && action !== "disable") throw new InboxError("请选择连接操作。");
  return store(action !== "read", (db) => {
    const p = versioned(db, id, version);
    if (action === "enable") {
      db.prepare("INSERT OR IGNORE INTO projectAccess VALUES(?,?,?)").run(p.id, crypto.randomUUID(), Date.now());
    } else if (action === "disable") {
      db.prepare("DELETE FROM projectAccess WHERE projectId=?").run(p.id);
    }
    if (action !== "read") bump(db, p);
    const current = action === "read" ? p.version : p.version + 1;
    const present = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='projectAccess'").get();
    const link = present
      ? db.prepare("SELECT connection,createdAt FROM projectAccess WHERE projectId=?").get(p.id)
      : null;
    if (!link) return { version: current, connection: null };
    const path = Deno.realPathSync(file);
    if (path.includes(",")) throw new InboxError("只读连接暂不支持含半角逗号的存储路径。");
    const name = "wo-project-" + String(link.connection).slice(0, 8);
    const config = {
      command: Deno.execPath(),
      args: [
        "run",
        "--no-config",
        "--no-prompt",
        "--no-remote",
        "--no-npm",
        "--quiet",
        "--allow-read=" + path,
        fileURLToPath(new URL("./project-mcp.ts", import.meta.url)),
        path,
        String(link.connection),
      ],
    };
    return { version: current, connection: { name, config, createdAt: Number(link.createdAt) } };
  });
}

function unpackItem(row: Input) {
  return { ...row, enabled: !!row.enabled, pinned: !!row.pinned } as ProjectItem;
}
function connectionExists(db: DatabaseSync, id: string) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='projectAccess'").get() &&
    !!db.prepare("SELECT 1 FROM projectAccess WHERE projectId=?").get(id);
}
export function projectDetail(id: unknown) {
  return store(false, (db) => {
    const p = project(db, id);
    const items = db.prepare(`SELECT id,kind,title,enabled,pinned,lane,updatedAt,length(text) AS size,
      substr(text,1,150) AS preview FROM projectItem WHERE projectId=? ORDER BY pinned DESC,updatedAt DESC,id`)
      .all(p.id).map((r) => ({ ...r, enabled: !!r.enabled, pinned: !!r.pinned }));
    return { project: { ...p, connected: connectionExists(db, p.id) }, items };
  });
}
export function searchDocuments(id: unknown, query: unknown) {
  if (typeof query !== "string" || !query.trim() || query.length > 120) throw new InboxError("请输入要查找的关键词。");
  return store(false, (db) => {
    const p = project(db, id);
    const find = query.trim().toLowerCase();
    const docs = db.prepare(
      "SELECT id,title,text FROM projectItem WHERE projectId=? AND kind='knowledge' ORDER BY pinned DESC,updatedAt DESC",
    ).iterate(p.id);
    const matches = [];
    for (const doc of docs) {
      const text = String(doc.text), at = text.toLowerCase().indexOf(find);
      if (at < 0 && !String(doc.title).toLowerCase().includes(find)) continue;
      matches.push({
        id: doc.id,
        excerpt: at < 0 ? "" : (at > 28 ? "…" : "") + text.slice(Math.max(0, at - 28), at + find.length + 50),
      });
    }
    return { matches };
  });
}
export function projectItem(id: unknown, itemId: unknown) {
  return store(false, (db) => {
    const row = db.prepare("SELECT * FROM projectItem WHERE projectId=? AND id=?").get(
      requiredId(id),
      requiredId(itemId),
    );
    if (!row) throw new InboxError("此内容已被移除。", 404);
    return unpackItem(row);
  });
}
export function projectDocuments(id: unknown, version: number, includeKnowledge: boolean) {
  return store(false, (db) => {
    const p = versioned(db, id, version);
    const items = includeKnowledge
      ? db.prepare(`SELECT * FROM projectItem
      WHERE projectId=? AND kind='knowledge' AND enabled=1 ORDER BY pinned DESC,updatedAt DESC,id`).all(p.id).map(
        unpackItem,
      )
      : [];
    return { project: p, items };
  });
}
function itemFields(input: unknown) {
  const o = object(input, ["kind", "title", "text", "enabled", "pinned", "lane"]);
  if (o.kind !== "knowledge" && o.kind !== "task" && o.kind !== "prompt" && o.kind !== "decision") {
    throw new InboxError("请选择资料、任务、决策或提示词。");
  }
  const lane = o.lane ?? "todo";
  if (!["todo", "doing", "review", "done"].includes(String(lane)) || typeof lane !== "string") {
    throw new InboxError("请选择正确的看板列。");
  }
  const text = field(o.text, o.kind === "knowledge" ? 100000 : 4000, "正文");
  if (o.kind !== "task" && !text.trim()) throw new InboxError("正文不能为空。");
  return {
    kind: o.kind,
    title: field(o.title, 100, "标题", true),
    text,
    enabled: flag(o.enabled ?? true),
    pinned: flag(o.pinned ?? false),
    lane,
  };
}
const FORMAT = "worker-orchestrator.project.v1";
export function projectBundle(id: unknown, version: unknown, memory: unknown, knowledge: unknown) {
  const includeDocs = flag(knowledge), includeMemory = flag(memory);
  return store(false, (db) => {
    const p = versioned(db, id, version, true);
    const items = db.prepare(
      "SELECT kind,title,text,pinned,enabled,lane FROM projectItem WHERE projectId=? AND (kind!='knowledge' OR ?=1) ORDER BY updatedAt DESC",
    ).all(p.id, Number(includeDocs))
      .map((r) => ({ ...r, pinned: !!r.pinned, enabled: !!r.enabled }));
    return {
      format: FORMAT,
      name: p.name,
      description: p.description,
      instructions: p.instructions,
      memory: includeMemory ? p.memory : "",
      items,
    };
  });
}
export function parseBundle(raw: unknown, name: unknown, instructions: unknown, knowledge: unknown) {
  const b = object(raw, ["format", "name", "description", "instructions", "memory", "items"]);
  const enable = flag(knowledge);
  if (b.format !== FORMAT || !Array.isArray(b.items) || b.items.length > 400) {
    throw new InboxError("请选择有效的项目副本文件。");
  }
  const data = projectFields({
    name,
    description: b.description,
    instructions: flag(instructions) ? b.instructions : "",
    memory: b.memory,
    useMemory: false,
  });
  const entries = b.items.map(itemFields).map((i) => ({
    ...i,
    enabled: i.kind !== "knowledge" || enable && i.enabled,
  }));
  const encoder = new TextEncoder();
  if (entries.reduce((sum, i) => sum + encoder.encode(i.text).length, 0) > 10 * 1024 * 1024) {
    throw new InboxError("项目正文总计不能超过 10 MiB。");
  }
  return { data, entries };
}
function insertItem(db: DatabaseSync, projectId: string, item: ReturnType<typeof itemFields>, at: number) {
  const key = crypto.randomUUID();
  db.prepare("INSERT INTO projectItem VALUES(?,?,?,?,?,?,?,?,?)").run(
    key,
    projectId,
    item.kind,
    item.title,
    item.text,
    Number(item.enabled),
    Number(item.pinned),
    item.lane,
    at,
  );
  return key;
}
export function saveItems(id: unknown, version: unknown, items: unknown, itemId?: unknown) {
  if (!Array.isArray(items) || !items.length || items.length > 20 || (itemId !== undefined && items.length !== 1)) {
    throw new InboxError("每次可添加 1 至 20 条内容，编辑时只能选择一条。");
  }
  const fields = items.map(itemFields);
  return store(true, (db) => {
    const p = versioned(db, id, version);
    const now = Date.now();
    const ids: string[] = [];
    for (const i of fields) {
      if (itemId !== undefined) {
        const key = requiredId(itemId);
        const args = [i.title, i.text, Number(i.enabled), Number(i.pinned), i.lane, now];
        const result = db.prepare(`UPDATE projectItem SET title=?,text=?,enabled=?,pinned=?,lane=?,updatedAt=?
          WHERE projectId=? AND id=? AND kind=?`).run(...args, p.id, key, i.kind);
        if (!result.changes) throw new InboxError("原条目不存在，请刷新。", 409);
        ids.push(key);
      } else ids.push(insertItem(db, p.id, i, now));
    }
    const total = db.prepare(
      "SELECT count(*) AS n,sum(length(cast(text AS blob))) AS bytes FROM projectItem WHERE projectId=?",
    ).get(p.id)!;
    if (Number(total.n) > 400 || Number(total.bytes) > 10 * 1024 * 1024) {
      throw new InboxError("每个项目最多保存 400 条内容或 10 MiB 正文。");
    }
    bump(db, p);
    return { ids, version: p.version + 1 };
  });
}
export function removeItem(id: unknown, version: unknown, itemId: unknown) {
  return store(true, (db) => {
    const p = versioned(db, id, version);
    if (!db.prepare("DELETE FROM projectItem WHERE projectId=? AND id=?").run(p.id, requiredId(itemId)).changes) {
      throw new InboxError("原条目不存在，请刷新。", 409);
    }
    bump(db, p);
    return { removed: true, version: p.version + 1 };
  });
}
