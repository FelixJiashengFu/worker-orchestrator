import type { ProjectItem } from "./project-store.ts";

type Knowledge = Pick<ProjectItem, "title" | "text" | "enabled" | "pinned" | "kind">;
type Excerpt = { title: string; start: number; end: number; text: string };

const LIMIT = 10000;
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{Letter}\p{Number}_]+/gu;
function terms(text: string) {
  const tokens = new Set<string>();
  for (const word of text.normalize("NFKC").toLowerCase().match(WORDS) ?? []) {
    if (tokens.size >= 64) break;
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
      const chars = Array.from(word);
      if (chars.length === 1) tokens.add(word);
      for (let i = 1; i < chars.length && tokens.size < 64; i++) tokens.add(chars[i - 1] + chars[i]);
    } else if (word.length <= 80) tokens.add(word);
  }
  return [...tokens];
}
function excerpt(d: Knowledge, start: number, end: number): Excerpt {
  if (start && /[\uDC00-\uDFFF]/.test(d.text[start])) start++;
  if (end < d.text.length && /[\uD800-\uDBFF]/.test(d.text[end - 1])) end--;
  return { title: d.title, start, end, text: d.text.slice(start, end) };
}

// Keep small libraries whole. For larger ones rank overlapping passages, downweighting common terms.
export function retrieve(items: Knowledge[], query: string, mode: "context" | "search" = "context") {
  const docs = items.filter((i) => i.enabled && i.kind === "knowledge");
  const total = docs.reduce((n, d) => n + d.title.length + d.text.length + 30, 0);
  if (mode === "context" && total <= LIMIT) {
    return {
      partial: false,
      excerpts: docs.map((d) => excerpt(d, 0, d.text.length)),
    };
  }
  const keys = terms(query);
  const hits = keys.map(() => 0);
  const chunks = [];
  for (const doc of docs) {
    const title = doc.title.normalize("NFKC").toLowerCase();
    for (let start = 0; start < doc.text.length; start += 1080) {
      const end = Math.min(start + 1200, doc.text.length);
      const part = doc.text.slice(start, end).normalize("NFKC").toLowerCase();
      const matches = [];
      for (const [i, key] of keys.entries()) {
        const at = part.indexOf(key);
        const weight = (title.includes(key) ? 2 : 0) + (at < 0 ? 0 : part.indexOf(key, at + key.length) < 0 ? 1 : 1.25);
        if (weight) {
          hits[i]++;
          matches.push({ i, weight });
        }
      }
      if (mode === "context" || matches.length) chunks.push({ doc, start, end, matches });
      if (end === doc.text.length) break;
    }
  }
  const rank = chunks.map((c) => ({
    ...c,
    score: (c.doc.pinned ? 1.5 : 0) +
      c.matches.reduce((s, m) => s + m.weight * (1 + Math.log((chunks.length + 1) / (hits[m.i] + 1))), 0),
  }));
  rank.sort((a, b) => b.score - a.score || a.start - b.start);
  const excerpts: Excerpt[] = [];
  let left = LIMIT;
  for (const { doc, start, end, score } of rank) {
    if (!score && start > 0) continue;
    const available = left - doc.title.length - 30;
    if (available < 160 || excerpts.length >= 20) break;
    const part = excerpt(doc, start, Math.min(end, start + available));
    left -= part.title.length + part.text.length + 30;
    excerpts.push(part);
  }
  return { partial: true, excerpts };
}
