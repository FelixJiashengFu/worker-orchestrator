// Cursor Cloud Agents v1 and Devin organization sessions v3.
// Cloud calls only send explicitly supplied remote data, never a local checkout.
import { createHash } from "node:crypto";
import { workerDepth } from "./engines.ts";
import { ProviderError, providerJson } from "./http.ts";
import { list, object, type Row } from "./rpc.ts";
import { exists, join, STATE_HOME } from "./util.ts";

export type Provider = "cursor" | "devin";
export interface Destination {
  repo: string;
  ref?: string;
  maxAcuLimit?: number;
  allowCloud: boolean;
}
export interface CloudTask extends Destination {
  delivery: "report" | "patch";
  shareReports?: boolean;
}
type State = "starting" | "running" | "waiting" | "finished" | "failed" | "cancelled" | "uncertain";
export interface Ticket {
  cloudId: string;
  provider: Provider;
  repo: string;
  ref?: string;
  model?: string;
  createdAt: string;
  updatedAt: string;
  remoteId?: string;
  runId?: string;
  url?: string;
  state: State;
  detail?: string;
  branches?: string[];
  pullRequests?: string[];
  usage?: { input: number; output: number; cacheRead: number };
  acusConsumed?: number;
  output?: string;
}
interface Receipt extends Ticket {
  organization?: string;
  priorEvents?: string[];
  pendingReply?: boolean;
  started?: boolean;
  requestHash: string;
  managed?: boolean;
}
export interface CloudInput extends Partial<Destination> {
  action: "list" | "start" | "status" | "wait" | "followup" | "cancel" | "forget";
  provider?: Provider;
  cloudId?: string;
  prompt?: string;
  model?: string;
  timeoutSec?: number;
  limit?: number;
  offset?: number;
}

const root = join(STATE_HOME, "cloud");
const modes = ["normal", "fast", "lite", "fusion", "ultra", "fast-ultra", "swe-2-medium", "swe-2-high", "swe-2-max"];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function id(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][\w-]{0,159}$/.test(value)) {
    throw new Error("Invalid remote identifier");
  }
  return value;
}
function cleanURL(value: unknown) {
  if (typeof value !== "string" || value.length > 1024 || !value.startsWith("https://")) return;
  try {
    const u = new URL(value);
    if (!u.username && !u.password && !u.hash && !u.search) return u.href;
  } catch { /* ignore malformed provider links */ }
}
export function validateRepo(value: unknown): string {
  const url = cleanURL(value);
  if (!url || typeof value !== "string" || url !== value || !/^https:\/\/[\w.-]+\/[\w.-]+(?:\/[\w.-]+)+$/.test(url)) {
    throw new Error("Use a credential-free HTTPS repository URL (host/owner/repo)");
  }
  return url;
}

export function cloudProvider(engine: string): Provider | undefined {
  if (engine === "cursor-cloud") return "cursor";
  if (engine === "devin-cloud") return "devin";
}

function credentials(provider: Provider) {
  if (workerDepth() || Deno.env.get("DS_WORKERS_CLOUD") !== "on") {
    throw new Error("Cloud workers are disabled. Enable DS_WORKERS_CLOUD=on in the trusted host.");
  }
  if (provider !== "cursor" && provider !== "devin") throw new Error("Unknown cloud provider");
  const name = provider === "cursor" ? "CURSOR_API_KEY" : "DEVIN_API_KEY";
  const key = Deno.env.get(name)?.trim();
  if (!key) throw new Error("Cloud worker requires " + name);
  const org = provider === "devin" ? Deno.env.get("DEVIN_ORG_ID") : undefined;
  if (provider === "devin" && !org) throw new Error("Devin Cloud requires DEVIN_ORG_ID");
  const base = org
    ? "https://api.devin.ai/v3/organizations/" + id(org) + "/sessions"
    : "https://api.cursor.com/v1/agents";
  return { key, base, organization: org ? sha(org) : undefined };
}

export function validateCloud(provider: Provider, input: Partial<Destination>, model?: string) {
  if (!input || input.allowCloud !== true) {
    throw new Error("Cloud use requires explicit allowCloud: true and authorization for this repository");
  }
  validateRepo(input.repo);
  if (
    input.ref !== undefined && (typeof input.ref !== "string" || !/^[\w][\w./-]{0,199}$/.test(input.ref) ||
      input.ref.includes("..") || input.ref.endsWith("/") || input.ref.includes("//"))
  ) throw new Error("Invalid remote ref");
  if (model && (typeof model !== "string" || !/^[\w.:/-]{1,160}$/.test(model))) throw new Error("Invalid model id");
  if (provider === "devin" && model && !modes.includes(model)) throw new Error("Unknown Devin mode");
  if (
    input.maxAcuLimit !== undefined &&
    (provider !== "devin" || !Number.isSafeInteger(input.maxAcuLimit) || input.maxAcuLimit < 1)
  ) {
    throw new Error("maxAcuLimit is a positive integer for Devin only");
  }
  return credentials(provider);
}

function path(cloudId: string) {
  if (typeof cloudId !== "string" || !uuid.test(cloudId)) throw new Error("Invalid cloudId");
  return join(root, cloudId + ".json");
}
function read(cloudId: string): Receipt {
  const file = path(cloudId);
  if (!exists(file)) throw new Error("Unknown cloudId");
  const r: Receipt = JSON.parse(Deno.readTextFileSync(file));
  if (r.cloudId !== cloudId || !["devin", "cursor"].includes(r.provider)) throw new Error("Invalid cloud receipt");
  return r;
}
function save(r: Receipt) {
  const file = path(r.cloudId);
  r.updatedAt = new Date().toISOString();
  const tmp = file + "." + crypto.randomUUID();
  Deno.writeTextFileSync(tmp, JSON.stringify(r), { mode: 0o600, createNew: true });
  Deno.renameSync(tmp, file);
}
function ticket(receipt: Receipt): Ticket {
  const {
    organization: _org,
    priorEvents: _events,
    pendingReply: _pending,
    requestHash: _hash,
    started: _started,
    managed: _managed,
    ...visible
  } = receipt;
  return visible;
}
async function exclusive<T>(cloudId: string, fn: () => Promise<T>, patienceMs = 0, signal?: AbortSignal): Promise<T> {
  Deno.mkdirSync(root, { recursive: true, mode: 0o700 });
  using lock = Deno.openSync(path(cloudId) + ".lock", { read: true, write: true, create: true, mode: 0o600 });
  if (typeof lock.tryLockSync !== "function") throw new Error("Cloud receipts require Deno 2.7 or newer");
  // Each status check holds the lock for one provider request. Stopping paid work has to get
  // through while someone else is polling, so callers may wait for their turn.
  const deadline = Date.now() + patienceMs;
  while (!lock.tryLockSync(true)) {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Error("Cloud request in progress. Check status before retrying.");
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
  }
  return await fn();
}
function validatePrompt(prompt: unknown): asserts prompt is string {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 200_000) {
    throw new Error("Expected cloud prompt of 1–200000 characters");
  }
}
function client(r: Receipt) {
  const { key, base, organization } = credentials(r.provider);
  if (organization !== r.organization) {
    throw new Error("The Devin organization changed. Reconnect the original organization.");
  }
  const cursor = r.provider === "cursor";
  const request = async (method: "POST" | "GET" | "DELETE", suffix: string, body?: unknown, signal?: AbortSignal) => {
    const data = await providerJson(base + suffix, key, method, body, signal);
    // Even an error echoed into the provider transcript must not persist our key.
    return object(
      JSON.parse(JSON.stringify(data, (_name, v) => typeof v === "string" ? v.replaceAll(key, "[redacted]") : v)),
    );
  };
  const resource = () => {
    const remote = id(r.remoteId);
    return "/" + (cursor || remote.startsWith("devin-") ? remote : "devin-" + remote);
  };
  return { request, resource, cursor };
}

function cursorResult(r: Receipt, run: Row) {
  if (run.id !== r.runId || (run.agentId && run.agentId !== r.remoteId)) throw new Error("Cursor run identity changed");
  const status = String(run.status);
  if (
    !["CREATING", "RUNNING", "WAITING_FOR_BACKGROUND_WORK", "FINISHED", "CANCELLED", "ERROR", "EXPIRED"].includes(
      status,
    )
  ) {
    throw new Error("Unknown Cursor run state");
  }
  r.state = status === "FINISHED"
    ? "finished"
    : status === "CANCELLED"
    ? "cancelled"
    : ["ERROR", "EXPIRED"].includes(status)
    ? "failed"
    : "running";
  r.detail = status;
  const branches = list(object(run.git).branches);
  r.branches = branches.flatMap((b) => typeof b.branch === "string" ? [b.branch.slice(0, 256)] : []);
  r.pullRequests = branches.flatMap((b) => cleanURL(b.prUrl) ?? []);
  if (typeof run.result === "string") r.output = run.result;
}

async function devinMessages(r: Receipt, signal?: AbortSignal) {
  const { resource, request } = client(r);
  const events = new Map<string, string>();
  const cursors = new Set<string>();
  let suffix = "?first=100";
  for (let page = 0; page < 100; page++) {
    const reply = await request("GET", resource() + "/messages" + suffix, undefined, signal);
    if (!Array.isArray(reply.items)) throw new Error("Invalid Devin messages");
    for (const m of list(reply.items)) {
      if (m.source === "devin" && typeof m.message === "string" && typeof m.event_id === "string") {
        events.set(m.event_id, m.message);
      }
    }
    if (!reply.has_next_page) return events;
    const next = reply.end_cursor;
    if (typeof next !== "string" || !next || next.length > 1024 || cursors.has(next)) {
      throw new Error("Invalid Devin message cursor");
    }
    cursors.add(next);
    suffix = "?first=100&after=" + encodeURIComponent(next);
  }
  throw new Error("Devin history exceeds pagination limit");
}

async function devinResult(r: Receipt, session: Row, signal?: AbortSignal) {
  if (id(session.session_id).replace(/^devin-/, "") !== r.remoteId?.replace(/^devin-/, "")) {
    throw new Error("Devin session identity changed");
  }
  const status = String(session.status);
  if (!["new", "claimed", "running", "exit", "error", "suspended", "resuming"].includes(status)) {
    throw new Error("Unknown Devin session state");
  }
  const detail = String(session.status_detail ?? status);
  r.detail = /^[a-z_]{1,80}$/.test(detail) ? detail : status;
  r.pullRequests = list(session.pull_requests).flatMap((p) => cleanURL(p.pr_url) ?? []);
  if (typeof session.acus_consumed === "number") r.acusConsumed = session.acus_consumed;
  if (
    status === "error" || (status === "suspended" && detail !== "finished") ||
    /limit_exceeded|^out_of_|payment_declined|contract_expired|no_quota_allocation|^error$/.test(detail)
  ) {
    r.state = "failed";
  } else if (detail === "waiting_for_approval" || detail === "waiting_for_user") r.state = "waiting";
  else if (detail === "finished" || status === "exit") r.state = "finished";
  else {
    r.state = "running";
    r.started = true;
    return;
  }
  const messages = await devinMessages(r, signal);
  const seen = new Set(r.priorEvents);
  const current = [...messages].filter(([key]) => !seen.has(key)).map(([, text]) => text);
  // A follow-up can observe the preceding turn's terminal state until the
  // provider starts work. Never treat it as the new answer.
  if (r.pendingReply && !current.length && !r.started && r.state !== "failed" && detail !== "waiting_for_approval") {
    r.state = "running";
    return;
  }
  r.pendingReply = false;
  r.output = current.join("\n").slice(-1_000_000);
  if (!r.output && !r.priorEvents && session.structured_output != null) {
    r.output = JSON.stringify(session.structured_output).slice(0, 1_000_000);
  }
}

async function refresh(r: Receipt, signal?: AbortSignal) {
  if (!r.remoteId || r.state === "cancelled") return;
  const { cursor, request, resource } = client(r);
  if (cursor) {
    if (!r.runId) return;
    cursorResult(r, await request("GET", resource() + "/runs/" + id(r.runId), undefined, signal));
    if (r.state !== "running" && !r.usage) {
      const totals = await request("GET", resource() + "/usage?runId=" + id(r.runId), undefined, signal).catch(() =>
        undefined
      );
      const u = object(totals?.totalUsage);
      const n = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
      const input = n(u.inputTokens), output = n(u.outputTokens);
      if (input !== undefined && output !== undefined) {
        r.usage = { input, output, cacheRead: n(u.cacheReadTokens) ?? 0 };
      }
    }
  } else await devinResult(r, await request("GET", resource(), undefined, signal), signal);
  save(r);
}

async function submit(r: Receipt, prompt: string, input: Partial<Destination>, followup: boolean, before = structuredClone(r)) {
  const { cursor, request, resource } = client(r);
  if (followup && !cursor) {
    r.priorEvents = [...(await devinMessages(r)).keys()];
    r.pendingReply = true;
    r.started = false;
  }
  r.output =
    r.usage =
    r.detail =
    r.runId =
      undefined;
  r.state = "starting";
  save(r); // reserve before POST, including if the connection is lost after billing starts
  try {
    if (cursor) {
      const body: Row = { prompt: { text: prompt } };
      if (r.model) body.model = { id: r.model };
      if (!followup) {
        body.repos = [{ url: r.repo, startingRef: r.ref }];
        body.autoCreatePR = false;
        body.workOnCurrentBranch = false;
      }
      const reply = await request("POST", followup ? resource() + "/runs" : "", body);
      if (!followup) {
        r.remoteId = id(object(reply.agent).id);
        r.url = cleanURL(object(reply.agent).url);
      }
      const run = object(reply.run);
      r.runId = id(run.id);
      cursorResult(r, run);
    } else {
      if (!followup) {
        const reply = await request("POST", "", {
          prompt: r.ref ? prompt + "\nUse repository ref: " + r.ref : prompt,
          repos: [r.repo],
          max_acu_limit: input.maxAcuLimit,
          devin_mode: r.model || undefined,
        });
        r.remoteId = id(reply.session_id);
        r.url = cleanURL(reply.url);
      } else await request("POST", resource() + "/messages", { message: prompt });
      r.state = "running";
    }
    save(r);
    return ticket(r);
  } catch (e) {
    const rejected = e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 408;
    if (rejected && followup) {
      // Nothing was started. Keep the finished session and the answer already paid for.
      save(before);
      throw new Error(e.message + ". cloudId=" + r.cloudId + ". The follow-up was not sent; the earlier result is unchanged.");
    }
    r.state = rejected ? "failed" : "uncertain";
    r.detail = e instanceof ProviderError ? e.message : "Remote session response unavailable";
    save(r);
    throw new Error(
      r.detail + ". cloudId=" + r.cloudId +
        (rejected ? "" : ". Creation may have succeeded. Check the provider before retrying."),
    );
  }
}

export async function startCloud(
  input: Destination,
  provider: Provider,
  prompt: string,
  model?: string,
  cloudId: string = crypto.randomUUID(),
  managed = false,
) {
  validatePrompt(prompt);
  const { organization } = validateCloud(provider, input, model);
  const requestHash = sha(
    JSON.stringify([provider, organization, prompt, input.repo, input.ref, input.maxAcuLimit, model, managed]),
  );
  return await exclusive(cloudId, async () => {
    if (exists(path(cloudId))) {
      const earlier = read(cloudId);
      if (earlier.requestHash !== requestHash) throw new Error("cloudId is already bound to a different request");
      return ticket(earlier);
    }
    const now = new Date().toISOString();
    return await submit(
      {
        cloudId,
        provider,
        repo: input.repo,
        ref: input.ref,
        model,
        createdAt: now,
        updatedAt: now,
        state: "starting",
        organization,
        requestHash,
        managed,
      },
      prompt,
      input,
      false,
    );
  });
}

export async function followCloud(cloudId: string, prompt: string, model?: string, managed = false) {
  validatePrompt(prompt);
  return await exclusive(cloudId, async () => {
    const r = read(cloudId);
    if (r.managed && !managed) throw new Error("Use retry for a managed DAG task");
    if (!r.remoteId || !["finished", "waiting", "failed"].includes(r.state)) {
      throw new Error("Cloud session is busy, cancelled or unconfirmed. Check status first.");
    }
    const before = structuredClone(r); // a refused follow-up must not leave its model behind either
    if (model && model !== r.model) {
      if (r.provider === "devin") throw new Error("Use a new Devin session to change mode");
      validateCloud(r.provider, { ...r, allowCloud: true }, model);
      r.model = model;
    }
    return await submit(r, prompt, {}, true, before);
  });
}

export async function cancelCloud(cloudId: string) {
  return await exclusive(cloudId, async () => {
    const r = read(cloudId);
    if (r.state === "cancelled") return ticket(r);
    if (!r.remoteId) throw new Error("No confirmed cloud session. Check the provider for running work.");
    const { cursor, request, resource } = client(r);
    if (cursor) {
      if (!r.runId) throw new Error("No confirmed Cursor run id");
      if (["finished", "failed"].includes(r.state)) return ticket(r);
      await request("POST", resource() + "/runs/" + id(r.runId) + "/cancel");
    } else await request("DELETE", resource() + "?archive=false");
    r.state = "cancelled";
    r.detail = cursor ? "CANCELLED" : "session_terminated";
    save(r);
    return ticket(r);
  }, 60_000); // one status check can take several provider requests
}

export async function pollCloud(cloudId: string, until: number, signal?: AbortSignal, progress?: (t: Ticket) => void) {
  let failures = 0;
  while (true) {
    signal?.throwIfAborted();
    try {
      const snapshot = await exclusive(cloudId, async () => {
        const r = read(cloudId);
        await refresh(r, signal);
        return ticket(r);
      }, 25_000, signal);
      progress?.(snapshot);
      failures = 0;
      if (!["running", "starting"].includes(snapshot.state) || !snapshot.remoteId || Date.now() >= until) {
        return snapshot;
      }
    } catch (e) {
      if (
        !(e instanceof ProviderError) || (e.status > 0 && e.status < 500 && e.status !== 429) ||
        ++failures > 3 || Date.now() >= until
      ) throw e;
    }
    signal?.throwIfAborted();
    await new Promise<void>((resolve) => {
      function done() {
        signal?.removeEventListener("abort", done);
        clearTimeout(timer);
        resolve();
      }
      const delay = failures === 0 ? 4000 : Math.min(30_000, 2000 * (2 ** failures));
      const timer = setTimeout(done, Math.max(0, Math.min(until - Date.now(), delay)));
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}

export async function cloud(input: CloudInput, signal?: AbortSignal) {
  if (workerDepth()) throw new Error("Nested workers cannot manage cloud sessions");
  if (input.action === "list") {
    const limit = input.limit ?? 25, offset = input.offset ?? 0;
    if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset) || limit < 1 || limit > 100 || offset < 0) {
      throw new Error("Expected limit 1..100 and nonnegative offset");
    }
    const rows = exists(root)
      ? [...Deno.readDirSync(root)].flatMap((file) => {
        if (!file.isFile || !file.name.endsWith(".json") || !uuid.test(file.name.slice(0, -5))) return [];
        const r = read(file.name.slice(0, -5));
        const { output: _output, ...summary } = ticket(r);
        return [summary];
      }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      : [];
    return { total: rows.length, items: rows.slice(offset, offset + limit) };
  }
  if (input.action === "start") {
    if (!input.provider || !input.repo || !input.prompt) {
      throw new Error("Cloud start requires provider, repo and prompt");
    }
    return await startCloud(
      { repo: input.repo, ref: input.ref, allowCloud: input.allowCloud === true, maxAcuLimit: input.maxAcuLimit },
      input.provider,
      input.prompt,
      input.model,
      input.cloudId,
    );
  }
  const cloudId = input.cloudId;
  if (!cloudId) throw new Error("Missing cloudId");
  if (input.action === "wait" || input.action === "status") {
    const seconds = input.action === "wait" ? input.timeoutSec ?? 240 : 0;
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) throw new Error("timeoutSec must be 0..3600");
    return await pollCloud(cloudId, Date.now() + seconds * 1000, signal);
  }
  if (input.allowCloud !== true) throw new Error("Explicit allowCloud: true is required for this operation");
  if (input.action === "followup") return await followCloud(cloudId, input.prompt ?? "", input.model);
  if (input.action === "cancel") return await cancelCloud(cloudId);
  if (input.action === "forget") {
    return await exclusive(cloudId, () => {
      const r = read(cloudId);
      if (!["finished", "cancelled", "failed"].includes(r.state)) {
        throw new Error("Check active or unconfirmed session first");
      }
      Deno.removeSync(path(cloudId));
      try {
        Deno.removeSync(path(cloudId) + ".lock");
      } catch { /* Windows holds lock until scope exit */ }
      return Promise.resolve({ forgotten: cloudId });
    });
  }
  throw new Error("Unknown cloud action");
}
