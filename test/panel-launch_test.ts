// Standalone panel launcher: flag parsing, help, saved-preference choice, and a real --no-open
// panel served from an isolated state folder with a clean signal shutdown. Never opens a GUI.
import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";

const scratch = Deno.makeTempDirSync({ prefix: "panel-launch-" });
Deno.env.set("DS_WORKERS_HOME", scratch);

const script = fileURLToPath(new URL("../scripts/panel.ts", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
const { cleanEnv } = await import("../server/util.ts");
const { HELP, openChoice, parseArgs } = await import("../scripts/panel.ts");

function envFor(home: string): Record<string, string> {
  const env: Record<string, string> = {
    ...cleanEnv(),
    DENO_NO_UPDATE_CHECK: "1",
    DS_WORKERS_HOME: home,
    DS_WORKERS_HUB: "off",
    DS_WORKERS_DEPTH: "0",
    DS_WORKERS_PANEL: "1",
    DS_WORKERS_PANEL_OPEN: "",
    DS_WORKERS_CUSTOM_ENGINES: "",
    DS_WORKERS_MODEL: "",
    DS_WORKERS_ENGINE: "",
    DS_WORKERS_PANEL_APP: "0",
  };
  delete env.DS_WORKERS_PANEL_PORT;
  return env;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: () => string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message())), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function launchPanel(args: string[], home: string) {
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-config", script, ...args],
    cwd: root,
    env: envFor(home),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  let out = "";
  let err = "";
  let exited = false;
  const waiters = new Set<{ pattern: RegExp; resolve: () => void }>();
  const check = () => {
    for (const waiter of waiters) {
      if (waiter.pattern.test(out)) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  };
  const drain = async (
    stream: ReadableStream<Uint8Array>,
    add: (text: string) => void,
    done?: () => void,
  ) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      add(decoder.decode(chunk, { stream: true }));
      done?.();
    }
    const tail = decoder.decode();
    if (tail) add(tail);
    done?.();
  };
  const outDone = drain(child.stdout, (s) => out += s, check);
  const errDone = drain(child.stderr, (s) => err += s);
  const status = child.status.then((s) => {
    exited = true;
    return s;
  });
  const waitFor = (pattern: RegExp, ms = 20_000) => {
    if (pattern.test(out)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        pattern,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error(`timed out waiting for ${pattern}; stdout:\n${out}\nstderr:\n${err}`));
      }, ms);
      waiters.add(waiter);
    });
  };
  const stop = async (signal: "SIGTERM" | "SIGINT") => {
    child.kill(signal);
    const result = await withTimeout(
      status,
      10_000,
      () => `panel did not exit on ${signal}; stdout:\n${out}\nstderr:\n${err}`,
    );
    await Promise.allSettled([outDone, errDone]);
    return result;
  };
  const killIfAlive = async () => {
    for (const waiter of [...waiters]) {
      waiters.delete(waiter);
    }
    if (!exited) {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      await status.catch(() => {});
    }
    await Promise.allSettled([outDone, errDone]);
  };
  return { waitFor, stop, killIfAlive, stdout: () => out, stderr: () => err };
}

Deno.test("panel launcher parses flags and explains them", () => {
  assert.deepEqual(parseArgs(["--inbox", "--window"]),{help:false,open:"window",inbox:true});
  assert.deepEqual(parseArgs(["--projects"]),{help:false,open:"preference",inbox:true,projects:true});
  assert.throws(()=>parseArgs(["--bot","--projects"]),/请选择/);
  assert.deepEqual(parseArgs(["--herdr-control"]),{help:false,open:"preference",herdr:true,control:true});
  assert.throws(()=>parseArgs(["--bot","--inbox"]),/请选择/);
  assert.deepEqual(parseArgs(["--bot", "--window"]), { help: false, open: "window", bot: true });
  assert.deepEqual(parseArgs([]), { help: false, open: "preference" });
  assert.deepEqual(parseArgs(["--window"]), { help: false, open: "window" });
  assert.deepEqual(parseArgs(["--browser"]), { help: false, open: "browser" });
  assert.deepEqual(parseArgs(["--no-open"]), { help: false, open: "none" });
  assert.deepEqual(parseArgs(["--help"]), { help: true, open: "preference" });
  assert.deepEqual(parseArgs(["-h"]), { help: true, open: "preference" });
  assert.deepEqual(parseArgs(["--window", "--window"]), { help: false, open: "window" });
  assert.throws(() => parseArgs(["--window", "--browser"]), /one of --window, --browser, or --no-open/);
  assert.throws(() => parseArgs(["--browser", "--no-open"]), /one of/);
  assert.throws(() => parseArgs(["--port", "8080"]), /Unknown option: --port/);
  assert.throws(() => parseArgs(["extra"]), /Unexpected argument: extra/);
  for (const flag of ["--window", "--browser", "--no-open", "-h", "--help"]) {
    assert.ok(HELP.includes(flag), `help mentions ${flag}`);
  }
});

Deno.test("panel launcher chooses explicit flag, saved preference, or no open", () => {
  const preferences = `${scratch}/preferences.json`;
  const savedEnv = Deno.env.get("DS_WORKERS_PANEL_OPEN");
  try {
    Deno.env.delete("DS_WORKERS_PANEL_OPEN");
    assert.equal(openChoice({ help: false, open: "window" }), "window");
    assert.equal(openChoice({ help: false, open: "browser" }), "browser");
    assert.equal(openChoice({ help: false, open: "none" }), null);
    assert.equal(openChoice({ help: false, open: "preference" }), "browser", "no saved preference falls back to browser");
    Deno.writeTextFileSync(preferences, JSON.stringify({ openIn: "window" }));
    assert.equal(openChoice({ help: false, open: "preference" }), "window", "saved preference is used by default");
    Deno.env.set("DS_WORKERS_PANEL_OPEN", "browser");
    assert.equal(openChoice({ help: false, open: "preference" }), "browser", "environment override wins");
    assert.equal(openChoice({ help: false, open: "window" }), "window", "explicit flag wins over preference");
    assert.equal(Deno.readTextFileSync(preferences), JSON.stringify({ openIn: "window" }), "choosing never rewrites settings");
  } finally {
    if (savedEnv === undefined) Deno.env.delete("DS_WORKERS_PANEL_OPEN");
    else Deno.env.set("DS_WORKERS_PANEL_OPEN", savedEnv);
    try { Deno.removeSync(preferences); } catch { /* absent */ }
  }
});

Deno.test("panel launcher --help prints flags and exits without opening anything", async () => {
  const home = `${scratch}/help-home`;
  const result = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-config", script, "--help"],
    cwd: root,
    env: envFor(home),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const stdout = new TextDecoder().decode(result.stdout);
  const stderr = new TextDecoder().decode(result.stderr);
  assert.equal(result.code, 0, stderr);
  for (const flag of ["--window", "--browser", "--no-open", "--help"]) {
    assert.ok(stdout.includes(flag), `help output lists ${flag}`);
  }
  assert.doesNotMatch(stdout + stderr, /#session|session=/);
  let created = false;
  try { Deno.statSync(home); created = true; } catch { /* absent */ }
  assert.equal(created, false, "--help does not touch the state folder");
});

Deno.test("panel launcher --no-open serves the panel and exits cleanly on signals", async () => {
  const signals: ("SIGTERM" | "SIGINT")[] = Deno.build.os === "windows" ? ["SIGTERM"] : ["SIGTERM", "SIGINT"];
  for (const signal of signals) {
    const home = `${scratch}/smoke-${signal}`;
    Deno.mkdirSync(home, { recursive: true });
    const panel = launchPanel(["--no-open"], home);
    try {
      await panel.waitFor(/http:\/\/127\.0\.0\.1:\d+\//);
      await panel.waitFor(/Ctrl\+C/);
      const match = panel.stdout().match(/http:\/\/127\.0\.0\.1:\d+\//);
      assert.ok(match, "prints the panel address");
      const url = new URL(match[0]);
      assert.equal(url.hostname, "127.0.0.1");
      assert.equal(url.pathname, "/");
      assert.ok(Number(url.port) > 0, "ephemeral port");
      assert.match(panel.stdout(), /--no-open/, "says it did not open a window or tab");
      assert.doesNotMatch(panel.stdout() + panel.stderr(), /#session|session=/, "never prints the session key");

      const page = await fetch(url, { signal: AbortSignal.timeout(5000) });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /调度与工人/);
      const status = await fetch(new URL("api/status", url), { signal: AbortSignal.timeout(5000) });
      assert.equal(status.status, 200);
      const snapshot = await status.json() as { runs?: unknown };
      assert.ok(Array.isArray(snapshot.runs), "status carries the runs list");
      assert.equal(snapshot.runs.length, 0, "panel shows even when there are no runs");

      const result = await panel.stop(signal);
      if (Deno.build.os !== "windows") {
        assert.equal(result.code, 0, `${signal} exits cleanly: ${panel.stderr()}`);
        assert.equal(result.success, true);
      }
      assert.doesNotMatch(panel.stdout() + panel.stderr(), /#session|session=/);
      assert.match(panel.stdout(), /--no-open/);
      let savedSettings = false;
      try { Deno.statSync(`${home}/preferences.json`); savedSettings = true; } catch { /* not created */ }
      assert.equal(savedSettings, false, "no preferences are written");
      await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1000) }), "server closes with the launcher");
    } finally {
      await panel.killIfAlive();
      Deno.removeSync(home, { recursive: true });
    }
  }
});

Deno.test("remove panel launcher fixtures", () => {
  Deno.removeSync(scratch, { recursive: true });
});
