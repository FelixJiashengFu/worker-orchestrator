// https://antigravity.google/docs/cli/headless/
// https://antigravity.google/docs/ide/extensions/acp/
import type { EngineSpec } from "./engines.ts";
import type { Task } from "./harness.ts";
import { object } from "./rpc.ts";
import { tokenCount } from "./usage.ts";
import { redact } from "./util.ts";

export const ANTIGRAVITY_ENGINES: EngineSpec[] = [
  {
    id: "antigravity", label: "Antigravity CLI", kind: "generic",
    bin: "agy", binEnv: "DS_WORKERS_ANTIGRAVITY", qualifiedAliases: ["agy"],
    promptDelivery: "stdin", eventFormat: "plain",
    prefixArgs: ["--input-format", "stream-json", "--disable-slash-commands"],
    jsonFlag: "--output-format", jsonFlagValue: "stream-json",
    modelFlag: "--model", resumeFlag: "--conversation",
    sandboxOnArgs: ["--sandbox"],
    notes: "agy stream-json. Sign in with agy login. Use agy models for model slugs. File tools only, checks run on the host.",
  },
  {
    id: "antigravity-acp", label: "Antigravity CLI (ACP)", kind: "acp",
    bin: "agy", binEnv: "DS_WORKERS_ANTIGRAVITY_ACP", binEnvFallback: "DS_WORKERS_ANTIGRAVITY",
    promptDelivery: "stdin", eventFormat: "plain", permissionPolicy: "deny",
    prefixArgs: ["acp", "--include-default-customizations=false", "--disable-telemetry"],
    sandboxOnArgs: ["--sandbox"],
    notes: "agy acp (CLI 1.5+). No client-side terminal or filesystem. Permission requests are declined.",
  },
];

// https://antigravity.google/docs/permissions/?tab=cli
// Rules apply to this invocation only. Headless approvals can otherwise follow the
// user's interactive Auto mode and re-enter an already running harness through MCP.
export function agyWorkerArgs(readOnly: boolean): string[] {
  const deny = ["mcp(*)", "command(*)", "unsandboxed(*)", "read_url(*)", "execute_url(*)"];
  if (readOnly) deny.push("write_file(*)");
  return [
    "--mode", readOnly ? "plan" : "accept-edits",
    "--settings", JSON.stringify({ allowNonWorkspaceAccess: false, permissions: { deny } }),
  ];
}

export function agyInput(content: string): string {
  return JSON.stringify({ event: "user", message: { content } }) + "\n";
}

type Attempt = Task["attempts"][number];

// An agy result contains the response for this turn and totals for the whole
// conversation. Do not add a previous attempt or each text delta a second time.
export function agyParser(t: Pick<Task, "progress" | "attempts" | "sessionId">, a: Attempt, resume: boolean) {
  a.isError = true;
  a.subtype = "missing Antigravity result";
  const previous = t.sessionId;
  const tools = new Set<number>();
  let ended = false;
  return (line: string) => {
    if (ended) return;
    let value: unknown;
    try { value = JSON.parse(line); } catch { return; }
    const e = object(value);
    if (typeof e.event !== "string") return;
    const payload = object(e[e.event]);
    const id = payload.conversation_id ?? e.conversation_id;
    if (typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) t.sessionId = a.sessionId = id;
    const progress = t.progress;
    progress.at = Date.now();
    if (e.event === "init") {
      if (typeof payload.model === "string") a.model = payload.model;
    } else if (e.event === "step_update") {
      if (payload.step_type === "tool") {
        if (typeof payload.step_index === "number" && !tools.has(payload.step_index)) {
          tools.add(payload.step_index);
          progress.tools++;
        }
        if (typeof payload.tool_name === "string") progress.last = payload.tool_name.slice(0, 120);
      } else if (payload.step_type === "agent_response" && typeof payload.text_delta === "string") {
        progress.lastText = ((progress.lastText ?? "") + payload.text_delta).slice(-240);
      }
    } else if (e.event === "result") {
      ended = true;
      a.subtype = typeof payload.status === "string" ? payload.status : "INVALID";
      a.isError = a.subtype !== "SUCCESS" || !!payload.error || typeof payload.response !== "string";
      a.resultText = typeof payload.error === "string" && payload.error
        ? redact(payload.error)
        : typeof payload.response === "string" ? payload.response : "";
      a.resumed = resume && !!previous && previous === a.sessionId;
      const prior = a.resumed ? t.attempts.filter((p) => p !== a && p.sessionId === previous) : [];
      const delta = (current: unknown, get: (attempt: Attempt) => number | undefined) =>
        Math.max(0, tokenCount(current) - prior.reduce((n, p) => n + tokenCount(get(p)), 0));
      a.turns = progress.turns = delta(payload.num_turns, (p) => p.turns);
      const u = object(payload.usage);
      if (u.input_tokens !== undefined || u.output_tokens !== undefined) {
        a.usage = {
          input: delta(u.input_tokens, (p) => p.usage?.input),
          output: delta(u.output_tokens, (p) => p.usage?.output),
          cacheRead: delta(u.cache_read_tokens, (p) => p.usage?.cacheRead),
        };
      }
    }
  };
}
