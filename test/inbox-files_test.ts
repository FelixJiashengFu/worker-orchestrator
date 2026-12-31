import { strict as assert } from "node:assert";
import { dirname } from "node:path";
import { IS_WIN, join } from "../server/util.ts";
import { taskFiles } from "../server/inbox-files.ts";
import type { Run, Task } from "../server/harness.ts";

const run = (root: string, id = "r1"): Run => ({ id, repo: join(root, "repo") }) as unknown as Run;
const task = (over: Partial<Task> = {}): Task =>
  ({
    id: "t1",
    title: "",
    prompt: "",
    files: [],
    engine: "codex",
    model: "",
    effort: "",
    timeoutMin: 1,
    branch: "",
    worktree: "",
    baseSha: "",
    state: "done",
    attempts: [],
    progress: { turns: 0, tools: 0 },
    ...over,
  }) as unknown as Task;
function temp(fn: (root: string) => void) {
  const root = Deno.makeTempDirSync({ prefix: "inbox-files-" });
  try {
    fn(root);
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
}
function writePatch(root: string, content: string | Uint8Array, taskId = "t1", runId = "r1") {
  const dir = join(root, "runs", runId);
  Deno.mkdirSync(dir, { recursive: true });
  const path = join(dir, `${taskId}.patch`);
  Deno.writeFileSync(path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  return path;
}
const TEXT_PATCH = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n";

Deno.test("metadata, labels, check summary and diff", () =>
  temp((root) => {
    const patch = writePatch(root, TEXT_PATCH);
    const changed = Array.from({ length: 250 }, (_, i) => i === 0 ? "/tmp/private-repo/src/a.ts" : `src/f${i}.ts`);
    changed[1] = "src/bad\nname.ts";
    changed[2] = "C:\\repo\\src\\win.ts";
    const r = taskFiles(
      root,
      run(root),
      task({
        patchFile: patch,
        changed,
        outOfScope: ["src/x.ts", "src/y.ts"],
        diffStat: " src/a.ts | 2 +-\n 2 files changed",
        verify: "deno test",
        verifyResult: {
          ok: true,
          code: 0,
          ms: 37,
          tail: "TAIL-LEAK",
          file: "/tmp/verify.txt",
          command: "ENV=1 /usr/bin/deno test",
        },
      }),
    );
    assert.equal(r.files.length, 200);
    assert.equal(r.fileCount, 250);
    assert.equal(r.outside, 2);
    assert.equal(r.files[0], "a.ts");
    assert.equal(r.files[2], "win.ts");
    assert.ok(r.files.every((f) => !f.startsWith("/") && !f.includes("\\") && !/[\n\r\0]/.test(f)));
    assert.equal(r.verification, "passed");
    assert.equal(r.checkMs, 37);
    assert.ok(r.diff.includes("+new") && !r.truncated);
    assert.ok(r.summary.includes("src/a.ts") && r.summary.includes("passed") && r.summary.includes("37"));
    assert.ok(!r.summary.includes("deno test") && !r.summary.includes("TAIL-LEAK") && !r.summary.includes("/tmp"));
  }));

Deno.test("caps diff bytes after redaction and handles missing or wrong files", () =>
  temp((root) => {
    const head = "diff --git a/src/big.ts b/src/big.ts\n--- a/src/big.ts\n+++ b/src/big.ts\n@@ -1 +1 @@\n+";
    const secret = "sk-" + "abcdefghijklmnopqrstuvwxyz0123456789";
    const filler = "x".repeat(48 * 1024 - head.length - 100);
    const big = writePatch(root, head + filler + " " + secret + " tail" + "y".repeat(20000));
    const r = taskFiles(
      root,
      run(root),
      task({
        patchFile: big,
        changed: ["src/big.ts"],
        diffStat: "src/a.ts | 1 +\n token=TOP_SECRET_1234567890",
      }),
    );
    assert.equal(r.truncated, true);
    assert.ok(r.diff.length <= 48 * 1024 && new TextEncoder().encode(r.diff).length <= 48 * 1024);
    assert.ok(!r.diff.includes("sk-abcdefgh"));
    assert.ok(r.diff.includes("[hidden]"));
    assert.ok(!r.summary.includes("TOP_SECRET_1234567890") && r.summary.includes("[hidden]"));

    const missingPath = join(root, "runs", "r1", "t2.patch");
    assert.equal(taskFiles(root, run(root), task({ id: "t2", patchFile: missingPath })).diff, "");
    const other = writePatch(root, TEXT_PATCH, "other");
    assert.equal(taskFiles(root, run(root), task({ patchFile: other })).diff, "");
    const repoFile = join(root, "repo", "src", "a.ts");
    Deno.mkdirSync(join(root, "repo", "src"), { recursive: true });
    Deno.writeTextFileSync(repoFile, TEXT_PATCH);
    assert.equal(taskFiles(root, run(root), task({ patchFile: repoFile })).diff, "");
    const missing = taskFiles(root, run(root), task({ id: "t2", patchFile: missingPath }));
    assert.deepEqual([missing.diff, missing.truncated, missing.verification], ["", false, "none"]);
    assert.ok(!("checkMs" in missing));
  }));

Deno.test("rejects symlinks, redirected dirs, stale ids and handles root aliases", () =>
  temp((root) => {
    if (!IS_WIN) {
      const patch = writePatch(root, TEXT_PATCH);
      const real = Deno.realPathSync(root);
      const alias = join(dirname(real), `alias-${crypto.randomUUID()}`);
      Deno.symlinkSync(real, alias);
      try {
        assert.ok(taskFiles(alias, run(alias), task({ patchFile: patch })).diff.includes("+new"));
        assert.ok(
          taskFiles(root, run(root), task({ patchFile: join(alias, "runs", "r1", "t1.patch") })).diff.includes("+new"),
        );
      } finally {
        Deno.removeSync(alias);
      }
      const target = join(root, "elsewhere.patch");
      Deno.writeTextFileSync(target, TEXT_PATCH);
      const linked = join(root, "runs", "r1", "t1.patch");
      Deno.removeSync(linked);
      Deno.symlinkSync(target, linked);
      assert.equal(taskFiles(root, run(root), task({ patchFile: linked })).diff, "");
      const realDir = join(root, "runs", "r2");
      Deno.symlinkSync(join(root, "runs", "r1"), realDir);
      const viaDir = join(root, "runs", "r2", "t1.patch");
      assert.equal(taskFiles(root, run(root, "r2"), task({ patchFile: viaDir })).diff, "");
    }
    const patch = writePatch(root, TEXT_PATCH);
    assert.equal(taskFiles(root, run(root, "../r1"), task({ patchFile: patch })).diff, "");
    assert.equal(taskFiles(root, run(root), task({ id: "../t1", patchFile: patch })).diff, "");
  }));

Deno.test("redacts secrets, filters secret files and rejects binary content", () =>
  temp((root) => {
    const mixed = [
      "diff --git a/.env b/.env",
      "--- a/.env",
      "+++ b/.env",
      "@@ -1 +1 @@",
      "+API_KEY=sk-verysecretvalue123",
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "+safe",
    ].join("\n");
    const r = taskFiles(root, run(root), task({ patchFile: writePatch(root, mixed), changed: [".env", "src/a.ts"] }));
    assert.ok(
      r.diff.includes("+safe") && !r.diff.includes("API_KEY") && !r.diff.includes("sk-verysecret") &&
        !r.diff.includes(".env"),
    );

    for (
      const [name, body] of [
        [
          "credentials.json",
          'diff --git a/config/credentials.json b/config/credentials.json\n--- a/config/credentials.json\n+++ b/config/credentials.json\n@@ -1 +1 @@\n+{"token":"abc"}\n',
        ],
        [
          "id_rsa",
          "diff --git a/id_rsa b/id_rsa\n--- a/id_rsa\n+++ b/id_rsa\n@@ -1 +1 @@\n+-----BEGIN OPENSSH PRIVATE KEY-----\n+abc\n",
        ],
        [
          "private-inline",
          "diff --git a/deploy.txt b/deploy.txt\n--- a/deploy.txt\n+++ b/deploy.txt\n@@ -1 +1 @@\n+-----BEGIN PRIVATE KEY-----\n+abc\n",
        ],
      ] as const
    ) {
      const res = taskFiles(root, run(root), task({ patchFile: writePatch(root, body), changed: [name] }));
      assert.equal(res.diff, "", name);
    }
    assert.equal(
      taskFiles(
        root,
        run(root),
        task({ patchFile: writePatch(root, "--- a/.env\n+++ b/.env\n+X=1\n"), changed: [".env"] }),
      ).diff,
      "",
    );
    assert.equal(
      taskFiles(
        root,
        run(root),
        task({
          patchFile: writePatch(root, "diff --git a/x.png b/x.png\nGIT binary patch\nliteral 1\n"),
          changed: ["x.png"],
        }),
      ).diff,
      "",
    );
    const base = new TextEncoder().encode("diff --git a/x.bin b/x.bin\n+ab");
    const nul = new Uint8Array(base.length + 1);
    nul.set(base);
    assert.equal(taskFiles(root, run(root), task({ patchFile: writePatch(root, nul), changed: ["x.bin"] })).diff, "");
    assert.equal(
      taskFiles(
        root,
        run(root),
        task({
          patchFile: writePatch(root, "diff --git a/x b/x\n--- a/x\n+++ b/x\nBinary files a/x and b/x differ\n"),
          changed: ["x"],
        }),
      ).diff,
      "",
    );
  }));

Deno.test("verification states omit commands, tails and absolute paths", () =>
  temp((root) => {
    const failed = taskFiles(
      root,
      run(root),
      task({
        diffStat: " /Users/me/secret/a.ts | 2 +-\n 1 file changed",
        verify: "/usr/bin/run-check --secret",
        verifyResult: {
          ok: false,
          code: 2,
          ms: 5,
          tail: "STDERR-LEAK /Users/me/secret",
          file: "/Users/me/log.txt",
          command: "/usr/bin/run-check ENV=1",
        },
      }),
    );
    assert.equal(failed.verification, "failed");
    assert.equal(failed.checkMs, 5);
    assert.ok(failed.summary.includes("[path]") && failed.summary.includes("failed"));
    assert.ok(
      !failed.summary.includes("/Users/me") && !failed.summary.includes("run-check") &&
        !failed.summary.includes("STDERR-LEAK") && !failed.summary.includes("ENV=1"),
    );
    const skipped = taskFiles(root, run(root), task({ verify: "deno test" }));
    assert.deepEqual([skipped.verification, skipped.checkMs], ["skipped", undefined]);
    assert.ok(skipped.summary.includes("skipped"));
    const none = taskFiles(root, run(root), task());
    assert.equal(none.verification, "none");
    assert.ok(none.summary.includes("No check"));
  }));
