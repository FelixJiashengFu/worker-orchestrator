<h1 align="center">
  <img src="docs/images/orchestration.svg" width="1200" alt="Worker Orchestrator · 调度与工人">
</h1>

<p align="center">
  <a href="README.md">中文</a> · <a href="#quick-start">Setup</a> · <a href="#workflow-tree">Diagram</a> · <a href="#a-real-run">Example</a> · <a href="CHANGELOG.md">v0.11.0</a>
</p>

**Worker Orchestrator** coordinates coding agents in separate Git worktrees. Ask Codex to patch a parser and Muse to challenge it with counterexamples. Reviewers inspect the actual commits. Retrying an author invalidates approvals for the previous attempt.

Five hosts share one MCP server with 20 tools. Rust handles scheduling, handoffs, approvals and statistics through a bundled Wasm module. Deno runs the CLI and ACP adapters, Git operations, optional multi-client Hub and local dashboard. See the [connection guide](docs/bridge.en.md) for quota checks, Windows setup and opt-in Cursor Cloud and Devin sessions.

## Adaptive workflow in 0.11.0

Try [an offline plan](examples/adaptive.json) with `plan`. Overlapping writers wait, and sensitive changes require a final code audit, CI and runtime checks against one integrated commit. Use `retrospective` to identify recurring failures and `lessons` to inspect project-specific experience. The [workflow guide](docs/workflow.en.md) explains the retry rules and the advisory compatibility option.

## Quick start

You can try the [offline ACP plan](examples/acp-plan.json) with `plan`, or ask for `sessions` to list local work. The `quota` tool checks signed-in providers without model turns. Run `deno task hub` before opening multiple clients to share live work. Cloud calls require explicit opt-in and can incur fees.

For Codex, install Git and [Deno 2](https://deno.com/) and make sure you have read access to this repository. Merging multiple upstream snapshots requires Git 2.38 or newer. The plugin needs no local Rust compiler.

```sh
codex plugin marketplace add \
  FelixJiashengFu/worker-orchestrator
codex plugin add \
  deepseek-harness@deepseek-harness
codex mcp get harness
```

Other hosts have [separate setup instructions](docs/installation.md) for DeepSeek Harness, Claude Code, Antigravity and OpenCode. Open a fresh session in your project, then try a planning request.

> Use harness-design to plan a CSV parser fix. Have Codex inspect the API while Muse looks for counterexamples. Then have Codex implement the fix and Muse review the diff. Use only compose and plan. Show dependencies, file ownership and acceptance criteria. Do not start workers.

[See the full example →](docs/collaboration.md)

> [!IMPORTANT]
> Check `engines`, account access, budget and data permissions before calling `dispatch`. Workers may send code, prompts and upstream reports to their providers. The default snapshot includes uncommitted edits. A Git worktree alone cannot enforce process isolation.

## Review work as it finishes

> After dispatch, use `wait` with `mode: "any"` and `format: "review"`. Read up to three new results per call. Fix failed dependencies first. Inspect full patches when previews are truncated and verify the changes before integration.

One call returns worker reports, scope violations, check results and patch previews. For large changes, set `maxDiffChars: 0` to triage checks first, then inspect the patch for each task.

## Workflow tree

Each task runs in a separate Git worktree. In this CSV parser example, Codex traces the API while Muse looks for an edge case. The patch task waits for **both reports**. Muse then reviews the actual commit.

![Parallel investigations feed a patch and an independent review. A rejected patch or failed integration test goes back to the author for an explicit retry. Passing changes can be previewed and applied.](docs/images/workflow-tree.en.svg)

This example enables `requireReview` and sets a trusted `verify` command. **Dashed paths show rework.** If review or testing fails, the orchestrator explicitly calls `retry`. A new author attempt invalidates the previous approval and needs a fresh review.

[Full size](docs/images/workflow-tree.en.svg) · [Task graph](docs/collaboration.md#先做离线规划) · [Retry rules](docs/collaboration.md#怎样避免用旧结果放行)

## A real run

We gave Codex and Muse the same synthetic absorbance data. Each estimated the original concentration independently. A local Python program then checked both reports against an exact rational result.

[![Replay of the local dashboard with two independent calculations and a downstream numerical check.](docs/images/calibration-panel.png)](docs/live-calibration.md)

| Worker | Method | Concentration |
|---|---|---:|
| Codex | Centered sums | 7.62755102 mg/L |
| Muse Ember 1.1 | Normal equations | 7.62755102 mg/L |
| Python | Exact fractions | 1495/196 mg/L |

The account rejected the first Codex model request. The checker stayed blocked until we retried with the CLI default and explicitly restarted the check. Codex did not report the model name. Both estimates were within 0.000001 mg/L of the reference.

<details>
<summary><b>See the 54.3-second timeline</b></summary>

![The first Codex call failed after 8.24 s. Its retry took 14.72 s after a 31.11 s gap. Muse ran for 15.57 s. Python checked both outputs in 127 ms.](docs/images/calibration-timeline.svg)

Dashed lines show waiting time. The dashboard's 0.7× is cumulative worker time divided by elapsed time, including the retry gap. This run demonstrates recovery and handoff. Use [paired experiments](docs/experiments.md) to compare quality, speed and cost.

</details>

To test the [checker](examples/check-calibration.py) offline with eight synthetic cases, run this in the repository root with Deno and Python 3 installed.

```sh
deno task calibration
```

[Reproduction notes](docs/live-calibration.md) include a separate opt-in test that calls real providers and can incur charges.

## Workflows

| Pattern | How work moves |
|---|---|
| `jury` | Compare proposals, implement one fix and require independent review. |
| `replicate` | Repeat a calculation independently, then compare units, methods and differences. |
| `specialists` | Split the investigation by specialty. One worker writes the patch. Review is optional. |

For parallel writers, set `files` and `dependsOn` per task. Set `strictScope` to reject recorded edits outside declared scopes. Enable `requireReview` for at least one direct review per changed task. All direct reviewers must approve the current revision. Set a trusted `verify` command for the combined result. Preview with `land` and `dryRun: true` before applying uncommitted changes.

Use `maxParallel` and `engineLimits` to control concurrency. The `maxTokens` threshold stops new launches using reported token counts. In-flight requests, missing usage and nested runs can exceed it.

## Developer resources

The [native Rust CLI](src/main.rs) also runs without a model account. These commands compile it, turn the [sample team](examples/compose.json) into a plan, and compare [synthetic paired outcomes](examples/paired.json). The first build may download Cargo dependencies.

```sh
cargo build --locked
cd examples
cli=../target/debug/worker-orchestrator
"$cli" compose < compose.json |
  "$cli" plan
"$cli" compare < paired.json
```

[Skills](skills/) · [MCP tools](docs/reference.md#工具) · [Engine registry](server/engines.ts) · [Design sources](docs/references.md) · [Build and test](docs/reference.md#开发与测试) · [MIT](LICENSE)
