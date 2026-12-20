// Exercise the packaged engine. Zero turn budgets throughout, no provider.
import { strict as assert } from "node:assert";

const home = Deno.makeTempDirSync({ prefix: "math-tests-" });
Deno.env.set("DS_WORKERS_HOME", home);
Deno.env.set("DS_WORKERS_DEPTH", "0");
Deno.env.delete("DS_WORKERS_MATH_EXEC");
Deno.env.set("VIBE_MATH_EXEC", "trusted"); // never inherited
const { math, shutdownMath, mathActive } = await import(
  "../server/mathematics.ts"
);

Deno.test("six built-in math modes, real isolated sessions and zero-budget guard", async () => {
  try {
    const info = await math({ action: "doctor" });
    assert.deepEqual(info.presets, [
      "v2",
      "v3",
      "v4",
      "v5",
      "vmu",
      "vmu-member",
    ]);
    assert.equal(info.execMode, "off");
    assert.equal(info.revision, "70493c63ead6176249bde8e678ed6e327d2e9804");
    assert(!mathActive());
    const counts: number[] = [];
    for (const preset of ["v2", "v3", "v4", "v5", "vmu", "vmu-member"]) {
      const input = {
        action: "create",
        preset,
        problem: "Prove that the sum of the first n odd numbers is n squared.",
      };
      const project = await math(input);
      const id = project.id;
      assert(typeof id === "string" && id.length > 8);
      assert.equal(project.preset, preset);
      assert.equal(project.execMode, "off");
      assert(mathActive());
      const catalog = await math({ action: "catalog", id });
      counts.push(Number(catalog.total));
      assert(Number(catalog.total) > 0);
      const session = await math({ action: "events", id });
      assert.equal((session.workers as { started: number }).started, 0);
      if (preset === "v3") {
        const index = await math({
          action: "call",
          id,
          tool: "vibe_math_index",
          confirm: true,
        });
        assert.equal((index.index as { problems: number }).problems, 1);
        await assert.rejects(
          () => math({ action: "start", id, confirm: true }),
          /budget|turn/i,
        );
        await assert.rejects(
          () => math({ action: "budget", id, turns: 1 }),
          /confirm/i,
        );
        await assert.rejects(
          () => math({ action: "call", id, tool: "vibe_math_start" }),
          /confirm/i,
        );
        const detail = await math({
          action: "catalog",
          id,
          tool: "vibe_math_add_problem",
        });
        assert(JSON.stringify(detail).includes("description"));
        const note = await math({ action: "attach", id });
        const files = await math({ action: "files", id });
        const proof = (files.files as string[]).find((f) => /q1\.md$/i.test(f));
        assert(proof);
        const file = await math({ action: "read", id, file: proof });
        assert(String(file.text).includes("odd numbers"));
        assert(
          String((await math({ action: "attach", id, file: proof })).text)
            .includes(proof),
        );
        for (
          const bad of [
            "../project.json",
            "VibeMath/../project.json",
            "project.json",
            "/etc/hosts",
            "VibeMath/.codex-host.lock",
          ]
        ) {
          await assert.rejects(
            () => math({ action: "read", id, file: bad }),
            /file|artifact/i,
          );
        }
        assert(
          String(note.name).endsWith(".md") &&
            String(note.text).includes("odd numbers"),
        );
      }
      if (preset === "vmu-member") {
        await assert.rejects(() => math({ action: "files", id }), /member/i);
        await assert.rejects(
          () => math({ action: "budget", id, turns: 2, confirm: true }),
          /member/i,
        );
        await assert.rejects(
          () =>
            math({
              action: "call",
              id,
              tool: "vibe_v5_verdict_final",
              confirm: true,
            }),
          /available|member/i,
        );
      }
      const status = await math({ action: "status", id });
      assert(status);
      await math({ action: "close", id, confirm: true });
      assert(!mathActive());
      if (preset === "v3") {
        await shutdownMath();
        const reopened = await math({ action: "open", id });
        assert.equal(reopened.session, project.session);
        const saved = await math({
          action: "call",
          id,
          tool: "vibe_math_index",
          confirm: true,
        });
        assert.equal((saved.index as { problems: number }).problems, 1);
        await math({ action: "close", id, confirm: true });
      }
    }
    assert(counts[4] > counts[5]);
    const all = await math({ action: "list" });
    assert.equal((all.projects as unknown[]).length, 6);
  } finally {
    await shutdownMath();
  }
});
Deno.test("math input boundaries reject injected workspace, runtime, executable, unsafe paths and nested callers", async () => {
  try {
    for (
      const invalid of [
        { workspace: "C:/elsewhere" },
        { maxTurns: 2 },
        { preset: "wrong" },
        { settings: { "vmu.safety.pathPolicy": "any" } },
        { execMode: "trusted" },
        { cmd: "node" },
        { problem: "" },
      ]
    ) {
      await assert.rejects(() =>
        math({ action: "create", preset: "v3", problem: "test", ...invalid })
      );
    }
    await assert.rejects(() => math({ action: "open", id: "../outside" }));
    Deno.env.set("DS_WORKERS_DEPTH", "1");
    await assert.rejects(() => math({ action: "doctor" }), /coordinator/i);
  } finally {
    Deno.env.set("DS_WORKERS_DEPTH", "0");
    await shutdownMath();
    Deno.removeSync(home, { recursive: true });
  }
});
