// Verify all host commands start the same packaged MCP and serve the same board assets.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensurePanel, shutdownPanel } from "../server/panel.ts";
import { ROUTES } from "../scripts/host.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const sharedEntry = resolve(root, "server/main.ts");
const files = ["panel.css", "liquid-glass.css", "liquid-glass.js"] as const;

Deno.test("the shipped Wasm omits local Cargo registry paths", () => {
  const binary = Deno.readFileSync(resolve(root, "server/worker_orchestrator.wasm"));
  const strings = new TextDecoder().decode(binary).replaceAll("\\", "/");
  assert(!strings.includes("/.cargo/registry/"), "unmapped Cargo registry in Wasm");
  assert(!/(?:[A-Z]:)?\/(?:Users|home)\/[^/\r\n]{1,120}\/.{0,256}\/src\/\w+\.rs/i.test(strings), "unmapped user path in Wasm");
});

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function manifest(path: string): { command: string; args: string[]; cwd?: string; env?: Record<string, string> } {
  return JSON.parse(Deno.readTextFileSync(resolve(root, path))).mcpServers.harness;
}

Deno.test("all seven bundled host command templates start the shared MCP", async () => {
  const codex = manifest(".codex-plugin/mcp.json");
  const dsh = Deno.readTextFileSync(resolve(root, "lib/index.js"));
  assert(
    dsh.includes('args: ["run", "-A", "--no-config", "--quiet", join(root, "server", "main.ts")]'),
    "DSH entry changed",
  );
  const openCode = JSON.parse(Deno.readTextFileSync(resolve(root, "opencode.json"))).mcp.harness;
  const hosts = [
    ["OpenCode", { command: openCode.command[0], args: openCode.command.slice(1) as string[], cwd: ".", env: openCode.environment }, ""],
    ["Claude Code", manifest(".claude-plugin/mcp.json"), "\${CLAUDE_PLUGIN_ROOT}"],
    ["Antigravity", manifest("mcp_config.json"), "\${PLUGIN_ROOT}"],
    ["Codex", codex, ""],
    ["Step Code", manifest("step.plugin.json"), ""],
    ["Qoder", manifest(".qoder-plugin/mcp.json"), "${QODER_PLUGIN_ROOT}"],
    ["DSH", { command: "deno", args: ["run", "-A", "--no-config", "--quiet", sharedEntry], cwd: undefined, env: {} }, ""],
  ] as const;
  const scratch = Deno.makeTempDirSync({ prefix: "harness-host-parity-" });
  try {
    for (const [name, command, pluginRoot] of hosts) {
      const args = command.args.map((arg) => pluginRoot ? arg.replace(pluginRoot, root.replace(/[\\/]$/, "")) : arg);
      const cwd = command.cwd ? resolve(root, command.cwd) : scratch;
      assert(resolve(cwd, args.at(-1)!) === sharedEntry, name + " does not use the common entry");
      const child = new Deno.Command(command.command, {
        args,
        cwd,
        env: {
          DENO_NO_UPDATE_CHECK: "1", DS_WORKERS_PANEL_APP: "0", ...command.env,
          DS_WORKERS_HOME: scratch, DS_WORKERS_PANEL: "0", DS_WORKERS_HUB: "off",
        },
        stdin: "piped",
        stdout: "piped",
        stderr: "inherit",
        signal: AbortSignal.timeout(8_000),
      }).spawn();
      const writer = child.stdin.getWriter();
      const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
      try {
        const requests = [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "host-parity", version: "1" },
            },
          },
          { id: 2, method: "tools/list", params: {} },
          { id: 3, method: "tools/call", params: { name: "status", arguments: {} } },
          {
            id: 4,
            method: "tools/call",
            params: {
              name: "plan",
              arguments: { tasks: [{ id: "a", engine: "codex" }, { id: "b", engine: "muse", dependsOn: ["a"] }] },
            },
          },
          {
            id: 5,
            method: "tools/call",
            params: {
              name: "compare",
              arguments: JSON.parse(Deno.readTextFileSync(resolve(root, "examples/paired.json"))),
            },
          },
          {
            id: 6,
            method: "tools/call",
            params: {
              name: "compose",
              arguments: JSON.parse(Deno.readTextFileSync(resolve(root, "examples/compose.json"))),
            },
          },
          {
            id: 7,
            method: "tools/call",
            params: {
              name: "plan",
              arguments: JSON.parse(Deno.readTextFileSync(resolve(root, "examples/acp-plan.json"))),
            },
          },
          { id: 20, method: "tools/call", params: { name: "inbox", arguments: { action:"list" } } },
          { id: 19, method: "tools/call", params: { name: "bot", arguments: { command: "/summary" } } },
          { id: 8, method: "tools/call", params: { name: "sessions", arguments: {} } },
          { id: 16, method: "tools/call", params: { name: "plan",
            arguments: JSON.parse(Deno.readTextFileSync(resolve(root, "examples/qoder-plan.json"))) } },
          { id: 17, method: "tools/call", params: { name: "plan",
            arguments: JSON.parse(Deno.readTextFileSync(resolve(root, "examples/stepfun-plan.json"))) } },
          { id: 18, method: "tools/call", params: { name: "plan", arguments: {
            tasks: Object.values(ROUTES).flat().map((engine) => ({ id: engine, role: "research", engine, model: "" })),
          } } },
          { id: 9, method: "tools/call", params: { name: "cloud", arguments: { action: "list" } } },
          { id: 10, method: "tools/call", params: { name: "quota", arguments: { engines: ["cursor-cloud"] } } },
          {
            id: 11,
            method: "tools/call",
            params: {
              name: "plan",
              arguments: {
                workflow: "adaptive",
                tasks: [{ id: "payment", engine: "codex", risks: ["payments"], files: ["src/api.js"] }],
              },
            },
          },
          {
            id: 12,
            method: "tools/call",
            params: {
              name: "compose",
              arguments: JSON.parse(
                Deno.readTextFileSync(resolve(root, "examples/research.json")),
              ),
            },
          },
          {
            id: 13,
            method: "tools/call",
            params: {
              name: "sources",
              arguments: { sources: [{ kind: "paper", ref: "10.1234/ABC" }] },
            },
          },
          {
            id: 15,
            method: "tools/call",
            params: { name: "math", arguments: { action: "list" } },
          },
          {
            id: 14,
            method: "tools/call",
            params: {
              name: "research",
              arguments: {
                action: "assess",
                evidence: JSON.parse(
                  Deno.readTextFileSync(
                    resolve(root, "examples/research-evidence.json"),
                  ),
                ),
              },
            },
          },
        ];
        for (const request of requests) {
          await writer.write(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n"));
        }
        const replies = new Map<number, unknown>();
        let pending = "";
        while (replies.size < requests.length) {
          const chunk = await reader.read();
          assert(!chunk.done, name + " MCP closed before replying");
          const lines = (pending + chunk.value).split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) {
            const reply = JSON.parse(line);
            assert(!reply.error && reply.result, name + " returned " + line);
            replies.set(reply.id, reply.result);
          }
        }
        const read = (id: number) => JSON.parse((replies.get(id) as { content: { text: string }[] }).content[0].text);
        assert(read(4).start.join() === "a" && read(4).waves[1][0] === "b", name + " planner failed");
        assert(read(5).wins === 2 && read(5).losses === 1, name + " compare failed");
        assert(read(6).tasks[2].dependsOn.length === 2, name + " compose failed");
        assert(read(7).start.length === 2 && read(7).waves[1][0] === "compare", name + " ACP plan failed");
        assert(read(16).waves[1][0] === "audit", name + " Qoder plan failed");
        assert(read(17).waves[1][0] === "audit", name + " Step Code plan failed");
        assert(read(18).waves.flat().sort().join() === Object.values(ROUTES).flat().sort().join(), name + " missing worker route");
        assert(read(8).total === 0 && read(9).total === 0, name + " session inventory failed");
        assert(read(10)[0].status === "unknown", name + " quota fallback failed");
        assert(read(11).risk.requireAcceptance, name + " adaptive plan failed");
        assert(
          read(12).study.rounds === 1 && read(12).tasks.at(-1).id === "peer-1",
          name + " research workflow missing",
        );
        assert(
          read(13).sources[0].ref === "https://doi.org/10.1234/abc",
          name + " failed to normalize a DOI",
        );
        assert(
          read(14).rounds[0].improvement === 3000 &&
            read(14).rounds[0].losses === 1,
          name + " did not compare paired data",
        );
        assert(read(15).projects.length === 0, name + " did not expose the mathematics catalog");
        const schemas = (replies.get(2) as {
          tools: { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[];
        }).tools;
        assert(read(20).total === 0 && read(20).items.length === 0, name + " missing inbox response");
        assert(read(19).kind === "summary" && read(19).counts.total === 0, name + " missing Bot response");
        const wait = schemas.find((t) => t.name === "wait")?.inputSchema.properties;
        assert(
          schemas.find((t) => t.name === "dispatch")?.inputSchema.properties.workflow,
          name + " missing workflow schema",
        );
        assert(
          schemas.find((t) => t.name === "retry")?.inputSchema.properties.recovery,
          name + " missing recovery schema",
        );
        assert(
          wait?.format.enum?.includes("review") && wait.batchSize && wait.maxDiffChars,
          name + " missing batch review",
        );
        const tools = (replies.get(2) as { tools: { name: string }[] }).tools.map((tool) => tool.name).sort();
        const app: string[] = tools.filter((tool) => tool === "panel" || tool === "panel_request");
        assert(app.join() === (name === "Antigravity" ? "panel,panel_request" : ""), name + " panel tools mismatch");
        assert(
          tools.filter((tool) => !app.includes(tool)).join() ===
            "acceptance,bot,cancel,cleanup,cloud,compare,compose,dispatch,engines,inbox,insights,integrate,land,lessons,math,plan,quota,research,result,retrospective,retry,sessions,sources,status,wait",
          name + " exposes different tools",
        );
      } finally {
        await writer.close().catch(() => {});
        await reader.cancel().catch(() => {});
        await child.status;
      }
    }
  } finally {
    Deno.removeSync(scratch, { recursive: true });
  }
});

Deno.test("the shared panel serves packaged Liquid Glass and model settings", async () => {
  try {
    const panel = await ensurePanel({ port: 0, open: false });
    assert(panel, "panel failed to bind");
    const response = await fetch(panel.baseUrl);
    const html = await response.text();
    assert(response.ok && html.includes('id="settings-form"'), "shared page has no model editor");
    assert(
      html.includes('id="flow-picker"') && html.includes('id="flow-gates"'),
      "missing review and acceptance summary",
    );
    for (const file of files) {
      assert(html.includes("/assets/" + file), "shared page does not load " + file);
      const asset = await fetch(new URL("assets/" + file, panel.baseUrl));
      const body = await asset.arrayBuffer();
      assert(asset.ok && body.byteLength > 0, file + " is missing from panel server");
    }
  } finally {
    await shutdownPanel();
  }
});
