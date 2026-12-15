---
name: harness-review
description: Add evidence-based, independent reviewers to a worker-orchestrator run. Use on explicit requests for 交叉审查、模型互审、独立复核、找反例、审核通过才能落地 or a second opinion on workers’ patches.
---

# 模型交叉审查

On 0.11.0, distinguish direct per-task review from final acceptance. An audit of the merged commit uses `acceptance` with action `audit`, a named authorized local engine and a fresh report-only session. Describe any missing CI or runtime evidence, and never reuse an earlier approval after a retry. Only run paid reviews or host checks within the user's authorization.

**Preflight.** Check that the harness tools expose `plan`, `role`, `dependsOn` and `requireReview`. On an older server, keep the proposed graph offline. Only dispatch for repositories and providers in scope. Use `engines` to check binaries. A second CLI using the same provider/model is another session, not evidence of independent model families.

**New work.** Assign explicit engines, enable `requireReview: true`, and use `strictScope: true` when all write boundaries are known. Include acceptance criteria in shared `context`. For each changed task, name it in a reviewer's **direct** `dependsOn`. A final reviewer depending only on a summary does not cover upstream writers. For interacting changes, use a reviewer with all affected writers as direct parents. Request two different perspectives only when the risk and budget justify extra calls. Each required reviewer must pass.

The optional local helper `scripts/attach-review.ts` transforms a fresh request like `assets/batch.json`. From this skill directory, run `deno run --no-config scripts/attach-review.ts dsh=pro < assets/batch.json`. It adds one joint reviewer per distinct argument and prints JSON. It never calls models. Check the declared engines, repository path, shared requirements, limits and trusted shell commands before passing the graph to `plan`. Redact secrets from the request and its output. Multiple writers with incompatible changes or separate privacy boundaries need separate review scopes, assigned manually.

**Existing work.** Inspect `status` and `result`. When supported, append review tasks using the existing `runId`, repo and matching base. Verify whether enforcement was enabled for the run. For an existing ungated run, report the review as advisory and withhold landing until all required approvals are obtained. Honor review-only requests by returning the analysis without integrating or landing.

**Reviewer prompt.** Ask for a fresh inspection of code, tests and contracts. Give a falsifiable criterion, the location of each relevant specification and only trusted checks. Include this instruction:

> Do not edit files, publish findings, or delegate. For every disputed requirement report the input, expected result, observed result, evidence location and severity. Distinguish reproduced failures from unresolved hypotheses. Missing evidence for a required check calls for revision. Finish with exactly one verdict on a separate final line, either `VERDICT: PASS` or `VERDICT: REVISE`.

**Resolve.** Inspect every `result` including the actual diff and verification logs. Reproduce dissent with the smallest distinguishing input. Report inconclusive findings separately and preserve contrary evidence. A majority vote cannot clear a failing check. Retry the writer with concrete feedback, then retry stale or blocked reviews against current upstream snapshots. For a clean unmerged writer with stale inputs, retry with `refreshInputs: true`. Otherwise preserve the checkout and start a new run. Recheck the graph and review coverage. If a reviewer cannot run, surface the blocker instead of dropping it.

**Finish.** For delivery requests only, inspect the combined `integrate` check, use `land` with `dryRun: true`, then land and verify locally once every check passes. Never claim a reviewer approved edits made after review.
