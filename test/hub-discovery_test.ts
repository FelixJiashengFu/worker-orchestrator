// Exercise discovery without starting a Hub or making network requests.
import { strict as assert } from "node:assert";
import { join } from "node:path";

Deno.test("Hub discovery distinguishes lock ownership from stale file cleanup", async (t) => {
  const home = Deno.makeTempDirSync({ prefix: "harness-discovery-" });
  const dir = join(home, "hub");
  const record = join(dir, "hub.json");
  const previous = ["DS_WORKERS_HOME", "DS_WORKERS_HUB", "DS_WORKERS_DEPTH"].map((key) => [key, Deno.env.get(key)] as const);
  try {
    Deno.env.set("DS_WORKERS_HOME", home);
    Deno.env.set("DS_WORKERS_DEPTH", "0");
    Deno.mkdirSync(dir);
    const { useHub } = await import("../server/hub.ts");
    const select = (mode: string) => {
      Deno.env.set("DS_WORKERS_HUB", mode);
      return useHub();
    };
    const open = () => Deno.openSync(join(dir, "hub.lock"), { create: true, read: true, write: true });

    await t.step("required stays required when no Hub is running", () => {
      assert.equal(select("auto"), false);
      assert.equal(select("required"), true);
    });

    await t.step("auto respects an exclusive owner and off stays local", () => {
      using owner = open();
      assert(owner.tryLockSync(true));
      Deno.writeTextFileSync(record, "{}");
      assert.equal(select("auto"), true);
      assert.equal(select("off"), false);
      assert.equal(Deno.readTextFileSync(record), "{}");
    });

    for (const Failure of [Deno.errors.PermissionDenied, Deno.errors.Busy]) {
      await t.step("auto stays local when removing stale discovery fails with " + Failure.name, () => {
        // A second client can hold a shared lock during discovery. On Windows
        // its open handle can also delay removal of the old address.
        using peer = open();
        assert(peer.tryLockSync(false));
        Deno.writeTextFileSync(record, "{}");
        const remove = Deno.removeSync;
        let attempted = false;
        try {
          Deno.removeSync = (path, options) => {
            if (path !== record) return remove(path, options);
            attempted = true;
            throw new Failure("another reader still has the discovery record open");
          };
          const decision = select("auto");
          assert(attempted);
          assert.equal(decision, false, "a stale file cannot turn a shared lock into a live Hub");
        } finally {
          Deno.removeSync = remove;
        }
      });
    }

    await t.step("a later client removes the stale record once the file is available", () => {
      assert.equal(select("auto"), false);
      assert.throws(() => Deno.statSync(record), Deno.errors.NotFound);
    });
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    Deno.removeSync(home, { recursive: true });
  }
});
