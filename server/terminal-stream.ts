// Local, observe-only herdr streams. The fixed RPC handshake is followed only by flow-control credits.
import { Buffer } from "node:buffer";
import { connect, type Socket } from "node:net";
import { InboxError } from "./inbox-index.ts";

type Paint = { bytes: string } | { cols: number; rows: number };
const streams = new Map<string, Observer>();
function frame(channel: number, kind: number, payload: Uint8Array) {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel);
  header[4] = kind;
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}
function problem() {
  return new InboxError("实时画面不可用，请检查本机 herdr-core 版本或重新连接。", 409);
}
function size(cols: unknown, rows: unknown) {
  if (
    typeof cols !== "number" || typeof rows !== "number" || !Number.isInteger(cols) || !Number.isInteger(rows) ||
    cols < 1 || cols > 600 || rows < 1 || rows > 300
  ) throw problem();
  return { cols, rows };
}
class Observer {
  readonly id = crypto.randomUUID();
  private socket: Socket;
  private buffer: Buffer = Buffer.alloc(0);
  private hello = false;
  private channel = 0;
  private ended = false;
  private busy = false;
  private paints: Paint[] = [];
  private early: { id: number; kind: number; body: Buffer }[] = [];
  private pending = 0;
  private idle?: ReturnType<typeof setTimeout>;
  private wake?: () => void;
  private ready = Promise.withResolvers<void>();
  constructor(private target: string, path: string) {
    this.socket = connect({ path });
    this.socket.on(
      "connect",
      () =>
        this.socket.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params: { framed: true } }) + "\n"),
    );
    this.socket.on("data", (chunk) => {
      try {
        this.receive(chunk);
      } catch {
        this.end();
      }
    });
    this.socket.on("error", () => this.end());
    this.socket.on("close", () => this.end());
    this.idle = setTimeout(() => this.close(), 6500);
  }
  async start() {
    await this.ready.promise;
    if (!this.channel) throw problem();
    this.keep();
    return { id: this.id };
  }
  private keep() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), 24000);
    Deno.unrefTimer(this.idle);
  }
  private receive(chunk: Buffer) {
    if (this.ended) return;
    if (chunk.length + this.pending + this.buffer.length > 1_200_000) throw problem();
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.hello) {
      const line = this.buffer.indexOf(10);
      if (line < 0) return;
      const reply = JSON.parse(this.buffer.toString("utf8", 0, line));
      this.buffer = this.buffer.subarray(line + 1);
      if (reply.id !== 0 || reply.result?.framed !== true) throw problem();
      this.hello = true;
      this.socket.write(
        frame(
          0,
          0,
          Buffer.from(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "terminal.attach",
              params: {
                terminal: this.target,
                cols: 100,
                rows: 28,
                observe: true,
                history: 60,
                resize_notifications: true,
              },
            }),
          ),
        ),
      );
    }
    while (this.buffer.length >= 9) {
      const n = this.buffer.readUInt32LE(5);
      if (n > 1_048_576) throw problem();
      if (this.buffer.length < 9 + n) return;
      const id = this.buffer.readUInt32LE(0), kind = this.buffer[4];
      const body = this.buffer.subarray(9, 9 + n);
      this.buffer = this.buffer.subarray(9 + n);
      if (id === 0 && kind === 0) {
        const reply = JSON.parse(body.toString("utf8"));
        if (reply.id !== 1 || this.channel) continue;
        const r = reply.result, t = r?.terminal;
        if (
          !r || !Number.isSafeInteger(r.channel) || r.channel <= 0 || r.channel > 4294967295 ||
          t?.address !== this.target
        ) throw problem();
        this.channel = r.channel;
        this.paints.push(size(t.cols, t.rows));
        for (const part of this.early) this.add(part.id, part.kind, part.body);
        this.early.length = 0;
        this.ready.resolve();
      } else if (!this.channel) {
        if (this.early.length >= 64 || body.length > 65536) throw problem();
        this.early.push({ id, kind, body });
      } else this.add(id, kind, body);
      if (this.ended) return;
    }
  }
  private add(id: number, kind: number, body: Buffer) {
    if (id !== this.channel || this.ended) return;
    if (this.paints.length > 1000) throw problem();
    if (kind === 0) {
      if (body.length) {
        this.paints.push({ bytes: body.toString("base64") });
        this.pending += body.length;
      }
    } else if (kind === 3 && body.length === 4) this.paints.push(size(body.readUInt16LE(0), body.readUInt16LE(2)));
    else if (kind === 2) this.end();
    this.wake?.();
  }
  async read() {
    if (this.busy) throw new InboxError("请等待上一帧完成。", 409);
    this.busy = true;
    this.keep();
    try {
      if (!this.paints.length && !this.ended) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1150);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      if (this.pending && !this.ended) {
        const payload = Buffer.alloc(4);
        payload.writeUInt32LE(this.pending);
        this.socket.write(frame(this.channel, 1, payload));
      }
      const paints = this.paints;
      this.paints = [];
      this.pending = 0;
      if (this.ended) this.close();
      return { paints, ended: this.ended };
    } finally {
      this.wake = undefined;
      this.busy = false;
    }
  }
  private end() {
    if (this.ended) return;
    this.ended = true;
    this.socket.destroy();
    this.wake?.();
    if (!this.channel) this.ready.reject(problem());
  }
  close() {
    this.end();
    clearTimeout(this.idle);
    streams.delete(this.id);
    this.paints = [];
    this.early = [];
  }
}
export async function terminalStream(
  client: string,
  params: Record<string, unknown>,
  endpoint: () => string | undefined,
) {
  if (client !== "panel") throw new InboxError("仅允许本机独立窗口连接实时终端。", 403);
  if (params.mode === "open") {
    if (streams.size >= 3) throw new InboxError("请先关闭一个实时画面。", 429);
    if (typeof params.terminal !== "string" || !/^t[a-z0-9]{1,32}$/i.test(params.terminal)) throw problem();
    const path = endpoint();
    if (!path) throw problem();
    const observer = new Observer(params.terminal, path);
    streams.set(observer.id, observer);
    try {
      return await observer.start();
    } catch {
      observer.close();
      throw problem();
    }
  }
  const observer = streams.get(String(params.id));
  if (!observer) return { ended: true, paints: [] };
  if (params.mode === "close") {
    observer.close();
    return { ended: true };
  }
  if (params.mode === "read") return await observer.read();
  throw problem();
}
export function closeTerminalStreams() {
  for (const live of streams.values()) live.close();
}
