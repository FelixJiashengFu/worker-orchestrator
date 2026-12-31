import { join } from "node:path";
import { containsSecret } from "./inbox-catalog.ts";

export type ThreadPrefs = {
  pinned?: boolean;
  muted?: boolean;
  laterUntil?: number;
  readRevision?: string;
  group?: string;
  alias?: string;
  note?: string;
  draft?: string;
  outbox?: string[];
  version?: number;
};
const KEY = /^[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const FILE = "inbox-state.json", LOCK = "inbox-state.lock";
const STORAGE = "Invalid inbox state storage", PATCH = "Invalid inbox state patch";
const TEXT_MAX: Record<string, number> = { alias: 80, group: 80, readRevision: 256, note: 4000, draft: 4000 };
const BOOLS = new Set(["pinned", "muted"]);
const TEXTS = new Set(["alias", "group", "readRevision", "note", "draft"]);
function fail(message: string): never {
  throw new Error(message);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function nonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function text(field: string, value: unknown, error: string): string {
  if (typeof value !== "string" || value.length > TEXT_MAX[field]) fail(`${error}: ${field}`);
  // Notes and drafts may contain \n; every other field is single-line.
  if (field === "note" || field === "draft" ? value.includes("\r") : /[\r\n]/.test(value)) fail(`${error}: ${field}`);
  return value;
}
function outbox(value: unknown, error: string): string[] {
  if (!Array.isArray(value) || value.length > 8 || value.length !== new Set(value).size) fail(error);
  return value.map((v) => {
    const message = text("draft", v, error);
    if (!message.trim() || message.includes("\0") || error === PATCH && containsSecret(message)) fail(error);
    return message;
  });
}
function patchPrefs(target: ThreadPrefs, patch: unknown): ThreadPrefs {
  if (!isRecord(patch)) fail(PATCH);
  const out: ThreadPrefs = { ...target };
  for (const field of Object.keys(patch)) {
    const value = patch[field];
    if (field === "outbox") {
      const pending = outbox(value, PATCH);
      if (pending.length) out.outbox = pending;
      else delete out.outbox;
    } else if (BOOLS.has(field)) {
      if (typeof value !== "boolean") fail(`${PATCH}: ${field}`);
      out[field as "pinned" | "muted"] = value;
    } else if (field === "laterUntil") {
      if (!nonNegInt(value)) fail(`${PATCH}: ${field}`);
      if (value === 0) delete out.laterUntil;
      else out.laterUntil = value;
    } else if (TEXTS.has(field)) {
      const kept = text(field, value, PATCH);
      if (kept === "") delete out[field as "alias"];
      else out[field as "alias"] = kept;
    } else {
      fail(`${PATCH}: ${field}`);
    }
  }
  return out;
}
function entry(raw: unknown): ThreadPrefs {
  if (!isRecord(raw)) fail(STORAGE);
  const out: ThreadPrefs = {};
  for (const field of Object.keys(raw)) {
    const value = raw[field];
    if (field === "outbox") {
      out.outbox = outbox(value, STORAGE);
    } else if (field === "version") {
      if (!nonNegInt(value)) fail(STORAGE);
      out.version = value;
    } else if (BOOLS.has(field)) {
      if (typeof value !== "boolean") fail(STORAGE);
      out[field as "pinned" | "muted"] = value;
    } else if (field === "laterUntil") {
      if (!nonNegInt(value)) fail(STORAGE);
      if (value > 0) out.laterUntil = value;
    } else if (TEXTS.has(field)) {
      const kept = text(field, value, STORAGE);
      if (kept !== "") out[field as "alias"] = kept;
    }
    // Unknown fields on disk are ignored.
  }
  out.version ??= 0;
  return out;
}
function load(root: string): Record<string, ThreadPrefs> {
  let raw: string;
  try {
    raw = Deno.readTextFileSync(join(root, FILE));
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return {};
    fail("Unable to read inbox state");
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    fail(STORAGE);
  }
  if (!isRecord(data) || data.v !== 1 || !isRecord(data.threads)) fail(STORAGE);
  const threads: Record<string, ThreadPrefs> = {};
  for (const key of Object.keys(data.threads)) {
    if (!KEY.test(key)) fail(STORAGE);
    threads[key] = entry(data.threads[key]);
  }
  return threads;
}
function save(root: string, threads: Record<string, ThreadPrefs>) {
  const file = join(root, FILE);
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    Deno.writeTextFileSync(temp, JSON.stringify({ v: 1, threads }), { mode: 0o600, createNew: true });
    Deno.renameSync(temp, file);
  } catch {
    try {
      Deno.removeSync(temp);
    } catch { /* never created or already renamed */ }
    fail("Unable to save inbox state");
  }
}
function locked<T>(root: string, run: () => T): T {
  Deno.mkdirSync(root, { recursive: true, mode: 0o700 });
  using lock = Deno.openSync(join(root, LOCK), { read: true, write: true, create: true, mode: 0o600 });
  if (typeof lock.tryLockSync !== "function") fail("Inbox state requires Deno 2.7 or newer");
  if (!lock.tryLockSync(true)) fail("Inbox state is busy, try again");
  return run();
}
export function readPrefs(root: string): Record<string, ThreadPrefs> {
  if (typeof root !== "string" || !root) fail("Invalid inbox state root");
  return load(root);
}
export function editPrefs(root: string, key: string, patch: unknown, expectedVersion?: number): ThreadPrefs {
  if (typeof root !== "string" || !root) fail("Invalid inbox state root");
  if (typeof key !== "string" || !KEY.test(key)) fail("Invalid inbox state key");
  if (expectedVersion !== undefined && !nonNegInt(expectedVersion)) fail("Invalid expected version");
  patchPrefs({}, patch);
  return locked(root, () => {
    const all = load(root);
    const current = all[key] ?? { version: 0 };
    const version = current.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== version) fail("Inbox state version conflict");
    if (version >= Number.MAX_SAFE_INTEGER) fail("Inbox state version limit reached");
    const next = patchPrefs(current, patch);
    next.version = version + 1;
    all[key] = next;
    save(root, all);
    return next;
  });
}
