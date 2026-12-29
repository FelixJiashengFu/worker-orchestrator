import { strict as assert } from "node:assert";
const scratch = Deno.makeTempDirSync({ prefix: "bridge-quota-" });
Deno.env.set("DS_WORKERS_HOME", scratch);
Deno.env.set("DS_WORKERS_MUSE", Deno.execPath());
Deno.env.delete("DS_WORKERS_QUOTA_COMMANDS");
const { parseQuota, quotaFor, preflight, quotas, invalidateQuota } = await import("../server/quota.ts");
const { cleanEnv } = await import("../server/util.ts");
const { providerJson } = await import("../server/http.ts");
const future = Date.now() + 60_000;

Deno.test("Codex separates independent buckets, normalizes reset time and drops expired readings", () => {
  const q = parseQuota("codex", {
    rateLimitsByLimitId: {
      codex: {
        primary: { windowDurationMins: 300, usedPercent: 23, resetsAt: future / 1000 },
        secondary: { usedPercent: 100, resetsAt: 12345 },
        credits: { balance: "19.34" },
      },
      image: { primary: { usedPercent: 100 } },
    },
  });
  assert.equal(q.status, "ok");
  assert.deepEqual(q.windows.map((w) => w.remainingPercent), [77, 0]);
  assert.equal(q.windows[0].resetsAt, new Date(future).toISOString());
  assert.equal(q.balances![0].amount, "19.34");
  assert.equal(parseQuota("codex", { rateLimits: { primary: { usedPercent: 100 } } }).status, "exhausted");
  assert.equal(parseQuota("codex", { rateLimits: { primary: { usedPercent: -1 } } }).status, "unknown");
});

Deno.test("Muse, Kimi, MiniMax and DeepSeek distinguish unknown, exhausted, balances and per-model windows", () => {
  assert.equal(parseQuota("muse", { reason: "api_key", allowance: null }).status, "unknown");
  assert.equal(
    parseQuota("muse", {
      allowance: { window: { usedPercent: 82, resetsAtMs: future }, weekly: { usedPercent: 107, resetsAtMs: future } },
    }).status,
    "exhausted",
  );
  assert.equal(
    parseQuota("kimi", { usages: { limit_5h: { used_ratio: 0.35, reset_time: new Date(future).toISOString() } } })
      .windows[0].remainingPercent,
    65,
  );
  const plan = {
    model_remains: [
      { model_name: "MiniMax-M1", current_interval_remaining_percent: 0 },
      {
        model_name: "MiniMax-M2",
        current_interval_remaining_percent: 58,
        current_weekly_status: 3,
        current_weekly_remaining_percent: 0,
      },
    ],
  };
  assert.equal(parseQuota("minimax", plan, "MiniMax-M2").status, "ok");
  assert.equal(parseQuota("minimax", plan, "MiniMax-M1").status, "exhausted");
  assert.equal(parseQuota("minimax", plan, "other").status, "unknown");
  const ds = parseQuota("deepseek", {
    is_available: false,
    balance_infos: [
      { currency: "USD", total_balance: "0.00" },
      { currency: "CNY", total_balance: "not-a-number" },
    ],
  });
  assert.equal(ds.status, "exhausted");
  assert.deepEqual(ds.balances, [{ currency: "USD", amount: "0.00" }]);
});

Deno.test("HTTP probes use fixed origins, strip provider diagnostics and reject redirects", async () => {
  const real = globalThis.fetch;
  const previous = Deno.env.get("KIMI_CODE_API_KEY");
  Deno.env.set("KIMI_CODE_API_KEY", "testing-token");
  const calls: string[] = [];
  try {
    globalThis.fetch = ((url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer testing-token");
      return Promise.resolve(new Response("private diagnostic testing-token", { status: 429 }));
    }) as typeof fetch;
    const q = await quotaFor("kimi", "", true);
    assert.deepEqual(calls, ["https://api.kimi.com/coding/v1/usages"]);
    assert.equal(q.status, "unknown");
    assert(!JSON.stringify(q).includes("testing-token"));
    await assert.rejects(() => providerJson(calls[0], "testing-token", "GET"), /^Error: Provider returned HTTP 429$/);
    assert.match((await preflight("block", "kimi", ""))!, /unknown/);
  } finally {
    globalThis.fetch = real;
    if (previous) Deno.env.set("KIMI_CODE_API_KEY", previous);
    else Deno.env.delete("KIMI_CODE_API_KEY");
  }
});

Deno.test("trusted quota command is cached, refreshable and blocks dispatch before Git writes", async () => {
  const cmd = [Deno.execPath(), "eval", "--no-config", 'console.log(JSON.stringify({status:"exhausted"}))'];
  Deno.env.set("DS_WORKERS_QUOTA_COMMANDS", JSON.stringify({ muse: cmd }));
  assert.equal((await quotaFor("muse", "", true)).status, "exhausted");
  assert.match((await preflight("warn", "muse", ""))!, /exhausted/);
  assert.equal(await preflight("off", "muse", ""), undefined);
  const repo = scratch + "/repo";
  Deno.mkdirSync(repo);
  const G = await import("../server/git.ts");
  await G.git(repo, ["init", "-q"]);
  const H = await import("../server/harness.ts");
  await assert.rejects(() =>
    H.dispatch({
      repo,
      quotaPolicy: "block",
      tasks: [
        { id: "blocked", engine: "muse", model: "ember", prompt: "must not execute" },
      ],
    }), /muse quota exhausted/);
  assert.throws(() => Deno.statSync(scratch + "/wt"), Deno.errors.NotFound);
  Deno.env.set(
    "DS_WORKERS_QUOTA_COMMANDS",
    JSON.stringify({ muse: [...cmd.slice(0, -1), 'console.log(JSON.stringify({status:"ok"}))'] }),
  );
  assert.equal((await quotaFor("muse")).cached, true);
  assert.equal((await quotas({ engines: ["muse"], refresh: true }))[0].status, "ok");
  await assert.rejects(() => quotas({ engines: ["does-not-exist"] }), /known/);
  Deno.env.delete("DS_WORKERS_QUOTA_COMMANDS");
});

Deno.test("MiniMax ACP checks the requested model even with warm caches", async () => {
  const real = globalThis.fetch, old = Deno.env.get("MINIMAX_API_KEY"), base = Deno.env.get("DS_WORKERS_MINIMAX_BASE_URL");
  Deno.env.set("MINIMAX_API_KEY", "fixture");
  Deno.env.delete("DS_WORKERS_MINIMAX_BASE_URL");
  let requests = 0;
  try {
    globalThis.fetch = (() => {
      requests++;
      return Promise.resolve(Response.json({ model_remains: [
        { model_name: "MiniMax-M1", current_interval_remaining_percent: 55 },
        { model_name: "MiniMax-M2", current_interval_remaining_percent: 0 },
      ] }));
    }) as typeof fetch;
    assert.equal((await quotaFor("minimax-acp", "MiniMax-M1")).status, "ok");
    await assert.rejects(() => preflight("block", "minimax-acp", "MiniMax-M2"), /exhausted/);
    assert.equal((await quotaFor("minimax-acp", "MiniMax-M1")).cached, true);
    assert.equal(requests, 2);
  } finally {
    invalidateQuota("minimax-acp");
    globalThis.fetch = real;
    if (old !== undefined) Deno.env.set("MINIMAX_API_KEY", old);
    else Deno.env.delete("MINIMAX_API_KEY");
    if (base !== undefined) Deno.env.set("DS_WORKERS_MINIMAX_BASE_URL", base);
  }
});

Deno.test("a late quota probe cannot overwrite the fresh reading after a worker finishes", async () => {
  const real = globalThis.fetch, old = Deno.env.get("KIMI_CODE_API_KEY");
  Deno.env.set("KIMI_CODE_API_KEY", "fixture");
  const slow = Promise.withResolvers<Response>();
  const quota = (used: number) => Response.json({ usages: { "5h": { used_ratio: used } } });
  let requests = 0;
  try {
    globalThis.fetch = (() => ++requests === 1 ? slow.promise : Promise.resolve(quota(1))) as typeof fetch;
    const before = quotaFor("kimi", "", true);
    invalidateQuota("kimi");
    const current = [quotaFor("kimi"), quotaFor("kimi")];
    try {
      assert.equal(requests, 2, "one new probe, shared across both requests");
      assert.deepEqual((await Promise.all(current)).map((q) => q.status), ["exhausted", "exhausted"]);
    } finally {
      slow.resolve(quota(0));
      await Promise.allSettled([before, ...current]);
    }
    const latest = await quotaFor("kimi");
    assert.equal(latest.cached, true);
    assert.equal(latest.status, "exhausted");
    assert.equal(requests, 2);
  } finally {
    invalidateQuota("kimi");
    globalThis.fetch = real;
    if (old !== undefined) Deno.env.set("KIMI_CODE_API_KEY", old);
    else Deno.env.delete("KIMI_CODE_API_KEY");
  }
});

Deno.test("management credentials never reach worktrees via cleanEnv", () => {
  for (
    const key of [
      "CURSOR_API_KEY",
      "DEVIN_API_KEY",
      "DS_WORKERS_HUB_TOKEN",
      "DS_WORKERS_WEBHOOK_SECRET",
      "KIMI_CODE_API_KEY",
      "MINIMAX_API_KEY",
      "DS_WORKERS_MINIMAX_KEY",
    ]
  ) {
    const previous = Deno.env.get(key);
    try {
      Deno.env.set(key, "private");
      assert.equal(cleanEnv()[key], undefined);
    } finally {
      if (previous) Deno.env.set(key, previous);
      else Deno.env.delete(key);
    }
  }
  Deno.removeSync(scratch, { recursive: true });
});
