// Pure JSON transformation. No filesystem, network, subprocess or environment access.
type ObjectMap = Record<string, unknown>;
type Plan = ObjectMap & { requireReview: true; tasks: ObjectMap[] };

function isObject(value: unknown): value is ObjectMap {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const engineId = /^[a-z][a-z0-9_-]{0,39}$/;
const focus = [
  "Map each acceptance criterion to code and a passing test. Look for a missing requirement.",
  "Try to disprove correctness with edge inputs, failure paths, and interactions between tasks.",
  "Check compatibility, data integrity, and whether the tests would actually catch the original defect.",
];

export function attachReview(input: unknown, reviewers: string[]): Plan {
  if (!isObject(input) || !Array.isArray(input.tasks) || "runId" in input) {
    throw new Error("Expected a fresh dispatch request with tasks");
  }
  if (!reviewers.length || new Set(reviewers).size !== reviewers.length) {
    throw new Error("Supply one or more distinct engine[=model] arguments");
  }
  if (reviewers.length + input.tasks.length > 1024) {
    throw new Error(
      "Split the request into smaller runs before adding reviewers",
    );
  }

  const seen = new Set(["integration"]);
  const writers: string[] = [];
  for (const task of input.tasks) {
    if (
      !isObject(task) || typeof task.id !== "string" ||
      !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(task.id) ||
      seen.has(task.id.toLowerCase())
    ) throw new Error("Invalid, reserved or duplicate task id");
    seen.add(task.id.toLowerCase());
    if (typeof task.prompt !== "string" || !task.prompt.trim()) {
      throw new Error("Task requires a prompt");
    }
    const engine = task.engine ?? input.engine;
    if (typeof engine !== "string" || !engineId.test(engine)) {
      throw new Error("Set the engine for every task");
    }
    if (task.role === "research") continue;
    if (
      task.role !== undefined && task.role !== "implement" &&
      task.role !== "synthesize"
    ) {
      throw new Error(
        "Use a batch of research, implement or synthesize tasks without pre-existing reviews",
      );
    }
    writers.push(task.id);
  }
  if (!writers.length) throw new Error("No tasks can change files");

  let n = 0;
  const reviews = reviewers.map((spec, i) => {
    const match = /^([a-z][a-z0-9_-]{0,39})(?:=([^\s]+))?$/.exec(spec);
    if (!match) throw new Error("Expected reviewer engine or engine=model");
    // Empty overrides a run-wide model from another family with this engine's CLI default.
    const [, engine, model = ""] = match;
    let id;
    do {
      id = "audit_" + (++n);
    } while (seen.has(id));
    return {
      id,
      role: "review",
      dependsOn: writers,
      engine,
      model,
      sandbox: "on",
      prompt: [
        "Review the combined dependency changes against the shared requirements. Do not edit files or delegate.",
        focus[i % focus.length],
        "Inspect the code yourself. Report the check, observed result and file locations. If evidence is missing, request revision.",
        "End with exactly one line, either VERDICT: PASS or VERDICT: REVISE.",
      ].join(" "),
    };
  });
  return { ...input, tasks: [...input.tasks, ...reviews], requireReview: true };
}

// https://docs.deno.com/api/deno/io/ and https://docs.deno.com/api/deno/runtime/
if (import.meta.main) {
  try {
    const batch = await new Response(Deno.stdin.readable).json();
    console.log(JSON.stringify(attachReview(batch, Deno.args), null, 2));
  } catch (error) {
    console.error(
      error instanceof SyntaxError
        ? "Expected one JSON request on stdin"
        : String(error),
    );
    Deno.exitCode = 1;
  }
}
