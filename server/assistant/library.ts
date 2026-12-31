import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "../inbox-index.ts";
import { STATE_HOME } from "../util.ts";
import { containsSecret } from "../inbox-catalog.ts";
import { choose, fail, type Fields, fields, flag, identifier, number, string, strings } from "./common.ts";
import { database, dropRecord, getRecord, type Item, putRecord, records } from "./db.ts";
import { resolveRoute } from "./providers.ts";

const kinds = ["bot", "skill", "memory", "snippet", "template", "artifact", "routine", "room"] as const;
export type Kind = typeof kinds[number];
export type Content = {
  title: string;
  body: string;
  description: string;
  tags: string[];
  pinned: boolean;
  enabled: boolean;
  model?: string;
  provider?: string;
  members?: string[];
  format?: string;
  due?: number;
  interval?: number;
  project?: string;
};
export type Resource = Item<Content> & { builtin?: boolean };
const maxText: Record<Kind, number> = {
  bot: 5000,
  skill: 32000,
  memory: 4000,
  snippet: 16000,
  template: 8000,
  artifact: 120000,
  routine: 8000,
  room: 4000,
};
function listedSkills() {
  const roots = [
    fileURLToPath(new URL("../../skills/", import.meta.url)),
    join(STATE_HOME, "assistant-skills"),
    ...(Deno.env.get("DS_WORKERS_SKILL_DIRS") || "").split(delimiter).filter(isAbsolute),
  ];
  const found: Resource[] = [];
  for (const [index, root] of roots.entries()) {
    try {
      for (const entry of Deno.readDirSync(root)) {
        if (found.length >= 180) return found;
        if (!entry.isDirectory || entry.name.startsWith(".")) continue;
        const path = join(root, entry.name, "SKILL.md");
        try {
          const stat = Deno.lstatSync(path);
          if (!stat.isFile || stat.size > 65536) continue;
          const body = Deno.readTextFileSync(path).trim();
          if (!body || body.length > 32000 || containsSecret(body)) continue;
          const title = body.match(/^name:\s*(.*)$/m)?.[1] || entry.name;
          const description = body.match(/^description:\s*(.*)$/m)?.[1]?.slice(0, 240) || "本机技能";
          const data = {
            title: title.slice(0, 80),
            description,
            body,
            tags: [index ? "本机" : "内置"],
            pinned: false,
            enabled: true,
          };
          const at = stat.mtime?.getTime() || 0;
          found.push({
            id: "skill-" + digest(path),
            kind: "skill",
            revision: at,
            created: at,
            updated: at,
            data,
            builtin: true,
          });
        } catch { /* Invalid or unavailable skill. */ }
      }
    } catch { /* Optional directory. */ }
  }
  return found;
}
export function library(kind: Kind): Resource[] {
  const saved = records<Content>(kind);
  return (kind === "skill" ? [...saved, ...listedSkills()] : saved).sort((a, b) =>
    Number(b.data.pinned) - Number(a.data.pinned) || b.updated - a.updated
  );
}
export function item(kind: Kind, id: unknown) {
  const key = identifier(id);
  if (kind === "skill" && key.startsWith("skill-")) {
    const found = listedSkills().find((s) => s.id === key);
    if (!found) fail("技能已被移除。", 404);
    return found;
  }
  return getRecord<Content>(kind, key) as Resource;
}
export function resourceTag(s: Resource) {
  return digest([s.id, s.revision, s.data]);
}
export function libraryAction(action: string, p: Fields) {
  const kind = choose(p.kind, kinds);
  if (action === "artifactHistory") {
    const id = identifier(p.id);
    return database(false, (db) => {
      if (p.revision === undefined) {
        return {
          versions: db.prepare("SELECT revision,updated FROM history WHERE id=? ORDER BY revision DESC").all(id),
        };
      }
      const old = db.prepare("SELECT data FROM history WHERE id=? AND revision=?").get(
        id,
        number(p.revision, Number.MAX_SAFE_INTEGER, 0, 1),
      );
      if (!old) fail("未找到这个版本。", 404);
      return { data: JSON.parse(String(old.data)) };
    });
  }
  if (action === "libraryList") {
    const q = string(p.query ?? "", "关键词", 160, true).trim().toLowerCase();
    const offset = number(p.offset, 100000);
    const all = library(kind).filter(({ data: d }) =>
      !q || [d.title, d.description, ...d.tags, d.body].join(" ").toLowerCase().includes(q)
    );
    return {
      total: all.length,
      offset,
      items: all.slice(offset, offset + 32).map(({ data, ...i }) => {
        const { body, ...meta } = data;
        return { ...i, data: meta, preview: body.slice(0, 180), size: body.length };
      }),
    };
  }
  if (action === "libraryGet") return { item: item(kind, p.id) };
  if (action === "libraryDelete") return dropRecord(kind, p.id, p.revision);
  if (action === "routineNext" && kind === "routine") {
    const current = item(kind, p.id);
    const { due = 0, interval = 0 } = current.data;
    const now = Date.now();
    const next = interval ? due + Math.max(1, Math.floor((now - due) / interval) + 1) * interval : due;
    return { item: putRecord(kind, { ...current.data, due: next, enabled: !!interval }, current.id, p.revision) };
  }
  if (action !== "librarySave") fail("不支持的资料操作。");
  const d = fields(p.data, [
    "title",
    "body",
    "description",
    "tags",
    "pinned",
    "enabled",
    "model",
    "provider",
    "members",
    "format",
    "due",
    "interval",
    "project",
  ]);
  const title = string(d.title, "名称", 100);
  const tags = d.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 10) fail("标签最多 10 个。");
  const data: Content = {
    title,
    body: string(d.body, "正文", maxText[kind], kind === "room" || kind === "bot", true),
    description: string(d.description, "简介", 800, true, true),
    pinned: flag(d.pinned),
    enabled: flag(d.enabled, true),
    tags: [...new Set(tags.map((t) => string(t, "标签", 32)))],
  };
  if (kind === "bot") {
    if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(title) || /^(?:all|全体)$/i.test(title)) {
      fail("Bot 名称请使用 1 至 32 位文字、数字、短横线或下划线。");
    }
    if (records<Content>("bot").some((b) => b.id !== p.id && b.data.title.toLowerCase() === title.toLowerCase())) {
      fail("此 Bot 名称已使用。");
    }
    const route = resolveRoute(d.provider, d.model);
    data.provider = route.id;
    data.model = route.model;
  }
  if (kind === "room") {
    const members = strings(d.members, 6);
    if (!members.length) fail("请为讨论组添加成员。");
    for (const id of members) item("bot", id);
    data.members = members;
  }
  if (kind === "artifact") data.format = string(d.format || "markdown", "格式", 30);
  if (kind === "routine") {
    data.due = number(d.due, 8640000000000000, 0, 1);
    if (!data.due) fail("请设置时间。");
    data.interval = number(d.interval, 366 * 86400000);
    if (data.interval && data.interval < 60000) fail("间隔至少为一分钟。");
    if (d.project) data.project = identifier(d.project);
  }
  return { item: putRecord(kind, data, p.id, p.revision, kind === "artifact" ? 500 : 256) };
}
export function overview() {
  const summary = (kind: Kind) =>
    library(kind).filter((t) => t.data.enabled).map(({ id, revision, data }) => ({
      id,
      title: data.title,
      description: data.description,
      provider: data.provider,
      model: data.model,
      members: data.members,
      revision,
      tags: data.tags,
      due: data.due,
      pinned: data.pinned,
    }));
  return {
    bots: summary("bot"),
    rooms: summary("room"),
    skills: summary("skill"),
    memories: summary("memory"),
    templates: summary("template"),
    routines: summary("routine"),
  };
}
