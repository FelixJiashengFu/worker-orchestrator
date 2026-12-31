// Isolated per-workspace storage for user-selected memory and saved artifacts.
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { redact } from "./util.ts";

export type Card = {
  id: string;
  kind: "memory" | "artifact";
  title: string;
  text: string;
  tags: string[];
  source?: string;
  language?: string;
  createdAt: number;
  updatedAt: number;
  version: number;
};
const MAX_RECORDS = 400, MAX_BYTES = 10 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,128}$(?![\s\S])/;
const SOURCE = /^[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9][A-Za-z0-9_-]{0,39}$(?![\s\S])/;
const badChars = (s: string) =>
  [...s].some((c) => {
    const n = c.codePointAt(0)!;
    return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029;
  });
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/i;
// redact() is quadratic on long unbroken strings; screen markers first for large text.
const SECRET_HINT = /sk-|gh|hf_|npm_|xox|aiza|akia|eyj|authorization|bearer|:\/\/|api|token|secret|password/i;
const CRED_PATTERNS = [
  /\b(?:sk-|gh[pousr]_|github_pat_|hf_|npm_(?!config_)|xox[baprs]-|AIza|AKIA)[A-Za-z0-9_-]{8,}/,
  /\beyJ[\w-]{10,}(?:\.[\w-]+)*/,
  /(authorization["']?\s*[:=]\s*["']?(?:\w+\s+)?)[^\s"',]+/i,
  /\b(bearer\s+)[^\s"',]+/i,
  /((?:api[_-]?key|token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',]+/i,
];
function urlCredentials(s: string): boolean {
  for (let at = s.indexOf("://"); at >= 0; at = s.indexOf("://", at + 3)) {
    let i = at - 1, letter = false;
    while (i >= 0 && /[A-Za-z0-9+.-]/.test(s[i])) {
      if (/[a-z]/i.test(s[i])) letter = true;
      i--;
    }
    if (!letter) continue;
    let j = at + 3, n = 0;
    while (j < s.length && !/\s/.test(s[j]) && s[j] !== "/" && s[j] !== "@") {
      j++;
      n++;
    }
    if (n > 0 && s[j] === "@") return true;
  }
  return false;
}
function redacts(s: string): boolean {
  if (s.length <= 8192) return redact(s) !== s;
  return SECRET_HINT.test(s) && (CRED_PATTERNS.some((p) => p.test(s)) || urlCredentials(s));
}
const INPUT_KEYS = new Set(["kind", "title", "text", "tags", "source", "language", "id", "version"]);
const CARD_KEYS = new Set(["id", ...INPUT_KEYS, "createdAt", "updatedAt"]);
const TEXT = new TextEncoder(), UTF8 = new TextDecoder("utf-8", { fatal: true });
const len = (s: string) => [...s].length;
class CatalogError extends Error {}
function fail(message: string): never {
  throw new CatalogError(message);
}
export const containsSecret = (s: string) => (s.includes("-----BEGIN") && PRIVATE_KEY.test(s)) || redacts(s);
const secret = containsSecret;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
type Fields = Omit<Card, "id" | "createdAt" | "updatedAt" | "version">;
function content(o: Record<string, unknown>): Fields {
  const kind = o.kind;
  if (kind !== "memory" && kind !== "artifact") fail("Invalid card kind");
  const title = o.title;
  if (
    typeof title !== "string" || len(title) < 1 || len(title) > 100 || !title.trim() || badChars(title) || secret(title)
  ) fail("Invalid card title");
  const text = o.text, max = kind === "memory" ? 4000 : 100000;
  if (typeof text !== "string" || len(text) < 1 || len(text) > max || !text.trim() || secret(text)) {
    fail("Invalid card text");
  }
  if (!Array.isArray(o.tags) || o.tags.length > 8) fail("Invalid card tags");
  const tags: string[] = [];
  for (const tag of o.tags) {
    if (typeof tag !== "string" || len(tag) < 1 || len(tag) > 24 || !tag.trim() || badChars(tag) || secret(tag)) {
      fail("Invalid card tags");
    }
    tags.push(tag);
  }
  if (new Set(tags).size !== tags.length) fail("Invalid card tags");
  const source = o.source, language = o.language;
  if (source !== undefined && (typeof source !== "string" || !SOURCE.test(source) || secret(source))) {
    fail("Invalid card source");
  }
  if (
    language !== undefined &&
    (typeof language !== "string" || len(language) > 32 || badChars(language) || secret(language))
  ) fail("Invalid card language");
  return {
    kind,
    title,
    text,
    tags,
    ...(source === undefined ? {} : { source }),
    ...(language === undefined ? {} : { language }),
  };
}
type Change = { mode: "create"; fields: Fields } | { mode: "update"; id: string; version: number; fields: Fields };
function parseInput(input: unknown): Change {
  if (typeof input !== "object" || input === null || Array.isArray(input)) fail("Invalid card input");
  const o = input as Record<string, unknown>;
  if (Object.keys(o).some((k) => !INPUT_KEYS.has(k)) || !["kind", "title", "text", "tags"].every((k) => has(o, k))) {
    fail("Invalid card fields");
  }
  const fields = content(o);
  if ((o.id === undefined) !== (o.version === undefined)) fail("Invalid card identifier");
  if (o.id === undefined) return { mode: "create", fields };
  if (typeof o.id !== "string" || !ID.test(o.id)) fail("Invalid card id");
  if (typeof o.version !== "number" || !Number.isSafeInteger(o.version) || o.version < 1) fail("Invalid card version");
  return { mode: "update", id: o.id, version: o.version, fields };
}
function stored(v: unknown): Card {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail("Invalid card storage");
  const o = v as Record<string, unknown>;
  const required = ["id", "kind", "title", "text", "tags", "createdAt", "updatedAt", "version"];
  if (Object.keys(o).some((k) => !CARD_KEYS.has(k)) || !required.every((k) => has(o, k))) fail("Invalid card storage");
  if (typeof o.id !== "string" || !ID.test(o.id)) fail("Invalid card storage");
  const fields = content(o);
  if (
    typeof o.createdAt !== "number" || !Number.isSafeInteger(o.createdAt) || o.createdAt < 0 ||
    typeof o.updatedAt !== "number" || !Number.isSafeInteger(o.updatedAt) || o.updatedAt < o.createdAt ||
    typeof o.version !== "number" || !Number.isSafeInteger(o.version) || o.version < 1
  ) fail("Invalid card storage");
  return { id: o.id, ...fields, createdAt: o.createdAt, updatedAt: o.updatedAt, version: o.version };
}
function catalogPath(root: string, repo: string) {
  if (typeof root !== "string" || typeof repo !== "string") fail("Invalid catalog location");
  return join(root, "inbox-cards", createHash("sha256").update(repo).digest("hex") + ".json");
}
function load(file: string): Card[] {
  let raw = new Uint8Array();
  try {
    const stat = Deno.statSync(file);
    if (!stat.isFile || stat.size > MAX_BYTES) fail("Invalid card storage");
    raw = Deno.readFileSync(file);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    fail("Invalid card storage");
  }
  if (raw.length > MAX_BYTES) fail("Invalid card storage");
  let data: unknown = null, cards: Card[] = [];
  try {
    data = JSON.parse(UTF8.decode(raw));
    if (!Array.isArray(data) || data.length > MAX_RECORDS) fail("Invalid card storage");
    cards = data.map(stored);
  } catch {
    fail("Invalid card storage");
  }
  if (new Set(cards.map((c) => c.id)).size !== cards.length) fail("Invalid card storage");
  return cards;
}
function writeLocked(root: string, repo: string, change: (cards: Card[]) => Card[]): Card[] {
  const file = catalogPath(root, repo), dir = dirname(file), stem = basename(file, ".json");
  let lock: Deno.FsFile | undefined, tmp: string | undefined;
  try {
    Deno.mkdirSync(dir, { recursive: true, mode: 0o700 });
    Deno.chmodSync(dir, 0o700);
    lock = Deno.openSync(join(dir, stem + ".lock"), { create: true, read: true, write: true, mode: 0o600 });
    if (typeof lock.tryLockSync !== "function" || !lock.tryLockSync(true)) fail("Catalog is busy");
    const cards = change(load(file));
    if (cards.length > MAX_RECORDS) fail("Catalog record limit reached");
    const json = JSON.stringify(cards);
    if (TEXT.encode(json).length > MAX_BYTES) fail("Catalog size limit reached");
    tmp = join(dir, stem + "." + crypto.randomUUID() + ".tmp");
    Deno.writeTextFileSync(tmp, json, { createNew: true, mode: 0o600 });
    Deno.chmodSync(tmp, 0o600);
    Deno.renameSync(tmp, file);
    tmp = undefined;
    return cards;
  } catch (e) {
    if (e instanceof CatalogError) throw e;
    throw new CatalogError("Unable to update catalog");
  } finally {
    if (tmp !== undefined) {
      try {
        Deno.removeSync(tmp);
      } catch { /* best effort */ }
    }
    try {
      lock?.close();
    } catch { /* release */ }
  }
}
const makeCard = (id: string, fields: Fields, createdAt: number, updatedAt: number, version: number): Card => ({
  id,
  ...fields,
  createdAt,
  updatedAt,
  version,
});
export function readCards(root: string, repo: string): Card[] {
  return load(catalogPath(root, repo)).map((card, index) => ({ card, index }))
    .sort((a, b) => b.card.updatedAt - a.card.updatedAt || b.index - a.index).map((e) => e.card);
}
export function putCard(root: string, repo: string, input: unknown): Card {
  const change = parseInput(input);
  let saved: Card | undefined;
  writeLocked(root, repo, (cards) => {
    const now = Date.now();
    if (change.mode === "create") {
      if (cards.length >= MAX_RECORDS) fail("Catalog record limit reached");
      saved = makeCard(crypto.randomUUID(), change.fields, now, now, 1);
      return [...cards, saved];
    }
    const index = cards.findIndex((c) => c.id === change.id);
    if (index < 0) fail("Card not found");
    const old = cards[index];
    if (old.kind !== change.fields.kind) fail("Card kind cannot change");
    if (old.version !== change.version) fail("Card version conflict");
    saved = makeCard(old.id, change.fields, old.createdAt, Math.max(now, old.updatedAt + 1), old.version + 1);
    return [...cards.filter((_, i) => i !== index), saved];
  });
  return saved!;
}
export function removeCard(root: string, repo: string, id: string, version: number): void {
  if (typeof id !== "string" || !ID.test(id)) fail("Invalid card id");
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) fail("Invalid card version");
  writeLocked(root, repo, (cards) => {
    const index = cards.findIndex((c) => c.id === id);
    if (index < 0) fail("Card not found");
    if (cards[index].version !== version) fail("Card version conflict");
    return cards.filter((_, i) => i !== index);
  });
}
