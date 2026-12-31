import { strict as assert } from "node:assert";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";

// Exercise the local IPC contract without a running personal core or a real CLI.
Deno.test({
  name: "herdr-core: explicit target, stale turn, receive-only default and no forced sends",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    const root = Deno.makeTempDirSync({ prefix: "wo-hc-" });
    Deno.mkdirSync(join(root, "herdr-core"));
    const repo = join(root, "repo"),
      address = join(root, "herdr-core", "lab.1.sock"),
      cli = join(root, ".local", "bin", "pi");
    Deno.mkdirSync(join(root, ".local", "bin"), { recursive: true });
    Deno.writeTextFileSync(cli, "", { mode: 0o700 });
    Deno.env.set("HOME", root);
    Deno.env.delete("USERPROFILE");
    Deno.env.set("DS_WORKERS_HOME", join(root, "data"));
    Deno.env.set("DS_WORKERS_HERDR_SOCKET", address);
    Deno.env.delete("DS_WORKERS_HERDR_CONTROL");
    const { herdr, herdrPreview, herdrConfirm } = await import("../server/herdr.ts");
    const { git, IDENTITY } = await import("../server/git.ts");
    Deno.mkdirSync(repo);
    await git(repo, ["init", "-q"]);
    await git(repo, ["commit", "--allow-empty", "-qm", "fixture"], { env: IDENTITY });
    const t = {
      address: "t1",
      state: "live",
      reported: true,
      argv: [cli],
      turn: 0,
      labels: { "wo-agent": "pi" },
      created_ms: 1,
      pid: 111,
      foreground: { name: "pi", pid: 111, argv: [cli] },
      status: { state: "idle", app: "agent" },
    };
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const server = createServer((socket) => {
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString();
        if (!data.includes("\n")) return;
        const { id, method, params } = JSON.parse(data);
        calls.push({ method, params });
        const result = method === "terminal.list"
          ? { terminals: [t] }
          : method === "terminal.put"
          ? { path: "/fixture/check.md", bytes: 4 }
          : method === "terminal.read"
          ? { text: "\x1b[31mHello\x1b[0m", complete: true }
          : t;
        socket.end(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
      });
    });
    server.listen(address);
    await once(server, "listening");
    try {
      const client = "panel";
      const preview = () => herdrPreview({ terminal: "t1", text: "Please continue" }, client);
      const list = await herdr("terminals");
      assert.equal(list.terminals?.length, 1);
      Deno.env.delete("HC_SOCKET");
      Deno.env.set("HC_SESSION", "lab.1");
      Deno.env.set("XDG_RUNTIME_DIR", root);
      Deno.env.set("DS_WORKERS_HERDR_SOCKET", "auto");
      assert.equal(
        (await herdr("terminals")).terminals?.[0].id,
        "t1",
        "XDG runtime sockets sit directly inside herdr-core",
      );
      Deno.env.set("DS_WORKERS_HERDR_SOCKET", address);
      assert.equal((await herdr("screen", "t1")).text, "Hello");
      await assert.rejects(preview());
      await assert.rejects(herdr("screen", "machine/t1"));
      Deno.env.set("DS_WORKERS_HERDR_CONTROL", "1");
      await assert.rejects(preview(), "an unmanaged program may not accept input");
      await assert.rejects(herdrPreview({ repo, agent: "sh" }, client));
      const launch = await herdrPreview({ repo, agent: "pi" }, client);
      await assert.rejects(herdrConfirm(launch.preview.token, "other"));
      await herdrConfirm(launch.preview.token, client);
      const planned = await preview();
      t.turn++;
      await assert.rejects(herdrConfirm(planned.preview.token, client));
      t.status.state = "blocked";
      await assert.rejects(preview());
      t.status.state = "idle";
      t.foreground.name = "sh";
      await assert.rejects(preview());
      t.foreground.name = "pi";
      const file = { name: "check.md", data: btoa("docs") };
      await assert.rejects(herdrPreview({ terminal: "t1", file }, "embedded"));
      await assert.rejects(herdrPreview({ terminal: "t1", file: { ...file, name: "../check.md" } }, client));
      const upload = await herdrPreview({ terminal: "t1", file }, client);
      assert(!("data" in upload.preview));
      assert.equal((await herdrConfirm(upload.preview.token, client)).path, "/fixture/check.md");
      await assert.rejects(herdrConfirm(upload.preview.token, client));
      assert.equal(calls.filter((c) => c.method === "terminal.put").length, 1);
      const active = await preview();
      await herdrConfirm(active.preview.token, client);
      await assert.rejects(herdrConfirm(active.preview.token, client));
      const sent = calls.filter((c) => c.method === "terminal.send");
      assert.equal(sent.length, 1);
      assert.deepEqual(sent[0].params, {
        terminal: "t1",
        text: "Please continue",
        if: "idle",
        force: false,
        wait: false,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      Deno.removeSync(root, { recursive: true });
    }
  },
});
