import { strict as assert } from "node:assert";
import { findSources } from "../server/sources.ts";

const seed = {
  kind: "paper",
  ref: "doi:10.1234/XYZ",
  title: "Selected",
  note: "Private notes",
} as const;

Deno.test("one transient catalog failure gets one retry; rate limits and malformed data do not", async () => {
  const count = new Map<string, number>();
  const result = await findSources(
    {
      query: "public fit",
      providers: ["crossref", "datacite", "github"],
      allowNetwork: true,
    },
    undefined,
    (target) => {
      const provider = new URL(String(target)).hostname;
      count.set(provider, (count.get(provider) ?? 0) + 1);
      if (provider === "api.datacite.org") {
        if (count.get(provider) === 1) {
          return Promise.resolve(
            new Response("", { status: 503 }),
          );
        }
        return Promise.resolve(
          Response.json({
            data: [{
              id: "10.1234/demo",
              attributes: { titles: [{ title: "Found" }] },
            }],
          }),
        );
      }
      if (provider === "api.github.com") {
        return Promise.resolve(
          new Response("bad json"),
        );
      }
      return Promise.resolve(new Response("rate limit", { status: 429 }));
    },
  );
  assert.equal(result.sources[0]?.title, "Found");
  assert.deepEqual([...count.values()], [1, 2, 1]);
});

Deno.test("titles and abstracts lose their markup, not their comparisons", async () => {
  const { sources } = await findSources(
    { query: "trial", providers: ["crossref"], allowNetwork: true },
    undefined,
    () =>
      Promise.resolve(Response.json({
        message: {
          items: [{
            DOI: "10.1234/trial",
            title: ["Yield at T<300 K and P>5 bar"],
            abstract: "<jats:p>Mortality fell (p<0.01) in the <i>treated</i> arm. No benefit for bleeding (OR>2).</jats:p>",
          }],
        },
      })),
  );
  assert.equal(sources[0].title, "Yield at T<300 K and P>5 bar");
  assert.match(sources[0].note!, /p<0\.01\) in the treated arm\. No benefit for bleeding \(OR>2\)/);
});

Deno.test("offline catalog is first-wins, rejects bad inputs and makes no requests", async () => {
  const fail = () => {
    throw new Error("Unexpected request");
  };
  const found = await findSources(
    { sources: [seed, { ...seed, ref: "10.1234/xyz" }] },
    undefined,
    fail,
  );
  assert.deepEqual(found.sources, [{
    ...seed,
    ref: "https://doi.org/10.1234/xyz",
  }]);
  assert.equal(found.duplicates, 1);
  for (
    const bad of [
      { query: "text", providers: ["crossref"] },
      { query: "text", allowNetwork: true },
      { query: "text", providers: ["other"], allowNetwork: true },
      { query: "text", providers: ["github"], allowNetwork: "yes" },
      { query: "text", providers: ["github"], allowNetwork: true, limit: 900 },
      { sources: [{ kind: "paper", ref: "https://example.org/?key=secret" }] },
      { sources: [seed], url: "https://example.org" },
    ]
  ) await assert.rejects(() => findSources(bad, undefined, fail));
});

Deno.test("fixed public endpoints receive only public queries, seeds win and fallback stays visible", async () => {
  const hosts: string[] = [];
  const result = await findSources(
    {
      sources: [seed],
      query: "linear & fit",
      providers: ["crossref", "datacite", "github"],
      allowNetwork: true,
      limit: 2,
    },
    undefined,
    (input, init) => {
      const url = new URL(String(input));
      hosts.push(url.host);
      assert.equal(url.protocol, "https:");
      assert.equal(init?.redirect, "error");
      assert(!url.href.includes("Private") && !url.href.includes("1234"));
      assert(!(new Headers(init?.headers)).has("authorization"));
      if (url.hostname === "api.crossref.org") {
        assert.equal(
          url.searchParams.get("query.bibliographic"),
          "linear & fit",
        );
        return Promise.resolve(Response.json({
          message: {
            items: [
              { DOI: "10.1234/xyz", title: ["Remote"] },
              {
                DOI: "10.1234/fit",
                title: ["Fitting"],
                abstract:
                  "<jats:p>Measured errors from a held-out test split.</jats:p>",
                published: { "date-parts": [[2019]] },
              },
              { DOI: "broken", title: ["bad"] },
            ],
          },
        }));
      }
      if (url.hostname === "api.datacite.org") {
        assert.equal(url.searchParams.get("resource-type-id"), "dataset");
        return Promise.resolve(
          Response.json({
            data: [{
              id: "10.1234/data",
              attributes: {
                titles: [{ title: "Data" }],
                descriptions: [{
                  descriptionType: "Abstract",
                  description: "A paired series.",
                }],
                publicationYear: 2020,
              },
            }],
          }),
        );
      }
      return Promise.resolve(Response.json({
        items: [
          { full_name: "Test/removed", archived: true, stargazers_count: 1000 },
          {
            full_name: "Test/small",
            archived: false,
            stargazers_count: 1,
            pushed_at: "2020-01-01T00:00:00Z",
          },
        ],
      }));
    },
  );
  assert.deepEqual(hosts.sort(), [
    "api.crossref.org",
    "api.datacite.org",
    "api.github.com",
  ]);
  assert.equal(result.sources[0].title, seed.title);
  assert(result.sources[1].note?.includes("held-out test split"));
  assert(!result.sources[1].note?.includes("<jats:"));
  assert(result.sources[2].note?.includes("A paired series."));
  assert.deepEqual(result.sources.map((s) => s.ref), [
    "https://doi.org/10.1234/xyz",
    "https://doi.org/10.1234/fit",
    "https://doi.org/10.1234/data",
    "https://github.com/test/small",
  ]);
  assert(
    result.warnings.some((s) => s.includes("github") && s.includes("relaxed")),
  );
});

Deno.test("one broken provider cannot discard the others or leak an error body", async () => {
  const result = await findSources(
    {
      query: "topic",
      providers: ["crossref", "github", "datacite"],
      allowNetwork: true,
    },
    undefined,
    (input) => {
      const host = new URL(String(input)).hostname;
      if (host === "api.crossref.org") {
        return Promise.resolve(
          new Response("key=secret", { status: 429 }),
        );
      }
      if (host === "api.datacite.org") {
        return Promise.resolve(
          new Response("private".repeat(300000)),
        );
      }
      return Promise.resolve(Response.json({
        items: [
          {
            full_name: "not/a/repo",
            stargazers_count: 50,
            pushed_at: new Date().toISOString(),
          },
          {
            full_name: "good/project",
            stargazers_count: 40,
            pushed_at: new Date().toISOString(),
          },
          { full_name: "tiny/project", stargazers_count: 1 },
        ],
      }));
    },
  );
  assert.deepEqual(result.sources.map((s) => s.ref), [
    "https://github.com/good/project",
  ]);
  assert(result.warnings.join().includes("429"));
  assert(!/private|secret|relaxed/.test(result.warnings.join()));
  const stop = AbortSignal.abort();
  await assert.rejects(() =>
    findSources({ query: "q", providers: ["github"], allowNetwork: true }, stop)
  );
});
