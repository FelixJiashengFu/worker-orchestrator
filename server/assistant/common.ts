import { containsSecret } from "../inbox-catalog.ts";
import { InboxError } from "../inbox-index.ts";
import { redact } from "../util.ts";

export type Fields = Record<string, unknown>;
export function fail(message: string, status = 400): never {
  throw new InboxError(message, status);
}
export function stale(): never {
  fail("内容已变化、确认已使用或已过期。请刷新后再预览。", 409);
}
export function fields(value: unknown, allowed?: string[]): Fields {
  if (
    !value || typeof value !== "object" || Array.isArray(value) ||
    allowed && Object.keys(value).some((k) => !allowed.includes(k))
  ) fail("参数格式不正确。");
  return value as Fields;
}
export const obj = (v: unknown): Fields => v && typeof v === "object" && !Array.isArray(v) ? v as Fields : {};
export const rows = (v: unknown): Fields[] => Array.isArray(v) ? v.map(obj) : [];
export const uid = () => crypto.randomUUID();
export function identifier(v: unknown) {
  if (typeof v !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,96}$/i.test(v)) fail("请选择有效的记录。");
  return v;
}
export function string(v: unknown, label: string, max: number, optional = false, multiline = false): string {
  if (optional && v === undefined) return "";
  if (
    typeof v !== "string" || v.length > max || !optional && !v.trim() || (!multiline && /\p{Cc}/u.test(v)) ||
    v.includes("\0") || !v.isWellFormed()
  ) fail("请检查" + label + "，最多 " + max + " 字。");
  if (containsSecret(v)) fail(label + "疑似包含密钥，请移除敏感内容。");
  return multiline ? v : v.trim();
}
export function number(v: unknown, max: number, fallback = 0, min = 0): number {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) fail("数值不在允许的范围内。");
  return v;
}
export function flag(v: unknown, fallback = false) {
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") fail("请检查开关设置。");
  return v;
}
export function choose<T extends string>(v: unknown, allowed: readonly T[]): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) fail("不支持所选选项。");
  return v as T;
}
export function strings(v: unknown, limit: number): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > limit) fail("所选内容过多，最多 " + limit + " 项。");
  return [...new Set(v.map(identifier))];
}
export function scrub(v: unknown, limit = 16000): string {
  if (typeof v !== "string") return "";
  if (v.length > 8192 && containsSecret(v) || /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(v)) {
    return "［已隐藏可能包含密钥的内容］";
  }
  const text = v.length > 8192 ? v : redact(v);
  return text.slice(0, limit).replace(/[^\P{Cc}\n\t\r]/gu, "") + (text.length > limit ? "\n…（已截取）" : "");
}
export class Confirmations<T> {
  private pending = new Map<string, { client: string; plan: T; until: number }>();
  preview(client: string, plan: T, ms = 90000) {
    const now = Date.now(), token = uid(), until = now + ms;
    for (const [id, p] of this.pending) if (now >= p.until) this.pending.delete(id);
    if (this.pending.size >= 32) fail("待确认的请求过多，请稍后再试。", 429);
    this.pending.set(token, { client, plan: structuredClone(plan), until });
    return { token, until };
  }
  take(client: string, token: unknown) {
    const id = identifier(token);
    const stored = this.pending.get(id);
    if (!stored || stored.client !== client || stored.until <= Date.now()) stale();
    this.pending.delete(id);
    return stored.plan;
  }
  clear() {
    this.pending.clear();
  }
}
