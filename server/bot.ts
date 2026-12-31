import { parseBotCommand } from "./bot-command.ts";
import { botIndex, botRow } from "./bot-index.ts";
import { explainTask } from "./explain.ts";
import { workerDepth } from "./engines.ts";
import { botRetryable, inspectRun, knownRuns, retryFromPanel, stopFromPanel } from "./harness.ts";
import { exists, join, STATE_HOME } from "./util.ts";

export const botTool = {
  name: "bot",
  description:
    "Local worker session manager. /summary, /list [filter], /active, /attention, /archive, /run RUN, /show RUN/TASK. " +
    "/stop RUN/TASK or /retry RUN/TASK feedback previews one action. Only after explicit human approval repeat the same command with confirm=preview.token within 60s. A retry can spend credits. Never auto-confirm.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", minLength: 1, maxLength: 2000 },
      limit: { type: "integer", minimum: 1, maximum: 50 },
      offset: { type: "integer", minimum: 0 },
      confirm: { type: "string", maxLength: 36 },
    },
    required: ["command"],
    additionalProperties: false,
  },
};

export class BotError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const help = [
  "概览 /summary · 列表 /list · 进行中 /active · 待处理 /attention · 归档 /archive",
  "列表类指令后可加关键词，按运行、任务、引擎、模型、档位或状态查找。",
  "运行 /run 运行号 · 详情 /show 运行号/任务号",
  "停止 /stop 运行号/任务号 · 重试 /retry 运行号/任务号 改进要求",
  "可以直接用中文指令。停止与重试需在 60 秒内确认，重试可能产生费用。",
].join("\n");

type Target = { runId: string; taskId: string };
type Ticket = { client: string; command: string; revision: string; expiresAt: number };
const pending = new Map<string, Ticket>();
const stale = () => new BotError("确认已失效或会话状态已改变，请重新预览。", 409);

function options(raw: unknown) {
  if (
    !raw || typeof raw !== "object" || Array.isArray(raw) ||
    Object.keys(raw).some((k) => !["command", "offset", "limit", "confirm"].includes(k))
  ) {
    throw new BotError("请提供一条会话指令。");
  }
  const { command, offset = 0, limit = 10, confirm } = raw as Record<string, unknown>;
  if (
    typeof command !== "string" || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
    typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
    (confirm !== undefined && (typeof confirm !== "string" || confirm.length !== 36))
  ) {
    throw new BotError("请检查指令、确认码或分页参数，每页可显示 1 至 50 条。");
  }
  try {
    return { command, parsed: parseBotCommand(command), offset, limit, confirm };
  } catch (error) {
    throw new BotError(error instanceof Error ? error.message : "请输入 /help 查看可用指令。");
  }
}

// Read shared history without adopting running work, consuming wait results or loading reports into the reply.
function target({ runId, taskId }: Target) {
  const run = inspectRun(runId);
  const task = run?.tasks.find((t) => t.id === taskId);
  if (!run || !task) throw new BotError("没有找到这个会话，请核对完整的运行号和任务号。", 404);
  const row = botRow(run, task);
  const local = !run.cleaned && !task.cloud && !task.auditFor && !run.study;
  const canStop = local && ["queued", "preparing", "running", "finishing"].includes(task.state) &&
    !task.cancelRequested;
  const canRetry = local && botRetryable(run, task);
  const revision = JSON.stringify([
    run.createdAt,
    run.owner,
    run.baseSha,
    run.repo,
    run.permissionMode,
    task.state,
    task.queuedAt,
    task.attempts.length,
    task.attempts.at(-1)?.startedAt,
    task.finishedAt,
    task.engine,
    task.model,
    task.effort,
    task.sandbox,
    task.panelSettingsRevision,
    task.headSha,
    canStop,
    canRetry,
  ]);
  return { task, row, canStop, canRetry, revision };
}

function showSession(id: Target, writable: boolean) {
  const { task, row, canStop, canRetry } = target(id);
  const attempts = task.attempts.slice(-10).reverse().map((a) => ({
    n: a.n,
    startedAt: a.startedAt,
    endedAt: a.endedAt,
    engine: a.engine ?? task.engine,
    model: a.model ?? a.requestedModel ?? "",
    effort: a.observedEffort ?? a.requestedEffort ?? "",
    modelReported: !!a.model,
    effortReported: !!a.observedEffort,
  }));
  // Only use fixed classifications here. Some general panel advice quotes worker output or file paths.
  const advice = explainTask(task, row.engine);
  const guidance = advice &&
      [
        "quiet",
        "timeout",
        "interrupted",
        "quota",
        "login",
        "model",
        "network",
        "missing",
        "report",
        "review",
        "setup",
        "snapshot",
        "budget",
        "killed",
      ].includes(advice.code)
    ? advice.zh.what + "。" + (row.cleaned ? "" : advice.zh.next)
    : "";
  const hints = [
    guidance,
    row.cleaned ? "已归档，只能查看。" : "",
    task.verifyResult ? task.verifyResult.ok ? "验证通过。" : "验证未通过。" : "",
    task.cancelRequested ? "已请求停止。" : "",
    task.outOfScope?.length ? "有超出范围的改动，请先复核。" : "",
    row.bucket === "attention" && !canRetry ? "请在原宿主检查依赖、工作区和重试条件。" : "",
    task.attempts.length > 10 ? "仅显示最近 10 次尝试。" : "",
  ];
  return {
    kind: "show",
    message: [id.runId + "/" + id.taskId, ...hints].filter(Boolean).join(" "),
    items: [row],
    detail: { canStop: writable && canStop, canRetry: writable && canRetry, attempts },
  };
}

type BotReply = Partial<ReturnType<typeof botIndex>> & {
  kind: string;
  message: string;
  offset?: number;
  limit?: number;
  detail?: ReturnType<typeof showSession>["detail"];
  preview?: { token: string; expiresAt: number };
};

export async function sessionBot(raw: unknown, client: string, trusted = true): Promise<BotReply> {
  const { command, parsed, offset, limit, confirm } = options(raw);
  const writable = trusted && !workerDepth();
  if (parsed.kind !== "retry" && parsed.kind !== "stop") {
    if (confirm !== undefined) throw stale();
    if (parsed.kind === "help") return { kind: "help", message: help };
    if (parsed.kind === "show") return showSession(parsed, writable);
    const query = parsed.kind === "run" ? parsed.runId : "query" in parsed ? parsed.query : "";
    const page = botIndex(knownRuns(), parsed.kind, query, offset, limit);
    const c = page.counts;
    const message = parsed.kind === "summary"
      ? `共 ${c.total} 个会话，进行中 ${c.active}，待处理 ${c.attention}，已完成 ${c.done}，已归档 ${c.archived}。`
      : page.total
      ? `找到 ${page.total} 个会话。`
      : "没有匹配的会话。";
    return { kind: parsed.kind, message, offset, limit, ...page };
  }

  if (!writable) throw new BotError("请从主控或插件打开的面板操作。", 403);
  const now = Date.now();
  for (const [id, ticket] of pending) if (ticket.expiresAt <= now) pending.delete(id);
  const retry = parsed.kind === "retry";
  const key = parsed.runId + "/" + parsed.taskId;
  if (confirm === undefined) {
    const t = target(parsed);
    if (retry ? !t.canRetry : !t.canStop) {
      throw new BotError("无法对该会话执行此操作。请检查任务状态，或在原宿主处理。", 409);
    }
    if (pending.size >= 128) throw new BotError("待确认操作过多，请稍后再试。", 429);
    const token = crypto.randomUUID();
    const expiresAt = now + 60_000;
    pending.set(token, { client, command, revision: t.revision, expiresAt });
    const message = retry
      ? `重试 ${key}，将使用 ${t.task.engine} · ${
        t.task.model || "默认模型"
      } · ${t.task.effort}，可能产生费用。请核对重试要求。`
      : `停止 ${key}？已完成的改动会保留，依赖它的任务可能受影响。`;
    return { kind: "preview", message, preview: { token, expiresAt } };
  }

  const ticket = pending.get(confirm);
  if (!ticket || ticket.client !== client || ticket.command !== command) throw stale();
  const guard = () => {
    if (ticket.expiresAt <= Date.now() || target(parsed).revision !== ticket.revision) throw stale();
  };
  try {
    // Serialize confirmations across independent servers sharing the same run.
    const dir = join(STATE_HOME, "runs", parsed.runId);
    if (!exists(dir)) throw stale();
    using lock = Deno.openSync(join(dir, ".bot.lock"), { create: true, read: true, write: true, mode: 0o600 });
    if (typeof lock.tryLockSync !== "function") throw new BotError("停止和重试需要 Deno 2.7 或更新版本。", 409);
    if (!lock.tryLockSync(true)) throw new BotError("其他窗口正在处理这次运行，请稍后再试。", 409);
    pending.delete(confirm);
    guard();
    if (retry) {
      await retryFromPanel(parsed.runId, parsed.taskId, parsed.feedback, undefined, guard);
      return { kind: "retry", message: key + " 已重新排队。" };
    }
    const result = await stopFromPanel(parsed.runId, parsed.taskId, guard);
    if (!result.stopped.includes(parsed.taskId)) throw stale();
    return { kind: "stop", message: key + " 已请求停止，请在详情中核对状态。" };
  } catch (error) {
    if (error instanceof BotError) throw error;
    throw new BotError("操作未能确认。请刷新状态，并在原宿主检查额度、依赖或重试限制。", 409);
  }
}
