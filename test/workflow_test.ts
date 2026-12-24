import { strict as assert } from "node:assert";
import type { Run } from "../server/harness.ts";

const state = Deno.makeTempDirSync({ prefix: "harness-flows-" });
const repo = state + "/project";
const other = state + "/other";
Deno.env.set("DS_WORKERS_HOME", state);
Deno.env.set("DS_WORKERS_ENGINE", "tester");
Deno.env.set("DS_WORKERS_MODEL", "");
Deno.env.set("DS_WORKERS_NESTED", "off");
Deno.env.set("DS_WORKERS_DEPTH", "0");
Deno.env.delete("DS_WORKERS_LESSONS");
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify(["tester", "alternate"].map((id) => ({
    id,
    label: id,
    bin: Deno.execPath(),
    kind: "generic",
    eventFormat: "plain",
    promptDelivery: "stdin",
    prefixArgs: [
      "eval",
      "--no-config",
      [
        "const text=await new Response(Deno.stdin.readable).text();",
        "if(text.includes('VERDICT: PASS')) {",
        "  const g = await new Deno.Command('git',{args:['rev-parse','HEAD']}).output(); if (!g.success) Deno.exit(2); const sha = new TextDecoder().decode(g.stdout).trim();",
        "  console.log('Read the combined commit '+sha); console.log(text.includes('audit dissent')?'VERDICT: REVISE':'VERDICT: PASS');",
        "} else if (text.includes('unexpected risk')) { Deno.writeTextFileSync('auth.ts','off script'); }",
        "else if (text.includes('write fixture')) {",
        " const content=text.includes('repair with evidence')?'recovered':text.includes('revision B')?'B':'A';",
        " Deno.writeTextFileSync('fixture.txt',content);",
        " console.log(text.includes('Project lessons')?'got scoped advice':'private-model-response');",
        "} else console.log('investigated');",
      ].join("\n"),
    ],
  }))),
);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
for (const dir of [repo, other]) {
  Deno.mkdirSync(dir);
  await G.git(dir, ["init", "-q"]);
  await G.git(dir, ["config", "core.autocrlf", "false"]);
  await G.git(dir, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
}
const writer = { id: "work", prompt: "write fixture", files: ["fixture.txt"] };
const check = "test -f fixture.txt";
const smoke = 'test "$(cat fixture.txt)" = A';
const read = (id: string): Run => JSON.parse(Deno.readTextFileSync(state + "/runs/" + id + "/run.json"));
const wait = async (runId: string) => assert.match(await H.wait({ runId, timeoutSec: 35 }), /have finished/);
const start = async (args: Record<string, unknown> = {}) => {
  const started = await H.dispatch({ repo, tasks: [writer], ...args });
  const runId = started.match(/run (\S+);/)![1];
  await wait(runId);
  return runId;
};
const clean = (runId: string) => H.cleanup({ runId, force: true, deleteLogs: true });

Deno.test("offline preview exposes explicit risk, separates overlapping writes and leaves read-only work unblocked", () => {
  const tasks = [{ ...writer, risks: ["security" as const] }, { ...writer, id: "two" }, {
    id: "scan",
    prompt: "study",
    role: "research" as const,
  }];
  const p = H.plan({ repo, tasks });
  assert.deepEqual(p.start, ["work", "scan"]);
  assert.equal(p.risk.level, "high");
  assert(p.risk.reasons.includes("security"));
  assert(p.risk.requireAcceptance);
  assert.deepEqual(H.plan({ repo, tasks, workflow: "advisory" }).start, ["work", "two", "scan"]);
  assert.throws(() => H.plan({ repo, tasks: [{ ...writer, risks: ["mistyped"] }] }), /risk/i);
});

Deno.test("a sensitive actual diff escalates a normal plan before integration", async () => {
  const runId = await start({ tasks: [{ ...writer, prompt: "unexpected risk", files: ["fixture.txt"] }] });
  try {
    const r = read(runId);
    assert.equal(r.requireAcceptance, true);
    assert.equal(r.tasks[0].state, "failed");
    assert.match(r.tasks[0].error!, /scope/i);
    await assert.rejects(
      () => H.dispatch({ repo, runId, tasks: [{ ...writer, id: "later" }], workflow: "advisory" }),
      /workflow|weaken/i,
    );
    await assert.rejects(() => H.land({ runId, source: "work", dryRun: true }), /acceptance|integration/i);
  } finally {
    await clean(runId);
  }
});

Deno.test("two identical failed checks require a new approach, record recovery and transfer local experience only", async () => {
  const verify = 'test "$(cat fixture.txt)" = recovered || (echo sensitive-check-output; exit 13)';
  const runId = await start({ tasks: [{ ...writer, prompt: "write fixture private-prompt" }], verify });
  try {
    await H.retry({ runId, taskId: "work", feedback: "retry once" });
    await wait(runId);
    const r = read(runId);
    assert.equal(r.tasks[0].attempts.length, 2);
    assert.equal(r.retrospective?.repeated[0]?.consecutive, 2);
    assert(r.requireAcceptance);
    await assert.rejects(() => H.retry({ runId, taskId: "work", feedback: "same again" }), /recovery|repeated/i);
    assert.equal(read(runId).tasks[0].attempts.length, 2);
    const recommendations = await H.retrospective({ runId });
    assert.equal(recommendations.failureCounts.verify, 2);
    assert(recommendations.recommendations.length > 0);
    assert.equal(recommendations.retryRate, 1);
    const planned = H.plan({ repo, tasks: [writer] });
    assert(planned.risk.reasons.includes("projectHistory"));
    assert(!H.plan({ repo: other, tasks: [writer] }).risk.reasons.includes("projectHistory"));
    assert(!H.plan({ repo, tasks: [{ ...writer, files: ["unrelated.js"] }] }).risk.reasons.includes("projectHistory"));
    const advice = await H.lessons({ repo, action: "list" });
    assert(advice.items.length);
    assert(!/sensitive-check-output|private-prompt|private-model-response|fixture.txt/.test(JSON.stringify(advice)));
    await H.retry({
      runId,
      taskId: "work",
      feedback: "repair with evidence",
      recovery: { evidence: "Verification exit code 13 twice", change: "Use the recovered fixture format" },
    });
    await wait(runId);
    const done = read(runId);
    assert.equal(done.tasks[0].state, "done", done.tasks[0].error);
    assert.equal(done.retrospective?.recovered, 1);
    assert.equal(done.retrospective?.attempts, 3);
    const scenario = await start({ verify: check });
    try {
      assert.match(read(scenario).tasks[0].attempts[0].resultText!, /got scoped advice/);
      assert(!H.plan({ repo, tasks: [writer] }).risk.reasons.includes("projectHistory"));
    } finally {
      await clean(scenario);
    }
  } finally {
    await clean(runId);
  }
  assert((await H.lessons({ repo, action: "list" })).items.length > 0);
});

Deno.test("same-commit acceptance cannot be bypassed by landing one task, a different checkout or a failed runtime test", async () => {
  const runId = await start({ requireAcceptance: true });
  try {
    await H.integrate({ runId, verify: check });
    await assert.rejects(() => H.land({ runId, source: "work", dryRun: true }), /acceptance|integration/i);
    await assert.rejects(() => H.land({ runId, dryRun: true }), /audit|acceptance/i);
    await H.acceptance({ runId, action: "audit", engine: "tester" });
    await wait(runId);
    const head = read(runId).integration!.headSha!;
    const r = read(runId).tasks.at(-1)!;
    assert.equal(r.verdict, "PASS", r.error);
    assert.equal(r.headSha, head);
    assert(r.attempts[0].resultText?.includes(head));
    await assert.rejects(
      () => H.acceptance({ runId, action: "check", ci: check, smoke: check }),
      /distinct|different/i,
    );
    let proof = await H.acceptance({ runId, action: "check", ci: check, smoke: "exit 2" });
    assert.equal(proof.ready, false);
    assert.deepEqual(proof.missing, ["smoke"]);
    await assert.rejects(() => H.land({ runId, dryRun: true }), /smoke/i);
    proof = await H.acceptance({ runId, action: "check", ci: check, smoke: "echo dirt >> fixture.txt" });
    assert.equal(proof.ready, false);
    assert.equal(await G.isDirty(read(runId).integration!.worktree), false);
    const cmd = 'test "$(git rev-parse HEAD)" = "$DS_WORKERS_ACCEPT_HEAD" && test -f fixture.txt';
    proof = await H.acceptance({ runId, action: "check", ci: cmd, smoke });
    assert.equal(proof.ready, true);
    assert.equal(proof.head, head);
    assert.match(await H.land({ runId, dryRun: true }), /fixture.txt/);
    await H.integrate({ runId, taskIds: [], verify: "exit 71" });
    const blocked = await H.acceptance({ runId, action: "status" });
    assert.equal(blocked.ready, false, "A failed integration check must not display as accepted");
    assert(blocked.missing.includes("integration"));
    await H.integrate({ runId, taskIds: [], verify: check });
    Deno.writeTextFileSync(repo + "/drift", "concurrent user edit");
    try {
      await assert.rejects(() => H.land({ runId }), /working tree|checkout|changed|snapshot/i);
      assert.equal(Deno.readTextFileSync(repo + "/drift"), "concurrent user edit");
    } finally {
      try { Deno.removeSync(repo + "/drift"); } catch { /* ignore */ }
    }
    await H.retry({ runId, taskId: r.id, feedback: "review again" });
    await wait(runId);
    assert.equal((await H.acceptance({ runId, action: "status" })).ready, false);
    await assert.rejects(() => H.land({ runId, dryRun: true }), /stale|check|smoke/i);
    await H.acceptance({ runId, action: "check", ci: cmd, smoke });
    await H.retry({ runId, taskId: "work", feedback: "identical content" });
    await wait(runId);
    await assert.rejects(() => H.land({ runId, dryRun: true }), /stale|audit|integrat/i);
    await H.integrate({ runId, taskIds: [] });
    assert((await H.acceptance({ runId, action: "status" })).missing.includes("audit"));
    await H.acceptance({ runId, action: "audit", engine: "tester" });
    await wait(runId);
    assert((await H.acceptance({ runId, action: "check", ci: cmd, smoke })).ready);
    await H.land({ runId });
    assert.equal(Deno.readTextFileSync(repo + "/fixture.txt"), "A");
  } finally {
    await clean(runId);
  }
});

Deno.test("a GitHub check must be from this repo and workflow, completed successfully on this exact SHA", async () => {
  const { checkGitHubRun } = await import("../server/acceptance.ts");
  const binding = { repository: "example/project", workflow: "ci.yml", runId: 1234 };
  const valid = {
    id: 1234,
    head_sha: baseForTest(),
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion: "success",
    repository: { full_name: "example/project" },
    head_repository: { full_name: "example/project" },
    run_attempt: 2,
  };
  function baseForTest() {
    return "a".repeat(40);
  }
  assert.equal(checkGitHubRun(binding, valid, baseForTest()), true);
  for (
    const invalid of [
      { id: 4 },
      { status: "in_progress" },
      { conclusion: "cancelled" },
      { head_sha: "b".repeat(40) },
      { repository: { full_name: "another/project" } },
      { head_repository: { full_name: "other/repo" } },
      { path: ".github/workflows/other.yml" },
    ]
  ) {
    assert.equal(checkGitHubRun(binding, { ...valid, ...invalid }, baseForTest()), false);
  }
});

Deno.test("manual lessons are scoped, opt-in, deletable and never become worker instructions", async () => {
  const runId = await start({ repo: other, workflow: "advisory" });
  const note = {
    repo: other,
    runId,
    taskId: "work",
    action: "record" as const,
    type: "success" as const,
    summary: "A human-only note about the parser.",
    evidence: "tests/parser_test.ts",
  };
  try {
    await assert.rejects(() => H.lessons(note), /confirmation/i);
    await assert.rejects(() => H.lessons({ ...note, confirm: true, summary: "Bearer exampletoken" }), /credential/i);
    for (const summary of ["Split the task-scheduler-refactor branch", "Set npm_config_registry before installing",
      "A 401 means the Bearer token was missing", "Never commit a private key"]) {
      const saved = await H.lessons({ ...note, confirm: true, summary });
      await H.lessons({ action: "forget", repo: other, id: saved.items[0].id, confirm: true });
    }
    const saved = await H.lessons({ ...note, confirm: true });
    assert.equal(saved.items[0].summary, note.summary);
    const again = await H.lessons({ ...note, confirm: true });
    assert.equal(saved.items[0].id, again.items[0].id);
    await assert.rejects(() => H.lessons({ ...note, repo, confirm: true }), /different project/i);
    const p = H.plan({ repo: other, tasks: [writer] });
    assert(p.lessons?.length);
    assert(!JSON.stringify(p).includes("human-only"));
    const requested = H.plan({ repo: other, tasks: [writer], includePractices: true });
    assert.equal(requested.lessons?.[0].practices?.[0].summary, note.summary);
    assert.equal(requested.lessons?.[0].practices?.[0].evidence, note.evidence);
    assert(
      !H.plan({ repo: other, tasks: [{ ...writer, files: ["src/other.ts"] }], includePractices: true }).lessons?.length,
    );
    Deno.env.set("DS_WORKERS_LESSONS", "off");
    assert.deepEqual(H.plan({ repo: other, tasks: [writer] }).lessons, []);
    Deno.env.delete("DS_WORKERS_LESSONS");
    await H.lessons({ repo: other, action: "forget", id: saved.items[0].id, confirm: true });
    assert(!(await H.lessons({ repo: other, action: "list" })).items.some((v) => v.id === saved.items[0].id));
  } finally {
    Deno.env.delete("DS_WORKERS_LESSONS");
    await clean(runId);
  }
});

Deno.test("a failed repeated strategy cannot be recycled, explicit engine switch starts a fresh authorized attempt", async () => {
  const runId = await start({ repo: other, verify: "exit 23" });
  const next = { runId, taskId: "work", feedback: "try again" };
  const recovery = { evidence: "exit 23 with the same check", change: "Investigate the parser inputs" };
  try {
    await H.retry(next);
    await wait(runId);
    await H.retry({ ...next, recovery });
    await wait(runId);
    await assert.rejects(() => H.retry({ ...next, recovery }), /repeated recovery/i);
    assert.equal(read(runId).tasks[0].attempts.length, 3);
    await H.retry({ ...next, engine: "alternate" });
    await wait(runId);
    const t = read(runId).tasks[0];
    assert.equal(t.attempts.length, 4);
    assert.equal(t.outcomes?.at(-1)?.strategy, "switch");
    const report = await H.retrospective({ runId });
    assert.equal(report.tasks[0].attempts, 4);
    assert.equal(report.tasks[0].lastFailure, "verify");
    assert(!JSON.stringify(report).includes("private-model-response"));
  } finally {
    await clean(runId);
  }
});

Deno.test("risk detected at staging rechecks merged changes and the panel shows only safe workflow data", async () => {
  const runId = await start({
    repo: other,
    tasks: [{ ...writer, id: "new", files: ["fixture.txt"], risks: ["security"] }],
  });
  try {
    await H.integrate({ runId });
    const snap = H.panelSnapshot().runs.find((r) => r.id === runId)!;
    assert.equal(snap.workflow?.level, "high");
    assert.deepEqual(snap.workflow?.missing, ["audit", "ci", "smoke"]);
    assert.equal(snap.workflow?.retryRate, 0);
    assert(!JSON.stringify(snap.workflow).includes("private-model-response"));
    await H.acceptance({ runId, action: "audit", engine: "tester", focus: "audit dissent" });
    await wait(runId);
    await H.acceptance({ runId, action: "audit", engine: "tester" });
    await wait(runId);
    const status = await H.acceptance({ runId, action: "status" });
    assert.equal(status.audits.length, 2);
    assert(status.missing.includes("audit"));
    await assert.rejects(() => H.acceptance({ runId, action: "check", ci: check, smoke }), /passing audit/);
    await assert.rejects(() => H.land({ runId, dryRun: true }), /audit/);
  } finally {
    await clean(runId);
  }
});

Deno.test("resolving a merge can introduce new risk invisible in either original assignment", async () => {
  const runId = await start({
    repo: other,
    tasks: [
      { id: "one", prompt: "write fixture" },
      { id: "two", prompt: "write fixture revision B" },
    ],
  });
  try {
    const merge = await H.integrate({ runId });
    assert.match(merge, /CONFLICT/);
    const wd = read(runId).integration!.worktree;
    Deno.writeTextFileSync(wd + "/fixture.txt", "A+B");
    Deno.writeTextFileSync(wd + "/auth.ts", "requires extra review");
    await H.integrate({ runId, continue: true });
    const result = read(runId);
    assert(result.risk?.reasons.includes("security"));
    assert.equal(result.requireAcceptance, true);
    await assert.rejects(() => H.land({ runId, dryRun: true }), /acceptance/i);
  } finally {
    await clean(runId);
  }
});

Deno.test("the shipped example explicitly illustrates dependency order vs shared-file scheduling", () => {
  const sample = JSON.parse(Deno.readTextFileSync(new URL("../examples/adaptive.json", import.meta.url)));
  const plan = H.plan(sample);
  assert.deepEqual(plan.start, ["permissions", "contract"]);
  assert(plan.risk.reasons.includes("shared"));
  assert(plan.risk.reasons.includes("security"));
  assert(plan.risk.requireAcceptance);
  assert.match(plan.waiting[0].reason, /Shared files/);
});

Deno.test("README CSV plan waits for both reports and explicitly requires final acceptance", () => {
  const example = JSON.parse(Deno.readTextFileSync(new URL("../examples/csv-plan.json", import.meta.url)));
  const plan = H.plan(example);
  assert.deepEqual(plan.waves, [["edge", "contract"], ["patch"], ["audit"]]);
  assert.deepEqual(example.tasks.find((t: { id: string }) => t.id === "patch").dependsOn, plan.start);
  assert.equal(example.requireReview, true);
  assert.equal(plan.risk.level, "normal");
  assert(plan.risk.strictScope && plan.risk.requireAcceptance);
  assert.equal(H.plan({ ...example, requireAcceptance: false }).risk.requireAcceptance, false);
});

Deno.test("acceptance audit rejects upfront when maxTokens is already exhausted", async () => {
  const runId = await start({
    requireAcceptance: true,
    maxTokens: 1,
    tasks: [{ ...writer, prompt: "write fixture revision B" }],
  });
  try {
    await H.integrate({ runId, verify: check });
    const runFile = state + "/runs/" + runId + "/run.json";
    const doc = JSON.parse(Deno.readTextFileSync(runFile));
    doc.tasks[0].attempts[0].usage = { input: 2, output: 1, cacheRead: 0 };
    Deno.writeTextFileSync(runFile, JSON.stringify(doc, null, 1));
    await assert.rejects(
      () => H.acceptance({ runId, action: "audit", engine: "tester" }),
      /maxTokens/i,
    );
  } finally {
    await clean(runId);
  }
});

Deno.test("clean up workflow test repositories", () => Deno.removeSync(state, { recursive: true }));
