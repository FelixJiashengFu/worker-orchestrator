// A loopback interface for structured study inputs. It never accepts a repo
// path, CLI arguments, model flags, worker prompts or verification commands.
import { core } from "./core.ts";
import { math } from "./mathematics.ts";
import { getEngine, presentEngines, workerDepth } from "./engines.ts";
import { plainError } from "./explain.ts";
import * as H from "./harness.ts";
import { readJson } from "./http.ts";
import { analyzeTable } from "./measurements.ts";
import { object, type Row } from "./rpc.ts";
import { findSources } from "./sources.ts";
import { createStudy, studyInputs } from "./study.ts";
import { openPage, windowAvailable } from "./window.ts";

const headers = {
  "content-security-policy":
    "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers });
const error = (message: string, status: number) =>
  json({ error: message }, status);
const assets = new Map([
  ["/studio", ["./studio/index.html", "text/html"]],
  ["/studio/app.js", ["./studio/app.js", "text/javascript"]],
  ["/studio/cases.js", ["./studio/cases.js", "text/javascript"]],
  ["/studio/math.js", ["./studio/math.js", "text/javascript"]],
  ["/studio/studio.css", ["./studio/studio.css", "text/css"]],
  ["/studio/icon.svg", ["../icon.svg", "image/svg+xml"]],
]);

const isLocalStudyEngine = (id: unknown): id is string => {
  if (typeof id !== "string") return false;
  try {
    const spec = getEngine(id);
    return !!spec && spec.kind !== "cloud";
  } catch {
    return false;
  }
};
const cleanFields = [
  "goal",
  "hypothesis",
  "rounds",
  "lead",
  "reviewer",
  "maxTokens",
  "sources",
  "inputs",
  "table",
  "confirm",
];
const tickets = new Map<string, { batch: H.DispatchInput; expires: number }>();
const controlled = new Set<string>();
let launchSecret = "";
export function enableStudio() {
  if (workerDepth()) {
    throw new Error("Only the coordinator can open the workbench");
  }
  launchSecret ||= crypto.randomUUID();
  return "#session=" + launchSecret;
}
export function clearStudio() {
  launchSecret = "";
  controlled.clear();
  tickets.clear();
}

function preview(a: Row) {
  if (Object.keys(a).some((k) => !cleanFields.includes(k))) {
    throw new Error("Unsupported studio option");
  }
  const { goal, sources, files } = studyInputs(a);
  const lead = a.lead ?? "codex";
  const reviewer = a.reviewer ?? "muse";
  const rounds = a.rounds ?? 0;
  if (!isLocalStudyEngine(lead) || !isLocalStudyEngine(reviewer)) {
    throw new Error("Select a local study engine.");
  }
  if (
    typeof rounds !== "number" || !Number.isInteger(rounds) || rounds < 0 ||
    rounds > 3
  ) throw new Error("请选择开题或 1 至 3 轮实验。");
  if (rounds > 0 && !sources.length) {
    throw new Error("先选择一项资料或导入数据，再预览实验计划。");
  }
  const recipe = {
    pattern: "research",
    goal,
    workers: [{ engine: lead }, { engine: reviewer }],
    lead: { engine: lead },
    reviewers: rounds ? [{ engine: reviewer }] : [],
    study: { hypothesis: a.hypothesis, rounds, sources, table: a.table },
    maxTokens: a.maxTokens ?? 120000,
  };
  const batch = core<Omit<H.DispatchInput, "repo">>("compose", recipe);
  if (batch.study?.table) {
    const table = batch.study.table;
    const ref = sources[Number(table.source.slice(1)) - 1].ref;
    const csv = files.find((f) => ref === "repo:inputs/" + f.name)?.text;
    const benchmark = analyzeTable({ ...table, csv });
    if (benchmark.summary.rounds.length !== rounds) {
      throw new Error("请按导入表格的方案列数选择实验轮次。");
    }
  }
  return { batch, plan: H.plan(batch) };
}

const permitted = (req: Request) =>
  !!launchSecret && req.headers.get("X-Study-Session") === launchSecret;
const fresh = (secret: string) => secret && secret === launchSecret;

async function action(
  req: Request,
  name: string,
  a: Row,
  info: Deno.ServeHandlerInfo,
) {
  const privileged = permitted(req);
  if (name === "math") {
    if (
      !privileged || a.action === "command" ||
      (a.action === "create" && a.confirm !== true)
    ) {
      return error("请使用专用工作台链接，并确认新建数学课题。", 403);
    }
    return json(await math(a));
  }
  if (name === "info") {
    const choices = presentEngines().filter((e) => e.kind !== "cloud").map((
      { id, label, available },
    ) => ({ id, label, available }));
    return json({
      window: windowAvailable(),
      launch: privileged,
      engines: choices,
      studies: H.studyRuns().map((r) => ({
        ...r,
        controlled: privileged && controlled.has(r.id),
      })),
    });
  }
  if (name === "window") {
    const page = "studio" + (privileged ? "#session=" + launchSecret : "");
    const opened = openPage(new URL(req.url).origin + "/", page, "window");
    return opened ? json({ opened }) : error("窗口没有打开。可以继续用这个标签页。", 500);
  }
  if (name === "preview") return json(preview(a));
  if (name === "analyze") return json(analyzeTable(a));
  if (name === "sources") {
    const disconnect = new AbortController();
    info.completed.catch(() => disconnect.abort());
    return json(await findSources(a, AbortSignal.any([disconnect.signal, req.signal])));
  }
  if (name === "create") {
    if (a.confirm !== true) throw new Error("请确认创建本机研究目录。");
    const { batch, plan } = preview(a);
    const secret = launchSecret;
    const workspace = await createStudy(a);
    const request = { ...batch, repo: workspace.repo, base: workspace.head! };
    let ticket: string | undefined;
    if (privileged && fresh(secret)) {
      for (const [id, t] of tickets) {
        if (t.expires < Date.now()) tickets.delete(id);
      }
      if (tickets.size >= 32) tickets.delete(tickets.keys().next().value!);
      ticket = crypto.randomUUID();
      tickets.set(ticket, {
        batch: request,
        expires: Date.now() + 15 * 60_000,
      });
    }
    return json({ ...workspace, batch: request, plan, ticket });
  }
  if (name === "start") {
    if (!privileged || a.confirm !== true) {
      return error("需要从研究工作台启动，并明确同意调用模型。", 403);
    }
    const id = String(a.ticket);
    const prepared = tickets.get(id);
    tickets.delete(id);
    if (!prepared || prepared.expires < Date.now()) {
      throw new Error("本次计划已使用或已过期，请重新创建研究。");
    }
    const result = await H.dispatch(prepared.batch);
    const runId = result.match(/run (\S+);/)![1];
    controlled.add(runId);
    return json({ runId });
  }
  const runId = typeof a.runId === "string" ? a.runId : "";
  if (name === "status") return json(await H.studyStatus(runId));
  if (name === "report") return json(await H.studyReport(runId));
  if (name === "archive") {
    if (!privileged || typeof a.head !== "string" || a.confirm !== true) {
      return error("请在专用工作台确认导出原始资料。", 403);
    }
    const bytes = await H.studyArchive(runId, a.head);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...headers,
        "content-type": "application/zip",
        "content-disposition": "attachment; filename=study-" + runId + ".zip",
      },
    });
  }
  if (name === "cancel" || name === "retry" || name === "resume") {
    if (!privileged || !controlled.has(runId) || a.confirm !== true) {
      return error("只能在启动研究的工作台内确认此操作。", 403);
    }
    if (name === "cancel") return json({ message: await H.cancel({ runId }) });
    if (name === "resume") return json(await H.resumeStudy(runId, true));
    const status = await H.studyStatus(runId);
    const task = status.stages.find((t) => t.id === a.taskId);
    const hasEvidence = typeof a.evidence === "string" && !!a.evidence.trim();
    if (
      !task || typeof a.feedback !== "string" ||
      a.feedback.length > (hasEvidence ? 1600 : 2000) ||
      !a.feedback.trim()
    ) {
      throw new Error(
        hasEvidence
          ? "提供新证据时，修改要求需在 1600 字符以内。"
          : "请选择要重试的阶段，并说明修改要求。",
      );
    }
    const recovery = hasEvidence
      ? { evidence: String(a.evidence), change: a.feedback }
      : undefined;
    return json({
      message: await H.retry({
        runId,
        taskId: task.id,
        feedback: a.feedback,
        recovery,
        refreshInputs: status.stale.includes(task.id),
      }),
    });
  }
  return error("Unknown studio operation", 404);
}

export async function studioHandler(
  req: Request,
  url: URL,
  info: Deno.ServeHandlerInfo,
) {
  if (workerDepth()) return error("Unavailable to worker processes", 403);
  const asset = assets.get(url.pathname);
  if (req.method === "GET" && asset) {
    const [path, type] = asset;
    return new Response(await Deno.readFile(new URL(path, import.meta.url)), {
      headers: { ...headers, "content-type": type + "; charset=utf-8" },
    });
  }
  if (req.method !== "POST" || !url.pathname.startsWith("/studio/api/")) {
    return error("Not found", 404);
  }
  if (
    req.headers.get("origin") !== url.origin ||
    req.headers.get("X-Study-Request") !== "1" ||
    req.headers.get("host") !== url.host
  ) return error("Use the local study page", 403);
  if (
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json"
  ) return error("Expected JSON", 415);
  try {
    const data = await readJson(req.body, 2_500_000);
    if (object(data) !== data) throw new Error("Expected an object");
    return await action(
      req,
      url.pathname.slice("/studio/api/".length),
      object(data),
      info,
    );
  } catch (e) {
    return error(
      e instanceof Error ? plainError(e.message).slice(0, 600) : "请检查输入后重试。",
      400,
    );
  }
}
