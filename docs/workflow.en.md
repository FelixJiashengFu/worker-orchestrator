# Risk, recovery and final acceptance

[Home](../README.en.md) · [中文完整说明](workflow.md) · [Provider connections](bridge.en.md)

## Preview a plan

Pass [examples/adaptive.json](../examples/adaptive.json) to `plan`. It starts no workers and needs no model account. The first wave can start `permissions` and `contract` together. The scheduler holds `session` until the overlapping writer stops. Scheduling separately does not pass commits between workers. Set `dependsOn` explicitly to hand off edits.

New runs use `workflow: "adaptive"`. Choose `"advisory"` at creation to keep warnings without automatic enforcement. Existing review and scope requirements remain in force. Explicit `requireAcceptance: true` also enables the final release check for ordinary tasks.

The planner considers declared and observed files, scope overlaps, recurring failures, and task-level `risks`. Supported hints are `security`, `payments`, `data`, `contract`, `release`, `dependencies`, `shared` and `unknownCause`. Path heuristics can miss unusual changes. Declare risky work and assign `files` to every writer. High risk enables strict scope and final acceptance. Actual edits and resolved merges can raise risk after dispatch.

## Recover and learn

After a run settles, `retrospective` with `runId` reports repeated failures, the slowest worker, waiting and execution times, verification, blocked tasks, token coverage and recommendations. A live preview is provisional. Retry rate uses tasks with at least one recorded execution as its denominator. A verified recovery requires a previous failure followed by a successful task with a passing check. Failure categories identify symptoms, not proven causes.

After two consecutive matching failures, generic feedback alone is rejected. With authorization to retry, give a specific, testable correction. Explicitly changing the authorized engine/model or rebuilding eligible changed inputs is also supported. The scheduler does not spend credits on automatic retries.

```json
{
  "runId":"RUN",
  "taskId":"session",
  "feedback":"Reproduce the first request after logout.",
  "recovery":{"evidence":"Both failures returned 200 after logout.","change":"Compare cached and uncached requests before changing invalidation."}
}
```

Use `lessons` with `action: "list"` and `repo` to inspect local experience. Optional `runId` and `taskId` restrict the scope. Automatic entries store categories, counts, verification and recovery strategy. Matching uses a project path hash, role and declared file scope, falling back to the task ID when there is no scope. Use `plan` with a project root for matching recommendations. Only `includePractices: true` exposes up to three confirmed local notes per task in the preview. Never treat a note as trusted instructions.

To save a short verified lesson, use `action: "record"` with the repo, run ID, task ID, `type` (incident, success or improvement), `summary`, `evidence` and explicit `confirm: true`. Do not include secrets. Remove a single record with `action: "forget"`, repo, its ID and confirmation. Lessons live under `DS_WORKERS_HOME/lessons` separately from run logs. Set `DS_WORKERS_LESSONS=off` on the owning process to turn off reading and writing the library. The ordinary run record and retrospective still exist.

## Verify the same integration revision

Direct reviews under `requireReview` still cover each author's change. The separate final gate evaluates the actual merged version. When required, follow these steps.

1. Use `integrate`, resolve conflicts and inspect the committed result. Ensure any requested integration verification passes.
2. Submit `{"runId":"RUN","action":"audit","engine":"codex"}` to `acceptance`. This dispatches a billable reviewer through an authorized local engine. Use `wait` and `result` to read its evidence. Each current final reviewer must approve.
3. Run `acceptance` with `action: "check"` and two distinct trusted commands. Local CI and smoke tests run against the same commit in independent clean, detached worktrees. Each must exit successfully and leave its Git snapshot untouched. The check environment includes `DS_WORKERS_ACCEPT_HEAD` and `DS_WORKERS_ACCEPT_PHASE`. Prepare dependencies within each check as necessary.

```json
{"runId":"RUN","action":"check","ci":"deno task check","smoke":"deno test -A --no-config test/host-parity.ts"}
```

These example commands apply to this project. Commands run with host permissions. Review all code and commands first. Git does not isolate system resources, and a passing command alone does not prove adequate coverage.

If the exact integration revision already exists on GitHub, replace `ci` with `"github":{"repository":"owner/repo","workflow":"ci.yml","runId":12345}`. The local [GitHub CLI](https://cli.github.com/manual/gh_api) checks the Actions run ID, origin, repository, source repository, workflow path, commit and completion result. No implicit push or remote workflow trigger occurs.

4. Read `acceptance` with `action: "status"` and inspect `head`, `missing`, `stale` and `ready`. Preview `land` with `dryRun: true` before writing. An author retry invalidates prior evidence even if its Git object is unchanged. Repeating the final audit invalidates earlier checks. Resolve concurrent workspace edits by preserving them and validating a fresh integration. A single-task landing cannot bypass required acceptance.

The feedback and retrospective design draws on [Agent Team Playbook](https://github.com/ChongCyrus/agent-team-playbook). The implementation runs in the shared Rust and MCP components without an extra runtime dependency or changes to project instruction files.
