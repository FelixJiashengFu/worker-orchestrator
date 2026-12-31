// ACP v1 client. The worker owns its filesystem and terminal; this client
// advertises neither capability. Only explicit, local presets may approve tools.
import { isAbsolute } from "node:path";
import { type EngineSpec, qoderWorkerArgs, qoderWorkerEnv, requireEngineBinary, workerDepth } from "./engines.ts";
import { list, object, type Peer, type Row, RpcError, withPeer } from "./rpc.ts";
import { cleanEnv, sandboxOn } from "./util.ts";
import { stepfunAcpModel, stepfunWorkerArgs, stepfunWorkerEnv } from "./stepfun.ts";

interface Input {
  spec: EngineSpec;
  cwd: string;
  session?: string;
  model: string;
  effort: string;
  prompt: string;
  reportOnly: boolean;
  sandbox?: string;
  permissionMode: string;
  signal: AbortSignal;
  sessionStarted: (id: string) => void;
  configured: (model: string | undefined, effort: string | undefined) => void;
  progress: (kind: "text" | "tool" | "permission", text: string) => void;
}

function optionValues(option: Row): string[] {
  return list(option.options).flatMap((item) =>
    typeof item.value === "string" ? [item.value] : list(item.options).map((v) => String(v.value))
  );
}

async function configure(peer: Peer, sessionId: string, info: Row, input: Input) {
  let options = list(info.configOptions);
  const select = async (option: Row, value: string) => {
    if (option.currentValue === value) return;
    if (typeof option.id !== "string" || !optionValues(option).includes(value)) {
      throw new Error("Requested ACP setting is not advertised by the worker");
    }
    const r = await peer.request("session/set_config_option", { sessionId, configId: option.id, value });
    options = list(r.configOptions);
    if (!options.some((x) => x.id === option.id && x.currentValue === value)) {
      throw new Error("ACP worker did not confirm the selected configuration");
    }
  };
  const model = options.find((v) => v.category === "model" || v.id === "model");
  const legacy = object(info.models);
  let observed = model?.currentValue ?? legacy.currentModelId;
  if (input.model) {
    if (model) {
      await select(model, input.spec.id === "stepfun-acp" ? stepfunAcpModel(input.model, optionValues(model)) : input.model);
    } else if (observed !== input.model) {
      if (!list(legacy.availableModels).some((v) => v.modelId === input.model)) {
        throw new Error("ACP worker does not advertise the requested model. Omit model for its default.");
      }
      await peer.request("session/set_model", { sessionId, modelId: input.model });
    }
    observed = input.model;
  }
  const effort = options.find((v) =>
    v.category === "thought_level" ||
    ["reasoning_effort", "effort", "thought_level"].includes(String(v.id))
  );
  const level = input.spec.effortMap?.[input.effort] ?? input.effort;
  if (effort && optionValues(effort).includes(level)) await select(effort, level);
  const selected = options.find((v) => v.id === effort?.id)?.currentValue;
  return {
    model: typeof observed === "string" ? observed : undefined,
    observedEffort: typeof selected === "string" ? selected : undefined,
  };
}

// Only the operator can select an overlay. A task cannot supply a path or a plugin bundle.
export function acpArgs(spec: EngineSpec, flags: string[]) {
  const args = [...(spec.prefixArgs ?? [])];
  if (spec.id === "dsh-acp") {
    const patch = Deno.env.get("DS_WORKERS_DSH_ACP_PATCH")?.trim();
    if (patch) {
      let valid = false;
      try { valid = isAbsolute(patch) && Deno.statSync(patch).isFile; } catch { /* unavailable */ }
      if (!valid) throw new Error("DS_WORKERS_DSH_ACP_PATCH must name a readable local file by absolute path.");
      args.push("--patch", patch);
    }
  }
  return [...args, ...flags];
}

export async function runAcp(input: Input) {
  const { spec, signal, cwd } = input;
  const flags = sandboxOn(input.permissionMode, input.sandbox) || input.reportOnly
    ? spec.sandboxOnArgs
    : spec.sandboxOffArgs;
  const workerFlags = spec.id === "qoder-acp" ? qoderWorkerArgs(input.reportOnly)
    : spec.id === "stepfun-acp" ? stepfunWorkerArgs(input.reportOnly) : flags ?? [];
  let sessionId = "";
  let live = false;
  let text = "";
  let interrupted = false; // a tool ran since the last text, so what follows is a new message
  let denied = 0;
  const env: Record<string, string> = {
    ...cleanEnv(),
    ...(spec.id === "qoder-acp" ? qoderWorkerEnv() : {}),
    ...(spec.id === "stepfun-acp" ? stepfunWorkerEnv() : {}),
    DS_WORKERS_NESTED: "off",
    DS_WORKERS_DEPTH: String(workerDepth() + 1),
  };
  if (spec.id === "kimi-acp" && Deno.env.get("KIMI_CODE_API_KEY")) {
    env.KIMI_CODE_API_KEY = Deno.env.get("KIMI_CODE_API_KEY")!;
  }
  if (spec.id === "minimax-acp") {
    const key = Deno.env.get("MINIMAX_API_KEY") || Deno.env.get("DS_WORKERS_MINIMAX_KEY");
    if (key) env.MINIMAX_API_KEY = key;
  }
  return await withPeer({
    cmd: requireEngineBinary(spec),
    args: acpArgs(spec, workerFlags),
    cwd,
    env,
    signal,
    cancel: (peer) => live ? peer.notify("session/cancel", { sessionId }) : undefined,
    incoming(method, p) {
      if (method !== "session/request_permission") return;
      if (signal.aborted || !live || p.sessionId !== sessionId) return { outcome: { outcome: "cancelled" } };
      const allow = !input.reportOnly &&
        spec.permissionPolicy === "allow-once";
      const option = list(p.options).find((x) => x.kind === (allow ? "allow_once" : "reject_once"));
      if (!allow || typeof option?.optionId !== "string") {
        denied++;
        input.progress("permission", "Permission declined");
      }
      return {
        outcome: typeof option?.optionId === "string"
          ? { outcome: "selected", optionId: option.optionId }
          : { outcome: "cancelled" },
      };
    },
    event(method, p) {
      // Loading a session may replay all previous turns. Never include them in review evidence.
      if (!live || method !== "session/update" || p.sessionId !== sessionId) return;
      const update = object(p.update);
      const content = object(update.content);
      if (
        update.sessionUpdate === "agent_message_chunk" && content.type === "text" && typeof content.text === "string"
      ) {
        if (content.text.length + text.length > 2_000_000) throw new Error("ACP report too large");
        if (interrupted && text && !text.endsWith("\n") && !content.text.startsWith("\n")) text += "\n\n";
        interrupted = false;
        text += content.text;
        input.progress("text", text.slice(-240));
      } else if (update.sessionUpdate === "tool_call") {
        interrupted = true;
        input.progress("tool", String(update.title ?? update.kind ?? "tool").slice(0, 120));
      }
    },
  }, async (peer) => {
    const init = await peer.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "worker-orchestrator", version: "1" },
    });
    if (init.protocolVersion !== 1) throw new Error("Incompatible ACP protocol version. Expected v1.");
    const capabilities = object(init.agentCapabilities);
    const base = { cwd, mcpServers: [] };
    let info: Row | undefined;
    if (input.session && capabilities.loadSession === true) {
      try {
        sessionId = input.session;
        info = await peer.request("session/load", { ...base, sessionId });
      } catch (e) {
        // The agent has forgotten this session. The prompt carries the whole assignment, so start over.
        if (!(e instanceof RpcError)) throw e;
        info = undefined;
      }
    }
    const resume = info !== undefined;
    if (!info) {
      info = await peer.request("session/new", base);
      if (
        typeof info.sessionId !== "string" || !info.sessionId || info.sessionId.length > 512 ||
        /\p{Cc}/u.test(info.sessionId)
      ) throw new Error("Invalid ACP session id");
      sessionId = info.sessionId;
    }
    input.sessionStarted(sessionId);
    const settings = await configure(peer, sessionId, info, input);
    input.configured(settings.model, settings.observedEffort);
    live = true;
    const result = await peer.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: input.prompt }],
    });
    live = false;
    const usage = object(result.usage);
    const tokens = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    const consumed = tokens(usage.inputTokens) && tokens(usage.outputTokens)
      ? {
        input: Number(usage.inputTokens),
        output: Number(usage.outputTokens),
        cacheRead: tokens(usage.cachedReadTokens) ? Number(usage.cachedReadTokens) : 0,
      }
      : undefined;
    const stop =
      ["end_turn", "cancelled", "max_tokens", "max_turn_requests", "refusal"].includes(String(result.stopReason))
        ? String(result.stopReason)
        : "invalid_stop_reason";
    return { sessionId, ...settings, usage: consumed, text, stop, denied, resumed: resume };
  });
}
