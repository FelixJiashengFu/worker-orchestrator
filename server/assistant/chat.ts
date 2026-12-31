import { digest, InboxError } from "../inbox-index.ts";
import { listProjects } from "../project-store.ts";
import { attachments, guardProject, projectContext, withProject } from "../project-context.ts";
import {
  choose,
  Confirmations,
  fail,
  type Fields,
  fields,
  flag,
  identifier,
  number,
  stale,
  string,
  strings,
} from "./common.ts";
import { item, library, type Resource, resourceTag } from "./library.ts";
import { retrieve } from "../project-search.ts";
import { guardRoute, resolveRoute, type Route } from "./providers.ts";
import { generate, type Generation, type ImagePart, parseImages } from "./protocol.ts";
import {
  beginTurn,
  clearExpired,
  complete,
  finish,
  getThread,
  heartbeat,
  history,
  interrupt,
  updateStream,
  type Work,
} from "./threads.ts";
import { specs } from "./tools.ts";
import { routeRoom } from "../room-routing.ts";

interface Recipient {
  author: string;
  instruction: string;
  route: Route;
}
interface Plan {
  queued?: string;
  thread?: string;
  revision?: number;
  title: string;
  project: string;
  text: string;
  settings: Fields;
  instructions: string;
  context: ReturnType<typeof projectContext>;
  attachments: ReturnType<typeof attachments>;
  images: ImagePart[];
  members: Recipient[];
  references: { id: string; kind: Resource["kind"]; stamp: string }[];
  generation: Generation;
  toolTag: string;
}
const pending = new Confirmations<Plan>();
const live = new Map<string, { controller: AbortController; work: Promise<void> }>();
const efforts = ["auto", "low", "medium", "high", "max"] as const;
function enabled(value: Resource) {
  if (!value.data.enabled) fail("所选技能、角色或记忆已停用。", 409);
  return value;
}
function selectMembers(p: Fields, text: string, refs: Resource[]) {
  const destinations: Recipient[] = [];
  let bots: string[] = [];
  if (p.room) {
    const room = enabled(item("room", p.room));
    refs.push(room);
    bots = room.data.members || [];
  } else if (p.bot) bots = [identifier(p.bot)];
  if (bots.length) {
    const team = bots.map((id) => enabled(item("bot", id)));
    refs.push(...team);
    const simplified = team.map(({ data }, i) => ({
      id: "bot" + (i + 1),
      name: data.title,
      engine: "assistant",
      model: "",
      effort: "high",
      instructions: "",
    }));
    let selected;
    try {
      selected = team.length === 1 ? simplified : routeRoom(simplified, text.slice(0, 4000));
    } catch {
      fail("多人讨论请用 @昵称 或 @全体 指定接收人。");
    }
    for (const m of selected) {
      const bot = team.find((b) => b.data.title === m.name)!;
      destinations.push({
        author: m.name,
        instruction: bot.data.body,
        route: resolveRoute(bot.data.provider, bot.data.model),
      });
    }
  } else {
    const source = p.compare ?? [{ provider: p.provider, model: p.model }];
    if (!Array.isArray(source) || !source.length || source.length > 4) fail("请为对话选择 1 至 4 个模型。");
    for (const s of source) {
      const { provider, model } = fields(s, ["provider", "model"]);
      const route = resolveRoute(provider, model);
      if (destinations.some((r) => r.route.id === route.id && r.route.model === route.model)) {
        fail("请勿重复选择同一个模型。");
      }
      destinations.push({ route, author: route.name, instruction: "" });
    }
  }
  if (!destinations.length || destinations.length > 6) fail("请选择收件人。");
  return destinations;
}
const inputFields = [
  "id",
  "revision",
  "queued",
  "project",
  "title",
  "text",
  "provider",
  "model",
  "bot",
  "room",
  "compare",
  "skills",
  "memories",
  "tools",
  "system",
  "effort",
  "temperature",
  "stream",
  "historyChars",
  "useKnowledge",
  "useProjectMemory",
  "recall",
  "autoTools",
  "autoSkills",
  "attachments",
  "images",
];
export function previewConversation(input: unknown, client: string) {
  const p = fields(input, inputFields);
  const text = string(p.text, "消息", 12000, false, true).trim();
  const chat = p.id === undefined ? undefined : getThread(p.id);
  if (chat && (chat.revision !== p.revision || chat.archived || chat.busy)) stale();
  const selectedProject = p.project ? identifier(p.project) : "";
  if (chat && chat.project !== selectedProject) stale();
  const project = selectedProject ? listProjects().projects.get(selectedProject) : null;
  if (selectedProject && (!project || project.archived)) fail("此项目已归档或删除，请先移出项目或恢复。", 409);
  const context = project
    ? projectContext(
      { projectId: project.id, useKnowledge: p.useKnowledge, useProjectMemory: p.useProjectMemory },
      text,
      project.repo,
    )
    : undefined;
  const refs: Resource[] = [];
  const members = selectMembers(p, text, refs);
  const skillIds = strings(p.skills, 5), memoryIds = strings(p.memories, 8), tools = strings(p.tools, 16);
  const skills = skillIds.map((id) => enabled(item("skill", id)));
  const autoSkills = flag(p.autoSkills), autoTools = flag(p.autoTools);
  if (autoSkills && skills.length < 5) {
    const words = text.toLowerCase();
    const matches = library("skill").filter((s) =>
      s.data.enabled && !skillIds.includes(s.id) &&
      (words.includes("$" + s.data.title.toLowerCase()) ||
        s.data.tags.some((t) => t.length > 1 && !["内置", "本机"].includes(t) && words.includes(t.toLowerCase())))
    );
    skills.push(...matches.slice(0, Math.min(2, 5 - skills.length)));
  }
  const memories = memoryIds.map((id) => enabled(item("memory", id)));
  const recall = flag(p.recall);
  if (recall && memories.length < 8) {
    const all = library("memory").filter((m) => m.data.enabled && !memoryIds.includes(m.id));
    const candidates = all.map((m) => ({
      title: m.data.title,
      text: m.data.body,
      kind: "knowledge" as const,
      enabled: true,
      pinned: m.data.pinned,
    }));
    const matches = retrieve(candidates, text, "search").excerpts;
    const selected = new Set(
      matches.map((f) => all.find((m) => m.data.title === f.title && m.data.body.slice(f.start, f.end) === f.text)?.id),
    );
    for (const id of [...selected].slice(0, Math.min(3, 8 - memories.length))) {
      const match = all.find((m) => m.id === id);
      if (match) memories.push(match);
    }
  }
  const files = attachments(p.attachments) || [];
  refs.push(...skills, ...memories);
  const instructions = string(p.system, "对话指令", 4000, true, true);
  const system = [
    instructions,
    refs.find((r) => r.kind === "room")?.data.body,
    context?.instructions && "【项目指令】\n" + context.instructions,
    ...skills.map((s) => "【技能 · " + s.data.title + "】\n" + s.data.body),
  ].filter(Boolean).join("\n\n");
  if (system.length > 52000) fail("指令和技能合计超过 52,000 字，请减少选择。");
  const inputs = [...files, ...memories.map((m) => ({ title: "个人记忆 · " + m.data.title, text: m.data.body }))];
  const images = parseImages(p.images);
  if (images.length && members.some((m) => m.route.source === "inference")) {
    fail("内置模型只接受文字。可先提取图片文字，或选择视觉模型。");
  }
  const body = withProject(text, context ? { ...context, instructions: "" } : undefined, inputs);
  const keep = number(p.historyChars, 128000, 24000);
  const lines = chat && keep ? history(chat.id, keep) : [];
  if (lines.at(-1)?.role === "user") lines.push({ role: "assistant", text: "（上一轮未完成）" });
  lines.push({ role: "user", text: body, images });
  const hints: string[] = [];
  if (autoTools) {
    if (/搜[索寻]|查找|检索|search|look up|find online/i.test(text)) hints.push("search_web");
    if (/https:\/\//i.test(text)) hints.push("read_web");
    if (/时间|几点|日期|今天|time|date/i.test(text)) hints.push("current_time");
    if (/论文|文献|引文|crossref|paper|literature/i.test(text)) hints.push("literature");
    if (/github|开源项目/i.test(text)) hints.push("repositories");
    if (project && /资料|知识|文档|documents?|project files/i.test(text)) hints.push("project_search");
    if (project?.repo && /代码|仓库|repo|source code/i.test(text)) {
      hints.push("list_files", "read_file", "find_in_files");
    }
    if (/问我|让我选择|选择题|ask me|clarify|multiple.choice/i.test(text)) hints.push("ask_user");
  }
  const selectedTools = specs([...new Set([...tools, ...hints])].slice(0, 16), selectedProject);
  const effort = choose(p.effort ?? "auto", efforts);
  const temperature = p.temperature;
  if (
    temperature !== undefined &&
    (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2)
  ) fail("温度应为 0 到 2 的数字。");
  const generation: Generation = {
    system,
    lines,
    effort,
    temperature,
    stream: flag(p.stream, true),
    tools: selectedTools.map(({ name, description, schema }) => ({ name, description, schema })),
  };
  const title = chat?.title || string(p.title || [...text.split("\n")[0]].slice(0, 68).join(""), "标题", 140);
  const settings = {
    provider: members[0].route.id,
    model: members[0].route.model,
    skills: skillIds,
    memories: memoryIds,
    room: p.room || "",
    bot: p.bot || "",
    compare: p.compare,
    tools,
    effort,
    system: instructions,
    temperature,
    stream: generation.stream,
    historyChars: keep,
    recall,
    autoTools,
    autoSkills,
    useKnowledge: flag(p.useKnowledge, true),
    useProjectMemory: flag(p.useProjectMemory, true),
  };
  const plan: Plan = {
    thread: chat?.id,
    queued: p.queued ? identifier(p.queued) : undefined,
    revision: chat?.revision,
    project: selectedProject,
    title,
    text,
    members,
    context,
    settings,
    instructions,
    images,
    attachments: files,
    references: refs.map((r) => ({ id: r.id, kind: r.kind, stamp: resourceTag(r) })),
    generation,
    toolTag: digest(selectedTools),
  };
  const ticket = pending.preview(client, plan);
  return {
    preview: {
      ...ticket,
      title,
      text,
      context,
      system,
      members,
      toolNames: selectedTools.map((t) => t.server + " / " + t.original),
      attachments: files,
      memories: memories.map((m) => ({ title: m.data.title, body: m.data.body })),
      images: images.map((i) => ({ title: i.title, mime: i.mime })),
      history: lines.slice(0, -1),
      effort,
      temperature,
    },
  };
}
function guard(plan: Plan) {
  guardProject(undefined, 0, plan.context);
  for (const r of plan.references) {
    if (resourceTag(item(r.kind as Parameters<typeof item>[0], r.id)) !== r.stamp) stale();
  }
  for (const member of plan.members) guardRoute(member.route);
  if (digest(specs(plan.generation.tools.map((t) => t.name), plan.project)) !== plan.toolTag) stale();
}
async function run(plan: Plan, job: Work, controller: AbortController) {
  const { signal } = controller;
  const pulse = setInterval(() => {
    try {
      if (!heartbeat(job)) controller.abort();
    } catch {
      controller.abort();
    }
  }, 2000);
  try {
    let next = 0;
    const worker = async () => {
      while (next < plan.members.length) {
        const i = next++, key = job.replies[i], member = plan.members[i];
        try {
          if (signal.aborted || !updateStream(job, key, "")) throw new Error();
          guard(plan);
          const system = [plan.generation.system, member.instruction].filter(Boolean).join("\n\n");
          const result = await generate(member.route, { ...plan.generation, system }, signal, (s) => {
            if (!updateStream(job, key, s)) controller.abort();
          });
          const allowed = new Set(plan.generation.tools.map((t) => t.name));
          if (result.tools.some((t) => !allowed.has(t.name))) fail("模型请求了未启用的工具，未执行。", 409);
          complete(job, key, result);
        } catch (e) {
          complete(
            job,
            key,
            undefined,
            signal.aborted
              ? "已停止生成。"
              : e instanceof InboxError
              ? e.message
              : "本轮生成中断，请核对模型或连接后重试。",
          );
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, plan.members.length) }, worker));
  } finally {
    clearInterval(pulse);
    try {
      finish(job);
    } finally {
      live.delete(job.id);
    }
  }
}
export function sendConversation(token: unknown, client: string) {
  if (live.size >= 8) fail("正在处理的对话已达上限。请等待当前任务结束。", 429);
  const plan = pending.take(client, token);
  guard(plan);
  const job = beginTurn({
    ...plan,
    targets: plan.members.map((m) => ({ author: m.author, route: m.route.name, model: m.route.model })),
    meta: {
      sources: plan.context?.excerpts.map((e) => ({ title: e.title, start: e.start, end: e.end })),
      attachments: plan.attachments?.map((a) => a.title),
      skills: plan.settings.skills,
      memories: plan.settings.memories,
      tools: plan.settings.tools,
    },
  });
  const controller = new AbortController();
  const work = run(plan, job, controller).catch(() => {
    live.delete(job.id);
  });
  live.set(job.id, { controller, work });
  return { id: job.id, replies: job.replies };
}
export function stopConversation(id: unknown, revision: unknown) {
  const done = interrupt(id, revision);
  live.get(String(id))?.controller.abort();
  return done;
}
export async function stopConversations() {
  pending.clear();
  const jobs = [...live.values()];
  for (const job of jobs) job.controller.abort();
  await Promise.allSettled(jobs.map((j) => j.work));
}
let lastSweep = 0;
export function reconcile() {
  if (Date.now() - lastSweep > 30000) {
    clearExpired();
    lastSweep = Date.now();
  }
}
