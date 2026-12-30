// Render host-specific configurations without reading or changing any user settings.
// Formats and their upstream references are listed in docs/hosts.md.
import { fileURLToPath } from "node:url";

type Family = "standard" | "toml" | "muse" | "zcode" | "opencode";
export const HOSTS: Record<string, { file: string; family: Family }> = {
  stepfun: { file: "~/.stepcode/config.toml", family: "toml" },
  muse: { file: "~/.config/muse/settings.json", family: "muse" },
  gemini: { file: "~/.gemini/settings.json", family: "standard" },
  kimi: { file: "~/.kimi-code/mcp.json", family: "standard" },
  zcode: { file: "~/.zcode/cli/config.json", family: "zcode" },
  cursor: { file: "~/.cursor/mcp.json", family: "standard" },
  devin: { file: "~/.config/devin/mcp_config.json", family: "standard" },
  minimax: { file: ".mcp.json (project)", family: "standard" },
  grok: { file: "~/.grok/config.toml", family: "toml" },
  codex: { file: "~/.codex/config.toml", family: "toml" },
  qoder: { file: "~/.qoder/settings.json", family: "standard" },
  claude: { file: ".mcp.json (project)", family: "standard" },
  opencode: { file: "opencode.json (project)", family: "opencode" },
  antigravity: { file: "MCP settings / mcp_config.json", family: "standard" },
  stdio: { file: "generic mcpServers JSON", family: "standard" },
};
// A host and its matching local engines. Cloud services are never used for these checks.
export const ROUTES: Record<string, string[]> = {
  antigravity: ["antigravity", "antigravity-acp"],
  claude: ["claude", "claude-acp"],
  codex: ["codex"],
  cursor: ["cursor-acp"],
  devin: ["devin-acp"],
  dsh: ["dsh", "dsh-acp"],
  gemini: ["gemini"],
  grok: ["grok-acp"],
  kimi: ["kimi", "kimi-acp"],
  minimax: ["minimax", "minimax-acp"],
  muse: ["muse", "muse-acp"],
  opencode: ["opencode", "opencode-acp"],
  qoder: ["qoder", "qoder-acp"],
  stepfun: ["stepfun", "stepfun-acp"],
  zcode: ["zcode", "zcode-acp"],
};
const dsh = "DSH uses its native plugin. See docs/installation.md#deepseek-harnessdsh";
const aliases: Record<string, string> = {
  step: "stepfun",
  mcode: "minimax",
  agy: "antigravity",
};

interface Launch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export function hostConfig(name: string) {
  const host = Object.hasOwn(aliases, name) ? aliases[name] : name;
  if (!Object.hasOwn(HOSTS, host)) {
    throw new Error(
      name === "dsh" ? dsh : "Unknown host. Run deno task host --list.",
    );
  }
  const { family, file } = HOSTS[host];
  const entry = fileURLToPath(new URL("../server/main.ts", import.meta.url));
  if (!Deno.statSync(entry).isFile) throw new Error("Missing server/main.ts");
  const command = Deno.execPath();
  const args = ["run", "-A", "--no-config", "--quiet", entry];
  const env: Record<string, string> = { DENO_NO_UPDATE_CHECK: "1" };
  if (host === "antigravity") env.DS_WORKERS_PANEL_APP = "1";
  const launch = { command, args, env };
  // JSON string/array literals for ordinary filesystem paths are valid basic TOML too.
  if (family === "toml") {
    const content = [
      "[mcp_servers.harness]",
      "command = " + JSON.stringify(command),
      "args = " + JSON.stringify(args),
      'env = { DENO_NO_UPDATE_CHECK = "1" }',
      "tool_timeout_sec = 3720",
      "",
    ].join("\n");
    return { host, file, launch, content };
  }
  const extra = host === "kimi"
    ? { toolTimeoutMs: 3720000 }
    : ["gemini", "minimax", "qoder"].includes(host)
    ? { timeout: 3720000 }
    : ["cursor", "claude"].includes(host)
    ? { type: "stdio" }
    : {};
  const config = family === "muse"
    ? {
      mcp_servers: {
        harness: {
          transport: "stdio",
          mode: "optional",
          enabled: true,
          ...launch,
        },
      },
    }
    : family === "zcode"
    ? { mcp: { servers: { harness: launch } } }
    : family === "opencode"
    ? {
      mcp: {
        harness: {
          type: "local",
          command: [command, ...args],
          environment: env,
          enabled: true,
        },
      },
    }
    : { mcpServers: { harness: { ...launch, ...extra } } };
  return {
    host,
    file,
    launch,
    content: JSON.stringify(config, null, 2) + "\n",
  };
}

// Only used with this package's own freshly generated launch command. Never
// read a command from an existing MCP file or contact a model during validation.
export async function checkLaunch(launch: Launch) {
  const { list, object, withPeer } = await import("../server/rpc.ts");
  const { cleanEnv } = await import("../server/util.ts");
  const cwd = Deno.makeTempDirSync({ prefix: "host check " });
  try {
    return await withPeer({
      cmd: launch.command,
      args: launch.args,
      cwd,
      signal: AbortSignal.timeout(15000),
      env: {
        ...cleanEnv(),
        ...launch.env,
        DS_WORKERS_HOME: cwd,
        DS_WORKERS_HUB: "off",
        DS_WORKERS_PANEL: "0",
        DS_WORKERS_CUSTOM_ENGINES: "",
        DS_WORKERS_MODEL: "",
        DS_WORKERS_ENGINE: "",
        DS_WORKERS_DEPTH: "0",
        DS_WORKERS_PANEL_APP: launch.env.DS_WORKERS_PANEL_APP ?? "0",
      },
    }, async (peer) => {
      const reply = await peer.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "host-check", version: "1" },
      });
      const info = object(reply.serverInfo);
      if (info.name !== "deepseek-harness") {
        throw new Error("Unexpected MCP server");
      }
      await peer.notify("notifications/initialized");
      const tools = list((await peer.request("tools/list")).tools).map((v) =>
        v.name
      );
      for (const name of ["engines", "plan", "dispatch", "wait", "result"]) {
        if (!tools.includes(name)) throw new Error("Missing MCP tool: " + name);
      }
      const plan = await peer.request("tools/call", {
        name: "plan",
        arguments: {
          tasks: [
            { id: "edit", engine: "qoder" },
            { id: "audit", engine: "dsh", dependsOn: ["edit"] },
          ],
        },
      });
      const body = JSON.parse(String(list(plan.content)[0]?.text));
      if (
        plan.isError || JSON.stringify(body.waves) !== '[["edit"],["audit"]]'
      ) throw new Error("Offline plan failed");
      const routes = Object.values(ROUTES).flat();
      const matrix = await peer.request("tools/call", {
        name: "plan",
        arguments: {
          tasks: routes.map((engine) => ({
            id: engine,
            engine,
            role: "research",
            model: "",
          })),
        },
      });
      const scheduled = JSON.parse(String(list(matrix.content)[0]?.text));
      if (
        matrix.isError ||
        scheduled.waves.flat().sort().join() !== routes.sort().join()
      ) {
        throw new Error("Local worker route check failed");
      }
      return {
        version: info.version,
        tools: tools.length,
        waves: body.waves,
        routes: routes.length,
      };
    });
  } finally {
    Deno.removeSync(cwd, { recursive: true });
  }
}

export async function hostCommand(args: string[]) {
  if (!args.length || args[0] === "--list" || args[0] === "--help") {
    console.log("deno task host <host> [--check] [--out <new file>]");
    for (const [id, { file }] of Object.entries(HOSTS)) {
      console.log(
        id.padEnd(14),
        (ROUTES[id]?.join(", ") ?? "generic").padEnd(34),
        file,
      );
    }
    console.log(
      "dsh".padEnd(14),
      ROUTES.dsh.join(", ").padEnd(34),
      dsh,
    );
    return;
  }
  const config = hostConfig(args[0]);
  let out: string | undefined;
  let check = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--check") check = true;
    else if (
      args[i] === "--out" && !out && args[i + 1] &&
      !args[i + 1].startsWith("--")
    ) out = args[++i];
    else throw new Error("Use --check and/or --out <new file>.");
  }
  if (check) {
    console.error("Local MCP check:", await checkLaunch(config.launch));
  }
  if (out) {
    Deno.writeTextFileSync(out, config.content, {
      createNew: true,
      mode: 0o600,
    });
    console.error("Created", out, "for", config.host, "→", config.file);
  } else {
    await Deno.stdout.write(new TextEncoder().encode(config.content));
  }
}

if (import.meta.main) {
  try {
    await hostCommand(Deno.args);
  } catch (err) {
    console.error(
      err instanceof Deno.errors.AlreadyExists
        ? "File exists. Merge the harness entry manually."
        : String(err),
    );
    Deno.exitCode = 1;
  }
}
