// Worker engine registry — the shared contract that lets ANY host orchestrate and ANY
// coding-agent CLI work. The scheduler (harness.ts) launches each task with that task's own
// engine (tasks may mix engines in one run); this file owns the catalog and the pure logic
// around it: binary discovery, model-spec resolution, effort mapping, custom-engine parsing,
// and the nesting-depth guard that lets a worker dispatch sub-workers of its own.
//
// Built-in engines:
//   legacy native launchers (bespoke launch/parse code in harness.ts):
//     dsh     DeepSeek Harness headless (DeepSeek models)
//     claude  Claude Code CLI pointed at DeepSeek's Anthropic-compatible API
//     muse    Muse Code (muse exec, Meta models, machine sign-in)
//   declarative generic CLIs (launched from the spec below, tolerant event parsers):
//     codex     OpenAI Codex CLI          (codex exec --json)
//     gemini    Google Gemini CLI         (gemini -p ... -o stream-json)
//     opencode  OpenCode                  (opencode run)
//     qoder     Qoder CLI                 (qoder --print --output-format stream-json)
//     zcode     Z.ai ZCode                (zcode -p ... --cwd ... --mode edit)
//     kimi      Moonshot Kimi Code CLI    (kimi -p ..., best-effort flags)
//   Claude-API engines (Claude Code binary + a provider's Anthropic-compatible endpoint,
//   the same trick the deepseek claude engine uses):
//     minimax   MiniMax (api.minimax.io/anthropic, MINIMAX_API_KEY)
//
// Users can register more engines without code: DS_WORKERS_CUSTOM_ENGINES holds a JSON array
// of EngineSpec objects (kind "generic", "acp" or "claude-api"), or a path to a .json file holding
// one. Only flags the built-ins are confident about are passed; unknown capabilities are
// omitted (and noted) rather than guessed, because a wrong flag kills a headless worker.
//
// Nesting: a worker launched by claude-family/codex engines receives this same MCP server
// (see harness.ts) and may dispatch its own workers, up to DS_WORKERS_MAX_DEPTH (default 3;
// DS_WORKERS_DEPTH carries the current depth, DS_WORKERS_NESTED=off disables injection).

import { isAbsolute } from "node:path";
import { ANTIGRAVITY_ENGINES } from "./antigravity.ts";
import { findStepfun, stepfunEngines } from "./stepfun.ts";
import { cleanEnv, EFFORT_TIERS, exists, findClaudeOpt, findDsh, findOnPath, HOME, IS_WIN, isExecutableFile, join, resolveWorkerModel, type Engine } from "./util.ts";

export type EngineKind = "dsh" | "claude" | "muse" | "claude-api" | "generic" | "acp" | "cloud";

/** How the task prompt reaches the worker process. */
export type PromptDelivery = "stdin" | "arg" | "prompt-arg" | "prompt-file";

export type EventFormat = "claude" | "dsh" | "muse" | "codex" | "gemini" | "opencode" | "stepfun" | "plain";

export interface EngineSpec {
  id: string;
  label: string;
  kind: EngineKind;
  /** ACP only. Reject permission prompts unless a trusted local spec opts into one-time grants. */
  permissionPolicy?: "deny" | "allow-once";
  eventFormat: EventFormat;
  promptDelivery: PromptDelivery;
  /** Binary base name for discovery on PATH (generic / claude-api kinds). */
  bin?: string;
  /** Env var that overrides the binary path, e.g. DS_WORKERS_CODEX. */
  binEnv?: string;
  /** Fallback binary env (claude-api engines share the Claude Code binary). */
  binEnvFallback?: string;
  /** Leading subcommand args, e.g. ["exec"] for codex, ["run"] for opencode. */
  prefixArgs?: string[];
  /** Flag whose value is the prompt (prompt-arg delivery), e.g. "-p". */
  promptFlag?: string;
  /** Value flag naming the worktree directory, e.g. "-C" (codex) or "--cwd" (zcode). */
  cwdFlag?: string;
  /** Value flag for the model id, e.g. "--model" / "-m". Omit when unknown: the CLI default applies. */
  modelFlag?: string;
  /** Config key for reasoning effort (codex: -c model_reasoning_effort=<v>). */
  effortConfigKey?: string;
  /** Value flag for the effort tier, e.g. "--effort". Mutually exclusive with effortConfigKey. */
  effortFlag?: string;
  /** Tier -> the CLI's own value. Unmapped tiers fall back to effortMap.default, else the flag is omitted. */
  effortMap?: Partial<Record<string, string>>;
  /** Flag asking for machine-readable events, e.g. "--json". */
  jsonFlag?: string;
  /** Value for jsonFlag when it takes one (gemini: --output-format stream-json). */
  jsonFlagValue?: string;
  /** Extra args appended to every launch, e.g. gemini "--skip-trust". */
  alwaysArgs?: string[];
  /** Full arg tokens when the sandbox is ON (codex -s workspace-write -a never; zcode --mode edit). */
  sandboxOnArgs?: string[];
  /** Full arg tokens when the sandbox is OFF (gemini --approval-mode yolo; codex -s danger-full-access). */
  sandboxOffArgs?: string[];
  /** Resume flag taking the session id as its value (gemini --resume <id|latest>). */
  resumeFlag?: string;
  /** Resume arg template; "{session}" is replaced with the session id (codex exec resume). */
  resumeArgs?: string[];
  /** Model used when none is requested. Empty/undefined = the CLI's own configured default. */
  defaultModel?: string;
  /** Case-insensitive alias -> model id. */
  modelAliases?: Record<string, string>;
  /** Extra accepted "<prefix>:<model>" qualifiers besides the engine id itself. */
  qualifiedAliases?: string[];
  // claude-api kind only:
  /** Env var overriding the provider base URL. */
  baseUrlEnv?: string;
  /** Provider Anthropic-compatible base URL used when baseUrlEnv is unset. */
  defaultBaseUrl?: string;
  /** Env vars that may hold the provider key, in priority order. */
  keyEnvs?: string[];
  /** Human-readable key name for error messages. */
  keyLabel?: string;
  notes?: string;
  custom?: boolean;
}

function acp(id: string, bin: string, ...prefixArgs: string[]): EngineSpec {
  return {
    id: id + "-acp", label: id + " (ACP)", kind: "acp", bin, prefixArgs,
    binEnv: "DS_WORKERS_" + id.toUpperCase() + "_ACP",
    eventFormat: "plain", promptDelivery: "stdin",
    notes: "ACP v1, external CLI login and sandbox. Permission requests are declined.",
  };
}

export const BUILTIN_ENGINES: EngineSpec[] = [
  { id: "cursor-cloud", label: "Cursor Cloud v1", kind: "cloud", eventFormat: "plain", promptDelivery: "stdin",
    notes: "Remote repository only. Requires DS_WORKERS_CLOUD=on, CURSOR_API_KEY and per-task authorization. Billable." },
  { id: "devin-cloud", label: "Devin Cloud v3", kind: "cloud", eventFormat: "plain", promptDelivery: "stdin",
    notes: "Remote repository only. Requires DS_WORKERS_CLOUD=on, DEVIN_API_KEY, DEVIN_ORG_ID and per-task authorization. Billable." },
  acp("claude", "claude-agent-acp"),
  acp("opencode", "opencode", "acp"),
  { ...acp("qoder", "qodercli", "--acp"), label: "Qoder CLI (ACP)", binEnvFallback: "DS_WORKERS_QODER" },
  acp("kimi", "kimi", "acp"),
  acp("cursor", "cursor-agent", "acp"),
  acp("devin", "devin", "acp"),
  acp("zcode", "zcode-acp-server"),
  acp("minimax", "mcode", "acp"),
  acp("dsh", "dsh", "--profile", "acp"),
  acp("muse", "muse", "acp"),
  acp("grok", "grok", "--no-auto-update", "agent", "--no-leader", "stdio"),
  ...ANTIGRAVITY_ENGINES,
  ...stepfunEngines,
  {
    id: "dsh",
    label: "DSH (DeepSeek Harness)",
    kind: "dsh",
    eventFormat: "dsh",
    promptDelivery: "stdin",
    notes: "DeepSeek Harness headless; the default when DSH is installed.",
  },
  {
    id: "claude",
    label: "Claude Code CLI (DeepSeek)",
    kind: "claude",
    eventFormat: "claude",
    promptDelivery: "stdin",
    notes: "Claude Code CLI pointed at DeepSeek's Anthropic-compatible API. Models: flash/pro or deepseek-*.",
  },
  {
    id: "muse",
    label: "Muse Code",
    kind: "muse",
    eventFormat: "muse",
    promptDelivery: "prompt-file",
    notes: "Muse Code (muse exec) on the machine's Muse sign-in. Models: spark/ember/wonder or muse-*.",
  },
  {
    id: "codex",
    label: "Codex CLI",
    kind: "generic",
    eventFormat: "codex",
    promptDelivery: "arg",
    bin: "codex",
    binEnv: "DS_WORKERS_CODEX",
    prefixArgs: ["-a", "never", "exec"],
    cwdFlag: "-C",
    modelFlag: "-m",
    effortConfigKey: "model_reasoning_effort",
    effortMap: { none: "minimal", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh", ultra: "xhigh" },
    jsonFlag: "--json",
    sandboxOnArgs: ["-s", "workspace-write", "--skip-git-repo-check"],
    sandboxOffArgs: ["-s", "danger-full-access", "--skip-git-repo-check"],
    resumeFlag: "resume",
    qualifiedAliases: ["openai"],
    notes: "OpenAI Codex CLI, codex exec --json. Model is passed through (e.g. gpt-5-codex); empty uses your codex config default.",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    kind: "generic",
    eventFormat: "gemini",
    promptDelivery: "prompt-arg",
    promptFlag: "-p",
    bin: "gemini",
    binEnv: "DS_WORKERS_GEMINI",
    modelFlag: "-m",
    jsonFlag: "--output-format",
    jsonFlagValue: "stream-json",
    alwaysArgs: ["--skip-trust"],
    sandboxOnArgs: ["--approval-mode", "auto_edit"],
    sandboxOffArgs: ["--approval-mode", "yolo"],
    resumeFlag: "--resume",
    qualifiedAliases: ["google"],
    notes: "Google Gemini CLI in -p (headless) mode; the effort tier has no CLI flag and is ignored.",
  },
  {
    id: "opencode",
    label: "OpenCode",
    kind: "generic",
    eventFormat: "opencode",
    promptDelivery: "arg",
    bin: "opencode",
    binEnv: "DS_WORKERS_OPENCODE",
    prefixArgs: ["run"],
    modelFlag: "-m",
    notes: "OpenCode run. Model must be provider/model (e.g. anthropic/claude-sonnet-4-5, moonshot/kimi-k2, minimax/minimax-m2). Output is parsed tolerantly as plain text (the JSON event flag differs between versions).",
  },
  {
    id: "qoder",
    label: "Qoder CLI",
    kind: "generic",
    eventFormat: "claude",
    promptDelivery: "stdin",
    bin: "qodercli",
    binEnv: "DS_WORKERS_QODER",
    prefixArgs: ["--print"],
    jsonFlag: "--output-format",
    jsonFlagValue: "stream-json",
    cwdFlag: "--cwd",
    modelFlag: "--model",
    resumeFlag: "--resume",
    notes: "Qoder CLI headless. Run qoder login first. Uses the CLI model unless specified. File tools only, no shell or nested MCP.",
  },
  {
    id: "zcode",
    label: "ZCode (Z.ai)",
    kind: "generic",
    eventFormat: "plain",
    promptDelivery: "prompt-arg",
    promptFlag: "-p",
    bin: "zcode",
    binEnv: "DS_WORKERS_ZCODE",
    cwdFlag: "--cwd",
    sandboxOnArgs: ["--mode", "edit"],
    notes: "Z.ai ZCode one-shot mode (zcode -p <prompt> --cwd <worktree>). No model/effort flag is passed: ZCode uses its configured GLM model (flagless -p runs default to its auto-approve mode, --mode edit pins edits).",
  },
  {
    id: "kimi",
    label: "Kimi Code CLI",
    kind: "generic",
    eventFormat: "plain",
    promptDelivery: "prompt-arg",
    promptFlag: "-p",
    bin: "kimi",
    binEnv: "DS_WORKERS_KIMI",
    qualifiedAliases: ["moonshot"],
    notes: "Moonshot Kimi Code CLI (kimi -p <prompt>, best-effort: flags vary by version; no model flag is passed by default — override with a custom engine spec if yours differs).",
  },
  {
    id: "minimax",
    label: "MiniMax (via Claude Code CLI)",
    kind: "claude-api",
    eventFormat: "claude",
    promptDelivery: "stdin",
    bin: "claude",
    binEnv: "DS_WORKERS_MINIMAX_BIN",
    binEnvFallback: "DS_WORKERS_CLAUDE",
    defaultModel: "MiniMax-M2.5",
    modelAliases: { m2: "MiniMax-M2", "m2.1": "MiniMax-M2.1", "m2.5": "MiniMax-M2.5" },
    baseUrlEnv: "DS_WORKERS_MINIMAX_BASE_URL",
    defaultBaseUrl: "https://api.minimax.io/anthropic",
    keyEnvs: ["MINIMAX_API_KEY", "DS_WORKERS_MINIMAX_KEY"],
    keyLabel: "MINIMAX_API_KEY",
    qualifiedAliases: ["minimax"],
    notes: "MiniMax models through the Claude Code binary against MiniMax's Anthropic-compatible endpoint (the mmx CLI is a multimodal tool, not a coding agent, so it cannot take coding tasks). Set MINIMAX_API_KEY; override the endpoint with DS_WORKERS_MINIMAX_BASE_URL.",
  },
];

const ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;

function parseCustomRaw(raw: string): { text: string; key: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) return { text: trimmed, key: trimmed };
  // Otherwise treat the value as a path to a JSON file holding an array (or one spec).
  const st = Deno.statSync(trimmed);
  const text = Deno.readTextFileSync(trimmed);
  return { text, key: `${trimmed}:${st.mtime?.getTime() ?? 0}:${st.size}` };
}

const VALID_FORMATS = new Set<EventFormat>(["claude", "dsh", "muse", "codex", "gemini", "opencode", "stepfun", "plain"]);

function validateCustomSpec(value: unknown, index: number): EngineSpec {
  const bad = (why: string): never => {
    throw new Error("DS_WORKERS_CUSTOM_ENGINES entry " + index + ": " + why);
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) bad("expected an object");
  const s: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  const id = typeof s.id === "string" ? s.id : "";
  if (!ID_RE.test(id)) bad("bad id '" + String(s.id) + "' (use lowercase letters, digits, - and _, max 40)");
  if (BUILTIN_ENGINES.some((b) => b.id === id)) bad("id '" + id + "' collides with a built-in engine; pick another id");
  if (s.kind !== "generic" && s.kind !== "claude-api" && s.kind !== "acp") bad('kind must be "generic", "acp" or "claude-api"');
  for (const key of ["prefixArgs", "alwaysArgs", "sandboxOnArgs", "sandboxOffArgs", "resumeArgs"]) {
    const args = s[key];
    if (args !== undefined && (!Array.isArray(args) || args.some((v) => typeof v !== "string"))) bad(key + " must be a string array");
  }
  if (s.kind === "acp") {
    if (s.permissionPolicy !== undefined && s.permissionPolicy !== "deny" && s.permissionPolicy !== "allow-once") bad("invalid ACP permissionPolicy");
    s.promptDelivery = "stdin";
    s.eventFormat = "plain";
  }
  if (s.eventFormat !== undefined && !VALID_FORMATS.has(s.eventFormat as EventFormat)) {
    bad("invalid eventFormat '" + String(s.eventFormat) + "'");
  }
  const deliveries = ["stdin", "arg", "prompt-arg", "prompt-file"];
  if (typeof s.promptDelivery !== "string" || !deliveries.includes(s.promptDelivery)) {
    bad("promptDelivery must be one of " + deliveries.join(", "));
  }
  if (s.promptDelivery === "prompt-arg" && typeof s.promptFlag !== "string") bad("prompt-arg delivery needs a promptFlag");
  if (typeof s.label !== "string" || !s.label.trim()) bad("label is required");
  if (typeof s.bin !== "string" || !s.bin.trim()) bad("bin is required");
  return { ...(s as unknown as EngineSpec), id, custom: true };
}

let customCache: { key: string; specs: EngineSpec[] } | null = null;

/** Custom engines from DS_WORKERS_CUSTOM_ENGINES (JSON array/object, or a path to a .json file). */
export function customEngines(): EngineSpec[] {
  const raw = Deno.env.get("DS_WORKERS_CUSTOM_ENGINES") ?? "";
  if (!raw.trim()) return [];
  const trimmed = raw.trim();
  let cacheKey = trimmed;
  let rawText: string | undefined;
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
    try {
      const loaded = parseCustomRaw(trimmed);
      cacheKey = loaded.key;
      rawText = loaded.text;
    } catch (e) {
      throw new Error("DS_WORKERS_CUSTOM_ENGINES is not valid JSON and not a readable file: " + (e as Error).message);
    }
  }
  if (customCache && customCache.key === cacheKey) return customCache.specs;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText ?? trimmed);
  } catch (e) {
    throw new Error("DS_WORKERS_CUSTOM_ENGINES is not valid JSON and not a readable file: " + (e as Error).message);
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const specs = list.map((v, i) => validateCustomSpec(v, i));
  const seen = new Set<string>();
  for (const s of specs) {
    if (seen.has(s.id)) throw new Error("DS_WORKERS_CUSTOM_ENGINES: duplicate id '" + s.id + "'");
    seen.add(s.id);
  }
  customCache = { key: cacheKey, specs };
  return specs;
}

export function allEngines(): EngineSpec[] {
  const model = Deno.env.get("DS_WORKERS_QODER_MODEL")?.trim();
  const presets = model
    ? BUILTIN_ENGINES.map((s) => s.id === "qoder" || s.id === "qoder-acp" ? { ...s, defaultModel: model } : s)
    : BUILTIN_ENGINES;
  return [...presets, ...customEngines()];
}

export function getEngine(id: string): EngineSpec | undefined {
  return allEngines().find((e) => e.id === id);
}

export function isKnownEngine(id: string): boolean {
  return getEngine(id) !== undefined;
}

export function knownEngineIds(): string[] {
  return allEngines().map((e) => e.id);
}

/** Model family for messages: legacy engines keep their two-family world, the rest are their own. */
export function familyOf(engine: Engine): "deepseek" | "muse" | "other" {
  if (engine === "muse") return "muse";
  if (engine === "dsh" || engine === "claude") return "deepseek";
  return "other";
}

/**
 * Resolve a model spec for any engine. Legacy engines (dsh/claude/muse) delegate to
 * util.resolveWorkerModel so their rules are unchanged. Generic and claude-api engines
 * accept: empty (engine default), an "<engine>:<model>" qualifier or a declared alias
 * qualifier, a spec.modelAliases hit (case-insensitive), or a pass-through model id.
 * A qualifier naming a different known engine/family is rejected rather than dropped.
 */
export function resolveEngineModel(engine: Engine, spec?: string): string {
  const def = getEngine(engine);
  if (!def) {
    throw new Error("Unknown engine '" + engine + "'. Known engines: " + knownEngineIds().join(", ") + " (or register a custom one with DS_WORKERS_CUSTOM_ENGINES).");
  }
  if (def.kind === "dsh" || def.kind === "claude" || def.kind === "muse") {
    return resolveWorkerModel(engine, spec);
  }
  const raw = (spec ?? "").trim();
  if (!raw) return def.defaultModel ?? "";
  let name = raw;
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const head = raw.slice(0, colon).toLowerCase();
    const qualifiers = [def.id, ...(def.qualifiedAliases ?? [])].map((q) => q.toLowerCase());
    if (qualifiers.includes(head)) {
      name = raw.slice(colon + 1).trim();
      if (!name) throw new Error("Model '" + raw + "' has nothing after the '" + head + ":' qualifier for engine '" + engine + "'.");
    } else if (head === "deepseek" || head === "dsh" || head === "claude" || head === "muse" || getEngine(head)) {
      throw new Error("Model '" + raw + "' targets engine '" + head + "', but engine '" + engine + "' runs its own models. Drop the qualifier or dispatch with engine '" + head + "'.");
    }
    // Otherwise the colon belongs to a provider/model id (e.g. opencode); keep it whole.
  }
  const aliases = def.modelAliases ?? {};
  const hit = aliases[name.toLowerCase()] ?? aliases[name];
  return hit ?? name;
}

/** The raw effort value for an engine, or null when the engine takes no effort flag for this tier. */
export function engineEffortValue(spec: EngineSpec, tier: string): string | null {
  if (!spec.effortMap && !spec.effortFlag && !spec.effortConfigKey) return null;
  if (spec.effortMap) {
    const v = spec.effortMap[tier] ?? spec.effortMap.default;
    return v ?? null;
  }
  return (EFFORT_TIERS as readonly string[]).includes(tier) ? tier : "max";
}

// Qoder IDE also installs a qoder launcher, even without a CLI. Prefer the stable
// native entry point when the Windows installer could not extend a long PATH.
function findQoder(spec: EngineSpec): string | null {
  for (const key of [spec.binEnv, spec.binEnvFallback, "QODER_CLI_BIN"]) {
    const configured = key && Deno.env.get(key)?.trim();
    if (configured) return configured;
  }
  const native = join(HOME, ".qoder", "bin", "qodercli", IS_WIN ? "qodercli.exe" : "qodercli");
  if (isExecutableFile(native)) return native;
  const cli = findOnPath("", "qodercli") ?? findOnPath("", "qoder");
  return IS_WIN && cli && /[\\/]Qoder IDE[\\/]bin[\\/]/i.test(cli) ? null : cli;
}

// https://docs.qoder.com/cli/cli-reference and https://docs.qoder.com/cli/mcp-reference
// A Qoder worker must never load the controlling Qoder session's harness.
export function qoderWorkerArgs(readOnly: boolean): string[] {
  return [
    "--strict-mcp-config", "--setting-sources", "user",
    "--permission-mode", readOnly ? "dont_ask" : "accept_edits",
    "--tools", readOnly ? "Read,Glob,Grep" : "Read,Glob,Grep,Edit,Write",
  ];
}

export function qoderWorkerEnv(): Record<string, string> {
  const env: Record<string, string> = { DS_WORKERS_NESTED: "off" };
  for (const key of ["QODER_PERSONAL_ACCESS_TOKEN", "QODER_SERVICE_ACCOUNT_KEY"]) {
    const value = Deno.env.get(key);
    if (value) env[key] = value;
  }
  return env;
}

/** Locate an engine's binary. Legacy kinds return null here (harness.ts uses findDsh/findClaude/findMuse). */
export function findEngineBinary(spec: EngineSpec): string | null {
  if (spec.id === "stepfun" || spec.id === "stepfun-acp") return findStepfun(spec);
  if (spec.id === "antigravity" || spec.id === "antigravity-acp") {
    const configured = (spec.id === "antigravity-acp" && Deno.env.get("DS_WORKERS_ANTIGRAVITY_ACP")?.trim()) ||
      Deno.env.get("DS_WORKERS_ANTIGRAVITY")?.trim();
    if (configured) return configured;
    const native = join(HOME, ".gemini", "bin", IS_WIN ? "agy.exe" : "agy");
    if (isExecutableFile(native)) return native;
  }
  if (spec.id === "qoder" || spec.id === "qoder-acp") return findQoder(spec);
  if (spec.kind === "dsh" || spec.kind === "muse") return null;
  if (spec.kind === "claude") return findClaudeOpt();
  const primary = spec.binEnv ? findOnPath(spec.binEnv, spec.bin ?? spec.id) : null;
  if (primary) return primary;
  if (spec.binEnvFallback) {
    const fb = findOnPath(spec.binEnvFallback, spec.bin ?? spec.id);
    if (fb) return fb;
  }
  if (spec.bin && isAbsolute(spec.bin)) return exists(spec.bin) ? spec.bin : null;
  return spec.bin ? findOnPath("", spec.bin) : null;
}

export function requireEngineBinary(spec: EngineSpec): string {
  const found = findEngineBinary(spec);
  if (found) return found;
  const envHint = spec.binEnv ? " or set " + spec.binEnv + " to its path" : "";
  throw new Error(spec.label + " CLI not found (looked for '" + (spec.bin ?? spec.id) + "')" + envHint + ". Install it, or dispatch with another engine.");
}

/** Provider key for a claude-api engine from its keyEnvs; throws with setup guidance when absent. */
export function claudeApiKey(spec: EngineSpec): string {
  for (const name of spec.keyEnvs ?? []) {
    const v = Deno.env.get(name)?.trim();
    if (v) return v;
  }
  const label = spec.keyLabel ?? (spec.keyEnvs?.[0] ?? "API key");
  throw new Error(spec.label + " needs " + label + " set (or one of: " + (spec.keyEnvs ?? []).join(", ") + ").");
}

/** Env for a claude-api worker: the claude engine's env shape, pointed at this provider. */
export function claudeApiEnv(spec: EngineSpec, model: string, key: string): Record<string, string> {
  const baseUrl = (spec.baseUrlEnv ? Deno.env.get(spec.baseUrlEnv)?.trim() : "") || spec.defaultBaseUrl || "";
  const env: Record<string, string> = {
    ...cleanEnv(),
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: key,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  if (model) {
    env.ANTHROPIC_MODEL = model;
    env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = model;
    env.CLAUDE_CODE_SUBAGENT_MODEL = model;
  }
  return env;
}

/** Default engine when the caller names none: probe in order, legacy engines first. */
export function pickDefaultEngine(): Engine {
  const env = Deno.env.get("DS_WORKERS_ENGINE")?.trim();
  if (env) return env;
  for (const id of ["dsh", "claude", "muse", "codex", "gemini", "opencode", "zcode", "kimi", "qoder"]) {
    const spec = getEngine(id);
    if (!spec) continue;
    if (spec.kind === "dsh") {
      if (findDsh()) return id;
    } else if (findEngineBinary(spec)) return id;
  }
  return "claude"; // historical install-claude error as last resort
}

// ---------- nesting (workers that dispatch workers) ----------

export function workerDepth(): number {
  const n = Number(Deno.env.get("DS_WORKERS_DEPTH") ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function maxWorkerDepth(): number {
  const n = Number(Deno.env.get("DS_WORKERS_MAX_DEPTH") ?? 3);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 3;
}

/** Whether this server process may hand the harness tools to its workers (depth + opt-out). */
export function nestedAllowed(): boolean {
  if (Deno.env.get("DS_WORKERS_NESTED")?.trim().toLowerCase() === "off") return false;
  return workerDepth() < maxWorkerDepth();
}

export interface PresentEngine extends EngineSpec {
  available: boolean;
  path?: string;
}

/** Catalog rows for the engines tool and panel defaults: spec + what this machine actually has. */
export function presentEngines(): PresentEngine[] {
  return allEngines().map((spec) => {
    let available = false;
    let path: string | undefined;
    try {
      if (spec.kind === "cloud") {
        available = workerDepth() === 0 && Deno.env.get("DS_WORKERS_CLOUD") === "on" &&
          (spec.id === "cursor-cloud" ? !!Deno.env.get("CURSOR_API_KEY") :
            !!Deno.env.get("DEVIN_API_KEY") && !!Deno.env.get("DEVIN_ORG_ID"));
      } else if (spec.kind === "dsh") {
        available = findDsh() !== null;
      } else if (spec.kind === "muse") {
        path = findOnPath("DS_WORKERS_MUSE", "muse") ?? undefined;
        available = path !== undefined;
      } else {
        path = findEngineBinary(spec) ?? undefined;
        available = path !== undefined;
      }
    } catch {
      available = false;
    }
    return { ...spec, available, ...(path ? { path } : {}) };
  });
}
