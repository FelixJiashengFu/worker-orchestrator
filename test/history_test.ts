// One host has loaded the original run. A second host then updates the same
// history using atomic replacements, preserving the original worker's owner.
import { strict as assert } from "node:assert";
import type { Run } from "../server/harness.ts";

function fixture(repo: string, id: string, createdAt: number, ...ids: string[]): Run {
  return {
    id, repo, createdAt, owner: Deno.pid, baseSha: "a", baseLabel: "HEAD", link: [], allowedTools: [],
    permissionMode: "acceptEdits", maxParallel: 2, engine: "codex",
    tasks: ids.map((taskId) => ({
      id: taskId, title: taskId, prompt: "private task text", files: [], engine: "codex", model: "m", effort: "high",
      timeoutMin: 30, branch: "b", worktree: repo + "/wt", baseSha: "a", state: "done", progress: { turns: 1, tools: 0 },
      attempts: [{ n: 1, startedAt: createdAt, endedAt: createdAt + 1 }],
    })),
  };
}

Deno.test("shared history stays current while a host remains open", async (t) => {
  const home = Deno.makeTempDirSync({ prefix: "harness-history-" });
  const previous = Deno.env.get("DS_WORKERS_HOME");
  Deno.env.set("DS_WORKERS_HOME", home);
  const save = (run: Run) => {
    const dir = home + "/runs/" + run.id;
    Deno.mkdirSync(dir, { recursive: true });
    Deno.writeTextFileSync(dir + "/incoming", JSON.stringify(run));
    Deno.renameSync(dir + "/incoming", dir + "/run.json");
  };
  try {
    const H = await import("../server/harness.ts");
    const original = fixture(home, "original", 1, "one");
    save(original);
    await H.loadRuns();
    assert.equal(H.panelSnapshot().runs[0].tasks[0].title, "one");
    assert.equal((await H.sessions()).total, 1);

    original.tasks[0].title = "revised by another host";
    original.tasks[0].sessionId = "new-handle";
    save(original);
    await t.step("saved changes supersede completed tasks cached by their original owner", () => {
      assert.equal(H.panelSnapshot().runs[0].tasks[0].title, original.tasks[0].title);
    });

    original.cleaned = true;
    save(original);
    await t.step("cleanup elsewhere hides the run on the panel and marks its retained logs", () => {
      assert.deepEqual(H.panelSnapshot().runs.map((r) => r.id), []);
      assert.match(H.listRunsText(), /original.*cleaned/);
    });

    save(fixture(home, "later-b", 2, "b1", "b2"));
    save(fixture(home, "later-a", 2, "a1", "a2"));
    await t.step("sessions pages include external runs, updated handles and retained logs", async () => {
      const all = await H.sessions();
      assert.equal(all.total, 5);
      assert.equal(all.items[4].sessionId, "new-handle");
      assert.equal(all.items[4].cleaned, true);
      const pages = await Promise.all([0, 2, 4].map((offset) => H.sessions({ offset, limit: 2 })));
      assert(pages.every((page) => page.total === 5 && page.items.length <= 2));
      assert.deepEqual(pages.flatMap((page) => page.items), all.items);
      assert.deepEqual(all.items.map((item) => item.taskId).sort(), ["a1", "a2", "b1", "b2", "one"]);
      assert(!JSON.stringify(all).includes("private task text"));
    });

    Deno.removeSync(home + "/runs/original", { recursive: true });
    await t.step("deleted logs disappear from every history view", async () => {
      assert(!(await H.sessions()).items.some((item) => item.runId === "original"));
      assert.doesNotMatch(H.listRunsText(), /original/);
      assert(!H.panelSnapshot().runs.some((run) => run.id === "original"));
    });

    const active = fixture(home, "long-running", 3, "work");
    active.tasks[0].state = "running";
    delete active.tasks[0].attempts[0].endedAt;
    save(active);
    for (let i = 0; i < 8; i++) save(fixture(home, "recent-" + i, 4 + i, "finished"));
    await t.step("eight newer finished runs cannot hide an active worker", () => {
      const panel = H.panelSnapshot().runs;
      assert(panel.some((run) => run.id === active.id && run.tasks[0].canStop));
      assert(panel.some((run) => run.id === "recent-7"));
    });
    await t.step("an incomplete record does not take the board or session list down", async () => {
      const broken = fixture(home, "incomplete", 30, "problem");
      broken.tasks = [null] as never;
      save(broken);
      const snap = H.panelSnapshot();
      assert(!snap.runs.some((run) => run.id === broken.id));
      assert(!(await H.sessions()).items.some((item) => item.runId === broken.id));
      save(fixture(home, "incomplete", 30, "repaired"));
      assert(H.panelSnapshot().runs.some((run) => run.tasks[0].id === "repaired"));
    });
    await t.step("a pending settings file is reflected on the next refresh and can disappear", () => {
      const file = home + "/runs/long-running/work.settings.json";
      Deno.writeTextFileSync(file, JSON.stringify({ revision: "1", model: "next", effort: "low" }));
      const current = () => H.panelSnapshot().runs.find((r) => r.id === active.id)!.tasks[0];
      assert.equal(current().nextSettings?.model, "next");
      Deno.removeSync(file);
      assert.equal(current().nextSettings, undefined);
    });
    const { panelRequest } = await import("../server/panel.ts");
    const board = async (body: unknown) => {
      const reply = await panelRequest("/api/status", "POST", body);
      assert.equal(reply.status, 200);
      return reply.body as {
        runs: Array<{ id: string; tasks: { id: string }[]; counts: { done: number }; stoppable: number; unlanded: string[] }>;
        page: { group: number; groups: number; index: number; pages: number; matches: number };
      };
    };
    const big = fixture(home, "batch", 55, ...Array.from({ length: 1024 }, (_, i) => "id-" + i));
    big.tasks[0].title = "本地对照实验";
    big.tasks[71].state = "failed";
    big.tasks[71].model = "sample-v4";
    big.tasks[1023].changed = ["changes.ts"];
    save(big);
    await t.step("only one page of task details crosses the bridge, whole-run safeguards stay intact", async () => {
      const view = await board({});
      assert.equal(view.page.groups, 2);
      assert.equal(view.page.matches, 1031);
      assert.equal(view.page.pages, 43);
      assert.equal(view.runs.flatMap((r) => r.tasks).length, 24);
      assert.equal(view.runs[0].stoppable, 1);
      const batch = view.runs.find((r) => r.id === "batch")!;
      assert.deepEqual(batch.unlanded, ["id-1023"]);
      assert.equal(batch.counts.done, 1023);
      const next = await board({ index: 1 });
      assert.equal(next.runs.flatMap((r) => r.tasks)[0].id, "id-23");
      assert((await board({ index: 9999 })).runs.flatMap((r) => r.tasks).some((t) => t.id === "id-1023"));
    });
    await t.step("phase and terms search every page without matching private prompts", async () => {
      const view = await board({ search: "BATCH  sample-V4", phase: "failed", index: 4 });
      assert.equal(view.page.matches, 1);
      assert.equal(view.page.index, 0);
      assert.deepEqual(view.runs.flatMap((r) => r.tasks.map((t) => t.id)), ["id-71"]);
      assert.equal((await board({ search: "本地对照" })).page.matches, 1);
      assert.equal((await board({ search: "private task text" })).page.matches, 0);
      assert.equal((await board({ search: "sample-v4", phase: "done" })).page.matches, 0);
    });
    await t.step("older groups and host focus can reach a run outside the first eight", async () => {
      const older = await board({ group: 1 });
      assert(older.runs.some((r) => r.id === "later-a"));
      assert.equal((await board({ focus: "later-a" })).page.group, 1);
      const jump = await board({ focus: "recent-7" });
      assert(jump.runs.find((r) => r.id === "recent-7")!.tasks.length);
    });
    await t.step("invalid paging options are rejected", async () => {
      for (const value of [{ search: "x".repeat(129) }, { index: -1 }, { group: 1.5 }, { phase: "missing" }, { focus: 1 }, []]) {
        assert.equal((await panelRequest("/api/status", "POST", value)).status, 400);
      }
    });
  } finally {
    if (previous === undefined) Deno.env.delete("DS_WORKERS_HOME");
    else Deno.env.set("DS_WORKERS_HOME", previous);
    Deno.removeSync(home, { recursive: true });
  }
});
