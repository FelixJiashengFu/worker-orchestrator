// Produces the redistributable module. Build locally from Cargo.lock without
// embedding the developer's Cargo cache or checkout paths in panic locations.
import { join, resolve } from "node:path";
import { homedir } from "node:os";

const root = Deno.cwd();
const cargoHome = resolve(Deno.env.get("CARGO_HOME") || join(homedir(), ".cargo"));
const target = resolve(root, "target");
// Cargo can record the logical path through a junction even when Deno
// resolves it to a different drive. Cover both names for each source root.
const mappings = new Map<string, string>();
for (const [path, to] of [[cargoHome, "/cargo"], [root, "/project"]]) {
  mappings.set(path, to);
  mappings.set(Deno.realPathSync(path), to);
}
const args = [...mappings].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
const result = await new Deno.Command("cargo", {
  args: ["build", "--locked", "--release", "--lib", "--target", "wasm32-unknown-unknown", "--target-dir", target],
  env: { CARGO_ENCODED_RUSTFLAGS: args.join("\x1f") },
  stdout: "inherit",
  stderr: "inherit",
}).spawn().status;
if (!result.success) Deno.exit(result.code);
const bytes = Deno.readFileSync(join(target, "wasm32-unknown-unknown/release/worker_orchestrator.wasm"));
const strings = new TextDecoder().decode(bytes).replaceAll("\\", "/");
for (const [from, to] of mappings) {
  const path = from.replaceAll("\\", "/");
  if (path !== to && strings.includes(path + "/")) throw new Error("Local build path in Wasm. Check Rust path remapping.");
}
const compiled = new WebAssembly.Module(bytes);
if (WebAssembly.Module.imports(compiled).length) throw new Error("Core must be self-contained");
for (const name of ["memory", "reserve", "invoke", "response"]) {
  if (!WebAssembly.Module.exports(compiled).some((e) => e.name === name)) throw new Error("Missing export " + name);
}
Deno.writeFileSync("server/worker_orchestrator.wasm", bytes);
