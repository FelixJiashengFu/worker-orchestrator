import { readJson } from "../http.ts";
import { findSources } from "../sources.ts";
import { choose, fail, obj, rows, scrub, string } from "./common.ts";

export const searchEngines = () => [
  ...Deno.env.get("WO_BRAVE_KEY") ? ["Brave"] : [],
  ...Deno.env.get("WO_SEARXNG") ? ["SearXNG"] : [],
  "百科",
  "论文",
  "项目源码",
];
function entry(title: unknown, url: unknown, description: unknown = "") {
  try {
    if (typeof title !== "string" || typeof url !== "string") return [];
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.href.length > 2500) return [];
    return [{
      title: scrub(title, 165),
      url: u.href,
      description: scrub(String(description ?? "").replace(/<[^>]*>/g, " "), 420),
    }];
  } catch {
    return [];
  }
}
export async function search(raw: unknown, which?: unknown) {
  const query = string(raw, "公开搜索词", 200);
  const providers = searchEngines();
  const engine = choose(which || providers[0], providers);
  try {
    if (engine === "论文" || engine === "项目源码") {
      const data = await findSources({
        query,
        providers: engine === "论文" ? ["crossref", "datacite"] : ["github"],
        allowNetwork: true,
        limit: 6,
      });
      const results = data.sources.flatMap((r) =>
        entry(r.title || r.ref, r.ref.startsWith("10.") ? "https://doi.org/" + r.ref : r.ref, r.note)
      );
      return { engine, query, results, warning: data.warnings.length ? "部分来源暂时不可用。" : "" };
    }
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "WorkerOrchestrator/0.19 (https://github.com/FelixJiashengFu/worker-orchestrator)",
    };
    const lang = /[\u3400-\u9FFF]/.test(query) ? "zh" : "en";
    let url = new URL("https://" + lang + ".wikipedia.org/w/api.php");
    if (engine === "Brave") {
      url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.search = new URLSearchParams({ q: query, count: "12" }).toString();
      headers["X-Subscription-Token"] = Deno.env.get("WO_BRAVE_KEY")!;
    } else if (engine === "SearXNG") {
      url = new URL(Deno.env.get("WO_SEARXNG")!);
      if (
        url.username || url.password ||
        url.protocol !== "https:" &&
          !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      ) throw new Error();
      url.search = new URLSearchParams({ q: query, format: "json" }).toString();
    } else {url.search = new URLSearchParams({
        action: "opensearch",
        search: query,
        limit: "12",
        namespace: "0",
        format: "json",
      }).toString();}
    const response = await fetch(url, {
      headers,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const data = await readJson(response.body, 2_000_000);
    if (obj(data).error) throw new Error();
    if (Array.isArray(data) && Array.isArray(data[1])) {
      const results = data[1].flatMap((title: unknown, i: number) => entry(title, data[3]?.[i], data[2]?.[i]));
      return { engine, query, results };
    }
    const results = rows(obj(data).results ?? obj(obj(data).web).results).slice(0, 16).flatMap((r) =>
      entry(r.title, r.url, r.description ?? r.content)
    );
    return { engine, query, results };
  } catch {
    fail("检索服务暂时不可用，请检查网络或更换来源。", 409);
  }
}
