// A single child, one newline-delimited JSON-RPC channel. No model output or
// authentication error payload is ever copied to the orchestrator log.
import { cleanEnv, killTree, workerCommand } from "./util.ts";

export type Row = Record<string, unknown>;
export function object(v: unknown): Row {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v as Row : {};
}
export function list(v: unknown): Row[] {
  return Array.isArray(v) ? v.map(object) : [];
}

export interface Peer {
  request(method: string, params?: Row): Promise<Row>;
  notify(method: string, params?: Row): Promise<void>;
}
/** The peer answered with an error, so the channel itself still works. */
export class RpcError extends Error {}
interface Options {
  onDisconnect?: () => void;
  shutdownMs?: number;
  cmd: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  signal: AbortSignal;
  event?: (method: string, params: Row) => void;
  incoming?: (method: string, params: Row) => Row | undefined;
  cancel?: (peer: Peer) => Promise<void> | undefined;
  codex?: boolean;
}
type Pending = { method: string; resolve: (r: Row) => void; reject: (error: Error) => void };

export async function withPeer<T>(o: Options, fn: (peer: Peer) => Promise<T>): Promise<T> {
  o.signal.throwIfAborted();
  const [cmd, args] = workerCommand(o.cmd, o.args);
  const child = new Deno.Command(cmd, {
    args,
    cwd: o.cwd,
    env: o.env ?? cleanEnv(),
    clearEnv: true,
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const writer = child.stdin.getWriter();
  const encoder = new TextEncoder();
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let closed: Error | undefined;
  function fail(e: Error) {
    if (!closed) o.onDisconnect?.();
    closed ??= e;
    for (const p of pending.values()) p.reject(closed);
    pending.clear();
  }
  function send(msg: Row) {
    const wire = o.codex ? msg : { jsonrpc: "2.0", ...msg };
    return writer.write(encoder.encode(JSON.stringify(wire) + "\n"));
  }
  const peer: Peer = {
    request(method, params = {}) {
      if (closed) return Promise.reject(closed);
      o.signal.throwIfAborted();
      const id = nextId++;
      return new Promise<Row>((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        send({ method, params, id }).catch(() => fail(new Error("RPC stdin closed")));
      });
    },
    notify: (method, params) => send({ method, params }),
  };
  async function receive(line: string) {
    if (!line.trim()) return;
    let msg: Row;
    try {
      msg = object(JSON.parse(line));
    } catch {
      throw new Error("Invalid JSON on RPC stdout");
    }
    const { id, method, params } = msg;
    if (typeof method === "string") {
      if (id === undefined || id === null) {
        o.event?.(method, object(params));
      } else {
        const result = o.incoming?.(method, object(params));
        await send(
          result === undefined
            ? { id, error: { code: -32601, message: "Client capability not available" } }
            : { id, result },
        );
      }
      return;
    }
    if (typeof id !== "number") return;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (msg.error != null || !("result" in msg)) {
      const code = object(msg.error).code;
      const reason = code === -32000 ? " (authenticate the CLI first)" : "";
      p.reject(new RpcError(p.method + " failed with RPC code " + (typeof code === "number" ? code : "unknown") + reason));
    } else p.resolve(object(msg.result));
  }
  const reader = child.stdout.getReader();
  const reading = (async () => {
    let buffer = "";
    let bufferBytes = 0;
    const decoder = new TextDecoder();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bufferBytes += chunk.value.byteLength;
      if (bufferBytes > 8 * 1024 * 1024) throw new Error("RPC frame too large");
      buffer += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        bufferBytes = new TextEncoder().encode(buffer).byteLength;
        await receive(line);
      }
    }
    if (buffer.trim()) await receive(buffer);
    fail(new Error("RPC peer closed before replying"));
  })().catch((e) => fail(e instanceof Error ? e : new Error("RPC transport error")));
  const abort = () => {
    void o.cancel?.(peer)?.catch(() => {});
    fail(new Error("RPC operation cancelled"));
  };
  o.signal.addEventListener("abort", abort, { once: true });
  try {
    return await fn(peer);
  } finally {
    o.signal.removeEventListener("abort", abort);
    fail(new Error("RPC channel closed"));
    // Allow a polite cancel + EOF, then reap even agents that ignore EOF.
    const closing = writer.close().catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = await Promise.race([
      child.status.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), o.shutdownMs ?? 650);
      }),
    ]);
    clearTimeout(timer);
    if (!ended) {
      await killTree(child.pid, 200);
      try {
        child.kill("SIGKILL");
      } catch { /* process already gone */ }
    }
    await reader.cancel().catch(() => {});
    await Promise.allSettled([closing, reading, child.status]);
  }
}
