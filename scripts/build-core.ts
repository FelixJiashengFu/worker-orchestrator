// Produces the redistributable module. Build locally from Cargo.lock without
// embedding the developer's Cargo cache or checkout paths in panic locations.
import { join, resolve } from "node:path";

const root = Deno.cwd();
const cargoHome = Deno.realPathSync(
  Deno.env.get("CARGO_HOME") || join(Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE")!, ".cargo"),
);
const target = resolve(root, "target");
const args = [`--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/project`];
const result = await new Deno.Command("cargo", {
  args: ["build", "--locked", "--release", "--lib", "--target", "wasm32-unknown-unknown", "--target-dir", target],
  env: { CARGO_ENCODED_RUSTFLAGS: args.join("\x1f") },
  stdout: "inherit",
  stderr: "inherit",
}).spawn().status;
if (!result.success) Deno.exit(result.code);
const bytes = Deno.readFileSync(join(target, "wasm32-unknown-unknown/release/worker_orchestrator.wasm"));
const compiled = new WebAssembly.Module(bytes);
if (WebAssembly.Module.imports(compiled).length) throw new Error("Core must be self-contained");
for (const name of ["memory", "reserve", "invoke", "response"]) {
  if (!WebAssembly.Module.exports(compiled).some((e) => e.name === name)) throw new Error("Missing export " + name);
}
Deno.writeFileSync("server/worker_orchestrator.wasm", bytes);
