// Build a self-contained offline comparison using the exact plugin binary.
const wasm = Deno.readFileSync("server/worker_orchestrator.wasm");
const sample = JSON.parse(Deno.readTextFileSync("examples/weighted-plan.json"));
const html = Deno.readTextFileSync("scripts/schedule-lab.html")
  .replace("/* LAB */", () => Deno.readTextFileSync("scripts/schedule-lab.js"))
  .replace(
    "__SOURCE__",
    () => JSON.stringify(sample).replaceAll("<", "\\u003c"),
  )
  .replace("__WASM__", () => wasm.toBase64());
Deno.mkdirSync("dist", { recursive: true });
Deno.writeTextFileSync("dist/worker-schedule.html", html);
console.log("dist/worker-schedule.html");
