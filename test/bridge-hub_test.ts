import { strict as assert } from "node:assert";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { list, object, type Row, withPeer } from "../server/rpc.ts";
import { cleanEnv, exec } from "../server/util.ts";
import { git, IDENTITY } from "../server/git.ts";

const main = fileURLToPath(new URL("../server/main.ts", import.meta.url));
const base = ["run", "-A", "--no-config", main];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; ++i) {
    if (await fn()) return;
    await pause(50);
  }
  throw new Error("Condition did not become true");
}

Deno.test("Hub owns workers across MCP disconnects, isolates cursors, deduplicates and signs completion events", async () => {
  const scratch = Deno.makeTempDirSync({ prefix: "bridge-hub-" });
  const repo = scratch + "/repo";
  Deno.mkdirSync(repo);
  await git(repo, ["init", "-q"]);
  await git(repo, ["commit", "--allow-empty", "-qm", "base"], { env: IDENTITY });
  const key = "fixture-" + crypto.randomUUID();
  const received: string[] = [];
  const receiver = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    const body = await req.text();
    const mac = createHmac("sha256", key).update(req.headers.get("x-worker-timestamp") + "." + body).digest("hex");
    if (
      !body.includes("secret assignment") && req.headers.get("x-worker-signature") === "sha256=" + mac &&
      JSON.parse(body).id === req.headers.get("x-worker-event")
    ) received.push(body);
    return new Response(null, { status: received.length === 1 ? 503 : 204 });
  });
  const env = {
    DS_WORKERS_HOME: scratch,
    DS_WORKERS_HUB: "required",
    DS_WORKERS_PANEL: "0",
    DS_WORKERS_DEPTH: "0",
    DS_WORKERS_ENGINE: "fixture",
    DS_WORKERS_MODEL: "",
    DS_WORKERS_WEBHOOK_SECRET: key,
    DS_WORKERS_WEBHOOK_URL: "http://127.0.0.1:" + receiver.addr.port + "/receive",
    DS_WORKERS_CUSTOM_ENGINES: JSON.stringify([{
      id: "fixture",
      label: "echo",
      kind: "acp",
      bin: Deno.execPath(),
      prefixArgs: [
        "run",
        "--no-config",
        "--allow-read",
        "--allow-write=.",
        fileURLToPath(new URL("bridge-agent.ts", import.meta.url)),
      ],
    }]),
  };
  const boot = () =>
    new Deno.Command(Deno.execPath(), {
      args: [...base, "--hub"],
      env,
      stdin: "null",
      stdout: "null",
      stderr: "inherit",
    }).spawn();
  const control = (arg: string) => exec(Deno.execPath(), [...base, arg], { env, timeoutMs: 10_000 });
  const record = scratch + "/hub/hub.json";
  const ready = () => {
    try {
      return !!JSON.parse(Deno.readTextFileSync(record)).token;
    } catch {
      return false;
    }
  };
  const proxy = (name: string, args: Row) =>
    withPeer(
      { cmd: Deno.execPath(), args: base, env: { ...cleanEnv(), ...env }, signal: AbortSignal.timeout(15_000) },
      async (peer) => {
        await peer.request("initialize", { protocolVersion: "2025-06-18" });
        const answer = await peer.request("tools/call", { name, arguments: args });
        const text = String(list(answer.content)[0].text);
        assert(!answer.isError, text);
        return text;
      },
    );
  let child = boot();
  let stopped = false;
  try {
    await until(ready);
    const { token, port } = JSON.parse(Deno.readTextFileSync(record));
    const root = "http://127.0.0.1:" + port + "/v1/";
    const auth = { authorization: "Bearer " + token };
    const http = async (path: string, init?: RequestInit) => {
      const r = await fetch(root + path, init);
      return { status: r.status, body: await r.json() };
    };
    assert.equal((await http("health")).status, 401);
    assert.equal((await http("health", { headers: { ...auth, origin: "http://example.com" } })).status, 403);
    assert.equal((await http("tools/missing", { method: "POST", headers: auth })).status, 404);
    const health = await control("--hub-status");
    assert.equal(health.code, 0, health.stderr);
    assert(!health.stdout.includes(token) && !health.stdout.includes(key));
    const duplicate = await control("--hub");
    assert(!duplicate.timedOut && duplicate.code !== 0, "second daemon must fail immediately");
    assert.equal(JSON.parse(Deno.readTextFileSync(record)).token, token);
    const abort = new AbortController();
    const stream = await fetch(root + "events", { headers: auth, signal: abort.signal });
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await reader.read()).value!, /ready/);
    const started = await proxy("dispatch", {
      repo,
      engine: "fixture",
      tasks: [{ id: "test", prompt: "hold turn secret assignment" }],
    });
    const runId = started.match(/run (\S+);/)![1];
    const status = await proxy("status", { runId });
    assert.match(status, /running|preparing/);
    assert.equal((await http("stop", { method: "POST", headers: auth })).status, 409);
    await until(async () => {
      const sessions = (await http("sessions", { headers: auth })).body;
      return sessions.items[0].sessionId === "session-fixture";
    });
    const active = await proxy("bot", { command: "/active " + runId });
    assert.equal(JSON.parse(active).items[0].taskId, "test");
    assert.doesNotMatch(active, /secret assignment|session-fixture/);
    const inbox = JSON.parse(await proxy("inbox",{action:"list",filter:"active",query:runId}));
    assert.equal(inbox.items[0].selected,runId+"/test");
    assert.doesNotMatch(JSON.stringify(inbox),/secret assignment|session-fixture/);
    await proxy("cancel", { runId });
    const data = (await reader.read()).value!;
    assert(data.includes("cancelled") && data.includes(runId));
    await reader.cancel();
    abort.abort();
    await until(() => received.length >= 2);
    assert.equal(received[0], received[1]);
    assert(!received[0].includes(token));
    const dispatch = (prompt: string, flipOrder = false) => {
      const payload = flipOrder
        ? { tasks: [{ prompt, id: "check" }], engine: "fixture", repo }
        : { repo, engine: "fixture", tasks: [{ id: "check", prompt }] };
      return http("tools/dispatch", {
        method: "POST",
        headers: {
          ...auth,
          "content-type": flipOrder ? "Application/JSON ; charset=utf-8" : "application/json",
          "idempotency-key": "dedupe",
        },
        body: JSON.stringify(payload),
      });
    };
    const [a, b] = await Promise.all([dispatch("inspect", false), dispatch("inspect", true)]);
    assert.equal(a.status, 200);
    assert.equal(a.body.result, b.body.result);
    assert.equal((await dispatch("different payload")).status, 422);
    const id = a.body.result.match(/run (\S+);/)![1];
    const query = { runId: id, mode: "any", format: "review", timeoutSec: 15 };
    const [left, right] = await Promise.all([proxy("wait", query), proxy("wait", query)]);
    for (const report of [left, right]) assert.match(report, /fixture false deny/);
    assert.equal(JSON.parse(await proxy("sessions", {})).total, 2);
    const review = () =>
      http("tools/wait", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json", "x-worker-client": "steady" },
        body: JSON.stringify(query),
      });
    assert.match((await review()).body.result, /fixture false deny/);
    assert.match((await review()).body.result, /No new results/);
    // A client that leaves during a wait must not use up the report it never received.
    const wait = (body: Row, signal?: AbortSignal) =>
      fetch(root + "tools/wait", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json", "x-worker-client": "flaky" },
        body: JSON.stringify(body),
        signal,
      });
    const held = (await proxy("dispatch", { repo, engine: "fixture", tasks: [{ id: "held", prompt: "hold turn" }] }))
      .match(/run (\S+);/)![1];
    const heldQuery = { runId: held, mode: "any", format: "review", timeoutSec: 15 };
    await assert.rejects(() => wait(heldQuery, AbortSignal.timeout(600)));
    await proxy("cancel", { runId: held });
    assert.match((await (await wait(heldQuery)).json()).result, /## held/);
    // A refused dispatch may be sent again once the cause is fixed.
    const again = (target: string) =>
      http("tools/dispatch", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json", "idempotency-key": "later" },
        body: JSON.stringify({ repo: target, engine: "fixture", tasks: [{ id: "check", prompt: "inspect" }] }),
      });
    const pending = scratch + "/later";
    assert.equal((await again(pending)).status, 422);
    Deno.mkdirSync(pending);
    await git(pending, ["init", "-q"]);
    await git(pending, ["commit", "--allow-empty", "-qm", "base"], { env: IDENTITY });
    const accepted = await again(pending);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    await proxy("wait", { runId: accepted.body.result.match(/run (\S+);/)![1], timeoutSec: 15 });
    // The embedded panel shows the Hub's workers too.
    await withPeer(
      { cmd: Deno.execPath(), args: base, env: { ...cleanEnv(), ...env, DS_WORKERS_PANEL_APP: "1" }, signal: AbortSignal.timeout(15_000) },
      async (peer) => {
        await peer.request("initialize", { protocolVersion: "2025-06-18" });
        const answer = await peer.request("tools/call", { name: "panel_request", arguments: { path: "/api/status" } });
        const status = object(object(answer.structuredContent).body);
        assert.equal(status.hub, true);
        assert(list(status.runs).some((r) => r.id === id));
      },
    );
    const snapshot = JSON.parse(await proxy("retrospective", { runId: id }));
    assert.equal(snapshot.attemptedTasks, 1);
    assert.equal(snapshot.provisional, false);
    const stop = await control("--hub-stop");
    assert.equal(stop.code, 0, stop.stderr);
    assert((await child.status).success);
    stopped = true;
    assert(!ready());
    child = boot();
    stopped = false;
    await until(ready);
    assert.notEqual(JSON.parse(Deno.readTextFileSync(record)).token, token);
    assert.match(await proxy("result", { runId: id }), /fixture false deny/);
    assert.deepEqual(JSON.parse(await proxy("retrospective", { runId: id })), snapshot);
    assert.equal(object(JSON.parse(await proxy("sessions", { limit: 1 }))).total, 4);
    // A Hub that dies without cleaning up must not lock out new sessions.
    child.kill("SIGKILL");
    await child.status;
    stopped = true;
    assert(ready());
    env.DS_WORKERS_HUB = "auto";
    const together = await Promise.all([1, 2, 3].map(() => proxy("result", { runId: id })));
    for (const text of together) assert.match(text, /fixture false deny/);
    assert(!ready());
  } finally {
    if (!stopped) {
      try {
        child.kill("SIGKILL");
      } catch { /* already stopped */ }
      await child.status;
    }
    await receiver.shutdown();
    Deno.removeSync(scratch, { recursive: true });
  }
});
