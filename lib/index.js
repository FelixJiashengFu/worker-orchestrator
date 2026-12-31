// DeepSeek Harness host plugin. It mounts DSH's own MCP client on the bundled harness server
// (server/main.ts, run with Deno; its tools appear as mcp__harness__*) and a filesystem skill
// provider for skills/deliver. The server and skill are the same files the Claude Code plugin uses;
// workers run on per-task engines (dsh when installed, or claude, muse, codex, gemini, opencode,
// zcode, kimi, qoder, minimax or a custom engine where present), and engines may mix within one run.
//
// It also owns "parallel delivery mode", the composer toggle next to the input bar (lib/client.js):
// a per-session on/off state kept as a plugin record in the session log, read by clients through
// the `parallel-workers` projection, switched with `/parallel on|off`, and, while on, a system
// prompt section that tells the agent to fan large tasks out through the deliver skill.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import z from "@deepseek-ai/schemastery";
import * as mcpClient from "@deepseek-ai/dsh-mcp-client";
import * as skillFilesystem from "@deepseek-ai/dsh-skill-filesystem";
// DSH 0.3 moved the plugin record helpers to @deepseek-ai/dsh-session-store.
// Probe both packages dynamically so hosts on 0.2.x (session only), 0.3.x (moved),
// or future releases that remove dsh-session all load cleanly.
async function loadSessionHelpers() {
  for (const spec of ["@deepseek-ai/dsh-session-store", "@deepseek-ai/dsh-session"]) {
    try {
      const mod = await import(spec);
      if (typeof mod.appendPluginRecord === "function" && typeof mod.pluginRecordOf === "function") {
        return { appendPluginRecord: mod.appendPluginRecord, pluginRecordOf: mod.pluginRecordOf };
      }
    } catch { /* try fallback package */ }
  }
  throw new Error(
    "dsh-parallel-workers: could not locate appendPluginRecord/pluginRecordOf in @deepseek-ai/dsh-session-store or @deepseek-ai/dsh-session.",
  );
}

const { appendPluginRecord, pluginRecordOf } = await loadSessionHelpers();

export const name = "dsh-parallel-workers";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const Config = z.object({
  deno: z.string().default("deno").description("Deno executable that runs the harness server (a full path if deno is not on PATH)."),
  toolCallTimeoutMinutes: z.number().min(1).default(62).description("Longest a harness tool call may block; wait can block for up to 60 minutes."),
  defaultEngine: z.string().default("auto").description("auto probes dsh, claude, muse, codex, gemini, opencode, zcode, kimi, qoder in that order; or any engine id from the registry including custom DS_WORKERS_CUSTOM_ENGINES ids. A per-call/per-task engine still wins."),
  defaultModel: z.string().default("").description("Worker model by default: empty = the selected engine's own default per engine (flash-class for DeepSeek engines, ember for muse, the registry defaultModel or the CLI config default for generic/minimax engines). Or flash/pro, spark/ember/wonder, a full model id, or a '<engine>:<model>' qualified id matching the engine. A per-task model still wins."),
  defaultEffort: z.string().default("").description("Reasoning effort tier by default: empty for max. Or none, minimal, low, medium, high, xhigh, max, ultra. A per-task effort still wins."),
});

/** Session-log record holding the toggle state: `{ active: boolean }`. */
export const MODE_RECORD = "plugin:parallel-workers/mode";
/** Projection key the composer toggle reads. */
export const PROJECTION_KEY = "parallel-workers";

/** Model-facing guidance while the toggle is on. */
export const POLICY = [
  "Use plan to check risks and ownership before dispatch. Inspect retrospective for repeated failures and change the approach. If acceptance is required, audit and verify the exact integration revision before landing.",
  "Parallel delivery mode is ON for this session (the user switched it on with the composer toggle).",
  "For a study, use harness-research. Start with sources, compose pattern research and plan. Use research for the workbench, paired assessment and reviewed reports. Use math for mathematical projects and attach proof notes to studies. Check authorization for public search and model turns.",
  "For a coding task in a git repository that splits into three or more independent parts, load the `deliver` skill and follow it: write the shared contracts first, then use the mcp__harness__* tools (compose, plan, dispatch, engines, quota, sessions, bot, inbox, wait, result, retry, insights, retrospective, lessons, compare, integrate, acceptance, land, cleanup) to run workers in parallel, review every result, and land the work as uncommitted changes.",
  "Use inbox to group agent chats and review a follow-up with the user. Never send a message until they approve its preview.",
  "Use bot for worker session queries including /archive. For /stop or /retry, present the preview to the user and confirm only after approval.",
  "For dependent work, use plan first and specify dependsOn. Use requireReview for independent review, then verify the combined result. Choose only authorized providers. Avoid redundant tasks.",
  "Any host or orchestrator can dispatch through these tools. Engines are per-task and may mix within one run, so choose each task's engine for its part (the engines tool lists what this machine can run).",
  "Workers that receive the harness tools may themselves dispatch sub-workers for sub-parts that split 3+ ways (depth-guarded nested dispatch); their results still come back through that worker for your review, so nested dispatch does not replace your own fan-out above.",
  "For small, tightly coupled or non-coding requests, work normally and say in one line why you did not fan out.",
].join("\n");

// Minimal schema objects for the projection registry: `parse` plus the Standard Schema interface.
function schema(label, check) {
  const fail = () => new Error(`dsh-parallel-workers: invalid ${label}`);
  return {
    parse(value) {
      if (!check(value)) throw fail();
      return value;
    },
    safeParse(value) {
      return check(value) ? { success: true, data: value } : { success: false, error: fail() };
    },
    "~standard": {
      version: 1,
      vendor: "dsh-parallel-workers",
      validate: (value) => (check(value) ? { value } : { issues: [{ message: `invalid ${label}` }] }),
    },
  };
}

const isMode = (value) => value !== null && typeof value === "object" && typeof value.active === "boolean";

export const projection = {
  key: PROJECTION_KEY,
  stateVersion: 1,
  stateSchema: schema("parallel-workers state", isMode),
  init: () => ({ active: false }),
  apply: (state, event) => {
    const record = pluginRecordOf(event);
    if (record?.type !== MODE_RECORD || !isMode(record.data) || record.data.active === state.active) return state;
    return { active: record.data.active };
  },
  wire: {
    viewSchema: schema("parallel-workers view", isMode),
    view: (state) => ({ active: state.active }),
  },
};

// DSH may start without the shell's PATH tweaks, so look in the usual install places too.
function resolveDeno(configured) {
  if (configured !== "deno") return configured;
  const exe = process.platform === "win32" ? "deno.exe" : "deno";
  const candidates = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, exe));
  candidates.push(join(homedir(), ".deno", "bin", exe));
  // GUI apps inherit a minimal PATH (no Homebrew on macOS), so check the usual install spots too.
  if (process.platform === "darwin") candidates.push(join("/opt/homebrew/bin", exe), join("/usr/local/bin", exe), join(homedir(), ".local", "bin", exe));
  if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", exe));
  return candidates.find((p) => existsSync(p)) ?? configured;
}

function applyParallelMode(ctx) {
  ctx.inject(["systemPrompt", "sessionProjections"], (modeCtx) => {
    const isActive = (session) => modeCtx.sessionProjections.stateOf(session, PROJECTION_KEY)?.active === true;
    modeCtx.sessionProjections.register(projection);
    modeCtx.systemPrompt.section({
      name: "parallel-workers:policy",
      // After first-party guidance (below 10200, where the deployment persona suffix sits).
      order: 10100,
      text: (context) => (context.agent !== undefined && isActive(context.agent.session) ? POLICY : ""),
    });
    modeCtx.inject(["commands"], (commandCtx) => {
      commandCtx.commands.register({
        definitionId: "dsh-parallel-workers",
        name: "parallel",
        description: "Turn parallel delivery mode (multi-engine workers) on or off",
        input: { hint: "[on|off]" },
        handler: ({ agent, rawInput }) => {
          const arg = rawInput.trim().toLowerCase();
          if (arg !== "" && arg !== "on" && arg !== "off") return { kind: "error", text: "Use /parallel on or /parallel off." };
          const target = arg === "" ? !isActive(agent.session) : arg === "on";
          if (target === isActive(agent.session)) {
            return { kind: "success", text: target ? "Parallel delivery mode is already on." : "Parallel delivery mode is already off." };
          }
          appendPluginRecord(agent.session, MODE_RECORD, { active: target });
          return {
            kind: "success",
            text: target
              ? "Parallel delivery mode on: large splittable tasks go to parallel workers on per-task engines (engines may mix in one run). Use /parallel off to leave."
              : "Parallel delivery mode off.",
          };
        },
      });
    });
  });
}

export function apply(ctx, config) {
  // dsh-mcp-client drops ambient *KEY*/*TOKEN* and DSH_* variables from the child environment;
  // pass the keys of the engines we launch on explicitly (for DeepSeek the server also falls back to
  // the Windows user registry). Each engine receives only its own key.
  const env = { DENO_NO_UPDATE_CHECK: "1" };
  for (const name of ["DEEPSEEK_API_KEY", "MINIMAX_API_KEY", "KIMI_CODE_API_KEY", "QODER_PERSONAL_ACCESS_TOKEN", "QODER_SERVICE_ACCOUNT_KEY", "STEP_API_KEY", "STEP_BASE_URL"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  if (process.env.DS_WORKERS_CLOUD === "on") {
    for (const name of ["CURSOR_API_KEY", "DEVIN_API_KEY", "DEVIN_ORG_ID"]) {
      if (process.env[name]) env[name] = process.env[name];
    }
  }
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && (name.startsWith("DS_WORKERS_") || name === "CLAUDE_CODE_GIT_BASH_PATH")) {
      env[name] = value;
    }
  }
  // User-chosen worker defaults from the Plugins page, passed through as the server's env defaults.
  if (config.defaultEngine && config.defaultEngine !== "auto") env.DS_WORKERS_ENGINE = config.defaultEngine;
  if (config.defaultModel) env.DS_WORKERS_MODEL = config.defaultModel;
  if (config.defaultEffort) env.DS_WORKERS_EFFORT = config.defaultEffort;
  ctx.plugin(mcpClient, {
    serverName: "harness",
    transport: "stdio",
    command: resolveDeno(config.deno),
    args: ["run", "-A", "--no-config", "--quiet", join(root, "server", "main.ts")],
    env,
    cwd: homedir(),
    toolCallTimeoutMs: config.toolCallTimeoutMinutes * 60_000,
  });
  ctx.plugin(skillFilesystem, {
    providerName: "parallel-workers",
    includeDefaultRoots: false,
    customSkillDirs: [join(root, "skills")],
    watch: false,
  });
  applyParallelMode(ctx);
}
