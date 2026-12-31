import { readJson } from "../http.ts";
import type { Peer, Row } from "../rpc.ts";
import { fail, fields } from "./common.ts";

export type Remote = { url: string; token?: string };
export function remoteServer(config: Row): Remote {
  const url = new URL(String(config.url));
  if (
    url.username || url.password || url.search || url.hash || !url.hostname ||
    url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  ) fail("MCP 地址必须是 HTTPS 或本机回环 HTTP，不得携带凭据和参数。");
  if (!config.tokenEnv) return { url: url.href };
  if (typeof config.tokenEnv !== "string" || !/^WO_MCP_[A-Z0-9_]{1,64}$/.test(config.tokenEnv)) {
    fail("请为 MCP 服务指定 WO_MCP_ 开头的专用环境变量。");
  }
  const token = Deno.env.get(config.tokenEnv);
  if (!token || !/^[\x21-\x7e]{1,8192}$/.test(token)) fail("请检查此 MCP 服务的专用授权变量。");
  return { url: url.href, token };
}

async function events(response: Response, id: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  const decoder = new TextDecoder();
  let bytes = 0, buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2_000_000) throw new Error();
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop()!;
      for (const packet of parts) {
        const data = packet.split(/\r?\n/).filter((s) => s.startsWith("data:")).map((s) => s.slice(5).trimStart()).join(
          "\n",
        );
        if (!data) continue;
        const msg = fields(JSON.parse(data));
        if (msg.id === id && !msg.method) return msg;
      }
    }
    throw new Error();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// One fresh, short-lived Streamable HTTP connection per confirmed operation.
export async function withRemote<T>(remote: Remote, work: (peer: Peer) => Promise<T>) {
  const signal = AbortSignal.timeout(40000);
  let next = 0;
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  });
  if (remote.token) headers.set("Authorization", "Bearer " + remote.token);
  async function call(method: string, params?: Row, id?: number): Promise<Row> {
    const res = await fetch(remote.url, {
      method: "POST",
      headers,
      signal,
      redirect: "error",
      credentials: "omit",
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id }),
    });
    if (!res.ok || id === undefined) {
      await res.body?.cancel();
      if (!res.ok) throw new Error();
      return {};
    }
    const type = res.headers.get("content-type")?.split(";")[0].toLowerCase().trim();
    const message = type === "text/event-stream" ? await events(res, id) : fields(await readJson(res.body));
    if (message.jsonrpc !== "2.0" || message.id !== id || message.error || !message.result) throw new Error();
    const result = fields(message.result);
    if (method === "initialize") {
      const version = String(result.protocolVersion);
      if (!["2025-03-26", "2025-06-18", "2025-11-25"].includes(version)) throw new Error();
      headers.set("MCP-Protocol-Version", version);
      const issued = res.headers.get("Mcp-Session-Id");
      if (issued) {
        if (!/^[\x21-\x7e]{1,1024}$/.test(issued)) throw new Error();
        headers.set("Mcp-Session-Id", issued);
      }
    }
    return result;
  }
  try {
    return await work({
      request: (method, params) => call(method, params, ++next),
      notify: async (method, params) => {
        await call(method, params);
      },
    });
  } finally {
    if (headers.has("Mcp-Session-Id")) {
      await fetch(remote.url, {
        method: "DELETE",
        headers,
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(2000),
      }).then((r) => r.body?.cancel()).catch(() => {});
    }
  }
}
