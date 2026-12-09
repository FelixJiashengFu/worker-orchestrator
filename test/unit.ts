// Offline unit tests: pure helpers (server/util.ts), git plumbing in a temp repo
// (server/git.ts), and dispatch input validation that must throw before any worker
// spawns (server/harness.ts). No DeepSeek credit is spent: a fake key satisfies the
// presence check, and a scratch DS_WORKERS_HOME keeps the real state folder untouched.
// Usage: deno test -A --no-config test/unit.ts

const scratch = await Deno.makeTempDir({ prefix: "deepseek-harness-unit-" });
Deno.env.set("DS_WORKERS_HOME", `${scratch}/home`);
Deno.env.set("DEEPSEEK_API_KEY", "sk-test-fake-not-real");

const U = await import("../server/util.ts");
const G = await import("../server/git.ts");
const H = await import("../server/harness.ts");

function eq(actual: unknown, expected: unknown, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} expected ${e}, got ${a}`);
}
function ok(cond: unknown, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}
async function throws(fn: () => Promise<unknown>, pattern: RegExp) {
  try {
    await fn();
  } catch (e) {
    const m = String((e as Error).message ?? e);
    if (pattern.test(m)) return;
    throw new Error(`wrong error (wanted ${pattern}): ${m}`);
  }
  throw new Error(`expected a throw matching ${pattern}, got success`);
}
async function sh(args: string[], cwd: string): Promise<string> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output();
  const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${out}`);
  return out.trim();
}

// A small committed repo shared by the git and dispatch-validation tests.
const repo = `${scratch}/repo`;
Deno.mkdirSync(`${repo}/src`, { recursive: true });
await sh(["init", "-q"], repo);
Deno.writeTextFileSync(`${repo}/src/a.ts`, "export const a = 1;\n");
await sh(["add", "-A"], repo);
await sh(["-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "init"], repo);
const head = await sh(["rev-parse", "HEAD"], repo);

Deno.test("positiveEnvInt falls back on garbage", () => {
  Deno.env.delete("DH_TEST_INT");
  eq(U.positiveEnvInt("DH_TEST_INT", 12), 12);
  Deno.env.set("DH_TEST_INT", "7");
  eq(U.positiveEnvInt("DH_TEST_INT", 12), 7);
  Deno.env.set("DH_TEST_INT", "7.9");
  eq(U.positiveEnvInt("DH_TEST_INT", 12), 7);
  for (const bad of ["abc", "0", "-3", ""]) {
    Deno.env.set("DH_TEST_INT", bad);
    eq(U.positiveEnvInt("DH_TEST_INT", 12), 12, bad);
  }
  Deno.env.delete("DH_TEST_INT");
});

Deno.test("formatting helpers", () => {
  eq(U.fmtMs(undefined), "-");
  eq(U.fmtMs(0), "0s");
  eq(U.fmtMs(65_000), "1m05s");
  eq(U.fmtMs(3_661_000), "1h01m");
  eq(U.fmtTokens(999), "999");
  eq(U.fmtTokens(1500), "1.5k");
  eq(U.fmtTokens(2_500_000), "2.50M");
  eq(U.clip("short", 100), "short");
  ok(U.clip("x".repeat(50), 10).includes("40 more characters"));
  eq(U.tailText("a\nb\nc\nd", 2, 100), "c\nd");
});

Deno.test("scope globs", () => {
  ok(U.inScope("src/api/users.ts", ["src/api/**"]));
  ok(!U.inScope("src/api.ts", ["src/api/**"]));
  ok(U.inScope("tests/a_test.ts", ["tests/*.ts"]));
  ok(!U.inScope("tests/sub/a.ts", ["tests/*.ts"]), "* must not cross folders");
  ok(U.inScope("vendor/x/y.js", ["vendor"]), "a bare folder covers everything under it");
  ok(U.inScope("README.md", ["README.md"]));
  ok(!U.inScope("src/other.ts", ["README.md"]));
  ok(U.inScope("a/b/c.ts", ["**/*.ts"]));
  ok(U.inScope("c.ts", ["**/*.ts"]), "**/ also matches zero folders");
});

Deno.test("line-ending helpers are byte based", () => {
  const enc = new TextEncoder();
  const crlf = enc.encode("a\r\nb\r\n");
  ok(U.eolOf(crlf) === "crlf");
  eq([...U.toLF(crlf)], [...enc.encode("a\nb\n")]);
  eq([...U.withEol(U.toLF(crlf), "crlf")], [...crlf]);
  eq([...U.withEol(crlf, "lf")], [...enc.encode("a\nb\n")]);
  ok(U.isBinary(new Uint8Array([65, 0, 66])));
  ok(!U.isBinary(enc.encode("plain text")));
});

Deno.test("git snapshot carries uncommitted work; rawDiff and hashing agree", async () => {
  Deno.writeTextFileSync(`${repo}/src/a.ts`, "export const a = 2;\n");
  Deno.writeTextFileSync(`${repo}/src/b.ts`, "export const b = 1;\n");
  const snap = await G.snapshot(repo, `${scratch}/snap.index`);
  ok(snap !== head && snap.length === 40, "snapshot is its own commit");
  const changes = await G.rawDiff(repo, head, snap);
  eq(changes.map((c) => c.path).sort(), ["src/a.ts", "src/b.ts"]);
  const hashed = await G.hashWorkingFiles(repo, ["src/a.ts"]);
  const aChange = changes.find((c) => c.path === "src/a.ts")!;
  eq(hashed.get("src/a.ts"), aChange.newBlob, "hash-object of the working file equals the snapshot blob");
});

Deno.test("worktree checkpoint records worker edits, then is a no-op", async () => {
  const wt = `${scratch}/wt1`;
  await G.worktreeAdd(repo, wt, "dsh/unit/wt1", head);
  try {
    eq(await sh(["rev-parse", "HEAD"], wt), head);
    Deno.writeTextFileSync(`${wt}/src/a.ts`, "export const a = 3;\n");
    const sha = await G.checkpoint(wt, "worker edit", []);
    ok(sha && sha !== head, "checkpoint made a commit");
    const changes = await G.rawDiff(repo, head, sha!);
    eq(changes.map((c) => c.path), ["src/a.ts"]);
    eq(await G.checkpoint(wt, "nothing new", []), null, "a second checkpoint with no edits is a no-op");
  } finally {
    await sh(["worktree", "remove", "--force", wt], repo).catch(() => {});
  }
});

Deno.test("dispatch rejects invalid input before spawning anything", async () => {
  const one = { id: "t1", prompt: "do a thing" };
  await throws(() => H.dispatch({ repo, tasks: [] }), /at least one task/);
  await throws(() => H.dispatch({ repo, tasks: [{ ...one, id: "../evil" }] }), /Bad task id/);
  await throws(() => H.dispatch({ repo, tasks: [one, one] }), /Duplicate task id/);
  await throws(() => H.dispatch({ repo, tasks: [one], effort: "turbo" }), /effort must be one of/);
  await throws(() => H.dispatch({ repo, tasks: [{ id: "t1", prompt: "  " }] }), /has no prompt/);
  await throws(() => H.dispatch({ repo, tasks: [one], timeoutMin: 0 }), /timeoutMin must be a positive/);
  await throws(() => H.dispatch({ repo, tasks: [one], timeoutMin: -5 }), /timeoutMin must be a positive/);
  await throws(() => H.dispatch({ repo, tasks: [one], maxParallel: 0 }), /maxParallel must be a positive/);
});

Deno.test("dispatch enforces the per-run engine on a second wave", async () => {
  const runId = "unitfix1";
  // A pre-existing run (as loadRuns would adopt it), driven by the claude engine.
  const dir = U.join(U.STATE_HOME, "runs", runId);
  U.ensureDir(dir);
  Deno.writeTextFileSync(U.join(dir, "run.json"), JSON.stringify({
    id: runId,
    repo: await G.repoRoot(repo),
    createdAt: Date.now(),
    baseSha: head,
    baseLabel: "HEAD",
    link: [],
    allowedTools: [],
    permissionMode: "acceptEdits",
    maxParallel: 6,
    engine: "claude",
    tasks: [],
  }));
  try {
    await H.loadRuns();
    await throws(
      () => H.dispatch({ repo, runId, engine: "dsh", tasks: [{ id: "wave2", prompt: "more work" }] }),
      /fixed per run/,
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("cleanup scratch home", async () => {
  await sh(["worktree", "prune"], repo).catch(() => {});
  await Deno.remove(scratch, { recursive: true });
});
