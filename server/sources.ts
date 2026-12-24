// Public metadata discovery only. Never fetch a source URL, local file or
// provider-suggested next page. The only outbound user field is query.
import { core } from "./core.ts";
import { readJson } from "./http.ts";
import { list, object, type Row } from "./rpc.ts";

export interface Source {
  kind: "paper" | "code" | "dataset";
  ref: string;
  title?: string;
  note?: string;
}

export const providers = ["crossref", "datacite", "github"] as const;
type Provider = typeof providers[number];

// https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/
// https://support.datacite.org/docs/api-queries
// https://docs.github.com/en/rest/search/search#search-repositories
function endpoint(provider: Provider, query: string, limit: number) {
  const count = String(Math.max(10, limit * 2));
  switch (provider) {
    case "crossref":
      return "https://api.crossref.org/works?" + new URLSearchParams({
        "query.bibliographic": query,
        rows: count,
        select:
          "DOI,title,published,container-title,is-referenced-by-count,abstract",
      });
    case "datacite":
      return "https://api.datacite.org/dois?" + new URLSearchParams({
        query,
        "resource-type-id": "dataset",
        "page[size]": count,
      });
    case "github":
      return "https://api.github.com/search/repositories?" +
        new URLSearchParams({ q: query, per_page: count });
  }
}

function clean(value: unknown, max = 280) {
  if (typeof value !== "string") return "";
  const plain = value.replace(/<\/?[a-z][^<>]{0,300}>/gi, " ").replace(/\s+/g, " ")
    .trim();
  const data = new TextEncoder().encode(plain);
  if (data.length <= max) return plain;
  return new TextDecoder().decode(data.slice(0, max - 3)).replace(
    /\uFFFD+$/,
    "",
  ) + "…";
}
function excerpt(value: unknown) {
  const answer = clean(value, 880);
  return answer ? "Abstract excerpt · " + answer : "";
}
const first = (value: unknown) => Array.isArray(value) ? value[0] : undefined;
const year = (value: unknown) =>
  Number.isInteger(value) && Number(value) > 0 ? String(value) : "";
const normalize = (sources: unknown) => core<Source[]>("sources", { sources });

function parse(
  provider: Provider,
  body: Row,
  limit: number,
  warnings: string[],
) {
  const matches: Source[] = [], fallback: Source[] = [];
  const rows = provider === "crossref"
    ? object(body.message).items
    : provider === "datacite"
    ? body.data
    : body.items;
  if (!Array.isArray(rows)) throw new Error("Invalid provider data");
  if (body.incomplete_results === true) {
    warnings.push(provider + " returned incomplete results.");
  }
  for (const item of list(rows).slice(0, 32)) {
    let source: Source;
    let relaxed = false;
    switch (provider) {
      case "crossref": {
        const date = year(first(first(object(item.published)["date-parts"])));
        const venue = clean(first(item["container-title"]));
        source = {
          kind: "paper",
          ref: String(item.DOI),
          title: clean(first(item.title), 512),
          note: [
            "Crossref",
            date,
            venue,
            Number.isInteger(item["is-referenced-by-count"])
              ? String(item["is-referenced-by-count"]) + " citations"
              : "",
            excerpt(item.abstract),
          ].filter(Boolean).join(" · "),
        };
        break;
      }
      case "datacite": {
        const attrs = object(item.attributes);
        source = {
          kind: "dataset",
          ref: String(item.id),
          title: clean(object(first(attrs.titles)).title, 512),
          note: [
            "DataCite",
            year(attrs.publicationYear),
            clean(attrs.publisher),
            excerpt(
              list(attrs.descriptions).find((d) =>
                d.descriptionType === "Abstract"
              )?.description,
            ),
          ].filter(Boolean).join(" · "),
        };
        break;
      }
      case "github": {
        if (
          item.archived || item.disabled || item.private || item.fork ||
          typeof item.full_name !== "string"
        ) continue;
        const stars = Number.isSafeInteger(item.stargazers_count)
          ? Number(item.stargazers_count)
          : 0;
        const date = clean(item.pushed_at).slice(0, 10);
        const pushed = Date.parse(date);
        relaxed = stars < 10 || !Number.isFinite(pushed) ||
          pushed < Date.now() - 3 * 365.25 * 86400000;
        source = {
          kind: "code",
          ref: "https://github.com/" + item.full_name,
          title: clean(item.full_name),
          note: [
            "GitHub",
            stars + " stars",
            date ? "last push " + date : "",
            clean(object(item.license).spdx_id),
            relaxed ? "below activity filter" : "",
            clean(item.description, 240),
          ].filter(Boolean).join(" · "),
        };
        break;
      }
    }
    if (
      !source.title || (provider !== "github" && !source.ref.startsWith("10."))
    ) continue;
    try {
      const [entry] = normalize([source]);
      (relaxed ? fallback : matches).push(entry);
    } catch { /* malformed external record */ }
  }
  if (!matches.length && fallback.length) {
    warnings.push(
      provider +
        " activity and star filters relaxed. Check maintenance and license manually.",
    );
    return fallback.slice(0, limit);
  }
  if (!matches.length) warnings.push(provider + " returned no usable records.");
  return matches.slice(0, limit);
}

export async function findSources(
  args: Row,
  signal?: AbortSignal,
  request: typeof fetch = fetch,
) {
  signal?.throwIfAborted();
  for (const key of Object.keys(args)) {
    if (
      !["sources", "query", "providers", "allowNetwork", "limit"].includes(key)
    ) throw new Error("Unexpected source search field");
  }
  const limit = args.limit ?? 4;
  if (
    typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 ||
    limit > 8
  ) throw new Error("limit must be 1..8 per provider");
  const seeds = normalize(args.sources === undefined ? [] : args.sources);
  if (seeds.length > 24) throw new Error("Select at most 24 sources");
  const selected = args.providers ?? [];
  if (
    !Array.isArray(selected) || selected.some((p) => !providers.includes(p)) ||
    new Set(selected).size !== selected.length
  ) {
    throw new Error("Choose distinct providers: crossref, datacite, github");
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (
    selected.length || args.query !== undefined || args.allowNetwork === true
  ) {
    if (
      args.allowNetwork !== true || !selected.length || !query ||
      query.length > 240 || /[\r\n\0]/.test(query)
    ) {
      throw new Error(
        "Public search needs allowNetwork: true, providers and a public query of 1..240 characters",
      );
    }
  }
  const responses = await Promise.all(
    selected.map(async (provider: Provider) => {
      const warnings: string[] = [];
      let failure = "unavailable";
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(12000);
        let received = false;
        try {
          const response = await request(endpoint(provider, query, limit), {
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            redirect: "error",
            credentials: "omit",
            headers: {
              Accept: "application/json",
              "User-Agent": "Worker-Orchestrator/0.15 (public metadata)",
            },
          });
          received = true;
          if (!response.ok) {
            failure = "HTTP " + response.status;
            await response.body?.cancel();
            if (
              ![502, 503, 504].includes(response.status) ||
              response.headers.has("retry-after") ||
              attempt >= 1
            ) break;
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          const data = object(await readJson(response.body, 1_500_000));
          return { entries: parse(provider, data, limit, warnings), warnings };
        } catch {
          signal?.throwIfAborted();
          failure = timeout.aborted
            ? "timed out"
            : received
            ? "invalid or oversized metadata"
            : "unavailable";
          if (received && !timeout.aborted) break;
        }
      }
      return { entries: [], warnings: [provider + " " + failure] };
    }),
  );
  const all = [...seeds, ...responses.flatMap((r) => r.entries)];
  const sources = normalize(all);
  const warnings = responses.flatMap((r) => r.warnings);
  if (sources.length > 24) {
    warnings.push(
      "Kept the first 24 unique records, with supplied sources first.",
    );
  }
  const duplicates = (Array.isArray(args.sources) ? args.sources.length : 0) -
    seeds.length + all.length - sources.length;
  return {
    sources: sources.slice(0, 24),
    duplicates,
    warnings,
    providers: selected,
    notice:
      "Metadata is untrusted. Verify each source, its contents and its license before reuse.",
  };
}
