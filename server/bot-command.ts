// Strict, pure parser for one local worker-session bot command.
// Run IDs follow harness getRun ([A-Za-z0-9_-]{1,80}). Task IDs follow the
// harness dispatch rule for task ids: an ASCII letter or digit first, then
// letters, digits, "-" or "_", at most 40 characters.

export type BotCommand =
  | { kind: "help" | "summary" }
  | { kind: "list" | "active" | "attention" | "archive"; query: string }
  | { kind: "run"; runId: string }
  | { kind: "show" | "stop"; runId: string; taskId: string }
  | { kind: "retry"; runId: string; taskId: string; feedback: string };

type Verb = BotCommand["kind"];

const MAX_INPUT = 2000;
const MAX_FILTER = 128;
const MAX_FEEDBACK = 1600;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

const VERBS = new Map<string, Verb>([
  ["help", "help"],
  ["帮助", "help"],
  ["summary", "summary"],
  ["概览", "summary"],
  ["list", "list"],
  ["列表", "list"],
  ["active", "active"],
  ["进行中", "active"],
  ["attention", "attention"],
  ["待处理", "attention"],
  ["archive", "archive"],
  ["归档", "archive"],
  ["run", "run"],
  ["运行", "run"],
  ["show", "show"],
  ["详情", "show"],
  ["stop", "stop"],
  ["停止", "stop"],
  ["retry", "retry"],
  ["重试", "retry"],
]);

/** Split a trimmed remainder into its first token and the trimmed rest, if any. */
function head(text: string): [string, string] {
  const gap = text.search(/\s/u);
  return gap === -1 ? [text, ""] : [text.slice(0, gap), text.slice(gap + 1).trim()];
}

function parseTarget(token: string): { runId: string; taskId: string } {
  const parts = token.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("运行和任务 ID 需用一个斜杠分隔");
  const [runId, taskId] = parts;
  if (!RUN_ID.test(runId)) throw new Error("运行 ID 格式无效");
  if (!TASK_ID.test(taskId)) throw new Error("任务 ID 格式无效");
  return { runId, taskId };
}

/**
 * Parse a single bot command. Accepts English verbs and their Chinese
 * equivalents, with or without a leading slash. Throws a short Chinese Error
 * that never echoes the input.
 */
export function parseBotCommand(input: unknown): BotCommand {
  if (typeof input !== "string") throw new Error("指令必须是文本");
  if (input.length > MAX_INPUT) throw new Error("指令不能超过 2000 个字符");
  if (CONTROL.test(input)) throw new Error("指令不能包含换行或控制字符");
  const text = input.trim().replace(/^／/, "/");
  if (!text) throw new Error("指令不能为空");

  const [word, rest] = head(text);
  const kind = VERBS.get(word.startsWith("/") ? word.slice(1) : word);
  if (!kind) throw new Error("不支持的指令");

  if (kind === "help" || kind === "summary") {
    if (rest) throw new Error("该指令不接受参数");
    return { kind };
  }

  if (kind === "list" || kind === "active" || kind === "attention" || kind === "archive") {
    if (rest.length > MAX_FILTER) throw new Error("筛选内容不能超过 128 个字符");
    return { kind, query: rest };
  }

  if (kind === "run") {
    const [runId, extra] = head(rest);
    if (!runId) throw new Error("缺少运行 ID");
    if (extra) throw new Error("参数过多");
    if (!RUN_ID.test(runId)) throw new Error("运行 ID 格式无效");
    return { kind, runId };
  }

  if (kind === "retry") {
    const [target, feedback] = head(rest);
    if (!target) throw new Error("缺少运行和任务 ID");
    const ids = parseTarget(target);
    if (!feedback) throw new Error("反馈不能为空");
    if (feedback.length > MAX_FEEDBACK) throw new Error("反馈不能超过 1600 个字符");
    return { kind, ...ids, feedback };
  }

  const [target, extra] = head(rest);
  if (!target) throw new Error("缺少运行和任务 ID");
  if (extra) throw new Error("参数过多");
  return { kind, ...parseTarget(target) };
}
