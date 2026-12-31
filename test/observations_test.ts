import { strict as assert } from "node:assert";
import type { Risk } from "../server/core.ts";

Deno.test("insights classifies every recorded path without exposing file lists", async (t) => {
  const home = Deno.makeTempDirSync({ prefix: "harness-observations-" });
  const previous = Deno.env.get("DS_WORKERS_HOME");
  Deno.env.set("DS_WORKERS_HOME", home);
  try {
    const H = await import("../server/harness.ts");
    const inspect = async (runId: string, changes: string[][]): Promise<Risk> => {
      const tasks = changes.map((changed, i) => ({
        id: "writer" + i, state: "done", headSha: "a", attempts: [{ startedAt: 1, endedAt: 2 }],
        prompt: "private task text", files: [`docs/${i}/**/*.md`], changed,
      }));
      const dir = home + "/runs/" + runId;
      Deno.mkdirSync(dir, { recursive: true });
      Deno.writeTextFileSync(dir + "/run.json", JSON.stringify({ id: runId, workflow: "adaptive", maxParallel: 2, tasks }));
      const result = await H.insights({ runId });
      assert.doesNotMatch(result, /private task text|docs\/|private-auth\.ts/);
      return JSON.parse(result).schedule.risk;
    };
    await t.step("ordinary code beyond the first 2,000 files rules out a docs-only change", async () => {
      const pages = Array.from({ length: 2000 }, (_, i) => `docs/0/pages/${i}.md`);
      assert.equal((await inspect("docs", [[...pages, "docs/0/pages/index.md"]])).level, "low");
      assert.equal((await inspect("mixed", [[...pages, "docs/0/pages/index.ts"]])).level, "normal");
    });
    await t.step("small per-task lists together exceed the Wasm input limit", async () => {
      // These paths exist only in run.json. No Git checkout or source files are needed.
      const prefix = "reference-material/".repeat(19);
      const changes = Array.from({ length: 22 }, (_, i) =>
        Array.from({ length: 2000 }, (_, j) => `docs/${i}/${prefix}unpublished-${j}.md`));
      changes.at(-1)![1999] = "src/private-auth.ts";
      assert((changes.length * 2000 - 1) * changes[0][0].length > 16 * 1024 * 1024);
      const risk = await inspect("many", changes);
      assert.equal(risk.level, "high");
      assert.deepEqual(risk.reasons, ["security"]);
      assert.equal(risk.requireAcceptance, true);
    });
  } finally {
    if (previous === undefined) Deno.env.delete("DS_WORKERS_HOME");
    else Deno.env.set("DS_WORKERS_HOME", previous);
    Deno.removeSync(home, { recursive: true });
  }
});
