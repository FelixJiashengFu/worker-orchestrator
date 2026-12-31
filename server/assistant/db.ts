import { DatabaseSync } from "node:sqlite";
import { join, STATE_HOME } from "../util.ts";
import { InboxError } from "../inbox-index.ts";
import { fail, identifier, stale, uid } from "./common.ts";

export type DB = DatabaseSync;
export const file = join(STATE_HOME, "assistant.sqlite");
const schema = `
CREATE TABLE IF NOT EXISTS record(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, revision INTEGER NOT NULL,
 created INTEGER NOT NULL, updated INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS record_kind ON record(kind,updated DESC);
CREATE TABLE IF NOT EXISTS history(
 id TEXT NOT NULL REFERENCES record(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
 data TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (id, revision)
) STRICT;
CREATE TABLE IF NOT EXISTS chat(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT NOT NULL, folder TEXT NOT NULL,
 pinned INTEGER NOT NULL, archived INTEGER NOT NULL, unread INTEGER NOT NULL, muted INTEGER NOT NULL,
 draft TEXT NOT NULL, notes TEXT NOT NULL, settings TEXT NOT NULL, revision INTEGER NOT NULL,
 created INTEGER NOT NULL, updated INTEGER NOT NULL, owner TEXT NOT NULL DEFAULT '',
 heartbeat INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS chats ON chat(project,updated DESC);
CREATE TABLE IF NOT EXISTS outbox(
 id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chat(id) ON DELETE CASCADE, text TEXT NOT NULL, created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS pending_chat ON outbox(chat,created);
CREATE TABLE IF NOT EXISTS message(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
 chat TEXT NOT NULL REFERENCES chat(id) ON DELETE CASCADE,
 role TEXT NOT NULL, author TEXT NOT NULL, route TEXT NOT NULL, model TEXT NOT NULL,
 text TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
 input INTEGER, output INTEGER, meta TEXT NOT NULL, saved INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS by_chat ON message(chat,seq DESC);
CREATE TABLE IF NOT EXISTS image(
 message TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
 idx INTEGER NOT NULL, title TEXT NOT NULL, mime TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(message,idx)
) STRICT;
CREATE TABLE IF NOT EXISTS receipt(
 id TEXT PRIMARY KEY, route TEXT NOT NULL, model TEXT NOT NULL, chat TEXT NOT NULL,
 date INTEGER NOT NULL, input INTEGER, output INTEGER, status TEXT NOT NULL, ms INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS receipts ON receipt(date);
`;
let ready = false;
export function database<T>(write: boolean, fn: (db: DB) => T): T {
  try {
    if (!ready) {
      Deno.mkdirSync(STATE_HOME, { recursive: true, mode: 0o700 });
      Deno.openSync(file, { create: true, write: true, mode: 0o600 }).close();
    }
    using db = new DatabaseSync(file);
    db.exec("PRAGMA busy_timeout=900; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;");
    if (!ready) {
      db.exec(schema);
      ready = true;
    }
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    const value = fn(db);
    db.exec("COMMIT");
    return value;
  } catch (e) {
    if (e instanceof InboxError) throw e;
    fail("助手存储暂不可用，请检查数据目录、可用空间或其他窗口的操作。", 409);
  }
}
export type Item<T> = { id: string; kind: string; data: T; revision: number; created: number; updated: number };
function parse<T>(v: Record<string, unknown>): Item<T> {
  return { ...v, data: JSON.parse(String(v.data)) } as Item<T>;
}
export function records<T>(kind: string): Item<T>[] {
  return database(
    false,
    (db) => db.prepare("SELECT * FROM record WHERE kind=? ORDER BY updated DESC,id").all(kind).map((r) => parse<T>(r)),
  );
}
export function getRecord<T>(kind: string, id: unknown): Item<T> {
  return database(false, (db) => {
    const row = db.prepare("SELECT * FROM record WHERE kind=? AND id=?").get(kind, identifier(id));
    if (!row) fail("此条目不存在，请刷新。", 404);
    return parse<T>(row);
  });
}
export function putRecord<T>(kind: string, data: T, id?: unknown, revision?: unknown, limit = 256): Item<T> {
  return database(true, (db) => {
    const now = Date.now(), key = id === undefined ? uid() : identifier(id);
    if (id === undefined) {
      if (Number(db.prepare("SELECT count(*) AS n FROM record WHERE kind=?").get(kind)?.n) >= limit) {
        fail("此类记录已达上限，请先整理。");
      }
      db.prepare("INSERT INTO record VALUES(?,?,?,1,?,?)").run(key, kind, JSON.stringify(data), now, now);
    } else {
      if (kind === "artifact") {
        db.prepare("INSERT INTO history SELECT id,revision,data,updated FROM record WHERE id=? AND kind='artifact'")
          .run(key);
        db.prepare("DELETE FROM history WHERE id=? AND revision <= (SELECT revision-12 FROM record WHERE id=?)").run(
          key,
          key,
        );
      }
      if (
        typeof revision !== "number" ||
        !db.prepare("UPDATE record SET data=?,updated=?,revision=revision+1 WHERE id=? AND kind=? AND revision=?").run(
          JSON.stringify(data),
          now,
          key,
          kind,
          revision,
        ).changes
      ) stale();
    }
    return parse<T>(db.prepare("SELECT * FROM record WHERE id=?").get(key)!);
  });
}
export function dropRecord(kind: string, id: unknown, revision: unknown) {
  return database(true, (db) => {
    if (
      typeof revision !== "number" ||
      !db.prepare("DELETE FROM record WHERE id=? AND kind=? AND revision=?").run(identifier(id), kind, revision).changes
    ) stale();
    return { removed: true };
  });
}
export function projectActivity() {
  const map = new Map<string, { count: number; updated: number }>();
  try {
    Deno.statSync(file);
  } catch {
    return map;
  }
  return database(false, (db) => {
    for (
      const v of db.prepare(
        "SELECT project,count(*) AS n,max(updated) AS at FROM chat WHERE project!='' AND archived=0 GROUP BY project",
      ).all()
    ) {
      map.set(String(v.project), { count: Number(v.n), updated: Number(v.at) });
    }
    return map;
  });
}
