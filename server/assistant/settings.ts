import { choose, type Fields, fields, flag, identifier, number, string } from "./common.ts";
import { database, putRecord, records } from "./db.ts";
import { type Content } from "./library.ts";

function normalize(raw: Fields) {
  const v = fields(raw, [
    "face",
    "fontSize",
    "enter",
    "notify",
    "historyChars",
    "recall",
    "autoTools",
    "autoSkills",
    "provider",
    "model",
    "theme",
    "stream",
    "name",
  ]);
  return {
    name: string(v.name, "称呼", 32, true),
    theme: choose(v.theme ?? "auto", ["auto", "light", "dark"] as const),
    face: choose(v.face ?? "serif", ["serif", "system"] as const),
    fontSize: number(v.fontSize, 23, 17, 14),
    enter: choose(v.enter ?? "desktop", ["desktop", "modifier", "always"] as const),
    notify: flag(v.notify),
    historyChars: number(v.historyChars, 128000, 24000),
    recall: flag(v.recall),
    autoTools: flag(v.autoTools),
    autoSkills: flag(v.autoSkills),
    stream: flag(v.stream, true),
    provider: v.provider ? identifier(v.provider) : "",
    model: string(v.model, "默认模型", 240, true),
  };
}
type Preferences = ReturnType<typeof normalize>;
export function preferences() {
  const row = records<Preferences>("preference")[0];
  return { id: row?.id, revision: row?.revision, data: row?.data ?? normalize({}) };
}
export function savePreferences(p: Fields) {
  return putRecord("preference", normalize(fields(p.data)), p.id, p.revision, 1);
}
export function pulse() {
  const now = Date.now();
  const routines = records<Content>("routine").filter((r) => r.data.enabled && r.data.due).map((
    { id, revision, data },
  ) => ({
    id,
    revision,
    title: data.title,
    due: data.due!,
    project: data.project,
    interval: data.interval,
  })).sort((a, b) => a.due - b.due);
  const chats = database(
    false,
    (db) =>
      db.prepare(`SELECT c.id,c.title,c.updated,c.unread,c.muted,c.project,c.owner!='' AS busy,
   (SELECT state FROM message WHERE chat=c.id ORDER BY seq DESC LIMIT 1) AS state,
   EXISTS(SELECT 1 FROM message m WHERE m.chat=c.id AND m.role='assistant' AND m.state='done'
     AND m.seq>COALESCE((SELECT max(seq) FROM message WHERE chat=c.id AND role='user'),0)
     AND json_array_length(m.meta,'$.tools')>coalesce(json_array_length(m.meta,'$.handled'),0)) AS pending
   FROM chat c WHERE archived=0 AND (c.updated>=? OR c.unread=1 OR c.owner!='')
   ORDER BY busy DESC, pending DESC,c.updated DESC LIMIT 128`).all(now - 7 * 86400000),
  );
  return { now, routines, chats };
}
