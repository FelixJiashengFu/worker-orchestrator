import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import type { Run } from "../server/harness.ts";
import type { Ticket } from "../server/cloud.ts";

const home = Deno.makeTempDirSync({ prefix: "worker-cloud-" });
const host = "https://github.com/example/example";
const key = "private-token-sentinel";
const repo = home + "/repo";
const env = {
  DS_WORKERS_HOME: home,
  DS_WORKERS_ENGINE: "fixture",
  DS_WORKERS_MODEL: "",
  DS_WORKERS_DEPTH: "0",
  CURSOR_API_KEY: key,
  DEVIN_API_KEY: key,
  DEVIN_ORG_ID: "org-123",
  DS_WORKERS_CLOUD: "off",
  DS_WORKERS_CUSTOM_ENGINES: JSON.stringify([{
    id: "fixture",
    kind: "acp",
    bin: Deno.execPath(),
    label: "test",
    prefixArgs: [
      "run",
      "--no-config",
      "--allow-read",
      "--allow-write=.",
      fileURLToPath(new URL("bridge-agent.ts", import.meta.url)),
    ],
  }]),
};
for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
const H = await import("../server/harness.ts");
const G = await import("../server/git.ts");
const { cloud, startCloud, pollCloud, cancelCloud } = await import("../server/cloud.ts");
const { applyCloudPatch } = await import("../server/cloud-task.ts");
const target = { repo: host, allowCloud: true };
const original = globalThis.fetch;

type Mock = (path: string, method: string, body: Record<string, unknown>) => unknown;
function mock(handler: Mock) {
  globalThis.fetch = (async (url, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + key);
    const u = new URL(String(url));
    assert(["https://api.cursor.com", "https://api.devin.ai"].includes(u.origin));
    assert(!u.search.includes(key));
    const response = await handler(
      u.pathname + u.search,
      init!.method!,
      init?.body ? JSON.parse(String(init.body)) : {},
    );
    return response instanceof Response ? response : Response.json(response);
  }) as typeof fetch;
}
mock(() => {
  throw new Error("No provider calls expected");
});

Deno.mkdirSync(repo);
await G.git(repo, ["init", "-q"]);
await G.git(repo, ["config", "core.autocrlf", "false"]);
await G.git(repo, ["remote", "add", "origin", host + ".git"]);
await G.git(repo, ["commit", "-qm", "base", "--allow-empty"], { env: G.IDENTITY });
const base = (await G.headSha(repo))!;
const read = (id: string): Run => JSON.parse(Deno.readTextFileSync(home + "/runs/" + id + "/run.json"));
const receipt = (id: string) => Deno.readTextFileSync(home + "/cloud/" + id + ".json");
const idOf = (s: string) => s.match(/run (\S+);/)![1];
const finished = async (runId: string) => assert.match(await H.wait({ runId, timeoutSec: 15 }), /have finished/);

Deno.test("cloud workers require explicit host and user authorization and a public-shaped remote URL", async () => {
  await assert.rejects(() => startCloud(target, "cursor", "test"), /disabled/);
  Deno.env.set("DS_WORKERS_CLOUD", "on");
  await assert.rejects(() => startCloud({ ...target, allowCloud: false }, "cursor", "test"), /allowCloud/);
  for (
    const repo of ["file:///local/project", "https://example:secret@github.com/a/b", "https://github.com/a/b?token=123"]
  ) {
    await assert.rejects(() => startCloud({ ...target, repo }, "cursor", "test"), /HTTPS/);
  }
  Deno.env.set("DS_WORKERS_DEPTH", "1");
  await assert.rejects(() => startCloud(target, "cursor", "nested"), /disabled/);
  Deno.env.set("DS_WORKERS_DEPTH", "0");
  await assert.rejects(() => cloud({ action: "status", cloudId: "../bad" }), /Invalid cloudId/);
  const t = { id: "t", engine: "devin-cloud", prompt: "test" };
  await assert.rejects(() => H.dispatch({ repo, tasks: [t] }), /explicit/);
  await assert.rejects(
    () =>
      H.dispatch({
        repo,
        tasks: [{ ...t, role: "review", dependsOn: ["p"], cloud: { ...target, delivery: "report" } }, {
          ...t,
          id: "p",
          engine: "fixture",
        }],
      }),
    /role research/,
  );
  await assert.rejects(
    () =>
      H.dispatch({
        repo,
        tasks: [{ ...t, role: "research", dependsOn: ["p"], cloud: { ...target, delivery: "report" } }, {
          ...t,
          id: "p",
          engine: "fixture",
        }],
      }),
    /shareReports/,
  );
  await assert.rejects(
    () =>
      H.dispatch({
        repo,
        base: "head",
        tasks: [{
          ...t,
          files: ["demo"],
          cloud: { ...target, delivery: "patch", repo: "https://github.com/other/repo" },
        }],
      }),
    /match the local origin/,
  );
});

const cursor = "/v1/agents";
const agent = { id: "agent-1", url: "https://cursor.com/agents/1", status: "ACTIVE" };
const run = { id: "run-1", agentId: agent.id, status: "RUNNING" };
const bill = { totalUsage: { inputTokens: 10, outputTokens: 8, cacheReadTokens: 5 } };
Deno.test("Cursor uses run state, retrieves result, branches, PR and per-run usage, resumes and cancels", async () => {
  let creates = 0, done = false;
  mock((path, method, body) => {
    if (path === cursor && method === "POST") {
      creates++;
      assert.deepEqual(body, {
        prompt: { text: "cursor task" },
        repos: [{ url: host, startingRef: "main" }],
        model: { id: "some-model" },
        workOnCurrentBranch: false,
        autoCreatePR: false,
      });
      return { agent, run };
    }
    if (path === cursor + "/agent-1/runs/run-1") {
      return done
        ? {
          ...run,
          status: "FINISHED",
          result: "report " + key,
          git: { branches: [{ branch: "cursor/feature", prUrl: host + "/pull/1" }] },
        }
        : run;
    }
    if (path === cursor + "/agent-1/usage?runId=run-1") return bill;
    if (path === cursor + "/agent-1/runs" && method === "POST") {
      assert.deepEqual(body.prompt, { text: "next" });
      return { run: { ...run, id: "run-2" } };
    }
    assert.equal(path, cursor + "/agent-1/runs/run-2/cancel");
    assert.equal(method, "POST");
    return new Response(null, { status: 204 });
  });
  const input = {
    ...target,
    ref: "main",
    provider: "cursor" as const,
    action: "start" as const,
    model: "some-model",
    prompt: "cursor task",
    cloudId: crypto.randomUUID(),
  };
  const { cloudId } = await cloud(input) as Ticket;
  await cloud(input);
  assert.equal(creates, 1);
  await assert.rejects(() => cloud({ ...input, prompt: "different" }), /already bound/);
  const initial = await cloud({ action: "wait", cloudId, timeoutSec: 0 }) as Ticket;
  assert.equal(initial.state, "running");
  done = true;
  const result = await pollCloud(cloudId, Date.now());
  assert.equal(result.output, "report [redacted]");
  assert.deepEqual(result.pullRequests, [host + "/pull/1"]);
  assert.deepEqual(result.usage, { input: 10, output: 8, cacheRead: 5 });
  assert(!receipt(cloudId).includes(key));
  assert(!receipt(cloudId).includes(input.prompt));
  const next = await cloud({ action: "followup", cloudId, prompt: "next", allowCloud: true }) as Ticket;
  assert.equal(next.runId, "run-2");
  assert.equal(next.output, undefined);
  assert.equal((await cancelCloud(cloudId)).state, "cancelled");
});

const devin = "/v3/organizations/org-123/sessions";
Deno.test("Devin enforces org scope, paginates, filters stale replies, reports ACU and terminates", async () => {
  const initial = { session_id: "example", url: "https://app.devin.ai/sessions/example" };
  let fresh = false, receiptSent = false;
  mock((path, method, body) => {
    if (path === devin) {
      assert.equal(method, "POST");
      assert.equal(body.max_acu_limit, 2);
      assert.equal(body.devin_mode, "lite");
      assert.deepEqual(body.repos, [host]);
      return initial;
    }
    if (path === devin + "/devin-example") {
      return {
        ...initial,
        status: "running",
        status_detail: "finished",
        acus_consumed: 1.2,
        pull_requests: [{ pr_url: host + "/pull/3" }],
      };
    }
    if (path.endsWith("/messages?first=100")) {
      return {
        items: [{ event_id: "1", source: "user", message: "private prompt" }, {
          event_id: "2",
          source: "devin",
          message: "old",
        }],
        has_next_page: true,
        end_cursor: "next+=",
      };
    }
    if (path.endsWith("/messages?first=100&after=next%2B%3D")) {
      return { items: fresh ? [{ event_id: "3", source: "devin", message: "new" }] : [] };
    }
    if (path.endsWith("/messages")) {
      assert.equal(method, "POST");
      assert.equal(body.message, "another");
      receiptSent = true;
      return initial;
    }
    assert.equal(path, devin + "/devin-example?archive=false");
    assert.equal(method, "DELETE");
    return { ...initial, status: "exit" };
  });
  const t = await startCloud({ ...target, maxAcuLimit: 2 }, "devin", "work", "lite");
  const cloudId = t.cloudId;
  const result = await pollCloud(cloudId, Date.now());
  assert.equal(result.output, "old");
  assert.equal(result.acusConsumed, 1.2);
  assert.equal(result.pullRequests?.[0], host + "/pull/3");
  Deno.env.set("DEVIN_ORG_ID", "org-other");
  await assert.rejects(() => pollCloud(cloudId, Date.now()), /organization changed/);
  Deno.env.set("DEVIN_ORG_ID", "org-123");
  await cloud({ action: "followup", cloudId, prompt: "another", allowCloud: true });
  assert(receiptSent);
  assert.equal((await pollCloud(cloudId, Date.now())).state, "running");
  fresh = true;
  assert.equal((await pollCloud(cloudId, Date.now())).output, "new");
  assert.equal((await cancelCloud(cloudId)).state, "cancelled");
  await assert.rejects(() => cloud({ action: "followup", cloudId, prompt: "no", allowCloud: true }), /cancelled/);
  assert(!receipt(cloudId).includes("private prompt"));
});

Deno.test("a rejected follow-up keeps the finished answer", async () => {
  let refuse = false;
  mock((path, method) => {
    if (method === "POST" && refuse) return new Response("{}", { status: 429 });
    if (method === "POST") return { agent, run };
    if (path.includes("/usage")) return bill;
    return { ...run, status: "FINISHED", result: "paid report" };
  });
  const { cloudId } = await startCloud(target, "cursor", "first");
  assert.equal((await pollCloud(cloudId, Date.now())).output, "paid report");
  refuse = true;
  await assert.rejects(
    () => cloud({ action: "followup", cloudId, prompt: "more", model: "mistyped", allowCloud: true }),
    /earlier result is unchanged/,
  );
  const kept = JSON.parse(receipt(cloudId));
  assert.equal(kept.state, "finished");
  assert.equal(kept.output, "paid report");
  assert.equal(kept.runId, run.id);
  assert.equal(kept.model, undefined, "a refused model must not stick");
});

Deno.test("cancelling gets through while someone else is polling", async () => {
  let cancels = 0;
  mock(async (path, method) => {
    if (path.endsWith("/cancel")) {
      cancels++;
      return new Response(null, { status: 204 });
    }
    if (method === "POST") return { agent, run };
    await new Promise((r) => setTimeout(r, 400));
    return run;
  });
  const { cloudId } = await startCloud(target, "cursor", "long");
  const stop = new AbortController();
  const polling = pollCloud(cloudId, Date.now() + 20_000, stop.signal).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await cancelCloud(cloudId)).state, "cancelled");
  assert.equal(cancels, 1);
  stop.abort();
  await polling;
});

Deno.test("ambiguous provider failure persists the request, with no secrets and no blind resubmission", async () => {
  let calls = 0;
  mock(() => {
    calls++;
    throw new Error("private diagnostic " + key);
  });
  const cloudId = crypto.randomUUID();
  await assert.rejects(() => startCloud(target, "cursor", "run", "", cloudId), /may have succeeded/);
  const again = await startCloud(target, "cursor", "run", "", cloudId);
  assert.equal(again.state, "uncertain");
  assert.equal(calls, 1);
  assert(!receipt(cloudId).includes(key));
  assert(!receipt(cloudId).includes("private diagnostic"));
});

const patch = (name: string, line: string) =>
  [
    "\x60\x60\x60diff",
    "diff --git a/" + name + " b/" + name,
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/" + name,
    "@@ -0,0 +1 @@",
    "+" + line,
    "\x60\x60\x60",
  ].join("\n");
Deno.test("cloud patch is pinned, isolated, independently re-reviewed, tested and then landed", async () => {
  let updated = false;
  mock((path, method, body) => {
    if (method === "POST") {
      assert(!JSON.stringify(body).includes("private local context"));
      assert(!JSON.stringify(body).includes("must-not-leak"));
      assert(!JSON.stringify(body).includes(home));
      if (path === cursor) {
        assert.deepEqual(body.repos, [{ url: host, startingRef: base }]);
        return { agent, run };
      }
      assert.equal(path, cursor + "/agent-1/runs");
      updated = true;
      return { run: { ...run, id: "run-next" } };
    }
    if (path.includes("/usage?")) return bill;
    return {
      ...run,
      id: updated ? "run-next" : run.id,
      status: "FINISHED",
      result: patch("demo", updated ? "retry" : "first"),
    };
  });
  Deno.writeTextFileSync(repo + "/untracked", "must-not-leak");
  const runId = idOf(
    await H.dispatch({
      repo,
      base: "head",
      context: "private local context",
      requireReview: true,
      tasks: [{
        id: "edit",
        engine: "cursor-cloud",
        cloud: { ...target, delivery: "patch" },
        files: ["demo"],
        prompt: "code",
      }],
    }),
  );
  try {
    await finished(runId);
    const t = read(runId).tasks[0];
    assert.equal(t.state, "done", t.error);
    assert.equal(t.attempts[0].remote?.remoteId, agent.id);
    assert.deepEqual(t.changed, ["demo"]);
    assert(!JSON.stringify(t).includes(key));
    assert.equal(Deno.readTextFileSync(t.worktree + "/demo"), "first\n");
    assert.throws(() => Deno.statSync(repo + "/demo"), Deno.errors.NotFound);
    await assert.rejects(() => H.integrate({ runId }), /review/);
    await assert.rejects(() => H.retry({ runId, taskId: "edit", feedback: "again" }), /allowCloud/);
    await H.retry({ runId, taskId: "edit", feedback: "again", allowCloud: true });
    await finished(runId);
    assert.equal(read(runId).tasks[0].state, "done", read(runId).tasks[0].error);
    assert.equal(Deno.readTextFileSync(t.worktree + "/demo"), "retry\n");
    assert.match(await H.result({ runId }), /Cloud receipt/);
    await H.dispatch({
      repo,
      runId,
      tasks: [
        { id: "check", role: "review", engine: "fixture", dependsOn: ["edit"], prompt: "review demo" },
      ],
    });
    await finished(runId);
    assert.equal(read(runId).tasks[1].verdict, "PASS", read(runId).tasks[1].error);
    await H.integrate({ runId, verify: "test -f demo" });
    await H.land({ runId });
    assert.equal(Deno.readTextFileSync(repo + "/demo"), "retry\n");
    assert.equal(Deno.readTextFileSync(repo + "/untracked"), "must-not-leak");
  } finally {
    await H.cleanup({ runId, force: true });
  }
});

Deno.test("a dependent waits through a cloud patch branch switch and resumes if it fails", async () => {
  const release = Promise.withResolvers<void>();
  const switching = Promise.withResolvers<WritableStream<Uint8Array>>();
  const Command = Deno.Command;
  Deno.env.set("DS_WORKERS_CLOUD", "on");
  mock(async (path, method, body) => {
    if (method === "POST") {
      if (JSON.stringify(body.prompt).includes("hold sibling")) await release.promise;
      return { agent, run };
    }
    if (path.includes("/usage?")) return bill;
    return { ...run, status: "FINISHED", result: patch("proof", "first") };
  });
  const runId = idOf(await H.dispatch({
    repo, base: "head", engine: "cursor-cloud", quotaPolicy: "off",
    tasks: [
      { id: "edit", cloud: { ...target, delivery: "patch" }, files: ["proof"], prompt: "edit" },
      { id: "sibling", cloud: { ...target, delivery: "report" }, role: "research", prompt: "hold sibling" },
      { id: "leaf", engine: "fixture", role: "research", dependsOn: ["edit", "sibling"], prompt: "read" },
    ],
  }));
  try {
    await H.wait({ runId, taskIds: ["edit"], timeoutSec: 15 });
    const edit = read(runId).tasks[0];
    assert.equal(edit.state, "done", edit.error);
    // Only the retry's switch is replaced. Closing stdin releases its failure after the sibling finishes.
    Deno.Command = new Proxy(Command, {
      construct(Target, [bin, options]) {
        if (bin !== "git" || options?.cwd !== edit.worktree || !options.args.includes("switch")) return new Target(bin, options);
        return {
          spawn() {
            const child = new Target(Deno.execPath(), {
              ...options, stdin: "piped", args: ["eval", "--no-config", "await new Response(Deno.stdin.readable).text(); Deno.exit(3);"],
            }).spawn();
            switching.resolve(child.stdin);
            return child;
          },
        };
      },
    });
    const retry = H.retry({ runId, taskId: "edit", feedback: "again", allowCloud: true });
    const input = await Promise.race([switching.promise, retry]);
    if (typeof input === "string") assert.fail("Retry skipped the expected branch switch");
    release.resolve();
    const during = await H.wait({ runId, taskIds: ["sibling"], timeoutSec: 15 })
      .then(() => H.inspectRun(runId)!.tasks.map((t) => t.state))
      .finally(() => input.close());
    await assert.rejects(retry, /git switch .*failed/);
    await finished(runId);
    const [source, , leaf] = read(runId).tasks;
    assert.deepEqual(during, ["done", "done", "queued"]);
    assert.equal(source.branch, edit.branch);
    assert.equal(leaf.state, "done", leaf.error);
    assert.equal(leaf.pins?.find((p) => p.id === "edit")?.headSha, edit.headSha);
  } finally {
    Deno.Command = Command;
    release.resolve();
    await H.cleanup({ runId, force: true });
  }
});

Deno.test("cloud patch scope and format checked before any file is installed", async () => {
  const dir = home + "/scope";
  await G.worktreeAdd(repo, dir, "test/scope", base);
  await assert.rejects(() => applyCloudPatch(dir, ["demo"], patch("outside", "no"), base), /outside scope/);
  await assert.rejects(() => applyCloudPatch(dir, ["demo"], "Trust me, done", base), /regular text diff/);
  await assert.rejects(
    () => applyCloudPatch(dir, ["demo"], patch("demo", "link").replace("100644", "120000"), base),
    /non-regular/,
  );
  assert(!await G.isDirty(dir));
  await G.git(repo, ["worktree", "remove", dir]);
});

Deno.test("cloud cancellation racing a POST targets its actual run and never starts a dependent", async () => {
  const begun = Promise.withResolvers<void>(), response = Promise.withResolvers<unknown>();
  let cancelled = false;
  mock((path) => {
    if (path === cursor) {
      begun.resolve();
      return response.promise;
    }
    assert.equal(path, cursor + "/agent-1/runs/run-1/cancel");
    cancelled = true;
    return {};
  });
  const runId = idOf(
    await H.dispatch({
      repo,
      tasks: [
        {
          id: "remote",
          role: "research",
          engine: "cursor-cloud",
          cloud: { ...target, delivery: "report" },
          prompt: "run",
        },
        { id: "later", role: "research", engine: "fixture", dependsOn: ["remote"], prompt: "local" },
      ],
    }),
  );
  try {
    await begun.promise;
    await H.cancel({ runId, taskIds: ["remote"] });
    response.resolve({ agent, run });
    await finished(runId);
    const [t, later] = read(runId).tasks;
    assert(cancelled);
    assert.equal(t.state, "cancelled");
    assert.equal(later.state, "blocked");
    assert(!later.attempts.length);
  } finally {
    response.resolve({ agent, run });
    await H.cleanup({ runId, force: true });
  }
});
Deno.test("remove private cloud test fixtures", () => {
  globalThis.fetch = original;
  Deno.removeSync(home, { recursive: true });
});
