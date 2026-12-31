import { strict as assert } from "node:assert";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";

const home = Deno.env.get("DS_WORKERS_HOME")!;
assert.equal(basename(home), "isolated");
assert(basename(dirname(home)).startsWith("wo-verify-"));
const workspace = pathToFileURL(resolve("server")).href + "/";
// Exercise the actual packaged binary, not a Wasm file from the CI checkout.
const { core } = await import(workspace + "core.ts");
const sample = JSON.parse(Deno.readTextFileSync("examples/weighted-plan.json"));
const forecast = core("plan", { ...sample, scheduling: "balanced" });
assert.deepEqual(forecast.start, ["spec", "docs"]);
assert.equal(forecast.optimization.baselineMakespan, 11);
assert.equal(forecast.timeline.makespan, 9);
assert.equal(forecast.optimization.lowerBound, 9);
assert.equal(Deno.readTextFileSync("Schedule-Lab.html").includes(
  Deno.readFileSync("server/worker_orchestrator.wasm").toBase64()
), true);
const { STATE_HOME } = await import(workspace + "util.ts");
assert.equal(STATE_HOME, home);
const driver = createRequire(import.meta.url)(resolve("desktop/reader/index.js"));
assert.equal(typeof driver.chromium.launch, "function");
const { ensurePanel, shutdownPanel, panelRequest } = await import(workspace + "panel.ts");
const { assistant } = await import(workspace + "assistant/core.ts");
const { inbox } = await import(workspace + "inbox.ts");
try {
  const server = await ensurePanel({ port: 0, open: false });
  assert(server && !server.existed);
  const sc = await assistant({ action: "home" }, "panel");
  assert(sc.local.available && sc.local.phase === "off");
  assert.equal(sc.providers.length, 0);
  const saved = await inbox({ action: "projectCreate", repo: null, data: { name: "Native test" } }, "panel", "panel");
  assert.equal(saved.project.repo, "");
  const result = await panelRequest("/api/inbox", "POST", { action: "projectDetail", projectId: saved.project.id });
  assert.equal(result.status, 200);
  assert.equal(result.body.project.name, "Native test");
} finally {
  await shutdownPanel();
}
