import { strict as assert } from "node:assert";
import { isAbsolute, join } from "node:path";
import {
  checkLaunch,
  hostCommand,
  hostConfig,
  HOSTS,
  ROUTES,
} from "../scripts/host.ts";
import { BUILTIN_ENGINES } from "../server/engines.ts";

Deno.test("every local engine belongs to one two-way host", () => {
  assert.deepEqual(
    Object.keys(ROUTES).sort(),
    [...Object.keys(HOSTS).filter((h) => h !== "stdio"), "dsh"].sort(),
  );
  assert.deepEqual(
    Object.values(ROUTES).flat().sort(),
    BUILTIN_ENGINES.filter((e) => e.kind !== "cloud").map((e) => e.id).sort(),
  );
});

// Extract the actual values from the rendered output, independently of the
// launch object the generator uses for --check.
function readServer(id: string, text: string) {
  if (["stepfun", "grok", "codex"].includes(id)) {
    const [table, cmd, args, env, timeout] = text.trimEnd().split("\n");
    assert.equal(table, "[mcp_servers.harness]");
    assert.equal(env, 'env = { DENO_NO_UPDATE_CHECK = "1" }');
    assert.equal(timeout, "tool_timeout_sec = 3720");
    return {
      command: JSON.parse(cmd.replace(/^command = /, "")),
      args: JSON.parse(args.replace(/^args = /, "")),
      env: { DENO_NO_UPDATE_CHECK: "1" },
    };
  }
  const body = JSON.parse(text);
  if (id === "opencode") {
    const server = body.mcp.harness;
    assert.equal(server.type, "local");
    const [command, ...args] = server.command;
    return { command, args, env: server.environment };
  }
  const server = id === "zcode"
    ? body.mcp.servers.harness
    : id === "muse"
    ? body.mcp_servers.harness
    : body.mcpServers.harness;
  if (id === "muse") assert.equal(server.transport, "stdio");
  if (id === "kimi") assert.equal(server.toolTimeoutMs, 3720000);
  if (id === "cursor") assert.equal(server.type, "stdio");
  return { command: server.command, args: server.args, env: server.env };
}

Deno.test("host exports launch their own packaged stdio server outside the source directory", async (t) => {
  for (
    const id of [
      "stepfun",
      "muse",
      "gemini",
      "kimi",
      "zcode",
      "cursor",
      "devin",
      "minimax",
      "grok",
    ]
  ) {
    assert(Object.hasOwn(HOSTS, id));
  }
  for (const id of Object.keys(HOSTS)) {
    await t.step(id, async () => {
      const { content, launch } = hostConfig(id);
      const server = readServer(id, content);
      assert.deepEqual(server, launch);
      assert(isAbsolute(server.command) && isAbsolute(server.args.at(-1)!));
      const result = await checkLaunch(server);
      assert.equal(result.tools, id === "antigravity" ? 27 : 25);
      assert.equal(result.routes, 25);
      assert.deepEqual(result.waves, [["edit"], ["audit"]]);
    });
  }
});

Deno.test("host exports never overwrite existing files or accept unknown host ids", async () => {
  const scratch = Deno.makeTempDirSync({ prefix: "host export " });
  try {
    const path = join(scratch, "Step 模板.toml");
    await hostCommand(["step", "--out", path]);
    await assert.rejects(
      hostCommand(["muse", "--out", path]),
      Deno.errors.AlreadyExists,
    );
    assert.equal(Deno.readTextFileSync(path), hostConfig("stepfun").content);
    assert.equal(hostConfig("mcode").content, hostConfig("minimax").content);
    for (
      const name of ["__proto__", "unknown", "devin-cloud", "cursor-cloud"]
    ) {
      assert.throws(() => hostConfig(name), /Unknown host/);
    }
    assert.throws(() => hostConfig("dsh"), /native plugin/);
    await assert.rejects(hostCommand(["stepfun", "--out"]), /--out/);
  } finally {
    Deno.removeSync(scratch, { recursive: true });
  }
});
