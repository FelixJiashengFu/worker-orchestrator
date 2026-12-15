---
name: harness-design
description: Design a multi-model dependency graph offline with the worker-orchestrator plan tool. Use for 只做派工预演、依赖图、任务分解、预算规划 or a dry run before spending tokens. Never starts workers.
---

# 只规划，不派工

Read the plan's risk reasons and proposed acceptance requirements. Declare file scopes, explicit risks and dependencies. With an authorized project root, inspect the matching lesson counts. Do not request private practice text unless needed and authorized. Explain which checks will be required at the integrated revision. Never start a reviewer in planning mode.

Return a proposed dispatch request, its rationale and its preflight result. Never call `dispatch`, `retry`, `integrate`, `land` or a worker CLI while using this skill.

1. Write down the acceptance check, what would falsify the result, the data each provider may see, and the budget. If a local check settles the question, recommend that simple path. Identify unknowns explicitly.
2. Inspect the target interfaces. Assign each writable path one owner. Put criteria and signatures in `context`, and include a complete `prompt` per task. A final merge of two incompatible hypotheses is usually meaningless. Compare alternatives as parallel `research` reports, then give one worker the implementation.
3. Use short case-insensitively unique IDs. A task's `dependsOn` contains immediate predecessors whose committed changes and reports it actually needs. Parallel tasks have no dependency on one another. A `review` reads the upstream code, so include the acceptance criteria it needs independently of the author's report.
4. Use `engines` for local availability only. Name each approved engine explicitly. Distinguish CLI presence, user authorization, model selection, login and usable credit. For planning only, label unconfirmed choices as hypothetical. Set `maxParallel` and `engineLimits` to realistic positive integers. Reserve high `priority` (0–100) for urgent work. `maxTokens` stops new starts when reported usage hits the threshold. Already running work and missing usage can exceed it.
5. Call the harness `plan` tool with the task graph and limits its schema accepts. If the tool is missing, label the proposal unvalidated. Resolve cycles, unknown parents and file warnings. Check the critical path, first starts and waits. Waves describe dependencies and do not predict elapsed time. The dry run cannot guarantee clean merges, model access or test success.

Return the reusable JSON, approval assumptions, expected number of worker launches including reviews, and a fallback if a dependency fails. Avoid quoting secret environment values. Leave the run unstarted.

Example graph for a changed parser and an independent test oracle:

```json
{
  "maxParallel": 2,
  "requireReview": true,
  "tasks": [
    {"id":"oracle","role":"research","engine":"dsh","model":"flash","prompt":"Derive expected parser outputs from the spec. Include one counterexample. Return only a report."},
    {"id":"parser","role":"implement","engine":"codex","model":"","prompt":"Implement the parser per the agreed spec. Report checks.","files":["src/parser.rs"]},
    {"id":"tests","role":"implement","engine":"codex","model":"","dependsOn":["parser","oracle"],"files":["tests/parser.rs"],"prompt":"Turn the independent oracle into parser regression tests. Do not weaken expectations."},
    {"id":"audit","role":"review","engine":"dsh","model":"pro","dependsOn":["parser","tests"],"prompt":"Check both changes against the spec and run the trusted tests. Do not edit. End with VERDICT: PASS or VERDICT: REVISE on its own line."}
  ]
}
```

Supply the actual repository and parser specification before any separate execution request.
