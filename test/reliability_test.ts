// Everyday setups that used to lose work or hang: background processes, unusual Git settings,
// cancelled calls, odd worker output. Local stand-in workers only, no model or network calls.
import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { Run, Task } from "../server/harness.ts";

const home = Deno.makeTempDirSync({ prefix: "harness-reliable-" });
const fixture = home + "/fixture.sh";
const engine = (id: string, eventFormat: string) => ({
  id, label: id, bin: "fake", binEnv: "RELIABLE_FIXTURE", kind: "generic", promptDelivery: "stdin", eventFormat,
});
const env = {
  DS_WORKERS_HOME: home + "/state",
  DS_WORKERS_ENGINE: "plain",
  DS_WORKERS_MODEL: "",
  DS_WORKERS_NESTED: "off",
  DS_WORKERS_DEPTH: "0",
  DS_WORKERS_HUB: "off",
  DS_WORKERS_PANEL: "0",
  RELIABLE_FIXTURE: fixture,
  DS_WORKERS_CUSTOM_ENGINES: JSON.stringify([engine("plain", "plain"), engine("counts", "gemini")]),
};
for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
Deno.writeTextFileSync(
  fixture,
  `#!/bin/sh
p=$(cat)
case "$p" in
  *"do: server"*) sleep 60 & echo $! > pid.txt; echo started;;
  *"do: slow"*) sleep 8; echo late;;
  *"do: quick"*) sleep 1; echo "early report";;
  *"do: fraction"*) echo '{"type":"result","result":"ok","usage":{"input_tokens":12.5,"output_tokens":"1200"}}';;
  *"do: folder to file"*) rm -rf mod; echo file > mod;;
  *"do: through link"*) rm shared; mkdir shared; echo planted > shared/evil.txt;;
  *"do: plain mode"*) chmod 644 run.sh;;
  *"do: rename case"*) git mv Foo.ts foo.ts;;
  *"do: long token"*) exec >&2; printf 'start\\nAuthorization: Bearer '; printf 'tok%05d' $(seq 1 2500); echo; echo "refused"; exit 1;;
  *"do: folder needed"*) rm old.ts; mkdir docs; echo guide > docs/guide.md; echo a > a.txt;;
  *"do: use link"*) cat deps/keep.txt > made.txt; echo used;;
  *"do: many files"*) mkdir a zz; (cd a && seq 1 2600 | xargs touch); echo x > zz/auth.ts; echo done;;
  *"do: write"*) echo new > made.txt; echo wrote;;
  *"do: long report"*) printf '%03999d' 0; printf '\\360\\237\\230\\200'; echo;;
  *"do: login"*) echo "Error: 401 Unauthorized. Token sk-abcdefghijklmnop" >&2; exit 1;;
  *) echo "read it";;
esac
`,
  { mode: 0o755 },
);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const U = await import("../server/util.ts");
const X = await import("../server/experience.ts");
const posix = { ignore: U.IS_WIN };

async function project(setup: (dir: string) => void = () => {}) {
  const dir = Deno.makeTempDirSync({ dir: home, prefix: "repo-" });
  await G.git(dir, ["init", "-q"]);
  await G.git(dir, ["config", "core.autocrlf", "false"]);
  setup(dir);
  await G.git(dir, ["add", "-A"]);
  await G.git(dir, ["commit", "--allow-empty", "-qm", "initial"], { env: G.IDENTITY });
  return dir;
}
const read = (id: string): Run => JSON.parse(Deno.readTextFileSync(env.DS_WORKERS_HOME + "/runs/" + id + "/run.json"));
async function start(repo: string, tasks: Record<string, unknown>[], extra = {}) {
  const text = await H.dispatch({ repo, tasks: tasks as never, ...extra });
  const runId = text.match(/run (\S+);/)![1];
  assert.match(await H.wait({ runId, timeoutSec: 25 }), /have finished/);
  return runId;
}
const alive = (pid: number) => {
  try {
    Deno.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function gone(pid: number) {
  for (let i = 0; i < 60 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
}

Deno.test({
  name: "a check that leaves a server running ends, and the server is stopped",
  ...posix,
  async fn() {
    const began = Date.now();
    const r = await U.exec("/bin/sh", ["-c", "sleep 60 & echo $!; exit 3"], { group: true, timeoutMs: 20_000 });
    assert.equal(r.code, 3);
    assert.equal(r.timedOut, false);
    assert(Date.now() - began < 6000, "waited for the background process");
    assert(await gone(Number(r.stdout.trim())), "the background process outlived the check");
  },
});

Deno.test("long output keeps its tail, and only its tail", async () => {
  const script = "for (let i = 0; i < 3000; i++) console.log('line ' + i + ' ' + 'x'.repeat(90))";
  const r = await U.exec(Deno.execPath(), ["eval", "--no-config", script], { maxOutputBytes: 10_000 });
  assert(r.stdout.includes("line 2999") && !r.stdout.includes("line 100 "));
  assert.match(r.stdout, /output truncated/);
  assert(r.bytes.length < 10_100);
});

Deno.test({
  name: "a worker that leaves a server running still finishes",
  ...posix,
  async fn() {
    const runId = await start(await project(), [{ id: "t", prompt: "do: server", files: ["pid.txt"] }]);
    const task = read(runId).tasks[0];
    assert.equal(task.state, "done", task.error);
    assert(await gone(Number(Deno.readTextFileSync(task.worktree + "/pid.txt"))));
    await H.cleanup({ runId, force: true });
  },
});

Deno.test("personal Git settings do not break or falsify the harness's own Git work", async () => {
  const repo = await project((d) => Deno.writeFileSync(d + "/gbk.txt", new Uint8Array([0xc4, 0xe3, 0xba, 0xc3, 10])));
  for (
    const [k, v] of [["commit.gpgsign", "true"], ["gpg.program", "false"], ["diff.external", "echo"], ["diff.noprefix", "true"],
      ["color.ui", "always"], ["status.showUntrackedFiles", "no"]]
  ) await G.git(repo, ["config", k, v]);
  Deno.writeTextFileSync(repo + "/.git/hooks/post-checkout", "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  Deno.writeTextFileSync(repo + "/untracked.txt", "mine\n");
  assert(await G.isDirty(repo), "an untracked file is a change even when status hides it");

  const base = (await G.headSha(repo))!;
  await G.worktreeAdd(repo, home + "/hooked", "dsh/x/hooked", base);
  Deno.writeFileSync(home + "/hooked/gbk.txt", new Uint8Array([0xc4, 0xe3, 0xba, 0xc3, 10, 0xca, 0xc0, 0xbd, 0xe7, 10]));
  const next = (await G.checkpoint(home + "/hooked", "edit", []))!;
  Deno.writeFileSync(home + "/gbk.patch", await G.patch(repo, base, next));
  assert.equal((await G.git(repo, ["apply", "--check", home + "/gbk.patch"], { check: false })).code, 0);
  assert.doesNotMatch(await G.diffStat(repo, base, next), /\p{Cc}\[/u);
  await G.git(repo, ["worktree", "remove", "--force", home + "/hooked"]);

  const runId = await start(repo, [{ id: "t", prompt: "do: write", files: ["made.txt"] }]);
  await H.integrate({ runId });
  assert.match(await H.land({ runId }), /^Landed/);
  assert.equal(Deno.readTextFileSync(repo + "/made.txt"), "new\n");
  await H.cleanup({ runId, force: true });
});

Deno.test("a GIT_DIR inherited from a hook does not redirect work to another repository", async () => {
  const [mine, other] = [await project(), await project()];
  Deno.env.set("GIT_DIR", other + "/.git");
  Deno.env.set("GIT_WORK_TREE", other);
  try {
    assert.equal(Deno.realPathSync(await G.repoRoot(mine)), Deno.realPathSync(mine));
    assert(!("GIT_DIR" in U.cleanEnv()));
  } finally {
    Deno.env.delete("GIT_DIR");
    Deno.env.delete("GIT_WORK_TREE");
  }
});

Deno.test("landing can turn a folder into a file, and stops when something of the user's is in the way", async () => {
  const make = () => project((d) => {
    Deno.mkdirSync(d + "/mod");
    Deno.writeTextFileSync(d + "/mod/a.ts", "a\n");
  });
  const repo = await make();
  const runId = await start(repo, [{ id: "t", prompt: "do: folder to file" }]);
  assert.match(await H.land({ runId, source: "t", dryRun: true }), /A mod/);
  assert.equal(Deno.readTextFileSync(repo + "/mod/a.ts"), "a\n");
  assert.match(await H.land({ runId, source: "t" }), /^Landed/);
  assert.equal(Deno.readTextFileSync(repo + "/mod"), "file\n");
  await H.cleanup({ runId, force: true });

  const busy = await make();
  const second = await start(busy, [{ id: "t", prompt: "do: folder to file" }]);
  Deno.writeTextFileSync(busy + "/mod/notes.txt", "keep me");
  for (const dryRun of [true, false]) assert.match(await H.land({ runId: second, source: "t", dryRun }), /in the way/);
  assert.equal(Deno.readTextFileSync(busy + "/mod/notes.txt"), "keep me");
  assert.equal(Deno.readTextFileSync(busy + "/mod.harness-incoming"), "file\n");
  await H.cleanup({ runId: second, force: true });
});

Deno.test("a file of the user's where a folder is needed is a conflict, and the rest still lands", async () => {
  const repo = await project((d) => Deno.writeTextFileSync(d + "/old.ts", "old\n"));
  const runId = await start(repo, [{ id: "t", prompt: "do: folder needed" }]);
  Deno.writeTextFileSync(repo + "/docs", "my own notes");
  for (const dryRun of [true, false]) {
    assert.match(await H.land({ runId, source: "t", dryRun }), /D old\.ts[\s\S]*A a\.txt[\s\S]*docs\/guide\.md: your file docs is/);
    assert.equal(U.exists(repo + "/old.ts"), dryRun);
  }
  assert.equal(Deno.readTextFileSync(repo + "/docs"), "my own notes");
  assert.equal(Deno.readTextFileSync(repo + "/docs.harness-incoming/guide.md"), "guide\n");
  await H.cleanup({ runId, force: true });
});

Deno.test("slow handling of output never costs any of it", async () => {
  const encoder = new TextEncoder();
  const pipes = new U.Pipes();
  let text = "", control!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { control = c; } });
  const reading = pipes.read(stream, async (chunk) => {
    await new Promise((r) => setTimeout(r, 1200)); // longer than the quiet spell
    text += new TextDecoder().decode(chunk);
  });
  for (const part of ["one ", "two ", "three"]) control.enqueue(encoder.encode(part));
  await pipes.settle(Promise.resolve()); // never closed: a leftover process holds the pipe
  await reading;
  assert.equal(text, "one two three");
});

Deno.test({
  name: "landing never writes through a symlink, and carries file modes both ways",
  ...posix,
  async fn() {
    const outside = Deno.makeTempDirSync({ dir: home, prefix: "outside-" });
    const repo = await project((d) => {
      Deno.symlinkSync(outside, d + "/shared");
      Deno.writeTextFileSync(d + "/run.sh", "x\n");
      Deno.chmodSync(d + "/run.sh", 0o755);
    });
    const runId = await start(repo, [{ id: "link", prompt: "do: through link" }, { id: "mode", prompt: "do: plain mode" }]);
    assert.match(await H.land({ runId, source: "link" }), /^Partially landed[\s\S]*shared\/evil\.txt/);
    assert.deepEqual([...Deno.readDirSync(outside)], []);
    await H.land({ runId, source: "mode" });
    assert.equal(Deno.statSync(repo + "/run.sh").mode! & 0o111, 0);
    await H.cleanup({ runId, force: true });
  },
});

Deno.test("renaming only the case of a name keeps the file", async () => {
  const repo = await project((d) => Deno.writeTextFileSync(d + "/Foo.ts", "content\n"));
  const runId = await start(repo, [{ id: "t", prompt: "do: rename case" }]);
  await H.land({ runId, source: "t" });
  assert.deepEqual([...Deno.readDirSync(repo)].map((e) => e.name).filter((n) => /foo/i.test(n)), ["foo.ts"]);
  assert.equal(Deno.readTextFileSync(repo + "/foo.ts"), "content\n");
  await H.cleanup({ runId, force: true });
});

Deno.test("odd usage numbers and half an emoji cost one field, not the server or the next task", async () => {
  const runId = await start(await project(), [
    { id: "count", engine: "counts", prompt: "do: fraction" },
    { id: "source", role: "research", prompt: "do: long report" },
    { id: "reader", role: "research", prompt: "go on", dependsOn: ["count", "source"] },
  ]);
  assert.deepEqual(read(runId).tasks.map((t) => t.state), ["done", "done", "done"]);
  assert.match(await H.status({ runId }), /out 1\.2k/);
  assert.equal((await H.retrospective({ runId })).reportedTokens, 1213);
  const insights = JSON.parse(await H.insights({ runId }));
  assert.equal(insights.reportedTokens, 1213);
  assert.equal(insights.schedule.usedTokens, 1213);
  const panel = H.panelSnapshot({ search: "reader" }).runs.find((r) => r.id === runId)!;
  assert.deepEqual(panel.tokens, { reported: 1213, covered: 1, attempts: 3 });
  await H.cleanup({ runId, force: true });
});

Deno.test("a very long change list is still checked to its end", async () => {
  const runId = await start(await project(), [{ id: "t", prompt: "do: many files", files: ["a/**", "zz/**"] }]);
  const saved = read(runId);
  assert.equal(saved.tasks[0].state, "done", saved.tasks[0].error);
  assert.equal(saved.tasks[0].changed!.length, 2601);
  assert(saved.risk!.reasons.includes("security"), "zz/auth.ts sits past the first 2000 files");
  await H.cleanup({ runId, force: true });
});

Deno.test("a failed worker says why in plain words, without credentials", async () => {
  const runId = await start(await project(), [{ id: "t", prompt: "do: login" }]);
  const status = await H.status({ runId });
  assert.match(status, /Needs attention:\n- t: plain is not signed in/);
  assert(!Deno.readTextFileSync(env.DS_WORKERS_HOME + "/runs/" + runId + "/run.json").includes("abcdefghijklmnop"));
  const task = H.panelSnapshot().runs.find((r) => r.id === runId)!.tasks[0];
  assert.equal(task.advice?.code, "login");
  assert.match(task.advice!.what, /还没登录/);
  await H.cleanup({ runId, force: true });
});

Deno.test("half a credential from a cut line does not reach the record", async () => {
  const runId = await start(await project(), [{ id: "t", prompt: "do: long token" }]);
  const saved = Deno.readTextFileSync(env.DS_WORKERS_HOME + "/runs/" + runId + "/run.json");
  assert(!/tok\d{5}/.test(saved));
  assert.equal(read(runId).tasks[0].attempts[0].stderr, "refused");
  await H.cleanup({ runId, force: true });
});

const attempt = (over: Partial<Task>): Task =>
  ({ id: "t", files: [], attempts: [], outcomes: [], worktree: "/w", state: "failed", ...over }) as unknown as Task;
const record = (t: Task, over: Partial<Task>) => {
  Object.assign(t, over);
  t.attempts.push({ n: t.attempts.length + 1, startedAt: 1, endedAt: 2, exitCode: 0 });
  X.capture(t, t.attempts.length - 1, 1, 0);
  return X.streak(t);
};
const check = (command: string, tail: string) => ({
  error: `Check \`${command}\` failed (exit 1).`,
  verifyResult: { ok: false, code: 1, ms: 5, tail, file: "f", command },
});

Deno.test("only the same failure counts as a repeat", () => {
  const cargo = attempt({});
  record(cargo, check("cargo test -p balance", "thread 'sum' (6114875) panicked. finished in 0.51s"));
  assert.equal(cargo.outcomes![0].kind, "verify", "a crate called balance is not a billing problem");
  assert.equal(record(cargo, check("cargo test -p balance", "thread 'sum' (6120001) panicked. finished in 0.48 s")), 2);
  assert.equal(record(cargo, check("cargo test -p balance", "thread 'product' (99887) panicked. finished in 0.48 s")), 1);

  const review = attempt({ role: "review" });
  const revise = { error: "Review requests changes. Read the findings and retry upstream before re-review." };
  const pins = (headSha: string) => [{ id: "a", headSha, attempt: 1 }];
  record(review, { ...revise, pins: pins("v1") });
  assert.equal(record(review, { ...revise, pins: pins("v2") }), 1, "a new verdict on changed code is not a repeat");
  assert.equal(record(review, { ...revise, pins: pins("v2") }), 2);
  assert.equal(record(review, { error: "Worker exited with code 139 and no result.", pins: pins("v2") }), 1, "a crash is no verdict");

  const http = attempt({});
  record(http, check("npm test", "HTTP error (404)"));
  assert.equal(record(http, check("npm test", "HTTP error (500)")), 1);

  const named = attempt({ id: "balance" });
  record(named, { error: "Worker exited with code 139 and no result. See /runs/0429-1200-ab/balance.stderr.txt" });
  assert.equal(named.outcomes![0].kind, "worker", "a task's name does not make its crash a billing problem");
});

Deno.test("a provider outage does not mark a file as risky, repeated test failures do", async () => {
  const repo = await project();
  const files = ["src/a.ts"];
  const fail = (id: string, kind: "quota" | "verify") =>
    X.complete({
      id, repo, createdAt: Date.now(), workflow: "adaptive",
      tasks: [attempt({ files, outcomes: [{ kind, fingerprint: "f", strategy: "initial", workerMs: 1, queueMs: 0, setupMs: 0, verifyMs: 0, verified: false }] })],
    } as unknown as Run);
  const prior = () => X.recall(repo, [{ id: "t", files }])[0];
  fail("r1", "quota");
  fail("r2", "quota");
  assert.equal(prior()?.failures, 0);
  assert.match(prior()!.advice, /provider/i);
  fail("r3", "verify");
  fail("r4", "verify");
  assert.equal(prior()?.failures, 2);
});

Deno.test("\".\" means the whole repository", () => {
  for (const scope of [".", "./"]) assert(U.inScope("src/a.ts", [scope]));
  const plan = H.plan({ engine: "plain", tasks: [{ id: "all", prompt: "p", files: ["."] }, { id: "one", prompt: "p", files: ["src/a.ts"] }] });
  assert.deepEqual(plan.start, ["all"]);
});

// ---- the MCP connection itself ----

function client() {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-config", "--quiet", fileURLToPath(new URL("../server/main.ts", import.meta.url))],
    env, stdin: "piped", stdout: "piped", stderr: "null",
  }).spawn();
  const input = child.stdin.getWriter();
  const replies: Record<string, unknown>[] = [];
  const waiting = new Map<unknown, (m: Record<string, unknown>) => void>();
  const reading = (async () => {
    let buffer = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
        const m = JSON.parse(buffer.slice(0, i));
        replies.push(m);
        waiting.get(m.id)?.(m);
      }
    }
  })();
  const send = (m: unknown) => input.write(new TextEncoder().encode(JSON.stringify(m) + "\n"));
  let id = 0;
  const request = (method: string, params: unknown) => {
    const mine = ++id;
    const reply = new Promise<Record<string, unknown>>((r) => waiting.set(mine, r));
    void send({ jsonrpc: "2.0", id: mine, method, params });
    return { id: mine, reply };
  };
  const call = (name: string, args: unknown, progressToken?: string) => {
    const r = request("tools/call", { name, arguments: args, ...(progressToken ? { _meta: { progressToken } } : {}) });
    return { id: r.id, text: r.reply.then((m) => String((m.result as { content: { text: string }[] }).content[0].text)) };
  };
  return { child, input, replies, reading, send, request, call };
}

Deno.test("giving up on a wait loses no report, and closing the connection does not leave a waiting server", async () => {
  const repo = await project();
  const c = client();
  const started = await c.call("dispatch", { repo, tasks: [{ id: "quick", prompt: "do: quick" }, { id: "slow", prompt: "do: slow" }] }).text;
  const runId = started.match(/run (\S+);/)![1];
  const abandoned = c.call("wait", { runId, mode: "any", timeoutSec: 30 }, "p");
  await new Promise((r) => setTimeout(r, 300));
  await c.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: abandoned.id } });
  assert.match(await c.call("wait", { runId, mode: "any", format: "review", timeoutSec: 20 }).text, /early report/);
  assert(!c.replies.some((m) => m.id === abandoned.id), "a cancelled request gets no answer");

  c.call("wait", { runId, timeoutSec: 600 });
  await new Promise((r) => setTimeout(r, 200));
  const began = Date.now();
  await c.input.close();
  await c.child.status;
  await c.reading;
  assert(Date.now() - began < 6000, "the server outlived its client");
  assert.equal(read(runId).tasks[1].state, "cancelled");
});

Deno.test("the panel stops a task another server is running, but not a later attempt", async () => {
  const c = client();
  const started = await c.call("dispatch", { repo: await project(), tasks: [{ id: "slow", prompt: "do: slow" }] }).text;
  const runId = started.match(/run (\S+);/)![1];
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 50));
    assert(ready());
  };
  await until(() => read(runId).tasks[0].state === "running");
  const note = env.DS_WORKERS_HOME + "/runs/" + runId + "/slow.stop";
  Deno.writeTextFileSync(note, String(read(runId).tasks[0].queuedAt! - 1)); // meant for an earlier try
  await until(() => !U.exists(note));
  assert.equal(read(runId).tasks[0].state, "running");
  assert.deepEqual(await H.stopFromPanel(runId, "slow"), { stopped: ["slow"] });
  await until(() => read(runId).tasks[0].state === "cancelled");
  assert.deepEqual(await H.stopFromPanel(runId), { stopped: [] });
  await c.input.close();
  await c.child.status;
  await c.reading;
});

Deno.test("anyone at the panel can stop work, only a page we opened can start it again", async () => {
  const P = await import("../server/panel.ts");
  const { baseUrl } = (await P.ensurePanel({ port: 0, open: false }))!;
  try {
    const runId = await start(await project(), [{ id: "t", prompt: "do: login" }]);
    const key = P.controlPage.split("=")[1];
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(baseUrl + "api/runs/" + runId + path, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl.slice(0, -1), ...headers },
        body: JSON.stringify(body),
      }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
    const shown = () => H.panelSnapshot().runs.find((r) => r.id === runId)!.tasks[0];
    assert.equal(shown().canRetry, true);
    assert.match(shown().advice!.next, /点「重试」/);
    const page = await (await fetch(baseUrl)).text();
    assert(!page.includes(key), "the page must not hand out the key");

    assert.equal((await post("/tasks/t/retry", { feedback: "again" })).status, 403);
    for (const path of ["/tasks/t/RETRY", "/tasks/t/Stop"]) assert.notEqual((await post(path, { feedback: "again" })).status, 200);
    assert.equal((await post("/tasks/t/retry", { feedback: "again" }, { "x-panel-session": key, origin: "http://evil.example" })).status, 403);
    assert.match((await post("/tasks/t/retry", { feedback: " " }, { "x-panel-session": key })).body.error, /想让它怎么改/);
    assert.equal(read(runId).tasks[0].attempts.length, 1);
    assert.equal((await post("/tasks/t/retry", { feedback: "again" }, { "x-panel-session": key })).status, 200);
    await H.wait({ runId, timeoutSec: 20 });
    assert.equal(read(runId).tasks[0].attempts.length, 2);
    assert.match((await post("/tasks/t/retry", { feedback: "again" }, { "x-panel-session": key })).body.error, /连续出现两次/);
    assert.deepEqual((await post("/stop", {})).body, { stopped: [] });
    assert.equal((await post("/clean", { discard: [] })).status, 403, "cleaning up can delete work, so it takes the key too");

    await H.dispatch({ repo: read(runId).repo, runId, tasks: [{ id: "long", prompt: "do: slow", files: ["x"] }] });
    assert.deepEqual((await post("/stop", {})).body, { stopped: ["long"] });
    await H.wait({ runId, timeoutSec: 20 });
    assert.equal(read(runId).tasks[1].state, "cancelled");
    assert.equal((await post("/clean", { discard: ["t"] }, { "x-panel-session": key })).status, 409, "the list must match what would be lost");
    assert.deepEqual((await post("/clean", { discard: [] }, { "x-panel-session": key })).body, { cleaned: runId, missing: false });
    assert(!H.panelSnapshot().runs.some((r) => r.id === runId));
  } finally {
    await P.shutdownPanel();
  }
});

Deno.test("a shared folder is there for the worker, stays out of its commit and survives cleanup", async () => {
  const repo = await project((d) => {
    Deno.writeTextFileSync(d + "/.gitignore", "deps/\nnested/deps/\n"); // with a slash this ignores folders, not links
    for (const dir of ["/deps", "/nested/deps"]) {
      Deno.mkdirSync(d + dir, { recursive: true });
      Deno.writeTextFileSync(d + dir + "/keep.txt", "shared\n");
    }
  });
  const runId = await start(repo, [{ id: "t", prompt: "do: use link", files: ["made.txt"] }], { link: ["deps", "nested/deps"], verify: "test -f nested/deps/keep.txt" });
  const task = read(runId).tasks[0];
  assert.equal(task.state, "done", task.error);
  assert.deepEqual(task.changed, ["made.txt"]);
  await H.integrate({ runId });
  assert.match(await H.land({ runId }), /^Landed/);
  assert.equal(Deno.readTextFileSync(repo + "/made.txt"), "shared\n");
  await H.cleanup({ runId });
  assert(!U.exists(task.worktree));
  for (const dir of ["/deps", "/nested/deps"]) assert.equal(Deno.readTextFileSync(repo + dir + "/keep.txt"), "shared\n");
});

Deno.test("a run can be cleaned up after its project was deleted", async () => {
  const repo = await project((d) => {
    Deno.writeTextFileSync(d + "/.gitignore", "deps\n");
    Deno.mkdirSync(d + "/deps");
    Deno.writeTextFileSync(d + "/deps/keep.txt", "shared");
  });
  const deps = Deno.makeTempDirSync({ dir: home, prefix: "deps-" });
  Deno.writeTextFileSync(deps + "/keep.txt", "shared");
  const runId = await start(repo, [{ id: "t", prompt: "do: write", files: ["made.txt"] }], { link: ["deps"] });
  const tree = read(runId).tasks[0].worktree;
  if (!U.IS_WIN) Deno.symlinkSync(deps, tree + "/elsewhere"); // removal must not follow this
  Deno.renameSync(repo, repo + "-moved"); // the shared link in the worktree now points nowhere
  const shown = () => H.panelSnapshot().runs.find((r) => r.id === runId);
  assert.equal(shown()!.missing, true);
  assert.equal(shown()!.summary.code, "missing-project");
  assert.deepEqual(shown()!.unlanded, ["t"]);
  await assert.rejects(() => H.land({ runId, source: "t" }), /Project folder not found/);

  await assert.rejects(() => H.cleanup({ runId }), /not landed yet/);
  await assert.rejects(() => H.cleanFromPanel(runId, []), /not landed yet/);
  assert(U.exists(tree), "nothing is removed before the user agrees");
  assert.deepEqual(await H.cleanFromPanel(runId, ["t"]), { cleaned: runId, missing: true });
  assert(!U.exists(tree) && !U.exists(env.DS_WORKERS_HOME + "/wt/" + runId));
  assert.equal(shown(), undefined);
  assert.equal(Deno.readTextFileSync(repo + "-moved/deps/keep.txt"), "shared");
  assert.equal(Deno.readTextFileSync(deps + "/keep.txt"), "shared");
});

Deno.test("cleaning up removes a work area Git has forgotten, and the branches it still has", async () => {
  const repo = await project();
  const runId = await start(repo, [{ id: "a", prompt: "do: write", files: ["made.txt"] }, { id: "b", role: "research", prompt: "read" }]);
  const [a, b] = read(runId).tasks;
  Deno.removeSync(repo + "/.git/worktrees/a", { recursive: true });
  assert.match(await H.cleanup({ runId, force: true }), /branches removed/);
  assert(!U.exists(a.worktree) && !U.exists(b.worktree));
  assert.equal((await G.listBranches(repo, "dsh/" + runId)).length, 0);
});

Deno.test("a malformed task is named as such", async () => {
  await assert.rejects(() => H.dispatch({ repo: home, tasks: [null] as never }), /not inside a git|must be an object/);
  const repo = await project();
  await assert.rejects(() => H.dispatch({ repo, tasks: [null] as never }), /must be an object/);
});

Deno.test("a task whose server is gone stops counting time", async () => {
  const at = Date.now() - 600_000;
  Deno.mkdirSync(env.DS_WORKERS_HOME + "/runs/orphan", { recursive: true });
  Deno.writeTextFileSync(env.DS_WORKERS_HOME + "/runs/orphan/run.json", JSON.stringify({
    id: "orphan", repo: "/x", createdAt: at, baseSha: "a", baseLabel: "HEAD", link: [], allowedTools: [], permissionMode: "acceptEdits", maxParallel: 1,
    tasks: [{ id: "t", title: "t", prompt: "p", files: [], engine: "plain", model: "", effort: "max", timeoutMin: 30, branch: "b", worktree: "/w",
      baseSha: "a", state: "running", attempts: [{ n: 1, startedAt: at }], progress: { turns: 1, tools: 0, at: at + 60_000 } }],
  }));
  await H.status({ runId: "orphan" });
  const task = H.panelSnapshot().runs.find((r) => r.id === "orphan")!.tasks[0];
  assert.equal(task.state, "interrupted");
  assert.equal(task.elapsedMs, 60_000);
});

Deno.test("invalid requests get an answer, notifications do not, versions are negotiated", async () => {
  const c = client();
  const init = (protocolVersion: string) => c.request("initialize", { protocolVersion }).reply
    .then((m) => (m.result as { protocolVersion: string }).protocolVersion);
  assert.equal(await init("2024-11-05"), "2024-11-05");
  assert.equal(await init("1999-01-01"), "2025-11-25");
  for (const m of [{ jsonrpc: "2.0", id: 90 }, { jsonrpc: "2.0", id: 91, method: 5 }, 7, []]) await c.send(m);
  await c.send({ jsonrpc: "2.0", method: "ping" });
  await c.request("ping", {}).reply;
  const invalid = c.replies.filter((m) => (m.error as { code: number })?.code === -32600).map((m) => m.id);
  assert.deepEqual(invalid, [90, 91, null, null]);
  assert(c.replies.every((m) => "id" in m), "a notification was answered");
  await c.input.close();
  await c.child.status;
  await c.reading;
});

Deno.test("remove the reliability fixtures", async () => {
  await H.shutdown();
  Deno.removeSync(home, { recursive: true });
});
