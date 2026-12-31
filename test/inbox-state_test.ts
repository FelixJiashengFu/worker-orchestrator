import { deepStrictEqual, equal, ok, throws } from "node:assert";
import { join } from "node:path";
import { editPrefs, readPrefs } from "../server/inbox-state.ts";

const KEY = "run_1/task-1";
const OTHER = "run_1/task-2";
const exists = (path: string) => {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
};
async function withRoot(fn: (root: string) => void | Promise<void>) {
  const base = Deno.makeTempDirSync();
  try {
    await fn(join(base, "data"));
  } finally {
    Deno.removeSync(base, { recursive: true });
  }
}

Deno.test("readPrefs does not write and treats missing state as empty", () =>
  withRoot((root) => {
    deepStrictEqual(readPrefs(root), {});
    equal(exists(root), false);
  }));

Deno.test("editPrefs sets whitelisted fields, bumps version and preserves other keys", () =>
  withRoot((root) => {
    const first = editPrefs(root, KEY, {
      pinned: true,
      muted: false,
      laterUntil: 123,
      readRevision: "rev-1",
      group: "work",
      alias: "Billing",
      note: "line 1\nline 2",
      draft: "half written",
    });
    deepStrictEqual(first, {
      pinned: true,
      muted: false,
      laterUntil: 123,
      readRevision: "rev-1",
      group: "work",
      alias: "Billing",
      note: "line 1\nline 2",
      draft: "half written",
      version: 1,
    });
    const second = editPrefs(root, KEY, { pinned: false }, 1);
    equal(second.version, 2);
    equal(second.pinned, false);
    equal(second.note, "line 1\nline 2");
    const other = editPrefs(root, OTHER, { note: "elsewhere" });
    deepStrictEqual(other, { note: "elsewhere", version: 1 });
    deepStrictEqual(readPrefs(root), { [KEY]: second, [OTHER]: other });
    const longKey = "a".repeat(80) + "/" + "B".repeat(40);
    deepStrictEqual(editPrefs(root, longKey, { pinned: true }), { pinned: true, version: 1 });
  }));

Deno.test("empty strings and laterUntil 0 clear fields while bumping version", () =>
  withRoot((root) => {
    editPrefs(root, KEY, { note: "secret", alias: "a", draft: "d", laterUntil: 99 }, 0);
    const cleared = editPrefs(root, KEY, { note: "", alias: "", draft: "", laterUntil: 0 }, 1);
    deepStrictEqual(cleared, { version: 2 });
    deepStrictEqual(readPrefs(root), { [KEY]: { version: 2 } });
  }));

Deno.test("expectedVersion conflicts reject without losing another tab's changes", () =>
  withRoot((root) => {
    editPrefs(root, KEY, { note: "mine" }, 0);
    editPrefs(root, KEY, { note: "theirs" }, 1);
    throws(() => editPrefs(root, KEY, { pinned: true }, 1), /version conflict/i);
    deepStrictEqual(readPrefs(root)[KEY], { note: "theirs", version: 2 });
    deepStrictEqual(editPrefs(root, KEY, { pinned: true }, 2), { note: "theirs", pinned: true, version: 3 });
  }));

Deno.test("rejects invalid keys and patches without writing", () =>
  withRoot((root) => {
    const badKeys = [
      "",
      "run",
      "run/",
      "/task",
      "run/task/x",
      "run/ task",
      "run/-task",
      "run/_task",
      "a".repeat(81) + "/t",
      "r/" + "t".repeat(41),
      "r/task\n",
    ];
    for (const key of badKeys) throws(() => editPrefs(root, key, { pinned: true }), /Invalid inbox state key/);
    deepStrictEqual(readPrefs(root), {});
    equal(exists(root), false);

    editPrefs(root, KEY, { pinned: true });
    const badPatches: unknown[] = [
      null,
      [],
      "x",
      { unknown: 1 },
      { version: 2 },
      { pinned: 1 },
      { muted: "true" },
      { pinned: undefined },
      { laterUntil: -1 },
      { laterUntil: 1.5 },
      { laterUntil: Number.MAX_SAFE_INTEGER + 1 },
      { laterUntil: "5" },
      { alias: 5 },
      { alias: "a".repeat(81) },
      { alias: "a\nb" },
      { group: "a\rb" },
      { readRevision: "r".repeat(257) },
      { readRevision: "a\nb" },
      { note: "n".repeat(4001) },
      { note: "a\r\nb" },
      { draft: "d".repeat(4001) },
      { draft: "a\rb" },
      { note: null },
    ];
    for (const patch of badPatches) throws(() => editPrefs(root, KEY, patch, 1));
    throws(() => editPrefs(root, KEY, { pinned: true }, -1));
    throws(() => editPrefs(root, KEY, { pinned: true }, 1.5));
    throws(() => editPrefs(root, KEY, { pinned: true }, 99), /version conflict/i);
    deepStrictEqual(readPrefs(root)[KEY], { pinned: true, version: 1 });
  }));

Deno.test("ignores unknown fields on disk and fails closed on invalid storage", () =>
  withRoot((root) => {
    Deno.mkdirSync(root, { recursive: true });
    const file = join(root, "inbox-state.json");
    const seeded = { v: 1, extraTop: true, threads: { [KEY]: { pinned: true, note: "kept", future: 1 } } };
    Deno.writeTextFileSync(file, JSON.stringify(seeded));
    deepStrictEqual(readPrefs(root), { [KEY]: { pinned: true, note: "kept", version: 0 } });
    deepStrictEqual(editPrefs(root, KEY, { muted: true }, 0), {
      pinned: true,
      muted: true,
      note: "kept",
      version: 1,
    });
    equal(Deno.readTextFileSync(file).includes("future"), false);

    const corrupt = [
      "{bad",
      "[]",
      JSON.stringify({ v: 2, threads: {} }),
      JSON.stringify({ v: 1, threads: [] }),
      JSON.stringify({ v: 1, threads: { "bad key": { version: 1 } } }),
      JSON.stringify({ v: 1, threads: { [KEY]: { note: "top secret", pinned: "yes" } } }),
      JSON.stringify({ v: 1, threads: { [KEY]: "top secret" } }),
      JSON.stringify({ v: 1, threads: { [KEY]: { note: "top secret", version: -1 } } }),
    ];
    for (const content of corrupt) {
      Deno.writeTextFileSync(file, content);
      const noLeak = (error: Error) =>
        error.message === "Invalid inbox state storage" && !error.message.includes("top secret");
      throws(() => readPrefs(root), noLeak);
      throws(() => editPrefs(root, KEY, { pinned: true }), noLeak);
      equal(Deno.readTextFileSync(file), content);
    }
  }));

Deno.test("uses mode 0600 and leaves only the state and lock files", () =>
  withRoot((root) => {
    editPrefs(root, KEY, { note: "n" });
    const names = [...Deno.readDirSync(root)].map((entry) => entry.name).sort();
    deepStrictEqual(names, ["inbox-state.json", "inbox-state.lock"]);
    if (Deno.build.os !== "windows") {
      for (const name of names) equal(Deno.statSync(join(root, name)).mode! & 0o777, 0o600);
      ok((Deno.statSync(root).mode! & 0o077) === 0);
    }
  }));

Deno.test("the outbox is local text only, bounded and conflict checked", () =>
  withRoot((root) => {
    const pending = ["First", "Next\nstep"];
    editPrefs(root, KEY, { outbox: pending }, 0);
    deepStrictEqual(readPrefs(root)[KEY].outbox, pending);
    deepStrictEqual(editPrefs(root, KEY, { pinned: true }, 1).outbox, pending);
    throws(() => editPrefs(root, KEY, { outbox: [] }, 1), /conflict/);
    for (
      const invalid of [
        [null],
        ["x", "x"],
        [" "],
        ["x".repeat(4001)],
        ["password=fake"],
        Array.from({ length: 9 }, (_, k) => String(k)),
      ]
    ) {
      throws(() => editPrefs(root, KEY, { outbox: invalid }, 2));
    }
    deepStrictEqual(editPrefs(root, KEY, { outbox: [] }, 2), { pinned: true, version: 3 });
  }));
