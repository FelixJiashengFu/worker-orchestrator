// The Hub is a trusted local orchestrator. Both a short-lived stdio client
// and the HTTP API call the same tool implementations in one owning process.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as H from "./harness.ts";
import { readJson } from "./http.ts";
import { Notifications } from "./notifications.ts";
import { object, type Row } from "./rpc.ts";
import { exists, join, log, STATE_HOME } from "./util.ts";
import { workerDepth } from "./engines.ts";

const host = "127.0.0.1";
const dir = join(STATE_HOME, "hub");
const discovery = join(dir, "hub.json");
const encoder = new TextEncoder();
const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'",
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const error = (status: number, message: string) => json({ error: message }, status);
const proof = (token: string, challenge: string) =>
  createHmac("sha256", token).update("hub-v1:" + challenge).digest("hex");
function same(a: string, b: string) {
  const input = encoder.encode(a), expected = encoder.encode(b);
  return input.length === expected.length && timingSafeEqual(input, expected);
}
export type Progress = (done: number, total: number, message: string) => void;
export type Call = (
  name: string,
  args: Row,
  progress?: Progress,
  client?: string,
  signal?: AbortSignal,
) => Promise<string>;

interface Discovery {
  port: number;
  pid: number;
  token: string;
  version: string;
}
function address(port: number) {
  return "http://" + host + ":" + port;
}
function readDiscovery(): Discovery {
  const record: Discovery = JSON.parse(Deno.readTextFileSync(discovery));
  if (
    !Number.isInteger(record.port) || record.port < 1 || record.port > 65535 ||
    typeof record.token !== "string" || !/^[0-9a-f]{64}$/.test(record.token)
  ) {
    throw new Error("Invalid Hub discovery record");
  }
  return record;
}

export function useHub() {
  const mode = Deno.env.get("DS_WORKERS_HUB")?.toLowerCase() || "auto";
  if (workerDepth() || mode === "off" || mode === "0") return false;
  if (!["auto", "required", "on", "1"].includes(mode)) throw new Error("DS_WORKERS_HUB must be auto, required or off");
  return mode !== "auto" || hubAlive();
}

// A Hub that was killed leaves its address behind. It also held the lock file for as long as it
// lived, so a free lock means nobody is there and new sessions should simply run on their own.
function hubAlive() {
  if (!exists(discovery)) return false;
  try {
    using lock = Deno.openSync(join(dir, "hub.lock"), { create: true, write: true, read: true, mode: 0o600 });
    // Shared: several sessions may check at once, but only a living Hub holds the lock exclusively.
    if (typeof lock.tryLockSync !== "function" || !lock.tryLockSync(false)) return true;
    try {
      Deno.removeSync(discovery);
      log("Removed the address of a Hub that is no longer running");
    } catch (e) {
      // The shared lock already proves the Hub is gone. Windows can report
      // PermissionDenied or Busy while a peer is removing the same record.
      // Leave any remaining file for the next client and keep this one local.
      if (!(e instanceof Deno.errors.NotFound)) log("Stale Hub address cleanup deferred");
    }
    return false;
  } catch {
    return true; // let connect() report what is wrong
  }
}

const clientId = Deno.args[0] === "--call" ? (Deno.env.get("DS_WORKERS_CLIENT_ID") || "cli") : crypto.randomUUID();
async function connect() {
  let hub: Discovery;
  try {
    hub = readDiscovery();
    // A stale port may belong to another program. Verify possession of the
    // discovery secret before sending credentials, prompts or tool arguments.
    const nonce = randomBytes(24).toString("hex");
    const response = await fetch(address(hub.port) + "/v1/challenge", {
      headers: { "x-worker-challenge": nonce },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    const signed = response.headers.get("x-worker-proof") ?? "";
    await response.body?.cancel();
    if (!response.ok || !same(signed, proof(hub.token, nonce))) throw new Error();
  } catch {
    throw new Error("Hub not reachable or identity changed. Start the Hub or set DS_WORKERS_HUB=off and reconnect.");
  }
  return hub;
}

async function request(path: string, init: RequestInit, version?: string) {
  const hub = await connect();
  if (version && hub.version !== version) {
    throw new Error("Client and Hub versions differ. Restart the Hub from this plugin.");
  }
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + hub.token);
  headers.set("x-worker-client", clientId);
  const response = await fetch(address(hub.port) + path, { ...init, headers, redirect: "error" });
  if (!response.ok) {
    const message = object(await readJson(response.body).catch(() => ({}))).error;
    throw new Error("Hub HTTP " + response.status + (typeof message === "string" ? ": " + message : ""));
  }
  return response;
}

export async function hubControl(stop: boolean) {
  if (workerDepth()) throw new Error("Worker processes cannot manage the Hub");
  const response = await request(stop ? "/v1/stop" : "/v1/health", {
    method: stop ? "POST" : "GET",
    signal: AbortSignal.timeout(10_000),
  });
  return await response.text();
}

export async function proxy(version: string, name: string, args: Row, progress?: Progress, cancelled?: AbortSignal) {
  if (workerDepth()) throw new Error("Worker processes cannot use the admin Hub");
  const response = await request("/v1/tools/" + encodeURIComponent(name), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify(args),
    signal: AbortSignal.any([AbortSignal.timeout(3_720_000), ...(cancelled ? [cancelled] : [])]),
  }, version);
  let buffer = "", result: string | undefined;
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    if (buffer.length > 32 * 1024 * 1024) throw new Error("Hub reply frame exceeded 32 MiB");
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      let frame: Row;
      try {
        frame = object(JSON.parse(buffer.slice(0, end)));
      } catch {
        throw new Error("Malformed Hub reply frame. Check status before retrying any mutation.");
      }
      buffer = buffer.slice(end + 1);
      if (frame.error) throw new Error(String(frame.error));
      if (typeof frame.result === "string") result = frame.result;
      if (frame.progress) {
        const p = object(frame.progress);
        progress?.(Number(p.done), Number(p.total), String(p.message ?? ""));
      }
    }
  }
  if (result === undefined) throw new Error("Lost Hub reply. Check status before retrying any mutation.");
  return result;
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object") {
    const out: Row = {};
    for (const key of Object.keys(value as Row).sort()) out[key] = canonicalJson((value as Row)[key]);
    return out;
  }
  return value;
}

// Deduplicate simultaneous dispatches on the same Hub. Clients must supply the
// same Idempotency-Key and identical payload. No automatic retries after loss.
class Requests {
  #entries = new Map<string, { digest: string; reply: Promise<string>; finished?: boolean }>();
  run(key: string, body: Row, call: () => Promise<string>) {
    const digest = createHash("sha256").update(JSON.stringify(canonicalJson(body))).digest("hex");
    const saved = this.#entries.get(key);
    if (saved) {
      if (saved.digest !== digest) throw new Error("Idempotency key is already bound to another dispatch");
      return saved.reply;
    }
    if (this.#entries.size >= 256) {
      const oldest = [...this.#entries].find(([, x]) => x.finished);
      if (!oldest) throw new Error("Too many pending dispatches");
      this.#entries.delete(oldest[0]);
    }
    const entry: { digest: string; reply: Promise<string>; finished?: boolean } = {
      digest,
      reply: Promise.resolve().then(call),
    };
    this.#entries.set(key, entry);
    // Remember what was started, never a refusal: once its cause is fixed the same request may run.
    entry.reply.then(() => entry.finished = true, () => {
      if (this.#entries.get(key) === entry) this.#entries.delete(key);
    });
    return entry.reply;
  }
}

export async function serveHub(version: string, toolNames: string[], call: Call, shutdown: () => Promise<void>) {
  if (workerDepth()) throw new Error("Worker processes cannot start the Hub");
  Deno.mkdirSync(dir, { recursive: true, mode: 0o700 });
  using lock = Deno.openSync(join(dir, "hub.lock"), { create: true, write: true, read: true, mode: 0o600 });
  if (typeof lock.tryLockSync !== "function") throw new Error("Hub requires Deno 2.7 or newer");
  let held = lock.tryLockSync(true);
  // A session that is checking for a dead Hub holds the lock for an instant.
  for (let i = 0; !held && i < 3; i++) {
    await new Promise((r) => setTimeout(r, 100));
    held = lock.tryLockSync(true);
  }
  if (!held) throw new Error("Hub already running for this DS_WORKERS_HOME");
  const token = randomBytes(32).toString("hex");
  const notices = new Notifications(dir);
  const unsubscribe = H.onTaskEvent((event) => notices.push(event));
  const requests = new Requests();
  const signal = new AbortController();
  let port = 0, closing = false, active = 0;
  const stop = () => {
    closing = true;
    signal.abort();
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const;
  const streaming = (disconnected: AbortSignal, invoke: (p: Progress) => Promise<string>) => {
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (frame: Row) => {
          if (closed || disconnected.aborted) return;
          try {
            controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
          } catch {
            closed = true;
          }
        };
        const progress: Progress = (done, total, message) => send({ progress: { done, total, message } });
        invoke(progress).then((result) => send({ result }), (e) => send({ error: (e as Error).message }))
          .finally(() => {
            if (!closed) controller.close();
          }).catch(() => {});
      },
      cancel() {
        closed = true;
      },
    });
    return new Response(stream, { headers: { ...headers, "content-type": "application/x-ndjson" } });
  };
  async function handle(req: Request, info: Deno.ServeHandlerInfo) {
    const url = new URL(req.url);
    const hostHeader = req.headers.get("host");
    if (hostHeader !== host + ":" + port || req.headers.has("origin") || req.headers.has("sec-fetch-site")) {
      return error(403, "Local non-browser clients only");
    }
    if (req.method === "GET" && url.pathname === "/v1/challenge") {
      const nonce = req.headers.get("x-worker-challenge") ?? "";
      if (!/^[0-9a-f]{48}$/.test(nonce)) return error(400, "Invalid challenge");
      return new Response(null, { status: 204, headers: { ...headers, "x-worker-proof": proof(token, nonce) } });
    }
    if (!same(req.headers.get("authorization") ?? "", "Bearer " + token)) return error(401, "Unauthorized");
    if (closing) return error(503, "Hub is closing");
    const disconnected = new AbortController();
    const close = () => disconnected.abort();
    info.completed.then(close, close);
    // info.completed settles only after the handler returns, req.signal as soon as the client leaves.
    // An abandoned wait must stop there, or it would mark reports as read that nobody received.
    const requestSignal = AbortSignal.any([disconnected.signal, signal.signal, req.signal]);
    if (req.method === "GET") {
      if (url.pathname === "/v1/health") {
        return json({ version, pid: Deno.pid, active: H.hasActiveRuns(), calls: active, webhooks: notices.status() });
      }
      if (url.pathname === "/v1/events") return notices.subscribe(requestSignal, req.headers.get("last-event-id"));
      if (url.pathname === "/v1/sessions") {
        try {
          return json(
            await H.sessions({
              runId: url.searchParams.get("runId") || undefined,
              limit: Number(url.searchParams.get("limit") ?? 50),
              offset: Number(url.searchParams.get("offset") ?? 0),
            }),
          );
        } catch {
          return error(400, "Check runId, limit and offset");
        }
      }
      if (url.pathname === "/v1/tools") return json({ tools: toolNames });
      return error(404, "Unknown endpoint");
    }
    if (req.method !== "POST") return error(405, "Expected POST");
    if (url.pathname === "/v1/stop") {
      if (H.hasActiveRuns() || active) return error(409, "Hub is busy. Wait for workers or cancel them first.");
      closing = true;
      setTimeout(stop, 20);
      return json({ stopping: true });
    }
    if (!url.pathname.startsWith("/v1/tools/")) return error(404, "Unknown endpoint");
    const name = url.pathname.slice("/v1/tools/".length);
    if (!toolNames.includes(name)) return error(404, "Unknown tool");
    if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return error(415, "JSON required");
    }
    const client = req.headers.get("x-worker-client") ?? "rest";
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(client)) return error(400, "Invalid client ID");
    if (active >= 64) return error(429, "Too many active calls");
    const key = req.headers.get("idempotency-key");
    if (key !== null && (name !== "dispatch" || !/^[\w-]{1,128}$/.test(key))) {
      return error(400, "Only dispatch accepts an Idempotency-Key");
    }
    const args = await readJson(req.body, 8 * 1024 * 1024).catch(() => null);
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return error(400, "Expected a JSON object up to 8 MiB");
    }
    const input = object(args);
    const invoke = async (progress?: Progress) => {
      if (closing) throw new Error("Hub is shutting down");
      active++;
      try {
        const execute = () => call(name, input, progress, client, requestSignal);
        return await (key ? requests.run(client + ":" + key, input, execute) : execute());
      } finally {
        active--;
      }
    };
    const wantsStream = (req.headers.get("accept") ?? "")
      .split(",")
      .some((part) => part.split(";")[0].trim().toLowerCase() === "application/x-ndjson");
    if (wantsStream) return streaming(requestSignal, invoke);
    try {
      return json({ result: await invoke() });
    } catch (e) {
      return error(422, (e as Error).message);
    }
  }
  try {
    await H.loadRuns();
    const server = Deno.serve({
      hostname: host,
      port: 0,
      onListen() {},
      signal: signal.signal,
      onError: () => error(500, "Hub request failed"),
    }, handle);
    port = server.addr.port;
    const info: Discovery = { port, pid: Deno.pid, token, version };
    const tmp = discovery + "." + Deno.pid + ".tmp";
    Deno.writeTextFileSync(tmp, JSON.stringify(info), { createNew: true, mode: 0o600 });
    Deno.renameSync(tmp, discovery);
    for (const sig of signals) {
      try {
        Deno.addSignalListener(sig, stop);
      } catch { /* OS-specific */ }
    }
    log("Worker Hub ready", address(port), "pid", Deno.pid);
    await server.finished;
  } finally {
    stop();
    for (const sig of signals) {
      try {
        Deno.removeSignalListener(sig, stop);
      } catch { /* OS-specific */ }
    }
    try {
      if (readDiscovery().token === token) Deno.removeSync(discovery);
    } catch { /* missing */ }
    await shutdown();
    unsubscribe();
    await notices.close();
  }
}
