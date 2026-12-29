import { strict as assert } from "node:assert";
import { core } from "../server/core.ts";

const home = Deno.makeTempDirSync({ prefix: "studio-" });
Deno.env.set("DS_WORKERS_HOME", home);
Deno.env.set("DS_WORKERS_DEPTH", "0");
const { analyzeTable } = await import("../server/measurements.ts");
const { ensurePanel, shutdownPanel, openStudio } = await import(
  "../server/panel.ts"
);
const data = {
  metric: "Wall time",
  unit: "ms",
  direction: "minimize",
  csv: '\uFEFFcaseId,baseline,"run, 1","run ""2"""\r\na,6,3,7\r\nb,7,6,8\r\n',
};

Deno.test("browsing paired samples keeps case identities, direction, ties and all exported rows", async () => {
  const { casePage } = await import("../server/studio/cases.js");
  const csv = ["caseId,baseline,A", ...Array.from({ length: 1000 }, (_, i) => `Case-${i + 1},10,${9 + i % 3}`)].join("\n");
  const result = analyzeTable({ ...data, csv });
  const rows = result.evidence.rounds[0].observations;
  const before = JSON.stringify(result.evidence);
  const page = casePage(rows, { direction: "minimize", sort: "worst" });
  assert.equal(page.items.length, 12);
  assert.equal(page.items[0].caseId, "Case-3");
  assert.equal(page.items[1].caseId, "Case-6");
  assert.equal(page.items[0].delta, -1);
  for (const filter of ["wins", "ties", "losses"] as const) {
    assert.equal(casePage(rows, { direction: "minimize", filter }).total, result.summary.rounds[0][filter]);
  }
  const selected = casePage(rows, { direction: "maximize", filter: "wins", search: " cAsE-999 ", page: 42 });
  assert.equal(selected.page, 0);
  assert.equal(selected.total, 1);
  assert.equal(selected.items[0].delta, 1);
  assert.equal(casePage(rows, { direction: "minimize", page: 83 }).items.length, 4);
  assert.deepEqual(casePage(rows, { direction: "minimize", search: "absent" }).items, []);
  assert.equal(JSON.stringify(result.evidence), before);
});

Deno.test("paired CSV can be imported, audited, exported and rechecked without a model", () => {
  const result = analyzeTable(data);
  assert.equal(result.summary.rounds[0].method, "run, 1");
  assert.equal(result.summary.rounds[0].improvement, 2);
  assert.equal(result.summary.rounds[1].method, 'run "2"');
  assert.equal(result.summary.rounds[1].improvement, -1);
  assert.equal(result.summary.rounds[1].pairedSD, 0);
  assert.deepEqual(result.summary, core("research", result.evidence));
  assert.match(result.markdown, /\[R2\]/);
  const tsv = analyzeTable({
    ...data,
    direction: "maximize",
    csv: "caseId\tbaseline\tB\none\t-2.00\t1e-2",
  });
  assert.equal(tsv.summary.rounds[0].improvement, 2.01);
  assert.equal(tsv.summary.rounds[0].pairedSD, null);
  const tabInQuotedHeader = analyzeTable({
    ...data,
    csv: 'caseId,baseline,"run\t1"\na,6,4\nb,8,6',
  });
  assert.equal(tabInQuotedHeader.summary.rounds[0].method, "run\t1");
  assert.equal(tabInQuotedHeader.summary.rounds[0].improvement, 2);
  for (
    const row of [
      "a,,1",
      "a,1,",
      "a,NaN,4",
      "a,Infinity,1",
      "a,1,0xF",
      "a,1,2,3",
      "a,1,2\na,2,4",
      'a,2,"bad',
      'a,2,"3"abc',
    ]
  ) {
    assert.throws(
      () => analyzeTable({ ...data, csv: "caseId,baseline,B\n" + row }),
      row,
    );
  }
  assert.throws(() =>
    analyzeTable({ ...data, csv: "caseId,baseline,A,A\nx,1,2,3" })
  );
  assert.throws(() =>
    analyzeTable({ ...data, csv: "caseId,baseline,A,B,C,D\nx,1,2,3,4,5" })
  );
  assert.throws(() =>
    analyzeTable({ ...data, csv: "caseId,baseline,A\nx,1e308,-1e308" })
  );
});

Deno.test("studio isolates launch permissions, rejects foreign origins and supports offline data work", async () => {
  const panel = await ensurePanel({ port: 0, open: false });
  assert(panel);
  const root = panel.baseUrl + "studio";
  try {
    const page = await fetch(root);
    assert.equal(page.status, 200);
    assert.match(
      page.headers.get("content-security-policy") ?? "",
      /frame-ancestors 'none'/,
    );
    const html = await page.text();
    assert(html.includes("研究工作台") && html.includes('id="study-goal"'));
    for (const path of ["/app.js", "/studio.css"]) {
      const res = await fetch(root + path);
      assert(res.ok && (await res.text()).length > 1000);
    }
    const origin = new URL(root).origin;
    const send = async (
      action: string,
      body: unknown = {},
      headers: Record<string, string> = {},
    ) => {
      const response = await fetch(root + "/api/" + action, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Study-Request": "1",
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return { code: response.status, value: await response.json() };
    };
    assert.equal(
      (await send("analyze", data, { Origin: "https://foreign.test" })).code,
      403,
    );
    assert.equal(
      (await send("analyze", data, { "X-Study-Request": "" })).code,
      403,
    );
    assert.equal(
      (await send("analyze", data, { "Content-Type": "text/plain" })).code,
      415,
    );
    assert.equal(
      (await send("analyze", data)).value.summary.rounds[0].improvement,
      2,
    );
    const basic = {
      goal: "Compare test cases",
      lead: "codex",
      reviewer: "muse",
      rounds: 0,
      maxTokens: 50000,
    };
    const preview = await send("preview", basic);
    assert.equal(preview.code, 200);
    assert.equal(preview.value.plan.waves.at(-1)[0], "proposal");
    const extraEngine = await send("preview", { ...basic, lead: "claude", reviewer: "gemini" });
    assert.equal(extraEngine.code, 200, "studio accepts any local non-cloud engine");
    const info = await send("info");
    assert(info.value.engines.some((e: { id: string }) => e.id === "claude"));
    assert(!info.value.engines.some((e: { id: string }) => e.id === "cursor-cloud"));
    for (
      const field of [
        { repo: "." },
        { setup: "malicious" },
        { lead: "cursor-cloud" },
        { verify: "bad" },
        { tasks: [] },
        { rounds: 1 },
      ]
    ) {
      assert.equal((await send("preview", { ...basic, ...field })).code, 400);
    }
    assert.equal((await send("start", { ...basic, confirm: true })).code, 403);
    assert.equal((await send("create", basic)).code, 400);
    const job = await send("create", { ...basic, confirm: true });
    assert.equal(job.code, 200, job.value.error);
    assert.equal(job.value.batch.base, job.value.head);
    assert.equal(job.value.batch.repo, job.value.repo);
    assert(Deno.statSync(job.value.repo + "/question.md").isFile);
    assert.equal((await send("unknown")).code, 404);
    assert.equal((await send("math", { action: "list" })).code, 403);
    const url = (await openStudio(false)).url;
    const secret = new URLSearchParams(new URL(url).hash.slice(1)).get(
      "session",
    )!;
    assert(secret);
    const headers = { "X-Study-Session": secret };
    assert.deepEqual(
      (await send("math", { action: "list" }, headers)).value.projects,
      [],
    );
    assert.equal(
      (await send("math", { action: "command", line: "anything" }, headers))
        .code,
      403,
    );
    assert.equal(
      (await send(
        "math",
        { action: "create", preset: "v3", problem: "1+1" },
        headers,
      )).code,
      403,
    );
    const created = await send("math", {
      action: "create",
      preset: "v3",
      problem: "1+1",
      confirm: true,
    }, headers);
    assert.equal(created.code, 200, created.value.error);
    const mid = created.value.id;
    assert.equal(
      (await send("math", { action: "attach", id: mid }, headers)).value.kind,
      "paper",
    );
    assert.equal(
      (await send("math", { action: "close", id: mid, confirm: true }, headers))
        .value.closed,
      true,
    );
    assert.equal((await send("status", { runId: "../invalid" })).code, 400);
  } finally {
    await shutdownPanel();
    await (await import("../server/mathematics.ts")).shutdownMath();
    Deno.removeSync(home, { recursive: true });
  }
});
