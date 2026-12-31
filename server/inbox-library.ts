import { join } from "node:path";
import { type RoomMember, roomMembers } from "./room-routing.ts";
import { digest, InboxError } from "./inbox-index.ts";
import { STATE_HOME } from "./util.ts";
import { git, IDENTITY, repoRoot } from "./git.ts";
import { getEngine } from "./engines.ts";

export interface WorkspaceProfile {
  version: number;
  name: string;
  memory: string;
  members: RoomMember[];
}
const empty = (): WorkspaceProfile => ({ version: 0, name: "", memory: "", members: [] });

function profilePath(repo: string) {
  return join(STATE_HOME, "inbox", digest(repo) + ".json");
}

function fields(name: unknown, memory: unknown, members: unknown) {
  if (
    typeof name !== "string" || name.length > 64 || /\p{Cc}/u.test(name) ||
    typeof memory !== "string" || memory.length > 4000 || memory.includes("\0") || !Array.isArray(members)
  ) {
    throw new InboxError("工作区名称最多 64 字，项目记忆最多 4000 字。");
  }
  let people: RoomMember[];
  try {
    people = members.length ? roomMembers(members) : [];
  } catch (e) {
    throw new InboxError((e as Error).message);
  }
  return { name: name.trim(), memory, members: people };
}

export function readProfile(repo: string): WorkspaceProfile {
  try {
    const p = JSON.parse(Deno.readTextFileSync(profilePath(repo)));
    if (!Number.isSafeInteger(p.version) || p.version < 1) throw new Error();
    return { ...fields(p.name, p.memory, p.members), version: p.version };
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return empty();
    throw new InboxError("工作区资料暂时无法读取，已保留原文件。", 409);
  }
}

export function saveProfile(repo: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new InboxError("请提供工作区配置。");
  const p = input as Record<string, unknown>;
  const fieldsToSave = fields(p.name, p.memory, p.members);
  for (const member of fieldsToSave.members) {
    const spec = getEngine(member.engine);
    if (!spec || spec.kind === "cloud") throw new InboxError("请选择受支持的本地工人引擎。");
  }
  const file = profilePath(repo);
  Deno.mkdirSync(join(STATE_HOME, "inbox"), { recursive: true, mode: 0o700 });
  using lock = Deno.openSync(file + ".lock", { read: true, write: true, create: true, mode: 0o600 });
  if (typeof lock.tryLockSync !== "function" || !lock.tryLockSync(true)) {
    throw new InboxError("工作区正在保存中，请稍后重试。", 409);
  }
  const previous = readProfile(repo);
  if (p.version !== previous.version) throw new InboxError("另一个窗口更新了工作区，请先刷新。", 409);
  const next = { ...fieldsToSave, version: previous.version + 1 };
  const tmp = file + "." + crypto.randomUUID() + ".tmp";
  try {
    Deno.writeTextFileSync(tmp, JSON.stringify({ repo, ...next }), { createNew: true, mode: 0o600 });
    Deno.renameSync(tmp, file);
  } catch {
    try {
      Deno.removeSync(tmp);
    } catch { /* no temporary write */ }
    throw new InboxError("保存失败，旧配置仍然有效。", 409);
  }
  return next;
}

export function savedProjects() {
  const items: { path: string; name: string }[] = [];
  const folder = join(STATE_HOME, "inbox");
  try {
    for (const f of Deno.readDirSync(folder)) {
      if (!f.isFile || !/^[a-f0-9]{32}\.json$/.test(f.name)) continue;
      try {
        const p = JSON.parse(Deno.readTextFileSync(join(folder, f.name)));
        if (typeof p.repo === "string" && digest(p.repo) + ".json" === f.name && typeof p.name === "string") {
          items.push({ path: p.repo, name: p.name || p.repo.split(/[\\/]/).at(-1) || p.repo });
        }
      } catch { /* Ignore unavailable profiles when enumerating projects. */ }
      if (items.length >= 200) break;
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return items;
}

export async function createWorkspace(name: unknown) {
  if (typeof name !== "string" || !name.trim() || name.length > 64 || /\p{Cc}/u.test(name)) {
    throw new InboxError("请填写 1 至 64 字的工作区名称。");
  }
  const directory = join(STATE_HOME, "projects");
  Deno.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = await Deno.makeTempDir({ dir: directory, prefix: "project-" });
  try {
    await git(path, ["init", "-q", "-b", "main"]);
    await git(path, [
      "-c",
      "core.hooksPath=" + join(path, ".git", "no-hooks"),
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "Start local agent workspace",
    ], { env: IDENTITY });
    const repo = await repoRoot(path);
    const profile = saveProfile(repo, { name, version: 0, memory: "", members: [] });
    return { repo, profile };
  } catch {
    throw new InboxError("无法初始化新工作区，请检查 Git 和存储目录。", 409);
  }
}
