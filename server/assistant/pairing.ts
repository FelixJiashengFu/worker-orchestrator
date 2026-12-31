import { isIP } from "node:net";
import { readJson } from "../http.ts";
import { fail, type Fields, fields, identifier, uid } from "./common.ts";
import { qrcode } from "../mobile/vendor/qrcode.mjs";

type Invitation = { id: string; offer: string; answer?: string; claim?: string; until: number };
const pending = new Map<string, Invitation>();
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/mobile.js", ["mobile.js", "text/javascript; charset=utf-8"]],
  ["/rich-text.js", ["../panel-assets/rich-text.js", "text/javascript; charset=utf-8"]],
  ["/format.js", ["../inbox/format.js", "text/javascript; charset=utf-8"]],
  ["/rtc.js", ["rtc.js", "text/javascript; charset=utf-8"]],
  ["/mobile.css", ["mobile.css", "text/css; charset=utf-8"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json"]],
  ["/icon.svg", ["icon.svg", "image/svg+xml"]],
  ["/icon-192.png", ["icon-192.png", "image/png"]],
  ["/icon-512.png", ["icon-512.png", "image/png"]],
]);
const security = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};
let server: Deno.HttpServer<Deno.NetAddr> | undefined;
let origin = "";
let cleanup: ReturnType<typeof setTimeout> | undefined;
function sessionDescription(text: unknown, type: string) {
  if (
    typeof text !== "string" || text.length > 128000 || !text.startsWith("v=0") || !text.includes("a=fingerprint:") ||
    !text.includes("m=application")
  ) {
    fail("无效的 WebRTC " + type + "。");
  }
  return text;
}
function sweep() {
  for (const [key, value] of pending) if (value.until <= Date.now()) pending.delete(key);
}
function expired() {
  return Response.json({ error: "邀请码无效、过期或已被使用。请从电脑重新邀请。" }, { status: 410, headers: security });
}
async function signaling(req: Request) {
  const path = new URL(req.url).pathname;
  const asset = assets.get(path);
  const own = new URL(origin);
  if (req.headers.get("host") !== own.host && req.headers.get("host") !== "127.0.0.1:" + server?.addr.port) {
    return expired();
  }
  if (asset && req.method === "GET") {
    return new Response(await Deno.readFile(new URL("../mobile/" + asset[0], import.meta.url)), {
      headers: { ...security, "content-type": asset[1] },
    });
  }
  if (
    path !== "/pair" || req.method !== "POST" || req.headers.get("origin") !== origin ||
    req.headers.get("content-type")?.split(";")[0] !== "application/json"
  ) return expired();
  try {
    sweep();
    const p = fields(await readJson(req.body, 160000), ["token", "answer", "claim"]);
    const s = pending.get(identifier(p.token));
    if (!s || s.until <= Date.now()) return expired();
    if (!p.answer && !s.claim) {
      s.claim = uid();
      return Response.json({ offer: s.offer, claim: s.claim, until: s.until }, { headers: security });
    }
    if (s.claim && s.claim === p.claim && !s.answer) {
      s.answer = sessionDescription(p.answer, "应答");
      return Response.json({ accepted: true }, { headers: security });
    }
  } catch { /* Expired and malformed invitations get the same response. */ }
  return expired();
}
function listen() {
  if (server) return;
  const hostname = Deno.env.get("WO_MOBILE_HOST") || "127.0.0.1";
  const configured = Deno.env.get("WO_MOBILE_ORIGIN");
  const port = Number(Deno.env.get("WO_MOBILE_PORT") || 0);
  const key = Deno.env.get("WO_MOBILE_TLS_KEY"), cert = Deno.env.get("WO_MOBILE_TLS_CERT");
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535 || port > 0 && port < 1024 || !isIP(hostname)) {
    fail("请检查移动端服务的本机 IP 与端口。");
  }
  if (hostname !== "127.0.0.1" && (!key || !cert || !configured) || !!key !== !!cert) {
    fail("对其他设备开放前请设置独立 HTTPS 地址、证书与私钥。");
  }
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== "https:" || url.origin !== configured.replace(/\/$/, "")) {
      fail("移动端公开地址应为 HTTPS 源地址，不含路径、参数或凭据。");
    }
  }
  if (configured && !port) fail("设置外部地址时还需指定固定移动端端口。");
  try {
    const tls = key && cert ? { cert: Deno.readTextFileSync(cert), key: Deno.readTextFileSync(key) } : {};
    server = Deno.serve({ hostname, port, onListen: () => {}, ...tls }, signaling);
    origin = configured?.replace(/\/$/, "") || ((key ? "https" : "http") + "://127.0.0.1:" + server.addr.port);
  } catch {
    fail("未能开启设备配对，请检查 TLS 配置和移动端端口。", 409);
  }
}
export function pairing(p: Fields, client: string) {
  if (client !== "panel") fail("请使用独立窗口发起设备配对。", 403);
  sweep();
  if (p.mode === "offer") {
    const offer = sessionDescription(p.sdp, "邀请");
    if (pending.size >= 4) fail("待接受的邀请过多，请先撤销旧邀请。", 429);
    listen();
    const key = uid(), ticket = { id: uid(), offer, until: Date.now() + 120000 };
    pending.set(key, ticket);
    const url = origin + "/#" + key;
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    const src = qr.createDataURL(6, 24);
    clearTimeout(cleanup);
    cleanup = setTimeout(() => {
      sweep();
      if (!pending.size) void closePairing();
    }, 150000);
    Deno.unrefTimer(cleanup);
    return { id: ticket.id, url, src, until: ticket.until, local: !Deno.env.get("WO_MOBILE_ORIGIN") };
  }
  const id = identifier(p.id);
  const found = [...pending.entries()].find(([, v]) => v.id === id);
  if (!found) return { ended: true };
  const [token, s] = found;
  if (p.mode === "cancel") {
    pending.delete(token);
    return { ended: true };
  }
  if (p.mode !== "poll") fail("未知的配对操作。");
  if (!s.answer) return { waiting: true };
  pending.delete(token);
  return { answer: s.answer };
}
export async function closePairing() {
  pending.clear();
  clearTimeout(cleanup);
  const current = server;
  server = undefined;
  if (current) await current.shutdown().catch(() => {});
  origin = "";
}
