// Lazy, process-local transport for the bundled mathematics kernel. Keep
// commands out of the API. Only the trusted host environment selects sandbox.
import { createHash } from "node:crypto";
import { dirname, isAbsolute } from "node:path";
import { list, object, type Peer, type Row, withPeer } from "./rpc.ts";
import { findOnPath, join } from "./util.ts";

const asset = (name: string) =>
  new URL("./math-engine/" + name, import.meta.url);
const manifest = JSON.parse(Deno.readTextFileSync(asset("manifest.json")));
export const revision: string = manifest.revision;

async function extract(dir: string) {
  const archive = await Deno.readFile(asset("runtime.json.gz"));
  const stream = new Blob([archive]).stream().pipeThrough(
    new DecompressionStream("gzip"),
  );
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (
    bytes.length !== manifest.uncompressedBytes ||
    createHash("sha256").update(bytes).digest("hex") !== manifest.sha256
  ) {
    throw new Error(
      "Mathematics runtime failed integrity verification. Reinstall the plugin.",
    );
  }
  const files = object(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
  );
  if (Object.keys(files).length !== manifest.files) {
    throw new Error("Incomplete mathematics runtime");
  }
  const dirs = new Set<string>();
  for (const [name, content] of Object.entries(files)) {
    if (
      typeof content !== "string" ||
      name.split("/").some((p) => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p))
    ) {
      throw new Error("Unexpected mathematics runtime entry");
    }
    const target = join(dir, name);
    const parent = dirname(target);
    if (!dirs.has(parent)) {
      await Deno.mkdir(parent, { recursive: true, mode: 0o700 });
      dirs.add(parent);
    }
    await Deno.writeTextFile(target, content, { mode: 0o600, createNew: true });
  }
}

function environment() {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(Deno.env.toObject())) {
    if (
      [
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "PATHEXT",
        "COMSPEC",
        "USERPROFILE",
        "USER",
        "USERNAME",
        "HOME",
        "TEMP",
        "TMP",
        "TMPDIR",
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "PROGRAMDATA",
        "LANG",
        "LC_ALL",
        "CODEX_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "XDG_RUNTIME_DIR",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "GIT_ALLOW_PROTOCOL",
        "GIT_TERMINAL_PROMPT",
        "RUSTUP_HOME",
        "CARGO_HOME",
        "ELAN_HOME",
      ].includes(k.toUpperCase())
    ) env[k] = v;
  }
  env.VIBE_MATH_EXEC = Deno.env.get("DS_WORKERS_MATH_EXEC") === "sandbox"
    ? "sandbox"
    : "off";
  const path = Deno.env.get("DS_WORKERS_CODEX");
  if (path && isAbsolute(path)) env.VIBE_MATH_CODEX = path;
  return env;
}

class Connection {
  ready = Promise.withResolvers<Peer>();
  stop = Promise.withResolvers<void>();
  closed: Promise<void>;
  disconnected = false;
  constructor() {
    this.closed = this.serve().catch((e) => this.ready.reject(e)).finally(
      () => {
        this.disconnected = true;
      },
    );
  }
  async serve() {
    const dir = await Deno.makeTempDir({ prefix: "worker-math-" });
    try {
      await extract(dir);
      const control = new AbortController();
      await withPeer({
        cmd: findOnPath("", "node") ?? "node",
        args: [join(dir, "codex/server.mjs")],
        cwd: dir,
        env: environment(),
        shutdownMs: 12000,
        signal: control.signal,
        onDisconnect: () => {
          this.disconnected = true;
          this.stop.resolve();
        },
      }, async (peer) => {
        const timer = setTimeout(() => control.abort(), 15000);
        try {
          const init = await peer.request("initialize", {
            protocolVersion: "2025-06-18",
            clientInfo: { name: "worker-orchestrator", version: "0.19.0-dev.1" },
            capabilities: {},
          });
          if (object(init.serverInfo).name !== "vibe-math") {
            throw new Error("Unexpected mathematics engine");
          }
          await peer.notify("notifications/initialized", {});
          this.ready.resolve(peer);
        } finally {
          clearTimeout(timer);
        }
        await this.stop.promise;
      });
    } finally {
      // dir was just created by this connection and contains only the verified runtime.
      await Deno.remove(dir, { recursive: true });
    }
  }
}

let current: Connection | undefined;
export function engineAlive() {
  return !!current && !current.disconnected;
}
export async function closeEngine() {
  const link = current;
  current = undefined;
  if (!link) return;
  link.stop.resolve();
  await link.closed;
}

export async function invokeMath(op: string, args: Row = {}): Promise<Row> {
  if (!current || current.disconnected) current = new Connection();
  const link = current;
  const peer = await link.ready.promise;
  const result = await peer.request("tools/call", {
    name: "vibe_" + op,
    arguments: args,
  });
  const text = list(result.content)[0]?.text;
  if (typeof text !== "string") throw new Error("Missing mathematics reply");
  const value = JSON.parse(text);
  if (result.isError) {
    const detail = object(value);
    throw new Error(
      String(detail.error ?? detail.message ?? text).slice(0, 1000),
    );
  }
  return object(value) === value ? value : { value };
}
