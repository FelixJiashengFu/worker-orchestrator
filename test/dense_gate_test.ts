import { strict as assert } from "node:assert";
import type { Pin } from "../server/core.ts";

Deno.test("a dense graph still verifies each original pin before integrating a writer", async () => {
  const home = Deno.makeTempDirSync({ prefix: "harness-dense-gate-" });
  const previous = Deno.env.get("DS_WORKERS_HOME");
  Deno.env.set("DS_WORKERS_HOME", home);
  try {
    const H = await import("../server/harness.ts");
    // Reuse the fixture's objects in memory, but persist every edge in the normal run.json format.
    const pins: Pin[] = Array.from({ length: 655 }, (_, i) => ({
      id: "t" + i, headSha: i.toString(16).padStart(40, "0"), attempt: 1,
    }));
    const tasks = pins.map(({ id, headSha }, i) => ({
      id, headSha, state: "done", attempts: [{ startedAt: 1, endedAt: 2 }],
      dependsOn: pins.slice(0, i).map((p) => p.id), pins: pins.slice(0, i),
      ...(i === pins.length - 1 ? { role: "implement", changed: ["file.ts"] } : { role: "research" }),
    }));
    const inspect = async (runId: string) => {
      const dir = home + "/runs/" + runId;
      Deno.mkdirSync(dir, { recursive: true });
      Deno.writeTextFileSync(dir + "/run.json", JSON.stringify({ id: runId, workflow: "adaptive", maxParallel: 4, tasks }));
      assert(Deno.statSync(dir + "/run.json").size > 16 * 1024 * 1024);
      return JSON.parse(await H.insights({ runId }));
    };
    const current = await inspect("valid");
    assert.equal(current.gateError, undefined);
    assert.equal(current.schedule.criticalPath.length, pins.length);
    tasks.at(-1)!.pins[0] = { ...pins[0], attempt: 0 };
    const stale = await inspect("stale");
    assert.match(stale.gateError, /Task t654 has stale input from t0/);
    assert.equal(stale.schedule.stale[0].id, "t654");
  } finally {
    if (previous === undefined) Deno.env.delete("DS_WORKERS_HOME");
    else Deno.env.set("DS_WORKERS_HOME", previous);
    Deno.removeSync(home, { recursive: true });
  }
});
