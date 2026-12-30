// StepFun Step Code. Both modes use the local Step login or STEP_API_KEY.
// https://platform.stepfun.ai/docs/en/step-code/reference/cli
import type { EngineSpec } from "./engines.ts";
import type { Task } from "./harness.ts";
import { list, object } from "./rpc.ts";
import { tokenCount } from "./usage.ts";
import { HOME, isExecutableFile, IS_WIN, join, redact } from "./util.ts";

export const stepfunEngines: EngineSpec[] = [
  {
    id: "stepfun", label: "StepFun Step Code", kind: "generic", bin: "step", binEnv: "DS_WORKERS_STEPFUN",
    promptDelivery: "stdin", eventFormat: "stepfun", prefixArgs: ["--mode", "json"],
    cwdFlag: "--cwd", modelFlag: "--model", resumeFlag: "--session", effortFlag: "--thinking",
    effortMap: { none: "off", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", ultra: "max" },
    notes: "Step Code JSON stream. Use step login or STEP_API_KEY. Model ID or provider/id. File tools only.",
  },
  {
    id: "stepfun-acp", label: "StepFun Step Code (ACP)", kind: "acp", bin: "step",
    binEnv: "DS_WORKERS_STEPFUN_ACP", binEnvFallback: "DS_WORKERS_STEPFUN",
    prefixArgs: ["--mode", "acp"], promptDelivery: "stdin", eventFormat: "plain", permissionPolicy: "deny",
    notes: "Step Code ACP v1. Requires a CLI supporting --mode acp. Permission requests are denied.",
  },
];

// Smallstep's unrelated certificate CLI is also named step. Do not send a prompt
// or provider credentials to a generic PATH match. Custom installs can opt in.
export function findStepfun(spec: EngineSpec): string | null {
  for (const key of [spec.binEnv, spec.binEnvFallback]) {
    const override = key && Deno.env.get(key)?.trim();
    if (override) return override;
  }
  const binary = IS_WIN ? "step.exe" : "step";
  const paths = (Deno.env.get("PATH") ?? "").split(IS_WIN ? ";" : ":");
  for (const dir of [
    Deno.env.get("STEP_INSTALL_DIR")?.trim(),
    join(HOME, ".stepcode", "bin"),
    join(HOME, ".local", "stepcode", "bin"),
    ...paths.filter((path) => /(?:^|[\\/])\.?step-?code(?:[\\/]|$)/i.test(path)),
  ]) {
    if (dir && isExecutableFile(join(dir, binary))) return join(dir, binary);
  }
  return null;
}

export function stepfunWorkerArgs(readOnly: boolean): string[] {
  return [
    "--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-update-check",
    "--tools", readOnly ? "read,grep,find,ls" : "read,grep,find,ls,edit,write",
    "--non-interactive-approval", "deny",
    // An allowlist alone exposes these tools but still blocks every write.
    ...(readOnly ? [] : ["--tool-override", "edit=allow", "--tool-override", "write=allow"]),
  ];
}

export function stepfunWorkerEnv(): Record<string, string> {
  const env: Record<string, string> = { DS_WORKERS_NESTED: "off" };
  for (const key of ["STEP_API_KEY", "STEP_BASE_URL"]) {
    const value = Deno.env.get(key);
    if (value) env[key] = value;
  }
  return env;
}

// Step Code 0.3.x advertises ACP model values as JSON [provider, model]
// tuples. Keep opaque IDs intact and never guess between two providers.
export function stepfunAcpModel(requested: string, advertised: string[]): string {
  if (advertised.includes(requested)) return requested;
  const matches = advertised.filter((v) => {
    try {
      const pair: unknown = JSON.parse(v);
      return Array.isArray(pair) && pair.length === 2 && pair.every((x) => typeof x === "string") &&
        (pair[1] === requested || pair.join("/") === requested);
    } catch {
      return false;
    }
  });
  if (matches.length > 1) throw new Error("Ambiguous Step Code model. Use provider/id or the exact ACP model value.");
  return matches[0] ?? requested;
}

// https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/json.md
// Only message_end is a durable assistant message. Live deltas and older
// agent_end.messages arrays would duplicate usage or expose tool results.
export function stepfunParser(t: Pick<Task, "progress" | "sessionId">, a: Task["attempts"][number]) {
  let finalText = "";
  function reset() {
    finalText = "";
    a.isError = true;
    a.subtype = "missing Step Code result";
    a.resultText = "No final assistant response. Check step login status and the worker stderr.";
  }
  reset();
  return (line: string) => {
    let event;
    try {
      event = object(JSON.parse(line));
    } catch {
      return;
    }
    switch (event.type) {
      case "session":
        // --session also accepts filesystem paths. Only accept opaque IDs.
        if (typeof event.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(event.id)) {
          a.sessionId = t.sessionId = event.id;
        }
        break;
      case "agent_start":
        reset();
        break;
      case "tool_execution_start":
        t.progress.tools++;
        t.progress.last = typeof event.toolName === "string" ? event.toolName.slice(0, 100) : "tool";
        break;
      case "message_end": {
        const m = object(event.message);
        if (m.role !== "assistant") return;
        reset();
        a.turns = ++t.progress.turns;
        if (typeof m.model === "string") a.model = m.model;
        if (m.usage) {
          const u = object(m.usage);
          const total = a.usage ??= { input: 0, cacheRead: 0, output: 0 };
          total.input += tokenCount(u.input) + tokenCount(u.cacheRead) + tokenCount(u.cacheWrite);
          total.cacheRead += tokenCount(u.cacheRead);
          total.output += tokenCount(u.output);
        }
        const content = list(m.content);
        if (m.stopReason !== "stop" || m.incomplete || content.some((part) => part.type === "toolCall")) {
          a.subtype = typeof m.stopReason === "string" && m.stopReason !== "stop" ? m.stopReason : "incomplete";
          if (typeof m.errorMessage === "string") a.resultText = redact(m.errorMessage).slice(-2000);
          break;
        }
        finalText = content.flatMap((p) => p.type === "text" && typeof p.text === "string" ? [p.text] : [])
          .join("\n").trim().slice(-2_000_000);
        t.progress.lastText = finalText.slice(-240);
        break;
      }
      case "agent_end":
        if (event.willRetry === true) {
          reset();
        } else if (finalText) {
          a.resultText = finalText;
          a.isError = false;
          a.subtype = "stop";
        }
        break;
      default:
        return;
    }
    t.progress.at = Date.now();
  };
}
