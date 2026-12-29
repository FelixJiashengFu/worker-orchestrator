import { getEngine, knownEngineIds, requireEngineBinary } from "./engines.ts";
import { providerJson, readJson } from "./http.ts";
import { list, object, withPeer } from "./rpc.ts";
import { cleanEnv, deepseekKey, findMuse, killTree, workerCommand } from "./util.ts";

export interface QuotaWindow {
  label: string;
  remainingPercent: number;
  resetsAt?: string;
  bucket?: string;
}
interface Reading {
  status: "ok" | "exhausted" | "unknown";
  source: string;
  windows: QuotaWindow[];
  balances?: { currency: string; amount: string }[];
  detail?: string;
}
export interface Quota extends Reading {
  engine: string;
  checkedAt: string;
  cached: boolean;
}
export type QuotaPolicy = "off" | "warn" | "block";

const unknown = (source: string, detail: string): Reading => ({ status: "unknown", windows: [], source, detail });
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const safeName = (s: unknown) => typeof s === "string" && /^[\w.:-]{1,64}$/.test(s) ? s : undefined;
const money = (s: unknown) => /^-?\d{1,15}(\.\d{1,12})?$/.test(String(s)) ? String(s) : undefined;
function add(
  windows: QuotaWindow[],
  label: string,
  remaining: unknown,
  reset?: unknown,
  bucket?: string,
) {
  if (!finite(remaining) || remaining > 100) return;
  let resetsAt: string | undefined;
  if (reset != null) {
    const ms = finite(reset) ? reset : typeof reset === "string" ? Date.parse(reset) : NaN;
    if (!finite(ms) || ms <= Date.now() || ms >= 8.64e15) return;
    resetsAt = new Date(ms).toISOString();
  }
  windows.push({ label, remainingPercent: Math.max(0, Math.round(remaining * 1000) / 1000), resetsAt, bucket });
}

function byWindow(source: string, windows: QuotaWindow[], forceExhausted = false): Reading {
  const common = windows.filter((w) => !w.bucket || w.bucket === "codex");
  const status = forceExhausted || common.some((w) => w.remainingPercent <= 0)
    ? "exhausted"
    : common.length
    ? "ok"
    : "unknown";
  return { status, source, windows };
}

export function parseQuota(source: string, data: unknown, model = ""): Reading {
  const obj = object(data);
  const windows: QuotaWindow[] = [];
  if (source === "codex") {
    const buckets = { ...object(obj.rateLimitsByLimitId) };
    if (!buckets.codex && obj.rateLimits) buckets.codex = obj.rateLimits;
    const primary = object(buckets.codex);
    for (const [id, item] of Object.entries(buckets).slice(0, 64)) {
      const bucket = safeName(id);
      if (!bucket) continue;
      for (const name of ["primary", "secondary"]) {
        const w = object(object(item)[name]);
        if (!finite(w.usedPercent) || w.usedPercent < 0) continue;
        add(
          windows,
          finite(w.windowDurationMins) ? w.windowDurationMins + "m" : name,
          100 - w.usedPercent,
          finite(w.resetsAt) ? w.resetsAt * 1000 : undefined,
          bucket,
        );
      }
    }
    const reading = byWindow(source, windows, !!primary.rateLimitReachedType);
    const balance = money(object(primary.credits).balance);
    if (balance !== undefined) reading.balances = [{ currency: "credits", amount: balance }];
    return reading;
  }
  if (source === "muse") {
    if (obj.reason === "api_key") return unknown(source, "API key sign-in has no subscription allowance");
    const usage = object(obj.allowance);
    for (const name of ["window", "weekly"]) {
      const w = object(usage[name]);
      if (finite(w.usedPercent) && w.usedPercent >= 0) {
        add(
          windows,
          finite(w.windowDurationMins) ? w.windowDurationMins + "m" : name,
          100 - w.usedPercent,
          w.resetsAtMs,
        );
      }
    }
    return byWindow(source, windows);
  }
  if (source === "deepseek") {
    const balances = list(obj.balance_infos).flatMap((b) => {
      const amount = money(b.total_balance);
      return amount !== undefined && (b.currency === "CNY" || b.currency === "USD")
        ? [{ currency: b.currency, amount }]
        : [];
    });
    return {
      status: obj.is_available === true ? "ok" : obj.is_available === false ? "exhausted" : "unknown",
      source,
      windows,
      balances,
    };
  }
  if (source === "kimi") {
    for (const [key, value] of Object.entries(object(obj.usages))) {
      if (!/^(limit_)?(5h|7d|month_total|month_code)$/.test(key)) continue;
      const w = object(value);
      if (finite(w.used_ratio) && w.used_ratio >= 0) add(windows, key, 100 * (1 - w.used_ratio), w.reset_time);
    }
    return byWindow(source, windows);
  }
  if (source === "minimax") {
    for (const row of list(obj.model_remains)) {
      if (model && row.model_name !== model) continue;
      if (!model && !/^MiniMax-M/i.test(String(row.model_name))) continue;
      for (const period of ["interval", "weekly"]) {
        if (row["current_" + period + "_status"] === 3) continue;
        // Count semantics differ between token plans and older coding plans.
        // Use the explicit remaining percentage only.
        add(
          windows,
          period,
          row["current_" + period + "_remaining_percent"],
          period === "interval" ? row.end_time : row.weekly_end_time,
          model ? undefined : safeName(row.model_name),
        );
      }
    }
    return byWindow(source, windows);
  }
  if (source === "command") {
    for (const row of list(obj.windows).slice(0, 32)) {
      add(windows, safeName(row.label) ?? "quota", row.remainingPercent, row.resetsAt);
    }
    const result = byWindow(source, windows, obj.status === "exhausted");
    if (!windows.length && obj.status === "ok") result.status = "ok";
    return result;
  }
  return unknown(source, "No supported quota provider");
}

async function commandJson(argv: string[], signal: AbortSignal): Promise<unknown> {
  const [cmd, args] = workerCommand(argv[0], argv.slice(1));
  const child = new Deno.Command(cmd, {
    args,
    env: cleanEnv(),
    clearEnv: true,
    stdin: "null",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const stop = () => {
    void killTree(child.pid, 150);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const result = await readJson(child.stdout, 128 * 1024);
    if (!(await child.status).success || signal.aborted) throw new Error("Quota command failed");
    return result;
  } finally {
    signal.removeEventListener("abort", stop);
    try {
      child.kill("SIGKILL");
    } catch { /* child exited */ }
    await child.status;
  }
}

async function probe(engine: string, model: string): Promise<Reading> {
  const override = Deno.env.get("DS_WORKERS_QUOTA_COMMANDS");
  const signal = AbortSignal.timeout(10_000);
  if (override) {
    let entries: Record<string, unknown>;
    try {
      entries = object(JSON.parse(override));
    } catch {
      return unknown("command", "DS_WORKERS_QUOTA_COMMANDS is not valid JSON");
    }
    if (Object.hasOwn(entries, engine)) {
      const argv = entries[engine];
      if (!Array.isArray(argv) || !argv.length || argv.some((s) => typeof s !== "string" || !s)) {
        return unknown("command", "Expected a nonempty argv array");
      }
      return parseQuota("command", await commandJson(argv, signal));
    }
  }
  if (engine === "codex") {
    const cmd = requireEngineBinary(getEngine(engine)!);
    return await withPeer({ cmd, args: ["app-server"], signal, codex: true }, async (peer) => {
      await peer.request("initialize", { clientInfo: { name: "worker_orchestrator", version: "1" } });
      await peer.notify("initialized");
      return parseQuota("codex", await peer.request("account/rateLimits/read"));
    });
  }
  if (engine === "muse" || engine === "muse-acp") {
    const bin = engine === "muse-acp" ? requireEngineBinary(getEngine(engine)!) : findMuse();
    return parseQuota("muse", await commandJson([bin, "usage", "--json"], signal));
  }
  if (engine === "dsh" || engine === "claude") {
    const base = Deno.env.get("DS_WORKERS_BASE_URL");
    if (base && !/^https:\/\/api\.deepseek\.com(\/anthropic)?\/?$/.test(base)) {
      return unknown("deepseek", "Custom endpoint, balance lookup disabled");
    }
    const key = await deepseekKey();
    return parseQuota(
      "deepseek",
      await providerJson("https://api.deepseek.com/user/balance", key, "GET", undefined, signal),
    );
  }
  if (engine === "kimi" || engine === "kimi-acp") {
    const key = Deno.env.get("KIMI_CODE_API_KEY");
    if (!key) return unknown("kimi", "KIMI_CODE_API_KEY unavailable");
    return parseQuota(
      "kimi",
      await providerJson("https://api.kimi.com/coding/v1/usages", key, "GET", undefined, signal),
    );
  }
  if (engine === "minimax" || engine === "minimax-acp") {
    const base = Deno.env.get("DS_WORKERS_MINIMAX_BASE_URL");
    if (base && !/^https:\/\/api\.minimax\.io\/anthropic\/?$/.test(base)) {
      return unknown("minimax", "Custom endpoint, quota lookup disabled");
    }
    const key = Deno.env.get("MINIMAX_API_KEY") || Deno.env.get("DS_WORKERS_MINIMAX_KEY");
    if (!key) return unknown("minimax", "MiniMax API key unavailable");
    return parseQuota(
      "minimax",
      await providerJson(
        "https://api.minimax.io/v1/api/openplatform/coding_plan/remains",
        key,
        "GET",
        undefined,
        signal,
      ),
      model,
    );
  }
  return unknown("none", "No built-in quota endpoint. Configure DS_WORKERS_QUOTA_COMMANDS.");
}

const cache = new Map<string, { expires: number; reading: Quota }>();
const inFlight = new Map<string, Promise<Quota>>();
export function invalidateQuota(engine: string) {
  for (const key of cache.keys()) if (key.startsWith(engine + ":")) cache.delete(key);
  // A probe started before a worker consumed quota must not fill the cache
  // afterwards or become the next worker's preflight.
  for (const key of inFlight.keys()) if (key.startsWith(engine + ":")) inFlight.delete(key);
}

export async function quotaFor(engine: string, model = "", refresh = false): Promise<Quota> {
  if (!getEngine(engine)) throw new Error("Unknown engine in quota request");
  const key = engine + ":" + (engine === "minimax" || engine === "minimax-acp" ? model : "");
  const cached = cache.get(key);
  if (!refresh && cached && cached.expires > Date.now()) return { ...cached.reading, cached: true };
  const pending = inFlight.get(key);
  if (pending) return await pending;
  const work = probe(engine, model)
    .catch(() => unknown("unavailable", "Probe failed. Check CLI login, provider settings or connectivity."))
    .then((observed) => ({ ...observed, engine, checkedAt: new Date().toISOString(), cached: false }));
  inFlight.set(key, work);
  try {
    const reading = await work;
    if (inFlight.get(key) !== work) return reading;
    const expires = Math.min(
      Date.now() + (reading.status === "unknown" ? 10_000 : 60_000),
      ...reading.windows.filter((w) => w.resetsAt).map((w) => Date.parse(w.resetsAt!)),
    );
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(key, { reading, expires });
    return reading;
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key);
  }
}

export async function quotas(args: { engines?: string[]; refresh?: boolean; model?: string }) {
  const ids = args.engines ?? knownEngineIds();
  if (
    !Array.isArray(ids) || !ids.length || ids.length > 64 || ids.some((id) => typeof id !== "string" || !getEngine(id))
  ) {
    throw new Error("Expected 1–64 known engine IDs");
  }
  if (args.model !== undefined && (typeof args.model !== "string" || ids.length !== 1)) {
    throw new Error("model requires one engine");
  }
  const out: Quota[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 5) {
    out.push(...await Promise.all(unique.slice(i, i + 5).map((id) => quotaFor(id, args.model, args.refresh === true))));
  }
  return out;
}

export async function preflight(
  policy: QuotaPolicy | undefined,
  engine: string,
  model: string,
): Promise<string | undefined> {
  if (!policy || policy === "off") return;
  const q = await quotaFor(engine, model);
  if (q.status === "ok") return;
  const reset = q.windows.find((w) => w.remainingPercent === 0)?.resetsAt;
  const note = engine + " quota " + q.status + (reset ? ", reset " + reset : "") +
    (q.detail ? " (" + q.detail + ")" : "");
  if (q.status === "exhausted" && policy === "block") throw new Error(note + ". No worker started.");
  return note;
}
