// Read-only projection of a worker task's request, attempts and verification for trusted chat views.
// No IO and no mutation: callers receive sanitized, bounded lines they can render directly.
import type { Run, Task } from "./harness.ts";
import { fmtMs, HOME, redact, STATE_HOME } from "./util.ts";

export interface ChatLine {
  kind: "request" | "answer" | "event" | "error" | "check";
  at: number;
  attempt: number;
  text: string;
  truncated?: boolean;
}

type Attempt = Task["attempts"][number];
type PathReplacement = { root: string; label: string };

const MAX_TOTAL = 60_000; // leaves headroom under the 64k transcript ceiling for line metadata
const MAX_REQUEST = 8_000;
const MAX_FEEDBACK = 2_000;
const MAX_ANSWER = 6_000;
const MAX_EVENT = 400;
const MAX_NOTE = 400;
const clockText = (ms: number) => ms > 0 && ms < 1000 ? Math.round(ms) + " ms" : fmtMs(ms);

const STATE_LABELS: Record<string, string> = {
  queued: "排队中",
  preparing: "准备中",
  running: "运行中",
  finishing: "收尾中",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
  timeout: "已超时",
  interrupted: "已中断",
  blocked: "受阻",
};

const FAILURE_STATES = new Set(["failed", "timeout", "cancelled", "interrupted", "blocked"]);

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function timeOf(a: Attempt | undefined, fallback = 0): number {
  return num(a?.startedAt) ?? fallback;
}

function endOf(a: Attempt): number | undefined {
  return num(a.endedAt);
}

function attemptNo(a: Attempt, fallback: number): number {
  return Math.trunc(num(a.n) ?? fallback);
}

function replaceLiteral(s: string, root: string, label: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const at = s.indexOf(root, from);
    if (at < 0) return out + s.slice(from);
    const before = at > 0 ? s[at - 1] : "";
    const after = s[at + root.length] ?? "";
    const okBefore = before === "" || !/[A-Za-z0-9_.-]/.test(before);
    const okAfter = after === "" || !/[A-Za-z0-9_-]/.test(after);
    if (okBefore && okAfter) {
      out += s.slice(from, at) + label;
      from = at + root.length;
    } else {
      out += s.slice(from, at + root.length);
      from = at + root.length;
    }
  }
}

function makeCleaner(run: Run, task: Task, attempts: Attempt[]): PathReplacement[] {
  const replacements: PathReplacement[] = [];
  const addPath = (value: unknown, label: string) => {
    if (typeof value !== "string") return;
    const root = value.trim().replace(/[\\/]+$/, "");
    if (root.length <= 1 || root === "." || root === "..") return;
    replacements.push({ root, label });
    const slash = root.replace(/\\/g, "/");
    if (slash !== root) replacements.push({ root: slash, label });
    const back = root.replace(/\//g, "\\");
    if (back !== root) replacements.push({ root: back, label });
  };
  addPath(task.worktree, "[worktree]");
  addPath(run.repo, "[repo]");
  addPath(STATE_HOME, "[state]");
  addPath(HOME, "~");
  const ids = new Set<string>();
  const addId = (value: unknown) => {
    if (typeof value === "string" && value.trim().length >= 6) ids.add(value.trim());
  };
  addId(task.sessionId);
  for (const a of attempts) addId(a.sessionId);
  for (const id of ids) replacements.push({ root: id, label: "[session]" });
  replacements.sort((a, b) => b.root.length - a.root.length);
  return replacements;
}

function clean(raw: string, replacements: PathReplacement[]): string {
  let s = redact(raw.replace(/\r\n?/g, "\n")); // redact before any truncation
  for (const { root, label } of replacements) s = replaceLiteral(s, root, label);
  return s
    .replace(/\bfile:\/\/[^\s"'<>)]+/gi, "[path]")
    .replace(/\b[A-Za-z]:\\[^\s"'<>)]+/g, "[path]")
    .replace(/(^|[^\w])\/(?:Users|home|root)\/[^/\s"'`<>)]+/g, "$1[path]")
    .replace(/(^|[^\w])\/(?:private\/var|private\/tmp|var\/tmp|tmp)\/[^\s"'`<>)]+/g, "$1[path]");
}

function fenceAtEnd(text: string): string | null {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    const marker = m[1];
    if (!open) {
      if (marker[0] === "`" && m[2].includes("`")) continue;
      open = marker;
    } else if (marker[0] === open[0] && marker.length >= open.length && m[2].trim() === "") {
      open = null;
    }
  }
  return open;
}

function takeHead(s: string, n: number): string {
  if (n <= 0) return "";
  if (s.length <= n) return s;
  let end = n;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  const nl = s.lastIndexOf("\n", end - 1);
  if (nl > 0 && nl >= Math.floor(n * 0.5)) end = nl;
  return s.slice(0, end);
}

function takeTail(s: string, n: number): string {
  if (n <= 0) return "";
  if (s.length <= n) return s;
  let start = s.length - n;
  const first = s.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start++;
  const nl = s.indexOf("\n", start);
  if (nl >= 0 && nl + 1 < s.length && nl - start <= Math.floor(n * 0.5)) start = nl + 1;
  return s.slice(start);
}

function boundText(raw: string, max: number): { text: string; truncated: boolean } {
  const text = raw.replace(/\r\n?/g, "\n");
  if (text.length <= max) return { text, truncated: false };
  if (max < 200) {
    const room = Math.max(0, max - 40);
    let head = takeHead(text, room);
    const fence = fenceAtEnd(head);
    if (fence) head = takeHead(head, Math.max(0, room - fence.length - 1)) + `\n${fence}`;
    const out = `${head}\n…（已省略 ${Math.max(0, text.length - head.length)} 字符）…`;
    return { text: out.length > max ? takeHead(out, max) : out, truncated: true };
  }
  const reserve = 96;
  let headBudget = Math.floor((max - reserve) * 0.65);
  let tailBudget = Math.max(0, max - reserve - headBudget);
  for (let i = 0; i < 4; i++) {
    const head = takeHead(text, headBudget);
    const tail = takeTail(text, tailBudget);
    const omitted = text.length - head.length - tail.length;
    if (omitted <= 0) break;
    const headFence = fenceAtEnd(head);
    const headPart = head + (headFence ? `\n${headFence}` : "");
    let tailPart = tail;
    if (tail) {
      const tailFence = fenceAtEnd(text.slice(0, text.length - tail.length));
      if (tailFence) tailPart = `${tailFence}\n${tailPart}`;
      const endFence = fenceAtEnd(tailPart);
      if (endFence) tailPart += `\n${endFence}`;
    }
    const marker = tail ? `\n…（已省略 ${omitted} 字符）…\n` : `\n…（已省略 ${omitted} 字符）…`;
    const out = `${headPart}${marker}${tailPart}`;
    if (out.length <= max) return { text: out, truncated: true };
    const over = out.length - max;
    const cutHead = Math.min(headBudget, Math.ceil(over * 0.65));
    headBudget -= cutHead;
    tailBudget -= Math.min(tailBudget, over - cutHead);
    if (headBudget <= 0 && tailBudget <= 0) break;
  }
  let head = takeHead(text, max - 64);
  for (let i = 0; i < 8; i++) {
    const fence = fenceAtEnd(head);
    const shown = head + (fence ? `\n${fence}` : "");
    const out = `${shown}\n…（已省略 ${text.length - head.length} 字符）…`;
    if (out.length <= max) return { text: out, truncated: true };
    const next = takeHead(text, Math.max(0, head.length - Math.max(1, out.length - max)));
    if (next.length === head.length) break;
    head = next;
  }
  return { text: takeHead(text, max), truncated: true };
}

function attemptErrorText(task: Task): string {
  switch (task.state) {
    case "timeout":
      return "这次尝试超时了，可以缩小任务范围或延长超时时间后再重试。";
    case "cancelled":
      return "这次尝试已停止，可以补充反馈后重试。";
    case "interrupted":
      return "这次尝试被中断，可以重试继续。";
    default:
      return "这次尝试未成功完成，可以查看验证结果并补充具体反馈后重试。";
  }
}

function taskErrorText(state: string): string {
  switch (state) {
    case "timeout":
      return "任务超时了，可以缩小任务范围或延长超时时间后重试。";
    case "cancelled":
      return "任务已取消，可以准备好后重试。";
    case "interrupted":
      return "任务被中断，可以重试继续。";
    case "blocked":
      return "任务受阻，尚未开始执行，请先检查依赖和运行环境。";
    default:
      return "任务未成功完成，请查看验证结果并补充具体反馈后重试。";
  }
}

function checkText(v: { ok?: unknown; code?: unknown; ms?: unknown }): string {
  const ms = num(v.ms);
  const timing = ms !== undefined && ms >= 0 ? `用时 ${clockText(ms)}` : "";
  if (v.ok === true) return timing ? `验证通过，${timing}。` : "验证通过。";
  const code = num(v.code);
  const bits = [code !== undefined ? `退出码 ${Math.trunc(code)}` : "", timing].filter(Boolean);
  const detail = bits.length ? `（${bits.join("，")}）` : "";
  return `验证未通过${detail}。请根据验证结果修正后重试。`;
}

interface Draft {
  kind: ChatLine["kind"];
  at: number;
  attempt: number;
  raw: string;
  cap: number;
}

export function transcript(run: Run, task: Task): ChatLine[] {
  const all = Array.isArray(task.attempts) ? task.attempts : [];
  const replacements = makeCleaner(run, task, all);
  const ordered = all.map((a, index) => ({ a, index }))
    .sort((x, y) =>
      timeOf(x.a) - timeOf(y.a) ||
      (num(x.a.n) ?? x.index + 1) - (num(y.a.n) ?? y.index + 1) ||
      x.index - y.index
    );
  const full = ordered.map(({ a }, index) => ({ a, attempt: attemptNo(a, index + 1) }));
  const visible = full.slice(-10);
  const first = full[0];
  const last = full.at(-1);
  const requestAt = num(first?.a.startedAt) ?? num(task.queuedAt) ?? run.createdAt;

  let request = typeof task.prompt === "string" ? task.prompt : "";
  const conversation = task.conversation;
  if (conversation && typeof conversation === "object" && !Array.isArray(conversation)) {
    const text = (conversation as { text?: unknown }).text;
    if (typeof text === "string" && text.trim()) request = text;
  }

  const drafts: Draft[] = [{
    kind: "request",
    at: requestAt,
    attempt: first ? first.attempt : 0,
    raw: request,
    cap: MAX_REQUEST,
  }];

  let lastAttemptErrored = false;
  for (const { a, attempt } of visible) {
    const feedback = a.feedback;
    if (typeof feedback === "string" && feedback.trim()) {
      drafts.push({ kind: "request", at: timeOf(a, requestAt), attempt, raw: feedback, cap: MAX_FEEDBACK });
    }
    const start = timeOf(a, requestAt);
    const ended = endOf(a);
    const progressAt = num(task.progress?.at);
    const liveAt = task.state === "running" && last?.a === a && progressAt !== undefined && progressAt >= start
      ? progressAt
      : undefined;
    const end = ended ?? liveAt ?? start;
    const failed = a.isError === true || (num(a.exitCode) !== undefined && num(a.exitCode) !== 0);
    const result = typeof a.resultText === "string" ? a.resultText : "";
    if (failed) {
      drafts.push({ kind: "error", at: end, attempt, raw: attemptErrorText(task), cap: MAX_NOTE });
      if (last?.a === a) lastAttemptErrored = true;
    } else if (result.trim()) {
      drafts.push({ kind: "answer", at: end, attempt, raw: result, cap: MAX_ANSWER });
    }
  }

  if (FAILURE_STATES.has(task.state) && !lastAttemptErrored) {
    const lastEnd = last ? endOf(last.a) ?? timeOf(last.a, requestAt) : requestAt;
    drafts.push({
      kind: "error",
      at: num(task.finishedAt) ?? lastEnd,
      attempt: last ? last.attempt : 0,
      raw: taskErrorText(task.state),
      cap: MAX_NOTE,
    });
  }

  const verify = task.verifyResult;
  if (verify && typeof verify === "object") {
    const lastEnd = last ? endOf(last.a) ?? timeOf(last.a, requestAt) : requestAt;
    drafts.push({
      kind: "check",
      at: num(task.finishedAt) ?? lastEnd,
      attempt: last ? last.attempt : 0,
      raw: checkText(verify),
      cap: MAX_NOTE,
    });
  }

  if (task.state === "running" && last && endOf(last.a) === undefined) {
    const progress = task.progress;
    const lastText = typeof progress?.lastText === "string" ? progress.lastText : "";
    const started = num(last.a.startedAt);
    const progressAt = num(progress?.at);
    const fresh = progressAt === undefined || started === undefined || progressAt >= started;
    if (lastText.trim() && fresh) {
      drafts.push({
        kind: "event",
        at: progressAt !== undefined ? Math.max(started ?? requestAt, progressAt) : timeOf(last.a, requestAt),
        attempt: last.attempt,
        raw: lastText,
        cap: MAX_EVENT,
      });
    }
  }

  const chrono = drafts.map((draft, index) => ({ draft, index }))
    .sort((x, y) => x.draft.at - y.draft.at || x.index - y.index);
  const entries = chrono.map(({ draft, index }) => {
    const raw = clean(draft.raw, replacements);
    const bounded = boundText(raw, draft.cap);
    return {
      kind: draft.kind,
      at: draft.at,
      attempt: draft.attempt,
      raw,
      text: bounded.text,
      truncated: bounded.truncated,
      index,
    };
  });

  let total = entries.reduce((sum, entry) => sum + entry.text.length, 0);
  if (total > MAX_TOTAL) {
    for (const entry of entries) {
      if (total <= MAX_TOTAL) break;
      if (entry.kind !== "answer" || entry.text.length <= 240) continue;
      const target = Math.max(240, entry.text.length - (total - MAX_TOTAL));
      if (target >= entry.text.length) continue;
      const bounded = boundText(entry.raw, target);
      total -= entry.text.length - bounded.text.length;
      entry.text = bounded.text;
      entry.truncated = true;
    }
  }

  return entries.map((entry) => ({
    kind: entry.kind,
    at: entry.at,
    attempt: entry.attempt,
    text: entry.text,
    ...(entry.truncated ? { truncated: true } : {}),
  }));
}

export function recap(run: Run, task: Task): string {
  void run;
  const attempts = Array.isArray(task.attempts) ? task.attempts : [];
  const count = attempts.length;
  const state = STATE_LABELS[task.state] ?? "未知状态";
  const last = attempts.at(-1);
  let recorded = 0;
  for (const a of attempts) {
    const start = num(a.startedAt);
    let end = num(a.endedAt);
    if (end === undefined && task.state === "running") {
      const progressAt = num(task.progress?.at);
      if (start !== undefined && progressAt !== undefined && progressAt >= start) end = progressAt;
    }
    if (start !== undefined && end !== undefined) recorded += Math.max(0, end - start);
  }
  const active = task.state === "running" || task.state === "preparing" || task.state === "finishing";
  const parts = [state];
  parts.push(count > 10 ? `尝试 ${count} 次（聊天仅显示最近 10 次）` : `尝试 ${count} 次`);
  parts.push(`${active ? "已记录用时" : "用时"} ${clockText(recorded)}`);
  const turns = task.state === "running" ? num(task.progress?.turns) : num(last?.turns) ?? num(task.progress?.turns);
  if (turns !== undefined) parts.push(`共 ${Math.trunc(turns)} 轮`);
  if (Array.isArray(task.changed)) {
    const n = task.changed.length;
    parts.push(`${task.state === "running" || task.state === "finishing" ? "已改动" : "改动"} ${n} 个文件`);
  }
  if (Array.isArray(task.outOfScope) && task.outOfScope.length) parts.push(`超出范围 ${task.outOfScope.length} 个文件`);
  const verify = task.verifyResult;
  if (verify && typeof verify === "object") {
    const ms = num(verify.ms);
    const timing = ms !== undefined && ms >= 0 ? `，用时 ${clockText(ms)}` : "";
    if (verify.ok === true) parts.push(`验证通过${timing}`);
    else {
      const code = num(verify.code);
      parts.push(`验证未通过${code !== undefined ? `，退出码 ${Math.trunc(code)}` : ""}${timing}`);
    }
  }
  return parts.join("，") + "。";
}
