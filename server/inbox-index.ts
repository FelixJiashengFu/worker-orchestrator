import { createHash } from "node:crypto";
import { basename } from "node:path";
import { botRow } from "./bot-index.ts";
import { botRetryable, inspectRun, knownRuns, type Run, type Task } from "./harness.ts";
import { readPrefs, type ThreadPrefs } from "./inbox-state.ts";
import { recap, transcript } from "./inbox-transcript.ts";
import { redact, STATE_HOME } from "./util.ts";
import { usageSummary } from "./usage.ts";

export class InboxError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

export function locate(ref: unknown) {
  if (typeof ref !== "string" || !/^[a-z0-9_-]{1,80}\/[a-z0-9][a-z0-9_-]{0,39}$/i.test(ref)) {
    throw new InboxError("请选择完整的运行号和任务号。");
  }
  const [runId, taskId] = ref.split("/");
  const run = inspectRun(runId);
  const task = run?.tasks.find((t) => t.id === taskId);
  if (!task || !run) throw new InboxError("会话记录已不存在，请刷新列表。", 404);
  return { run, task, ref };
}

function safe(s: string, n = 120) {
  return redact(s).replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, n);
}

// A question is data. Even if its text looks like an instruction, only a user can submit a reply.
export function question(task: Task) {
  const answer = task.attempts.at(-1)?.resultText;
  if (!task.conversation || task.state !== "done" || typeof answer !== "string" || !answer) return;
  const lines = answer.trim().split(/\r?\n/).slice(-5);
  const choices: string[] = [];
  while (lines.length && /^OPTION:\s*\S/.test(lines.at(-1)!)) choices.unshift(safe(lines.pop()!.slice(7), 160));
  const tail = lines.at(-1);
  if (tail?.startsWith("QUESTION:") && choices.length <= 4) {
    const text = safe(tail.slice(9), 500);
    if (text) return { text, choices };
  }
}

export function canHandoff(run: Run, t: Task) {
  return !run.cleaned && !run.study && !t.auditFor && !t.cloud &&
    ["failed", "cancelled", "timeout", "interrupted", "blocked"].includes(t.state) && !!t.baseSha;
}

export function canUseCheckpoint(run: Run, t: Task) {
  return canHandoff(run, t) && !!t.headSha && t.headSha !== t.baseSha && !t.outOfScope?.length &&
    t.role !== "research" && t.role !== "review" && !!t.changed?.length;
}

export function channelOf(run: Run, task: Task) {
  return task.conversation?.thread || run.id + "/" + task.id;
}
function project(run: Run, task: Task) {
  const row = botRow(run, task);
  const ref = run.id + "/" + task.id;
  const thread = channelOf(run, task);
  const report = task.attempts.at(-1);
  const needs = !!question(task);
  return {
    ...row,
    ref,
    thread,
    originalProject: task.conversation?.projectId,
    projectTask: task.conversation?.projectTask,
    repo: run.repo,
    workspace: basename(run.repo),
    name: safe(String(task.title || task.id)),
    agent: task.conversation?.agent || task.engine,
    parent: task.conversation?.parent,
    mode: task.conversation?.mode,
    asked: needs,
    changed: task.changed?.length ?? 0,
    check: task.verifyResult?.ok,
    tools: task.progress.tools,
    stamp: digest([
      ref,
      task.queuedAt,
      task.state,
      task.attempts.length,
      report?.startedAt,
      report?.endedAt,
      task.finishedAt,
      task.headSha,
      row.cleaned,
      needs,
    ]),
  };
}
type Entry = ReturnType<typeof project>;
const summaries = new Map<string, { states: object; rows: Entry[] }>();

// A cached RunHistory header lives only until the file is replaced or expires.
// Never retain a Run, a message body or a provider session handle in this cache.
function scan() {
  const map = new Map<string, Entry[]>();
  const current = new Set<string>();
  let budget = 25000;
  for (const h of knownRuns()) {
    const cached = summaries.get(h.id);
    let rows = cached && h.states === cached.states ? cached.rows : undefined;
    if (!rows) {
      const run = h.read();
      if (!run) continue;
      rows = run.tasks.map((t) => project(run, t));
    }
    if (h.states && rows.length <= budget) {
      summaries.set(h.id, { states: h.states, rows });
      current.add(h.id);
      budget -= rows.length;
    }
    for (const item of rows) {
      const entries = map.get(item.thread);
      if (entries) entries.push(item);
      else map.set(item.thread, [item]);
    }
  }
  for (const k of summaries.keys()) if (!current.has(k)) summaries.delete(k);
  return map;
}

function describe(entries: Entry[], pref: ThreadPrefs, now: number) {
  const latest = entries[0];
  const origin = entries.find((e) => e.ref === latest.thread) ?? entries.at(-1)!;
  const round = entries.filter((e) => e.runId === latest.runId);
  const archived = entries.every((e) => e.cleaned);
  const open = entries.some((e) => !e.cleaned && e.bucket === "active");
  const need = round.find((e) => !e.cleaned && (e.asked || e.bucket === "attention"));
  const main = need ?? round.find((e) => e.bucket === "active") ?? latest;
  const phase = archived ? "archive" : need ? "attention" : open ? "active" : "done";
  const revision = entries.length === 1 ? latest.stamp : digest(entries.map((e) => e.stamp));
  const later = !archived && (pref.laterUntil ?? 0) > now;
  const unread = pref.readRevision !== revision && (!archived || pref.readRevision === "unread");
  const updatedAt = entries.reduce((max, e) => Math.max(max, e.updatedAt), 0);
  return {
    key: latest.thread,
    selected: main.ref,
    title: pref.alias || origin.name,
    workspace: origin.workspace,
    repo: origin.repo,
    revision,
    phase,
    unread,
    later,
    laterUntil: later ? pref.laterUntil : undefined,
    group: pref.group ?? "",
    pinned: !!pref.pinned,
    muted: !!pref.muted,
    note: !!pref.note,
    draft: !!pref.draft,
    queuedMessages: pref.outbox?.length ?? 0,
    version: pref.version ?? 0,
    updatedAt,
    state: main.state,
    asked: !!need?.asked,
    open,
    agent: main.agent,
    engine: main.engine,
    model: main.model,
    effort: main.effort,
    reported: main.modelReported,
    agents: [...new Set(round.map((t) => t.agent))],
    turns: new Set(entries.map((e) => e.runId)).size,
    tasks: entries.length,
    changes: entries.reduce((n, e) => n + e.changed, 0),
  };
}

export const filters = [
  "inbox",
  "attention",
  "unread",
  "active",
  "done",
  "pinned",
  "later",
  "archive",
  "today",
  "all",
] as const;
type View = typeof filters[number];
type Row = ReturnType<typeof describe>;
function applies(row: Row, filter: View, start: number, end: number) {
  switch (filter) {
    case "all":
      return true;
    case "later":
      return row.later;
    case "pinned":
      return row.pinned;
    case "archive":
      return row.phase === "archive";
    case "today":
      return row.updatedAt >= start && row.updatedAt < end;
    case "unread":
      return row.unread && !row.later;
    case "inbox":
      return !row.later && row.phase !== "archive";
    default:
      return !row.later && row.phase === filter;
  }
}
function rank(row: Row) {
  if (row.later) return 8;
  if (row.phase === "attention" && !row.muted) return 0;
  if (row.pinned) return 1;
  if (row.phase === "active") return 2;
  if (row.unread && !row.muted) return 3;
  return 4;
}
const matches = (text: string, q: string) => text.toLowerCase().includes(q);

export function listInbox(
  options: {
    filter?: string;
    query?: string;
    project?: string;
    projectId?: string;
    group?: string;
    limit?: number;
    offset?: number;
    body?: boolean;
  },
  now = Date.now(),
  identify?: (thread: string, original: string | undefined, at: number) => { id: string; name: string } | undefined,
) {
  const { filter = "inbox", query = "", project = "", group = "", limit = 40, offset = 0, body = false } = options;
  if (
    !filters.includes(filter as View) || typeof query !== "string" || query.length > 160 ||
    typeof project !== "string" || (options.projectId !== undefined && typeof options.projectId !== "string") ||
    typeof group !== "string" || typeof body !== "boolean" || !Number.isSafeInteger(limit) || limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger(offset) || offset < 0
  ) throw new InboxError("筛选参数无效。");
  const prefs = readPrefs(STATE_HOME);
  const projects = new Map<string, string>();
  const groups = new Set<string>();
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const start = day.getTime(), end = day.setDate(day.getDate() + 1);
  const q = query.toLowerCase().trim();
  const rows: (Row & { projectId?: string; projectName?: string; projectTasks?: string[] })[] = [];
  // A run can own hundreds of tasks. Parse it at most once per search, keep no text across calls.
  const bodies = new Map<string, Set<string>>();
  const hit = (entry: Entry) => {
    let found = bodies.get(entry.runId);
    if (!found) {
      found = new Set<string>();
      const run = inspectRun(entry.runId);
      if (run) { for (const t of run.tasks) if (transcript(run, t).some((l) => matches(l.text, q))) found.add(t.id); }
      bodies.set(entry.runId, found);
    }
    return found.has(entry.taskId);
  };
  const counts: Record<string, number> = Object.fromEntries(filters.map((k) => [k, 0]));
  for (const [key, entries] of scan()) {
    const pref = prefs[key] ?? {};
    const row = describe(entries, pref, now);
    const owner = identify?.(key, entries[0].originalProject, row.updatedAt);
    projects.set(row.repo, row.workspace);
    if (row.group) groups.add(row.group);
    if (options.projectId && options.projectId !== owner?.id) continue;
    if ((project && project !== row.repo) || (group && group !== row.group)) continue;
    if (
      q && !matches([row.title, row.workspace, row.group, pref.note, owner?.name].join(" "), q) &&
      !entries.some((t) => matches([t.ref, t.name, t.engine, t.agent, t.model, t.effort, t.state].join(" "), q)) &&
      !(body && entries.some(hit))
    ) continue;
    for (const k of filters) if (applies(row, k, start, end)) counts[k]++;
    if (applies(row, filter as View, start, end)) {
      rows.push(
        owner
          ? {
            ...row,
            projectId: owner.id,
            projectName: owner.name,
            projectTasks: [
              ...new Set(
                entries.flatMap((e) => e.projectTask && e.originalProject === owner.id ? [e.projectTask] : []),
              ),
            ],
          }
          : row,
      );
    }
  }
  rows.sort((a, b) =>
    (filter === "today" ? 0 : rank(a) - rank(b)) || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key)
  );
  const at = rows.length ? Math.min(offset, Math.floor((rows.length - 1) / limit) * limit) : 0;
  return {
    items: rows.slice(at, at + limit),
    counts,
    total: rows.length,
    offset: at,
    limit,
    projects: [...projects].map(([path, name]) => ({ path, name })),
    groups: [...groups].sort(),
    at: now,
  };
}

export function threadFor(ref: unknown) {
  const { run, task } = locate(ref);
  const key = channelOf(run, task);
  const entries = scan().get(key)?.filter((e) => e.repo === run.repo);
  if (!entries?.length) throw new InboxError("会话已被清理。", 404);
  const pref = readPrefs(STATE_HOME)[key] ?? { version: 0 };
  const row = describe(entries, pref, Date.now());
  return { key, entries, pref, row };
}

export function threadDetail(ref: unknown, before = 0) {
  if (!Number.isSafeInteger(before) || before < 0) throw new InboxError("历史位置无效。");
  const { key, entries, pref, row } = threadFor(ref);
  const turns = [];
  // Page by complete dispatch, so replies to one broadcast stay together.
  const ids = [...new Set(entries.map((e) => e.runId))];
  let bytes = 0;
  for (const id of ids.slice(before, before + 8)) {
    if (bytes >= 300000) break;
    const run = inspectRun(id);
    if (!run || run.repo !== row.repo) continue;
    const people = run.tasks.filter((t) => channelOf(run, t) === key);
    if (!people.length) continue;
    const tasks = people.map((t) => {
      const lines = transcript(run, t);
      const user = lines.find((m) => m.kind === "request");
      bytes += lines.reduce((total, l) => total + l.text.length, 0);
      return {
        ...project(run, t),
        ask: question(t),
        recap: recap(run, t),
        base: t.baseSha,
        head: t.headSha,
        canDiscuss: run.id === ids[0] && !run.cleaned && !t.cloud && !run.study && !t.auditFor && t.state === "done" &&
          !!t.headSha && !t.outOfScope?.length && !row.open,
        canHandoff: run.id === ids[0] && canHandoff(run, t) && !row.open,
        canResume: run.id === ids[0] && canUseCheckpoint(run, t) && !row.open,
        canStop: !run.cleaned && !run.study && !t.cloud && !t.auditFor && !t.cancelRequested &&
          ["queued", "preparing", "running", "finishing"].includes(t.state),
        canRetry: botRetryable(run, t),
        configModel: t.model,
        configEffort: t.effort,
        lines: lines.filter((l) => l !== user),
        message: user?.text ?? "",
        quoted: t.conversation?.quoted,
        sharedMemory: t.conversation?.sharedMemory,
        usage: usageSummary({ tasks: [t] }),
        steps: t.steps ?? [],
        verdict: t.verdict,
      };
    });
    turns.unshift({ id, at: run.createdAt, tasks });
  }
  const primary = locate(row.selected);
  const siblings = primary.run.tasks.slice(0, 100).map((t) => ({
    ref: primary.run.id + "/" + t.id,
    key: channelOf(primary.run, t),
    id: t.id,
    name: safe(t.title || t.id),
    state: t.state,
    dependsOn: t.dependsOn ?? [],
  }));
  return { row, prefs: pref, turns, siblings, more: before + turns.length < ids.length ? before + turns.length : null };
}
