import { attachReview } from "./attach-review.ts";

function assert(condition: boolean) {
  if (!condition) throw new Error("assertion failed");
}

const batch = {
  repo: "/demo",
  engine: "dsh",
  model: "flash",
  maxParallel: 3,
  maxTokens: 1234,
  sandbox: "off",
  tasks: [
    { id: "AUDIT_1", role: "research", prompt: "Find a counterexample" },
    { id: "edit", prompt: "Repair it", dependsOn: ["AUDIT_1"] },
    {
      id: "docs",
      role: "synthesize",
      prompt: "Write changelog",
      dependsOn: ["edit"],
    },
  ],
};

Deno.test("review every writer directly, preserve run constraints, never mutate input", () => {
  const plan = attachReview(batch, ["codex", "opencode=example/foo-v1"]);
  assert(
    plan.requireReview && plan.maxTokens === 1234 && plan.maxParallel === 3,
  );
  assert(plan.tasks.length === 5 && batch.tasks.length === 3);
  const [first, second] = plan.tasks.slice(3);
  assert(first.id === "audit_2" && second.id === "audit_3");
  assert(first.role === "review" && second.role === "review");
  assert(
    first.engine === "codex" && first.model === "" && first.sandbox === "on",
  );
  assert(second.engine === "opencode" && second.model === "example/foo-v1");
  assert(first.prompt !== second.prompt);
  for (const row of [first, second]) {
    assert(JSON.stringify(row.dependsOn) === '["edit","docs"]');
    assert(
      String(row.prompt).includes("VERDICT: PASS") &&
        String(row.prompt).includes("VERDICT: REVISE"),
    );
  }
});

Deno.test("reject ambiguous reviewer selections and invalid batches", () => {
  for (
    const reviewers of [[], ["codex", "codex"], ["-p"], ["codex="], [
      "codex=a b",
    ]]
  ) {
    let rejected = false;
    try {
      attachReview(batch, reviewers);
    } catch {
      rejected = true;
    }
    assert(rejected);
  }
  for (
    const input of [
      {},
      { ...batch, runId: "old" },
      { ...batch, engine: undefined },
      {
        ...batch,
        tasks: [{ id: "foo", prompt: "a" }, { id: "Foo", prompt: "b" }],
      },
      { ...batch, tasks: [{ id: "a", role: "research", prompt: "read" }] },
      { ...batch, tasks: [{ id: "a", role: "implement", prompt: "" }] },
      attachReview(batch, ["dsh=pro"]),
      {
        ...batch,
        tasks: Array.from(
          { length: 1024 },
          (_, i) => ({ id: "x" + i, prompt: "p" }),
        ),
      },
    ]
  ) {
    let rejected = false;
    try {
      attachReview(input, ["codex"]);
    } catch {
      rejected = true;
    }
    assert(rejected);
  }
});

Deno.test("reject a reserved integration task before adding reviewers", () => {
  let rejected = false;
  try {
    attachReview(
      { ...batch, tasks: [{ id: "Integration", prompt: "edits" }] },
      ["codex"],
    );
  } catch {
    rejected = true;
  }
  assert(rejected);
});
