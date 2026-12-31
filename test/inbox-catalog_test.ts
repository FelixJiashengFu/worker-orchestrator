import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { putCard, readCards, removeCard } from "../server/inbox-catalog.ts";

function scratch(fn: (root: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const root = Deno.makeTempDirSync({ prefix: "inbox-catalog-" });
    try {
      await fn(root);
    } finally {
      Deno.removeSync(root, { recursive: true });
    }
  };
}
const base = { kind: "memory" as const, title: "Note", text: "Short memory", tags: ["one"] };

Deno.test(
  "crud, ordering, optimistic concurrency and restart",
  scratch((root) => {
    const repo = "org/project";
    const a = putCard(root, repo, base);
    assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(a.version, 1);
    assert.equal(a.createdAt, a.updatedAt);
    const b = putCard(root, repo, {
      kind: "artifact",
      title: "Snippet",
      text: "a\nb",
      tags: ["x", "y"],
      source: "run_1/task-2",
      language: "ts",
    });
    assert.deepEqual(readCards(root, repo).map((c) => c.id), [b.id, a.id]);
    const updated = putCard(root, repo, { ...base, title: "Updated", id: a.id, version: 1 });
    assert.equal(updated.version, 2);
    assert.equal(updated.createdAt, a.createdAt);
    assert.ok(updated.updatedAt > a.updatedAt);
    assert.deepEqual(readCards(root, repo).map((c) => c.id), [a.id, b.id]);
    assert.throws(() => putCard(root, repo, { ...base, id: a.id, version: 1 }), /version/i);
    assert.throws(
      () => putCard(root, repo, { kind: "artifact", title: "X", text: "y", tags: [], id: a.id, version: 2 }),
      /kind/i,
    );
    assert.throws(() => putCard(root, repo, { width: 1 }), /fields/i);
    assert.throws(() => putCard(root, repo, { ...base, extra: true }), /fields/i);
    assert.throws(() => putCard(root, repo, { ...base, id: a.id }), /identifier/i);
    assert.deepEqual(readCards(root, repo)[0], updated);
    return import("../server/inbox-catalog.ts?restart=1").then((fresh) => {
      assert.deepEqual(fresh.readCards(root, repo), readCards(root, repo));
    });
  }),
);

Deno.test(
  "validates tags and field bounds",
  scratch((root) => {
    const repo = "bounds";
    const ok = putCard(root, repo, {
      ...base,
      title: "😀".repeat(100),
      text: "x".repeat(4000),
      tags: Array.from({ length: 8 }, (_, i) => "t" + i),
      language: "en",
      source: "a/b",
    });
    assert.equal([...ok.title].length, 100);
    assert.equal(ok.tags.length, 8);
    const art = putCard(root, repo, { kind: "artifact", title: "A", text: "y".repeat(100000), tags: [] });
    assert.equal(art.text.length, 100000);
    const bad: unknown[] = [
      { ...base, kind: "other" },
      { ...base, title: "" },
      { ...base, title: "   " },
      { ...base, title: "a".repeat(101) },
      { ...base, title: "a\nb" },
      { ...base, text: "" },
      { ...base, text: " \n " },
      { ...base, text: "x".repeat(4001) },
      { ...base, kind: "artifact", text: "x".repeat(100001) },
      { ...base, tags: "x" },
      { ...base, tags: ["a", "a"] },
      { ...base, tags: [" "] },
      { ...base, tags: ["a\nb"] },
      { ...base, tags: ["x".repeat(25)] },
      { ...base, tags: Array.from({ length: 9 }, (_, i) => "t" + i) },
      { ...base, source: "no-slash" },
      { ...base, source: "../etc/passwd" },
      { ...base, source: "a/" + "b".repeat(41) },
      { ...base, source: "a/b\n" },
      { ...base, language: "x".repeat(33) },
      { ...base, language: "a\u0000b" },
    ];
    for (const input of bad) assert.throws(() => putCard(root, repo, input));
    assert.equal(readCards(root, repo).length, 2);
  }),
);

Deno.test(
  "rejects secrets, keeps errors value-free and files private",
  scratch((root) => {
    const repo = "/secret/repo/path";
    const token = "sk-live-secret1234567890";
    const key = "-----BEGIN RSA PRIVATE KEY-----\nMIIEexample\n-----END RSA PRIVATE KEY-----";
    for (const text of [token, key, "api_key=abc123"]) {
      assert.throws(() => putCard(root, repo, { ...base, text }), (e: unknown) => {
        assert.ok(e instanceof Error);
        for (const value of [token, "PRIVATE KEY", root, repo, text]) {
          assert.ok(!e.message.includes(value), "error leaked input or path");
        }
        return true;
      });
    }
    assert.throws(() => putCard(root, repo, { ...base, title: token }));
    assert.throws(() => putCard(root, repo, { ...base, tags: [token] }));
    const good = putCard(root, repo, { ...base, title: "安全", text: "多行\n内容", tags: ["记忆"] });
    const dir = join(root, "inbox-cards"), stem = createHash("sha256").update(repo).digest("hex");
    const file = join(dir, stem + ".json");
    const directory = Deno.lstatSync(dir);
    const data = Deno.lstatSync(file);
    const lock = Deno.lstatSync(join(dir, stem + ".lock"));
    assert.ok(directory.isDirectory);
    assert.ok(data.isFile);
    assert.ok(lock.isFile);
    if (Deno.build.os !== "windows") {
      assert.equal(directory.mode! & 0o777, 0o700);
      assert.equal(data.mode! & 0o777, 0o600);
      assert.equal(lock.mode! & 0o777, 0o600);
    }
    assert.ok(!Deno.readTextFileSync(file).includes(root));
    Deno.writeTextFileSync(file, "{broken");
    const before = Deno.readTextFileSync(file);
    assert.throws(() => putCard(root, repo, { ...base, id: good.id, version: 1 }));
    assert.throws(() => readCards(root, repo));
    assert.throws(() => removeCard(root, repo, good.id, 1));
    assert.equal(Deno.readTextFileSync(file), before);
  }),
);

Deno.test(
  "isolates opaque repos and deletes with versions",
  scratch((root) => {
    const repoA = "../outside/repo", repoB = "repo";
    const a = putCard(root, repoA, base), b = putCard(root, repoB, { ...base, title: "Other" });
    assert.equal(readCards(root, repoA)[0].id, a.id);
    assert.equal(readCards(root, repoB)[0].id, b.id);
    const dir = join(root, "inbox-cards");
    const expected = [repoA, repoB].flatMap((repo) => {
      const stem = createHash("sha256").update(repo).digest("hex");
      return [stem + ".json", stem + ".lock"];
    }).sort();
    assert.deepEqual([...Deno.readDirSync(dir)].map((e) => e.name).sort(), expected);
    assert.throws(() => removeCard(root, repoA, a.id, 2), /version/i);
    assert.equal(readCards(root, repoA).length, 1);
    assert.throws(() => removeCard(root, repoA, "missing", 1), /not found/i);
    removeCard(root, repoA, a.id, 1);
    assert.deepEqual(readCards(root, repoA), []);
    assert.equal(readCards(root, repoB).length, 1);
    removeCard(root, repoB, b.id, 1);
    assert.deepEqual(readCards(root, repoB), []);
    assert.throws(() => removeCard(root, repoA, a.id, 1), /not found/i);
  }),
);

Deno.test(
  "limits records per workspace",
  scratch((root) => {
    for (let i = 0; i < 400; i++) putCard(root, "limit", { kind: "memory", title: "T" + i, text: "x", tags: [] });
    assert.equal(readCards(root, "limit").length, 400);
    assert.throws(() => putCard(root, "limit", { kind: "memory", title: "overflow", text: "x", tags: [] }), /limit/i);
    assert.equal(readCards(root, "limit").length, 400);
  }),
);
