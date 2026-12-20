// Reconstruct the six pairs from the original input, then check that the
// distributed evidence file and the native/Wasm analysis agree on every row.
import { core } from "../server/core.ts";
import type { Assessment } from "../server/study.ts";
import { strict as assert } from "node:assert";

type Timing = { caseId: string; wallMs: number };
const read = (name: string) =>
  JSON.parse(
    Deno.readTextFileSync(
      new URL("../examples/" + name + ".json", import.meta.url),
    ),
  );
const sample = read("paired") as {
  baseline: Timing[];
  collaboration: Timing[];
};
const evidence = read("research-evidence");
const byId = new Map(sample.collaboration.map((r) => [r.caseId, r.wallMs]));
assert.equal(byId.size, sample.collaboration.length);
assert.equal(sample.baseline.length, byId.size);
const observations = sample.baseline.map(({ caseId, wallMs }) => ({
  caseId,
  baseline: wallMs,
  candidate: byId.get(caseId),
}));
assert.deepEqual(evidence.rounds[0].observations, observations);
const summary = core<Assessment>("research", evidence);
assert.equal(summary.rounds[0].improvement, 3000);
assert.equal(summary.rounds[0].wins, 5);
assert.equal(summary.rounds[0].losses, 1);
console.log(JSON.stringify(summary, null, 2));
