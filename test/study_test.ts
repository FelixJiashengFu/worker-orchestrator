import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { DispatchInput, Run } from "../server/harness.ts";
import { core } from "../server/core.ts";

const home = Deno.makeTempDirSync({ prefix: "study-" });
Deno.env.set("DS_WORKERS_HOME", home);
Deno.env.set("DS_WORKERS_DEPTH", "0");
Deno.env.set("DS_WORKERS_NESTED", "off");
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify([{
    id: "fixture",
    label: "Study fixture",
    bin: Deno.execPath(),
    kind: "generic",
    eventFormat: "plain",
    promptDelivery: "stdin",
    prefixArgs: [
      "run",
      "-A",
      "--no-config",
      fileURLToPath(new URL("./study-worker.ts", import.meta.url)),
    ],
  }]),
);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const { createStudy } = await import("../server/study.ts");
const goal = "Compare both rows";
const workspace = () =>
  createStudy({
    goal,
    inputs: [{ name: "data.csv", kind: "dataset", text: "one,1,3\ntwo,2,1\n" }],
  });
const member = { engine: "fixture" };
async function batch(rounds = 1) {
  const { repo, sources } = await workspace();
  const compiled = core<DispatchInput>("compose", {
    pattern: "research",
    goal,
    workers: [member, member],
    lead: member,
    reviewers: rounds ? [member] : [],
    study: {
      rounds,
      sources: rounds ? sources : [],
      hypothesis: "Lower error",
    },
  });
  return { ...compiled, repo };
}
const wait = async (runId: string) =>
  assert.match(await H.wait({ runId, timeoutSec: 60 }), /have finished/);
async function launch(input: DispatchInput) {
  const runId = (await H.dispatch(input)).match(/run (\S+);/)![1];
  await wait(runId);
  return runId;
}
const snapshot = (id: string): Run =>
  JSON.parse(Deno.readTextFileSync(home + "/runs/" + id + "/run.json"));
const clean = (runId: string) =>
  H.cleanup({ runId, force: true, deleteLogs: true });

Deno.test("new workspaces isolate input files and reject unsafe names, duplicate paths and missing local sources", async () => {
  const a = await workspace(), b = await workspace();
  assert.notEqual(a.repo, b.repo);
  assert.equal(await G.isDirty(a.repo), false);
  assert.equal(a.sources[0].ref, "repo:inputs/data.csv");
  const input = { name: "x.csv", kind: "dataset", text: "a,b\n" };
  for (
    const name of [
      "../out.csv",
      "C:\\file.csv",
      "con.txt",
      "a.sh",
      ".env",
      "file.csv:ads",
    ]
  ) {
    await assert.rejects(() =>
      createStudy({ goal, inputs: [{ ...input, name }] })
    );
  }
  await assert.rejects(() =>
    createStudy({ goal, inputs: [input, { ...input, name: "X.csv" }] })
  );
  const missing = await batch();
  missing.study!.sources[0].ref = "repo:missing.csv";
  await assert.rejects(() => H.dispatch(missing), /source/i);
  const edited = await batch();
  edited.tasks[2].role = "research";
  assert.throws(() => H.plan(edited), /study/i);
  await assert.rejects(() => H.dispatch(edited), /study/i);
  const exposed = await batch();
  exposed.tasks[0].sandbox = "off";
  await assert.rejects(() => H.dispatch(exposed), /sandbox/i);
  assert.equal(await G.isDirty(b.repo), false);
});

Deno.test("question-only proposal returns no measured claims or working-tree edits", async () => {
  const input = await batch(0);
  const runId = await launch(input);
  try {
    const report = await H.studyReport(runId);
    assert.match(report.markdown, /Proposed comparison/);
    assert.equal(report.kind, "proposal");
    assert.equal(await G.isDirty(input.repo), false);
    await assert.rejects(() => H.integrate({ runId }), /proposal/i);
  } finally {
    await clean(runId);
  }
});

Deno.test("two verified rounds produce a version-bound report before integration and isolated landing", async () => {
  const input = await batch(2);
  assert.equal(H.plan(input).study?.rounds, 2);
  const runId = await launch(input);
  try {
    const r = snapshot(runId);
    for (const task of r.tasks) {
      assert.equal(task.state, "done", task.id + ": " + task.error);
    }
    const status = await H.studyStatus(runId);
    assert.equal(status.ready, true);
    assert.equal(status.rounds[0].improvement, -0.5);
    assert.equal(status.rounds.length, 2);
    const report = await H.studyReport(runId);
    assert.match(report.markdown, /Paired study/);
    assert.match(report.markdown, /repo:inputs\/data.csv/);
    assert.match(report.markdown, /-0.5/);
    assert.match(report.markdown, /\[R2\]/);
    const archive = await H.studyArchive(runId, report.head);
    assert.equal(new TextDecoder().decode(archive.slice(0, 2)), "PK");
    const contents = new TextDecoder().decode(archive);
    for (
      const name of [
        "research/round-2/run.ts",
        "inputs/data.csv",
        "research/manuscript.md",
        "question.md",
      ]
    ) assert(contents.includes(name), name);
    assert(!contents.includes("server.log"));
    await assert.rejects(() => H.studyArchive(runId, "bad"), /stale/i);
    assert.equal(
      report.head,
      r.tasks.find((t) => t.id === "manuscript")?.headSha,
    );
    assert.equal(await G.isDirty(input.repo), false);
    await assert.rejects(
      () => H.integrate({ runId, taskIds: ["protocol"] }),
      /study/i,
    );
    await H.integrate({ runId });
    assert.match(await H.land({ runId, dryRun: true }), /manuscript/);
    assert.equal(await G.isDirty(input.repo), false);
    await H.land({ runId });
    assert.match(
      Deno.readTextFileSync(input.repo + "/research/manuscript.md"),
      /Paired study/,
    );
    await assert.rejects(() => H.dispatch(input), /output/i);
  } finally {
    await clean(runId);
  }
});

Deno.test("missing raw evidence blocks review, explicit recovery queues only untouched descendants and stale reports fail", async () => {
  const input = await batch();
  input.tasks.find((t) => t.id === "experiment-1")!.prompt += " omit raw";
  const runId = await launch(input);
  try {
    const task = snapshot(runId).tasks.find((t) => t.id === "experiment-1")!;
    assert.equal(task.state, "failed");
    assert.match(task.error!, /raw\.txt/);
    await assert.rejects(() => H.studyReport(runId), /ready|failed|blocked/i);
    await assert.rejects(() => H.integrate({ runId }), /ready|failed|blocked/i);
    await assert.rejects(() => H.resumeStudy(runId, false), /confirm/i);
    await H.retry({ runId, taskId: task.id, feedback: "restore raw" });
    await wait(runId);
    const resumed = await H.resumeStudy(runId, true);
    assert.deepEqual(resumed.queued, [
      "check-1",
      "analysis",
      "manuscript",
      "peer-1",
    ]);
    await wait(runId);
    assert.equal((await H.studyStatus(runId)).ready, true);
    await H.retry({
      runId,
      taskId: "survey-1",
      feedback: "Review input again",
    });
    await wait(runId);
    const status = await H.studyStatus(runId);
    assert(
      !status.ready && status.stale.includes("protocol") &&
        status.stale.includes("manuscript"),
    );
    await assert.rejects(() => H.studyReport(runId), /stale/i);
    await assert.rejects(() => H.integrate({ runId }), /stale/i);
  } finally {
    await clean(runId);
  }
});

Deno.test("peer dissent prevents export even with a fully formed manuscript", async () => {
  const input = await batch();
  input.tasks.at(-1)!.prompt += " dissent";
  const runId = await launch(input);
  try {
    assert.equal(snapshot(runId).tasks.at(-1)?.verdict, "REVISE");
    await assert.rejects(
      () => H.studyArchive(runId, "bad"),
      /ready|failed|REVISE/i,
    );
    await assert.rejects(() => H.studyReport(runId), /ready|failed|REVISE/i);
    await H.retry({
      runId,
      taskId: "peer-1",
      feedback: "fixture-correction-applied",
    });
    await wait(runId);
    assert.equal((await H.studyReport(runId)).kind, "manuscript");
  } finally {
    await clean(runId);
  }
});

Deno.test("a note or an empty file cannot stand in for a reproduction script", async () => {
  const { recordStudyStage } = await import("../server/study.ts");
  const { repo, sources } = await workspace();
  const study = { outputDir: "research", rounds: 1, sources };
  await Deno.mkdir(repo + "/research/round-1", { recursive: true });
  await Deno.writeTextFile(repo + "/research/round-1/notes.md", "I ran it");
  await Deno.writeTextFile(repo + "/research/round-1/run.py", "");
  const headSha = await G.checkpoint(repo, "notes", []);
  const task = {
    id: "experiment-1",
    role: "implement",
    changed: ["research/round-1/notes.md", "research/round-1/run.py"],
    headSha,
  };
  await assert.rejects(
    () =>
      recordStudyStage({ repo, study } as Run, task as Run["tasks"][number]),
    /reproduction script/i,
  );
});

Deno.test("registered CSV comparison detects changed observations even when totals agree", async () => {
  const { repo, sources } = await createStudy({
    goal,
    inputs: [{
      name: "data.csv",
      text: "caseId,baseline,B\none,1,3\ntwo,2,1\n",
    }],
  });
  const study = {
    outputDir: "research",
    rounds: 1,
    sources,
    table: {
      source: "S1",
      metric: "error",
      unit: "mg/L",
      direction: "minimize" as const,
    },
  };
  const { readEvidence, checkStudyBase } = await import("../server/study.ts");
  const base = (await G.headSha(repo))!;
  await checkStudyBase(repo, base, study);
  await assert.rejects(
    () => checkStudyBase(repo, base, { ...study, rounds: 2 }),
    /column/i,
  );
  const root = repo + "/research/";
  const folder = root + "round-1/";
  await Deno.mkdir(folder, { recursive: true });
  await Deno.writeTextFile(
    root + "protocol.json",
    JSON.stringify({
      hypothesis: "test",
      baseline: "A",
      method: "B",
      metric: "error",
      unit: "mg/L",
      cases: ["one", "two"],
      sources: ["S1"],
      direction: "minimize",
    }),
  );
  await Deno.writeTextFile(folder + "raw.txt", "data");
  await Deno.writeTextFile(folder + "run.py", "print(1)");
  const save = async (swapped: boolean) => {
    await Deno.writeTextFile(
      folder + "results.json",
      JSON.stringify({
        method: "B",
        unit: "mg/L",
        environment: "test",
        command: "never-run",
        observations: [
          { caseId: "two", baseline: 2, candidate: swapped ? 3 : 1 },
          { caseId: "one", baseline: 1, candidate: swapped ? 1 : 3 },
        ],
      }),
    );
    return (await G.checkpoint(repo, "record", []))!;
  };
  const head = await save(true);
  await assert.rejects(
    () => readEvidence(repo, head, study, 1, false, base),
    /registered table/i,
  );
  const good = await readEvidence(
    repo,
    await save(false),
    study,
    1,
    false,
    base,
  );
  assert.equal(good.summary.rounds[0].improvement, -0.5);
});

Deno.test("Codex studies keep private source text off argv and preserve long handoffs via stdin", async () => {
  const shim = home + "/study-cli.sh";
  const previous = Deno.env.get("DS_WORKERS_CODEX");
  await Deno.writeTextFile(
    shim,
    [
      "#!/bin/sh",
      'case "$*" in *study-private-marker*) exit 13;; esac',
      "p=$(cat)",
      'case "$p" in *study-private-marker*) ;; *) exit 14;; esac',
      'echo \'{"type":"item.completed","item":{"type":"agent_message","text":"Study received."}}\'',
    ].join("\n") + "\n",
    { mode: 0o755 },
  );
  Deno.env.set("DS_WORKERS_CODEX", shim);
  try {
    const { repo } = await workspace();
    const team = { engine: "codex" };
    const sources = Array.from(
      { length: 9 },
      (_, i) => ({
        kind: "paper",
        ref: "10.1234/" + i,
        note: "study-private-marker " + "n".repeat(1900),
      }),
    );
    const dispatch = core<DispatchInput>("compose", {
      goal: "Investigate",
      pattern: "research",
      study: { sources, rounds: 0 },
      workers: [team, team],
      lead: team,
    });
    const runId = await launch({ ...dispatch, repo });
    try {
      assert.equal(snapshot(runId).tasks[0].attempts[0]?.exitCode, 0);
      assert.match((await H.studyReport(runId)).markdown, /Study received/);
    } finally {
      await clean(runId);
    }
  } finally {
    if (previous === undefined) Deno.env.delete("DS_WORKERS_CODEX");
    else Deno.env.set("DS_WORKERS_CODEX", previous);
  }
});

Deno.test("remove only the disposable study test directory", async () => {
  await H.shutdown();
  Deno.removeSync(home, { recursive: true });
});
