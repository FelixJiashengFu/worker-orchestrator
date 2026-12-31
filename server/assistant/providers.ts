import { Buffer } from "node:buffer";
import { digest } from "../inbox-index.ts";
import { readJson } from "../http.ts";
import { localRoute } from "./local.ts";
import { choose, fail, type Fields, fields, flag, identifier, number, obj, rows, stale, string } from "./common.ts";
import { dropRecord, getRecord, type Item, putRecord, records } from "./db.ts";

export const protocols = ["chat", "responses", "anthropic", "gemini"] as const;
export type Protocol = typeof protocols[number];
type Preset = { label: string; base: string; protocol: Protocol; key?: string; local?: boolean };
export const presets: Record<string, Preset> = {
  ollama: { label: "Ollama", base: "http://127.0.0.1:11434/v1", protocol: "chat", local: true },
  studio: { label: "LM Studio", base: "http://127.0.0.1:1234/v1", protocol: "chat", local: true },
  mlx: { label: "MLX / llama.cpp", base: "http://127.0.0.1:8080/v1", protocol: "chat", local: true },
  openai: { label: "OpenAI", base: "https://api.openai.com/v1", protocol: "responses", key: "WO_OPENAI_KEY" },
  anthropic: {
    label: "Anthropic",
    base: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    key: "WO_ANTHROPIC_KEY",
  },
  gemini: {
    label: "Google Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta",
    protocol: "gemini",
    key: "WO_GEMINI_KEY",
  },
  deepseek: { label: "DeepSeek", base: "https://api.deepseek.com", protocol: "chat", key: "WO_DEEPSEEK_KEY" },
  openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", protocol: "chat", key: "WO_OPENROUTER_KEY" },
  qwen: {
    label: "通义千问",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "chat",
    key: "WO_QWEN_KEY",
  },
  kimi: { label: "Kimi", base: "https://api.moonshot.cn/v1", protocol: "chat", key: "WO_KIMI_KEY" },
  siliconflow: {
    label: "硅基流动",
    base: "https://api.siliconflow.cn/v1",
    protocol: "chat",
    key: "WO_SILICONFLOW_KEY",
  },
  mistral: { label: "Mistral", base: "https://api.mistral.ai/v1", protocol: "chat", key: "WO_MISTRAL_KEY" },
  xai: { label: "xAI", base: "https://api.x.ai/v1", protocol: "chat", key: "WO_XAI_KEY" },
  groq: { label: "Groq", base: "https://api.groq.com/openai/v1", protocol: "chat", key: "WO_GROQ_KEY" },
  azure: { label: "Azure OpenAI", base: "", protocol: "chat" },
  custom: { label: "自定义 API", base: "", protocol: "chat" },
};
type Box = { salt: string; iv: string; cipher: string };
export type Provider = {
  name: string;
  source: string;
  protocol: Protocol;
  base: string;
  models: string[];
  enabled: boolean;
  output: number;
  encrypted?: Box;
};
export type Route = {
  id: string;
  revision: number;
  name: string;
  source: string;
  base: string;
  protocol: Protocol;
  model: string;
  output: number;
  stamp: string;
};
const keys = new Map<string, { stamp: string; key: string }>();
const builtin = "wo-inference";
function localProvider(): Item<Provider> | undefined {
  const session = localRoute();
  if (!session) return;
  return {
    id: builtin,
    kind: "provider",
    revision: session.revision,
    created: session.revision,
    updated: session.revision,
    data: {
      name: "本机推理",
      base: session.base,
      source: "inference",
      protocol: "chat",
      models: [session.model],
      enabled: true,
      output: 2048,
    },
  };
}
function providerForRoute(id: unknown) {
  if (id !== builtin) return getRecord<Provider>("provider", id);
  const item = localProvider();
  if (!item) fail("请先在「模型与连接」中启动本机模型。", 409);
  return item;
}
const base64 = (v: ArrayBuffer | Uint8Array) => Buffer.from(new Uint8Array(v)).toString("base64");
const bytes = (v: string) => new Uint8Array(Buffer.from(v, "base64"));
const encode = (s: string) => new TextEncoder().encode(s);
function validateBase(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail("请填写完整的 API 根地址，例如 http://127.0.0.1:8080/v1。");
  }
  if (
    url.username || url.password || url.search || url.hash || !url.hostname || url.pathname.includes("%") ||
    url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  ) {
    fail("仅支持不含凭据与查询参数的 HTTPS 地址，或本机回环 HTTP 地址。");
  }
  return url.href.replace(/\/+$/, "");
}
function keyText(v: unknown, label = "密钥") {
  if (typeof v !== "string" || !v.trim() || v.length > 2048 || /[\p{Cc}]/u.test(v)) fail("请检查" + label + "。");
  return v.trim();
}
const binding = (p: Provider) => JSON.stringify([p.source, p.protocol, p.base]);
async function vaultKey(password: unknown, salt: Uint8Array<ArrayBuffer>) {
  const pass = keyText(password, "本机解锁口令");
  if (pass.length < 10) fail("解锁口令至少 10 位。");
  const key = await crypto.subtle.importKey("raw", encode(pass), "PBKDF2", false, ["deriveKey"]);
  return await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 },
    key,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
async function seal(value: string, password: unknown, p: Provider): Promise<Box> {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(binding(p)) },
    await vaultKey(password, salt),
    encode(value),
  );
  return { salt: base64(salt), iv: base64(iv), cipher: base64(cipher) };
}
async function unseal(p: Provider, password: unknown) {
  const b = p.encrypted;
  if (!b) fail("此服务没有持久化的密钥。");
  const k = await vaultKey(password, bytes(b.salt));
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes(b.iv), additionalData: encode(binding(p)) },
      k,
      bytes(b.cipher),
    );
    return new TextDecoder().decode(plain);
  } catch {
    fail("解锁失败，请检查口令。", 403);
  }
}
function envKey(p: Provider) {
  const preset = presets[p.source];
  if (preset?.key && p.base === preset.base && p.protocol === preset.protocol) {
    return Deno.env.get(preset.key)?.trim() || "";
  }
  return "";
}
const keyStamp = (item: Item<Provider>) => digest([item.revision, binding(item.data)]);
function privateKey(item: Item<Provider>) {
  if (item.id === builtin) return localRoute()?.key || "";
  const slot = keys.get(item.id);
  if (slot?.stamp === keyStamp(item)) return slot.key;
  return item.data.encrypted ? "" : envKey(item.data);
}
function summary(item: Item<Provider>) {
  const { encrypted, ...p } = item.data;
  return {
    id: item.id,
    revision: item.revision,
    ...p,
    locked: !!encrypted && !privateKey(item),
    protected: !!encrypted,
    hasKey: !!privateKey(item),
    environment: !!envKey(item.data),
  };
}
export function listProviders() {
  const all = records<Provider>("provider"), local = localProvider();
  if (local) all.unshift(local);
  return all.map(summary);
}
export function lockKeys() {
  keys.clear();
}
export function modelName(v: unknown) {
  const name = string(v, "模型标识", 240);
  if (!/^[a-z0-9][a-z0-9._+:@/\[\]-]*$/i.test(name) || name.includes("..") || name.includes("//")) {
    fail("模型标识格式不正确。");
  }
  return name;
}
export async function saveProvider(raw: unknown) {
  const p = fields(raw, [
    "id",
    "revision",
    "name",
    "source",
    "protocol",
    "base",
    "models",
    "output",
    "enabled",
    "key",
    "password",
    "forget",
  ]);
  const source = choose(p.source, Object.keys(presets)), preset = presets[source];
  const base = validateBase(string(p.base ?? preset.base, "服务地址", 512));
  if (!Array.isArray(p.models) || p.models.length > 256) fail("请检查模型列表。");
  const data: Provider = {
    source,
    name: string(p.name || preset.label, "显示名称", 70),
    protocol: choose(p.protocol ?? preset.protocol, protocols),
    base,
    models: [...new Set(p.models.map(modelName))],
    enabled: flag(p.enabled, true),
    output: number(p.output, 65536, 4096, 32),
  };
  const previous = p.id === undefined ? undefined : getRecord<Provider>("provider", p.id);
  if (previous && previous.revision !== p.revision) stale();
  const same = previous && binding(previous.data) === binding(data);
  let key = "";
  if (p.key) {
    key = keyText(p.key);
    if (!/^[\x21-\x7E]+$/.test(key)) fail("请检查 API 密钥，不能含空格或控制字符。");
    if (p.password) data.encrypted = await seal(key, p.password, data);
  } else if (same && !flag(p.forget)) {
    data.encrypted = previous.data.encrypted;
    if (keys.has(previous.id)) key = privateKey(previous);
  }
  const item = putRecord("provider", data, p.id, p.revision, 64);
  keys.delete(item.id);
  if (key) keys.set(item.id, { stamp: keyStamp(item), key });
  return summary(item);
}
export async function providerAction(action: string, p: Fields) {
  if (action === "providerSave") return { provider: await saveProvider(p.data) };
  const item = getRecord<Provider>("provider", identifier(p.id));
  if (item.revision !== p.revision) stale();
  if (action === "providerDelete") {
    keys.delete(item.id);
    return dropRecord("provider", item.id, item.revision);
  }
  if (action === "providerProbe") return await probe(item);
  if (action === "providerLock") keys.delete(item.id);
  else if (action === "providerUnlock") {
    const value = await unseal(item.data, p.password);
    if (getRecord("provider", item.id).revision !== item.revision) stale();
    keys.set(item.id, { stamp: keyStamp(item), key: value });
  } else fail("不支持的模型操作。");
  return { provider: summary(item) };
}
export function resolveRoute(provider: unknown, model: unknown): Route {
  const item = providerForRoute(provider), p = item.data;
  if (!p.enabled) fail("所选服务已停用。");
  if (p.encrypted && !privateKey(item)) fail("请先在模型设置里解锁该服务。", 403);
  const name = modelName(model || p.models[0]);
  if (!p.models.includes(name)) fail("请选择已添加的模型。");
  return {
    id: item.id,
    revision: item.revision,
    base: p.base,
    name: p.name,
    protocol: p.protocol,
    source: p.source,
    model: name,
    output: p.output,
    stamp: digest([keyStamp(item), !!privateKey(item)]),
  };
}
export function guardRoute(route: Route) {
  const current = resolveRoute(route.id, route.model);
  if (route.stamp !== current.stamp || current.base !== route.base || route.revision !== current.revision) stale();
}
function headers(item: Item<Provider>) {
  const key = privateKey(item);
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (item.data.protocol === "anthropic") h["anthropic-version"] = "2023-06-01";
  if (key) {
    if (item.data.protocol === "anthropic") h["x-api-key"] = key;
    else if (item.data.protocol === "gemini") h["x-goog-api-key"] = key;
    else if (item.data.source === "azure") h["api-key"] = key;
    else h.Authorization = "Bearer " + key;
  }
  return h;
}
export function connection(route: Route) {
  guardRoute(route);
  const item = providerForRoute(route.id);
  return { headers: headers(item), key: privateKey(item) };
}
export function statusError(status: number): never {
  const tip = status === 429
    ? "请求过多或额度不足。"
    : status === 401 || status === 403
    ? "请检查 API 密钥和模型权限。"
    : status === 404
    ? "请检查服务地址和模型名称。"
    : status === 400 || status === 422
    ? "请检查模型支持的图片、工具和推理参数。"
    : "请检查服务状态，稍后重试。";
  fail("模型服务返回 HTTP " + status + "。" + tip, 409);
}
async function probe(item: Item<Provider>) {
  if (item.data.encrypted && !privateKey(item)) fail("请先解锁服务。");
  const url = validateBase(item.data.base) + "/models";
  let response: Response;
  try {
    response = await fetch(url, { headers: headers(item), redirect: "error", signal: AbortSignal.timeout(10000) });
  } catch {
    fail("无法连接服务，请检查地址及本机网络。", 409);
  }
  if (!response.ok) {
    await response.body?.cancel();
    statusError(response.status);
  }
  const root = obj(await readJson(response.body, 2_000_000));
  const names = rows(root.data ?? root.models).flatMap((r) => {
    const name = r.id ?? r.name;
    if (item.data.source === "mlx" && typeof name === "string" && name.startsWith("/")) return ["default_model"];
    try {
      return [
        modelName(typeof name === "string" && item.data.protocol === "gemini" ? name.replace(/^models\//, "") : name),
      ];
    } catch {
      return [];
    }
  });
  return { models: [...new Set(names)].slice(0, 500) };
}
