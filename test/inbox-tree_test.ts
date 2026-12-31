import { strict as assert } from "node:assert";
import { dirname, join } from "node:path";
import { git, IDENTITY } from "../server/git.ts";
import { treeFile, treePage } from "../server/inbox-tree.ts";
import { IS_WIN } from "../server/util.ts";

const enc = new TextEncoder();

async function writeFiles(dir: string, files: Record<string, string | Uint8Array>) {
  for (const [p, content] of Object.entries(files)) {
    const f = join(dir, p);
    await Deno.mkdir(dirname(f), { recursive: true });
    await Deno.writeFile(f, typeof content === "string" ? enc.encode(content) : content);
  }
}

async function withRepo(
  files: Record<string, string | Uint8Array>,
  fn: (dir: string, sha: string) => Promise<void>,
) {
  const dir = await Deno.makeTempDir({ prefix: "inbox-tree-" });
  try {
    await git(dir, ["init", "-q"]);
    await git(dir, ["config", "core.autocrlf", "false"]);
    await writeFiles(dir, files);
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-qm", "fixture", "--allow-empty"], { env: IDENTITY });
    const sha = (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
    await fn(dir, sha);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

async function refused(promise: Promise<unknown>, secret: string, word: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /[\u4e00-\u9fff]/);
    assert.match(error.message, word);
    assert.ok(!error.message.includes(secret), "error must not echo input");
    return true;
  });
}

Deno.test("lists pinned commit: folders first, spaces and Unicode, ignores working tree", async () => {
  const oldNote = "# 旧版本\n";
  await withRepo({
    "zeta.txt": "z\n",
    "Alpha.txt": "a\n",
    "docs 文档/说明 1.md": oldNote,
    "src/b.ts": "export const b = 2;\n",
  }, async (dir, sha) => {
    await Deno.writeTextFile(join(dir, "src/b.ts"), "working copy changed\n");
    await Deno.writeTextFile(join(dir, "untracked.txt"), "new\n");
    const root = await treePage(dir, sha, "");
    assert.deepEqual(root.entries.map((e) => e.name), ["docs 文档", "src", "Alpha.txt", "zeta.txt"]);
    assert.equal(root.entries[0].type, "tree");
    assert.equal(root.entries[0].size, 0);
    assert.equal(root.entries[0].path, "docs 文档");
    assert.equal(root.truncated, false);
    assert.ok(!root.entries.some((e) => e.name === "untracked.txt"));

    const src = await treePage(dir, sha, "src");
    assert.deepEqual(src.entries, [{ name: "b.ts", path: "src/b.ts", type: "file", size: 20 }]);
    const file = await treeFile(dir, sha, "src/b.ts");
    assert.equal(file.text, "export const b = 2;\n");
    assert.equal(file.size, 20);
    assert.equal(file.language, "typescript");

    const docs = await treePage(dir, sha, "docs 文档");
    assert.deepEqual(docs.entries, [{
      name: "说明 1.md",
      path: "docs 文档/说明 1.md",
      type: "file",
      size: enc.encode(oldNote).length,
    }]);
    const note = await treeFile(dir, sha, "docs 文档/说明 1.md");
    assert.equal(note.text, oldNote);
    assert.equal(note.size, enc.encode(oldNote).length);
    assert.equal(note.language, "markdown");

    await refused(treePage(dir, sha, "src/b.ts"), "src/b.ts", /目录不存在/);
  });
});

Deno.test("caps listings at 300 entries and sets truncated only when needed", async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 300; i++) files[`exact/f${String(i).padStart(4, "0")}.txt`] = "x\n";
  for (let i = 0; i < 301; i++) files[`over/f${String(i).padStart(4, "0")}.txt`] = "x\n";
  await withRepo(files, async (dir, sha) => {
    const exact = await treePage(dir, sha, "exact");
    assert.equal(exact.entries.length, 300);
    assert.equal(exact.truncated, false);
    assert.equal(exact.entries[0].name, "f0000.txt");
    assert.equal(exact.entries[299].name, "f0299.txt");
    const over = await treePage(dir, sha, "over");
    assert.equal(over.entries.length, 300);
    assert.equal(over.truncated, true);
    assert.ok(over.entries.every((e) => e.type === "file" && e.name.endsWith(".txt")));
  });
});

Deno.test("redacts secrets and rejects binary, non-UTF8, oversize and dirs", async () => {
  const leak = "token=sk-abcdefghijklmnop\napi_key=supersecretvalue\nhttps://user:pass@example.com/x\n";
  const limit = "a".repeat(128 * 1024);
  await withRepo({
    "clean.ts": "export const n = 1;\n",
    "leak.md": leak,
    "binary.bin": new Uint8Array([0, 1, 2, 3, 255]),
    "bad.txt": new Uint8Array([0xff, 0xfe, 0xfd]),
    "limit.txt": limit,
    "big.txt": limit + "a",
  }, async (dir, sha) => {
    const clean = await treeFile(dir, sha, "clean.ts");
    assert.equal(clean.text, "export const n = 1;\n");
    assert.equal(clean.language, "typescript");
    const redacted = await treeFile(dir, sha, "leak.md");
    assert.ok(redacted.text.includes("[hidden]"));
    assert.ok(!redacted.text.includes("sk-abcdefghijklmnop"));
    assert.ok(!redacted.text.includes("supersecretvalue"));
    assert.equal(redacted.size, enc.encode(leak).length);
    assert.equal((await treeFile(dir, sha, "limit.txt")).size, 128 * 1024);
    await refused(treeFile(dir, sha, "binary.bin"), "binary.bin", /二进制/);
    await refused(treeFile(dir, sha, "bad.txt"), "bad.txt", /UTF-8/);
    await refused(treeFile(dir, sha, "big.txt"), "a".repeat(32), /过大/);
    await refused(treeFile(dir, sha, "clean.ts/nope"), "clean.ts/nope", /文件不存在/);
  });
});

Deno.test("hides credentials and rejects invalid sha and paths", async () => {
  await withRepo({
    ".env": "A=1\n",
    ".env.local": "B=2\n",
    "id_rsa": "private\n",
    "cert.pem": "cert\n",
    "secrets.json": "{}\n",
    "credentials.yml": "x: y\n",
    "normal.txt": "ok\n",
    "notes/plain.md": "# ok\n",
  }, async (dir, sha) => {
    const root = await treePage(dir, sha, "");
    assert.deepEqual(root.entries.map((e) => e.name), ["notes", "normal.txt"]);
    for (const p of [".env", ".env.local", "id_rsa", "cert.pem", "secrets.json", "credentials.yml"]) {
      await refused(treeFile(dir, sha, p), p, /敏感/);
    }
    assert.equal((await treeFile(dir, sha, "normal.txt")).text, "ok\n");
    await refused(treePage(dir, sha, "secrets"), "secrets", /敏感/);
    for (const bad of ["", "HEAD", "0".repeat(39), "0".repeat(41), "A".repeat(40), "g".repeat(40)]) {
      await refused(treePage(dir, bad, ""), bad || "__none__", /提交标识无效/);
      await refused(treeFile(dir, bad, "normal.txt"), bad || "__none__", /提交标识无效/);
    }
    await refused(treePage(dir, "0".repeat(40), ""), "0".repeat(40), /提交不存在/);
    await refused(treePage(dir, "0".repeat(64), ""), "0".repeat(64), /提交不存在/);
    for (
      const bad of [
        "../normal.txt",
        "/etc/passwd",
        "a\\b",
        "a//b",
        "./normal.txt",
        "a/../normal.txt",
        "C:/x",
        ":(top)normal.txt",
        "bad\nname",
        "",
      ]
    ) {
      await refused(treeFile(dir, sha, bad), bad || "__none__", /路径无效/);
      if (bad !== "") await refused(treePage(dir, sha, bad), bad, /路径无效/);
    }
    await refused(treePage(dir, sha, "missing"), "missing", /目录不存在/);
    await refused(treeFile(dir, sha, "missing.txt"), "missing.txt", /文件不存在/);
  });
});

Deno.test({ name: "skips symlinks and submodules", ignore: IS_WIN }, async () => {
  const dir = await Deno.makeTempDir({ prefix: "inbox-tree-links-" });
  try {
    await git(dir, ["init", "-q"]);
    await git(dir, ["config", "core.autocrlf", "false"]);
    await writeFiles(dir, { "real.txt": "real\n" });
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-qm", "base"], { env: IDENTITY });
    const base = (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
    await Deno.symlink("real.txt", join(dir, "link.txt"));
    await git(dir, ["add", "link.txt"]);
    await git(dir, ["update-index", "--add", "--cacheinfo", `160000,${base},sub`]);
    await git(dir, ["commit", "-qm", "links"], { env: IDENTITY });
    const sha = (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
    const page = await treePage(dir, sha, "");
    assert.deepEqual(page.entries, [{ name: "real.txt", path: "real.txt", type: "file", size: 5 }]);
    await refused(treeFile(dir, sha, "link.txt"), "link.txt", /普通文件/);
    await refused(treeFile(dir, sha, "sub"), "sub", /普通文件/);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("supports 64-hex commit ids when git uses sha256", async () => {
  const dir = await Deno.makeTempDir({ prefix: "inbox-tree-sha256-" });
  try {
    if ((await git(dir, ["init", "-q", "--object-format=sha256"], { check: false })).code !== 0) return;
    await git(dir, ["config", "core.autocrlf", "false"]);
    await writeFiles(dir, { "a.txt": "hi\n" });
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-qm", "sha256"], { env: IDENTITY });
    const sha = (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(sha.length, 64);
    assert.equal((await treeFile(dir, sha, "a.txt")).text, "hi\n");
    assert.deepEqual((await treePage(dir, sha, "")).entries.map((e) => e.name), ["a.txt"]);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});
