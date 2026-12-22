// Only the Hub operator can choose an endpoint. No URLs, headers, result text
// or secrets are accepted from agents. Delivery is at least once by event id.
import { createHash, createHmac } from "node:crypto";
import type { TaskEvent } from "./harness.ts";
import { ensureDir, join, log } from "./util.ts";

const encoder = new TextEncoder();
export function eventSignature(secret: string, timestamp: string, body: string) {
  return "sha256=" + createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
}

interface Hook {
  url: string;
  secret: string;
  target: string;
}
function webhook(): Hook | undefined {
  const raw = Deno.env.get("DS_WORKERS_WEBHOOK_URL");
  if (!raw) return;
  const secret = Deno.env.get("DS_WORKERS_WEBHOOK_SECRET");
  if (!secret || encoder.encode(secret).length < 32) {
    throw new Error("Webhook signing needs a secret of at least 32 bytes");
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("Invalid webhook URL");
  }
  if (
    u.username || u.password || u.hash || u.search ||
    !(u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1"))
  ) {
    throw new Error("Use a trusted HTTPS webhook or 127.0.0.1 with no userinfo, query or fragment");
  }
  return { url: u.href, secret, target: createHash("sha256").update(u.href).digest("hex") };
}

interface Entry {
  event: TaskEvent;
  attempts: number;
  target: string;
}
export class Notifications {
  #history: TaskEvent[] = [];
  #subscribers = new Set<(event?: TaskEvent) => void>();
  #hook = webhook();
  #pending: Entry[] = [];
  #active = new Set<Promise<void>>();
  #abort = new AbortController();
  #failures = 0;
  #queue: string;
  constructor(home: string) {
    this.#queue = join(home, "outbox");
    if (!this.#hook) return;
    ensureDir(this.#queue);
    for (const file of Deno.readDirSync(this.#queue)) {
      if (!file.isFile || !/^[a-f0-9-]{36}\.json$/.test(file.name)) continue;
      try {
        const item = JSON.parse(Deno.readTextFileSync(join(this.#queue, file.name))) as Entry;
        if (item.target !== this.#hook.target || item.event.id + ".json" !== file.name) continue;
        if (item.attempts >= 4) this.#failures++;
        else this.#pending.push(item);
      } catch {
        log("Unreadable webhook receipt");
      }
    }
    this.#drain();
  }
  status() {
    return { enabled: !!this.#hook, pending: this.#pending.length + this.#active.size, failed: this.#failures };
  }
  push(event: TaskEvent) {
    this.#history.push(event);
    if (this.#history.length > 256) this.#history.shift();
    for (const update of this.#subscribers) update(event);
    if (!this.#hook) return;
    const item = { event, target: this.#hook.target, attempts: 0 };
    this.#write(item);
    this.#pending.push(item);
    this.#drain();
  }
  #file(item: Entry) {
    return join(this.#queue, item.event.id + ".json");
  }
  #write(item: Entry) {
    const path = this.#file(item);
    Deno.writeTextFileSync(path + ".tmp", JSON.stringify(item), { mode: 0o600 });
    Deno.renameSync(path + ".tmp", path);
  }
  #drain() {
    while (!this.#abort.signal.aborted && this.#active.size < 4 && this.#pending.length) {
      const item = this.#pending.shift()!;
      const work = this.#deliver(item).catch(() => {
        this.#failures++;
        log("Webhook delivery failed", item.event.id);
      });
      this.#active.add(work);
      work.finally(() => {
        this.#active.delete(work);
        this.#drain();
      });
    }
  }
  async #deliver(item: Entry) {
    const hook = this.#hook!, signal = this.#abort.signal;
    const body = JSON.stringify(item.event);
    while (!signal.aborted && item.attempts < 4) {
      if (item.attempts) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(end, 1000 * 2 ** (item.attempts - 1));
          function end() {
            clearTimeout(timer);
            signal.removeEventListener("abort", end);
            resolve();
          }
          signal.addEventListener("abort", end, { once: true });
        });
      }
      if (signal.aborted) return;
      const timestamp = String(Math.floor(Date.now() / 1000));
      let ok = false;
      try {
        const resp = await fetch(hook.url, {
          method: "POST",
          redirect: "error",
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          headers: {
            "content-type": "application/json",
            "x-worker-event": item.event.id,
            "x-worker-timestamp": timestamp,
            "x-worker-signature": eventSignature(hook.secret, timestamp, body),
          },
        });
        ok = resp.ok;
        await resp.body?.cancel();
      } catch { /* no request or response data in logs */ }
      if (ok) {
        try {
          Deno.removeSync(this.#file(item));
        } catch (e) {
          if (!(e instanceof Deno.errors.NotFound)) throw e;
        }
        return;
      }
      if (signal.aborted) return;
      item.attempts++;
      this.#write(item);
    }
    if (item.attempts >= 4) this.#failures++;
  }
  subscribe(signal: AbortSignal, after: string | null): Response {
    if (this.#subscribers.size >= 64) return new Response(null, { status: 429 });
    let dispose = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const update = (event?: TaskEvent) => {
          if (!event || (controller.desiredSize ?? 0) <= 0) {
            dispose();
            controller.close();
            return;
          }
          controller.enqueue(
            encoder.encode("id: " + event.id + "\nevent: task\ndata: " + JSON.stringify(event) + "\n\n"),
          );
        };
        const stop = () => update();
        dispose = () => {
          this.#subscribers.delete(update);
          signal.removeEventListener("abort", stop);
        };
        this.#subscribers.add(update);
        signal.addEventListener("abort", stop, { once: true });
        controller.enqueue(encoder.encode(": ready\n\n"));
        if (after) {
          const idx = this.#history.findIndex((e) => e.id === after);
          if (idx < 0) controller.enqueue(encoder.encode("event: reset\ndata: {}\n\n"));
          for (const item of this.#history.slice(idx + 1)) update(item);
        }
      },
      cancel: () => dispose(),
    }, { highWaterMark: 300 });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }
  async close() {
    this.#abort.abort();
    for (const update of [...this.#subscribers]) {
      try {
        update();
      } catch { /* stream already closed */ }
    }
    await Promise.allSettled(this.#active);
  }
}
