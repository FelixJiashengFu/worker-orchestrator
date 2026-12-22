// Mathematics is one workbench feature and one MCP tool. The full preset
// catalogs are discovered lazily, avoiding collisions and per-turn overhead.
import { workerDepth } from "./engines.ts";
import {
  closeEngine,
  engineAlive,
  invokeMath,
  revision,
} from "./math-engine.ts";
import { object, type Row } from "./rpc.ts";
import { join, Mutex, STATE_HOME } from "./util.ts";

const presets = ["v2", "v3", "v4", "v5", "vmu", "vmu-member"];
const packs = [
  "institute-min",
  "research-core",
  "v3",
  "v3-core",
  "v5r",
  "example-data",
];
const actions = [
  "doctor",
  "list",
  "create",
  "open",
  "catalog",
  "status",
  "events",
  "report",
  "files",
  "read",
  "attach",
  "budget",
  "start",
  "pause",
  "resume",
  "step",
  "call",
  "command",
  "result",
  "close",
];
const confirmed = new Set([
  "budget",
  "start",
  "pause",
  "resume",
  "step",
  "call",
  "command",
  "close",
]);
const str = { type: "string" };
const uint = { type: "integer", minimum: 0 };
export const mathTool = {
  name: "math",
  description:
    "Built-in mathematics projects. Doctor and list inspect readiness. Create with a problem and preset, open with a project id. Both start with zero model turns. Discover exact tools via catalog. Budget adds explicitly authorized Codex turns. Confirm start, pause, resume, VMU step, call, command and close separately. Never resubmit a pending job. Use result. Attach returns a text input for a study. A vote is not a proof.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { ...str, enum: actions },
      id: { ...str, description: "Managed project id from create or list." },
      preset: { ...str, enum: presets },
      problem: {
        ...str,
        description:
          "Mathematical question, assumptions and goal. Do not include secrets.",
      },
      parallel: { type: "integer", minimum: 1, maximum: 32 },
      packs: {
        type: "array",
        items: { ...str, enum: packs },
        uniqueItems: true,
      },
      model: { ...str, description: "Optional configured Codex model." },
      effort: str,
      provider: str,
      timeoutMs: { ...uint, minimum: 1000, maximum: 86400000 },
      query: str,
      tool: str,
      args: { type: "object", additionalProperties: true },
      guidance: { type: "boolean" },
      line: str,
      turns: { type: "integer", minimum: 1, maximum: 10000 },
      confirm: {
        type: "boolean",
        description: "Explicit authorization for this action and any costs.",
      },
      after: uint,
      waitMs: { ...uint, maximum: 25000 },
      offset: uint,
      job: str,
      file: {
        ...str,
        description:
          "Relative artifact from files. Use with read or attach to select a specific proof or note.",
      },
    },
  },
};
interface Project {
  id: string;
  preset: string;
  problem: string;
  createdAt: string;
  parallel: number;
  packs?: string[];
  model?: string;
  effort?: string;
  provider?: string;
  timeoutMs?: number;
}
interface Live {
  project: Project;
  session: string;
  info: Row;
}
const home = join(STATE_HOME, "mathematics");
const live = new Map<string, Live>();
const mutations = new Mutex();
const idPattern = /^math-[a-f0-9]{16}$/;
const root = (p: Project) => join(home, p.id);
const member = (p: Project) => p.preset === "vmu-member";
const prefix = (p: Project) =>
  p.preset === "v4"
    ? "vibe_v4_"
    : p.preset === "v5"
    ? "vibe_v5_"
    : p.preset.startsWith("vmu")
    ? !member(p) && p.packs?.includes("v5r") ? "vibe_v5_" : "vibe_vmu_"
    : "vibe_math_";

export function mathActive() {
  return engineAlive() && live.size > 0;
}
export async function shutdownMath() {
  await mutations.run(async () => {
    const jobs = [...live.values()].map((p) =>
      invokeMath("close", { session: p.session })
    );
    live.clear();
    await Promise.allSettled(jobs);
    await closeEngine();
  });
}

function options(a: Row) {
  const preset = a.preset ?? "v3",
    problem = a.problem,
    parallel = a.parallel ?? 3;
  if (typeof preset !== "string" || !presets.includes(preset)) {
    throw new Error("Unknown math preset");
  }
  if (
    typeof problem !== "string" || !problem.trim() || problem.length > 16000 ||
    problem.includes("\0")
  ) throw new Error("Enter a math problem of 1..16000 characters");
  if (
    typeof parallel !== "number" || !Number.isInteger(parallel) ||
    parallel < 1 || parallel > 32
  ) throw new Error("parallel must be 1..32");
  const selected = a.packs ?? (preset.startsWith("vmu") ? ["v5r"] : undefined);
  if (
    selected !== undefined &&
    (!preset.startsWith("vmu") || !Array.isArray(selected) ||
      new Set(selected).size !== selected.length ||
      selected.some((k) => !packs.includes(k)))
  ) {
    throw new Error("Choose distinct built-in packs for a VMU seat");
  }
  const config: Pick<Project, "model" | "effort" | "provider" | "timeoutMs"> =
    {};
  for (const key of ["model", "effort", "provider"] as const) {
    const v = a[key];
    if (v === undefined) continue;
    if (
      typeof v !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9./_:-]{0,127}$/.test(v)
    ) throw new Error("Invalid " + key);
    config[key] = v;
  }
  if (a.timeoutMs !== undefined) {
    if (
      typeof a.timeoutMs !== "number" || !Number.isInteger(a.timeoutMs) ||
      a.timeoutMs < 1000 || a.timeoutMs > 86400000
    ) throw new Error("Invalid member timeout");
    config.timeoutMs = a.timeoutMs;
  }
  return {
    preset,
    problem: problem.trim(),
    parallel,
    packs: selected,
    ...config,
  };
}

async function saved(id: unknown): Promise<Project> {
  if (typeof id !== "string" || !idPattern.test(id)) {
    throw new Error("Invalid math project id");
  }
  const folder = join(home, id), path = join(folder, "project.json");
  if (
    !(await Deno.lstat(folder)).isDirectory || !(await Deno.lstat(path)).isFile
  ) throw new Error("Expected a local math project");
  const data = object(JSON.parse(await Deno.readTextFile(path)));
  return { ...options(data), id, createdAt: String(data.createdAt) };
}

async function projects() {
  const result = [];
  try {
    for await (const entry of Deno.readDir(home)) {
      if (!entry.isDirectory || !idPattern.test(entry.name)) continue;
      try {
        const p = await saved(entry.name);
        result.push({
          id: p.id,
          preset: p.preset,
          problem: p.problem.slice(0, 120),
          createdAt: p.createdAt,
          open: live.has(p.id),
        });
      } catch {
        /* Ignore incomplete entries rather than blocking other projects. */
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return {
    projects: result.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

// A call can either return a job (no re-submission) or a sequence of pages.
// Fetch the rest by offset without repeating a mutating tool.
async function read(session: string, result: Row): Promise<Row> {
  if (
    typeof result.job !== "string" || typeof result.text !== "string" ||
    typeof result.total !== "number"
  ) return result;
  if (result.total > 2_000_000) return result;
  let page = result, content = result.text;
  while (typeof page.next === "number") {
    if (page.next !== content.length || page.next >= result.total) {
      throw new Error("Invalid math result cursor");
    }
    page = await invokeMath("result", {
      session,
      job: result.job,
      offset: page.next,
    });
    if (typeof page.text !== "string" || !page.text) {
      throw new Error("Missing math result page");
    }
    content += page.text;
  }
  if (content.length !== result.total) {
    throw new Error("Incomplete math result");
  }
  if (result.isError) throw new Error(content.slice(0, 800));
  const data = JSON.parse(content);
  return object(data) === data ? data : { value: data };
}

async function call(l: Live, tool: string, args: unknown = {}) {
  const session = l.session;
  return read(session, await invokeMath("call", { session, tool, args }));
}
async function setup(l: Live) {
  const p = l.project;
  const start = async (tool: string, args: Row) => {
    let r = await call(l, tool, args);
    if (r.pending) {
      r = await read(
        l.session,
        await invokeMath("result", {
          session: l.session,
          job: r.job,
          waitMs: 25000,
        }),
      );
    }
    if (r.pending) {
      throw new Error(
        "Initialization pending for " + p.id + ", job " + r.job +
          ". Use result.",
      );
    }
  };
  const family = prefix(p);
  if (family === "vibe_math_") {
    await start(family + "new_project", { name: "proof" });
    await start(family + "add_problem", { id: "q1", description: p.problem });
  } else if (family !== "vibe_vmu_") {
    await start(family + "configure", { project: "proof", problem: p.problem });
  }
}

async function open(p: Project, create: boolean): Promise<Row> {
  if (live.has(p.id)) return live.get(p.id)!.info;
  const base = await invokeMath("open", {
    workspace: root(p),
    preset: p.preset,
    parallel: p.parallel,
    maxTurns: 0,
    model: p.model,
    provider: p.provider,
    effort: p.effort,
    timeoutMs: p.timeoutMs,
    packs: p.packs,
    ...(p.preset.startsWith("vmu")
      ? { settings: { "vmu.turn.objective": p.problem } }
      : {}),
  });
  const info = { ...base, id: p.id, problem: p.problem, revision, packs: p.packs };
  const l = { project: p, session: String(base.session), info };
  live.set(p.id, l);
  if (create) {
    try {
      await setup(l);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("Initialization pending")) {
        live.delete(p.id);
        await invokeMath("close", { session: l.session }).catch(() => {});
      }
      throw new Error("Inspect math project " + p.id + " before retrying. " + msg);
    }
  }
  return info;
}

// Select only regular, non-hidden artifacts under this project's research
// directories. The member seat cannot use the coordinator's file browser.
async function artifacts(p: Project) {
  if (member(p)) {
    throw new Error("The member seat cannot browse institute artifacts.");
  }
  const files: string[] = [];
  const pending = ["VibeMath", "vmu"];
  let visited = 0;
  while (pending.length && files.length < 1000 && visited < 5000) {
    const dir = pending.pop()!;
    const path = join(root(p), dir);
    try {
      if (!(await Deno.lstat(path)).isDirectory) continue;
      for await (const entry of Deno.readDir(path)) {
        if (++visited > 5000 || files.length >= 1000) break;
        if (
          entry.name.startsWith(".") || entry.isSymlink ||
          /[\\:\p{Cc}]/u.test(entry.name)
        ) continue;
        const rel = dir + "/" + entry.name;
        if (entry.isDirectory && rel.split("/").length < 14) pending.push(rel);
        else if (entry.isFile && /\.(md|tex|lean|txt|json|csv)$/i.test(rel)) {
          files.push(rel);
        }
      }
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
  return {
    files: files.sort(),
    truncated: files.length >= 1000 || visited >= 5000,
  };
}
async function readArtifact(p: Project, file: unknown) {
  if (typeof file !== "string" || !(await artifacts(p)).files.includes(file)) {
    throw new Error("Select a math file from files");
  }
  const base = await Deno.realPath(root(p));
  const path = join(base, file);
  const st = await Deno.lstat(path);
  if (
    !st.isFile || st.size > 512 * 1024 || (st.nlink ?? 1) > 1 ||
    await Deno.realPath(path) !== path
  ) throw new Error("Choose a regular math file up to 512 KiB");
  const data = await Deno.readTextFile(path);
  if (data.includes("\0")) throw new Error("Choose a text file");
  return { file, text: data };
}
async function report(l: Live) {
  const p = l.project;
  return await call(l, prefix(p) + "report");
}

async function operate(a: Row): Promise<Row> {
  if (!engineAlive()) live.clear();
  const action = String(a.action);
  if (action === "doctor") return { ...await invokeMath("doctor"), revision };
  if (action === "list") return await projects();
  if (action === "create") {
    const config = options(a);
    // Fail before creating a project if the bundled runtime cannot start.
    await invokeMath("doctor");
    const id = "math-" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const p: Project = { ...config, id, createdAt: new Date().toISOString() };
    await Deno.mkdir(home, { recursive: true, mode: 0o700 });
    await Deno.mkdir(root(p), { mode: 0o700 });
    await Deno.writeTextFile(
      join(root(p), "project.json"),
      JSON.stringify(p, null, 2),
      { createNew: true, mode: 0o600 },
    );
    return open(p, true);
  }
  if (action === "open") return open(await saved(a.id), false);
  const l = live.get(String(a.id));
  if (!l) {
    throw new Error(
      "Open this math project first. Reopening a closed project starts with zero turns.",
    );
  }
  const { project: p, session } = l;
  const family = prefix(p);
  if (
    member(p) &&
    ["budget", "start", "resume", "pause", "step", "command"].includes(action)
  ) {
    throw new Error(
      "The restricted member seat cannot control the institute or launch members.",
    );
  }
  switch (action) {
    case "close":
      try {
        return await invokeMath("close", { session });
      } finally {
        live.delete(p.id);
      }
    case "events":
      return read(
        session,
        await invokeMath("events", {
          session,
          after: a.after,
          waitMs: a.waitMs,
        }),
      );
    case "result": {
      const r = await invokeMath("result", {
        session,
        job: a.job,
        offset: a.offset,
        waitMs: a.waitMs,
      });
      return a.offset ? r : read(session, r);
    }
    case "catalog":
      return read(
        session,
        await invokeMath("catalog", {
          session,
          tool: a.tool,
          query: a.query,
          offset: a.offset,
          guidance: a.guidance,
        }),
      );
    case "budget":
      return await invokeMath("budget", { session, turns: a.turns });
    case "call": {
      if (typeof a.tool !== "string") {
        throw new Error("Select a tool from catalog");
      }
      return call(l, a.tool, a.args);
    }
    case "command":
      return read(
        session,
        await invokeMath("command", { session, line: a.line }),
      );
    case "status":
      return call(
        l,
        (p.preset.startsWith("vmu") ? "vibe_vmu_" : family) + "status",
      );
    case "report":
      return report(l);
    case "files":
      return await artifacts(p);
    case "read":
      return await readArtifact(p, a.file);
    case "attach": {
      const r: Row = a.file === undefined
        ? await report(l)
        : await readArtifact(p, a.file);
      if (r.pending || r.job) return r;
      const body = typeof r.text === "string"
        ? r.file + "\n\n" + r.text
        : typeof r.report === "string"
        ? r.report
        : JSON.stringify(r, null, 2);
      const content = [
        "# 数学研究记录",
        p.problem,
        "项目 " + p.id + " · " + p.preset + " · " + new Date().toISOString(),
        "下列内容是待核对的研究记录。成员共识、数值检验、形式验证和原命题的证明应分别说明。",
        body.replaceAll(root(p), ".").replaceAll(
          root(p).replaceAll("\\", "/"),
          ".",
        ).replaceAll(JSON.stringify(root(p)).slice(1, -1), "."),
      ].join("\n\n");
      if (new TextEncoder().encode(content).length > 1_000_000) {
        throw new Error("Select a smaller report excerpt for study input");
      }
      return { name: p.id + ".md", kind: "paper", text: content };
    }
    case "step":
      if (p.preset !== "vmu") {
        throw new Error("Step requires the VMU coordinator");
      }
      return call(l, "vibe_vmu_turn", { op: "step" });
    case "start":
      if (family === "vibe_vmu_") {
        throw new Error("Use catalog to configure this pack, then step");
      }
      return call(
        l,
        family + "start",
        p.preset === "v4"
          ? { residentCount: 2 }
          : family === "vibe_v5_"
          ? { researcherCount: 2, academician: true }
          : {},
      );
    case "pause":
    case "resume":
      if (family === "vibe_vmu_") {
        return call(l, "vibe_vmu_control", { action });
      }
      return call(l, family + action, { reason: "Coordinator request" });
    default:
      throw new Error("Unknown mathematics action");
  }
}

export async function math(a: Row): Promise<Row> {
  if (workerDepth()) {
    throw new Error("Only a coordinator can access mathematics projects");
  }
  if (typeof a.action !== "string" || !actions.includes(a.action)) {
    throw new Error("Invalid math action");
  }
  if (
    Object.keys(a).some((k) =>
      !Object.hasOwn(mathTool.inputSchema.properties, k)
    )
  ) {
    throw new Error(
      "Unexpected math field. Workspaces and execution policy are managed by the host.",
    );
  }
  if (confirmed.has(a.action) && a.confirm !== true) {
    throw new Error(
      "This math action requires confirm: true and authorization",
    );
  }
  // Polling an event cursor must never hold up pause, cancellation or shutdown.
  if (a.action === "events" || a.action === "result") return await operate(a);
  return await mutations.run(() => operate(a));
}
