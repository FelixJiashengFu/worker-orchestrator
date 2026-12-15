# Worker Orchestrator

[中文](README.md) · [Setup](#quick-start) · [Workflow](#workflow) · [Worker panel](#worker-panel) · [Tool reference](docs/reference.md#工具) · [v0.11.0](CHANGELOG.md)

Worker Orchestrator coordinates coding agents in one Git project. Each local worker gets a separate worktree. Muse can look for a minimal failing input while Codex checks the API. The author waits for both reports before changing the parser, and a reviewer checks the resulting commit.

## Quick start

For a new Codex installation, you need Git 2.38+, [Deno 2](https://deno.com/) and read access to this repository. The plugin includes the Wasm module. Run each command in PowerShell or Bash.

```sh
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

[Upgrade an existing installation](docs/installation.md#更新与验收) · [Claude Code](docs/installation.md#claude-code) · [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh) · [Antigravity](docs/installation.md#antigravity) · [OpenCode](docs/installation.md#opencode)

Open a new session in the plugin repository. Try the [offline plan](examples/csv-plan.json) before connecting a worker account. This step makes no model calls.

> Read examples/csv-plan.json and pass the JSON unchanged to the harness plan tool. Which tasks run in parallel? Which task needs both reports? What evidence is required before landing? Do not dispatch any workers.

<a id="workflow-tree"></a>

## Workflow

The parser should treat `"a,b"` as a single field. In this example, `edge` and `contract` start together, `patch` waits for both, and `audit` reviews the actual diff. The dashed arrow shows an explicit retry.

<a href="docs/images/workflow-tree.en.svg">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/workflow-compact.svg">
    <img src="docs/images/workflow-tree.en.svg" alt="Two investigations feed a patch and a review. The integrated commit must pass an independent audit, CI and runtime checks before preview and application.">
  </picture>
</a>

[Full-size diagram](docs/images/workflow-tree.en.svg) · [Complete plan](examples/csv-plan.json) · [Dispatch guide](docs/collaboration.md#用同一份计划派工)

This example enables two checks. The three waves returned by `plan` cover research, implementation and patch review. The coordinator then requests integration, final acceptance and landing separately.

| Setting | Scope | What must pass |
|---|---|---|
| `requireReview` | The author's current patch | Every direct reviewer must approve it. Retrying the author invalidates the approval. |
| `requireAcceptance` | The integrated commit | The independent audit, CI and runtime checks must all have current evidence for the same commit. |

Before calling `dispatch`, use `engines` to check the local tools and confirm provider access, budget and data permissions. The default snapshot includes uncommitted edits. Providers may receive code, prompts and upstream reports. Worktrees do not isolate operating system permissions. Run only trusted checks.

## Scheduling and retries

- **Schedule work.** The default `adaptive` mode staggers writers whose file scopes overlap. Set `dependsOn` to pass changes downstream. High-risk changes automatically require final acceptance. Try the [permissions example](examples/adaptive.json).
- **Review results as they arrive.** Pass the `runId` with `mode: "any"`, `format: "review"` and `batchSize: 3` to `wait` to collect up to three new results at a time. For large patches, set `maxDiffChars: 0` to read checks first. Use `result` to locate the full diff.
- **Recover from repeated failures.** After two matching failures on one task, supply new evidence in `recovery.evidence` and a testable adjustment in `recovery.change`. You can also explicitly select another authorized engine or model.
- **Apply and learn.** Once the checks pass, preview with `land` and `dryRun: true`. Applying the diff leaves it uncommitted. Use `retrospective` for timings and retries, and `lessons` for local project history. Plans include manual notes only on request.

[Risk and acceptance guide](docs/workflow.en.md) · [Review and retry rules](docs/collaboration.md#怎样避免用旧结果放行) · [Templates](docs/recipes.md)

## Worker panel

Open the local address returned by `dispatch`. Select a run in the review and acceptance section (复盘与验收) to see risk factors, the retry rate, verified fixes and checks for the integrated commit. Closing the page leaves workers running.

<details>
<summary>View the 0.11.0 panel and interpret its metrics</summary>

![An offline replay shows one retried task out of two, one verified recovery and three passing checks.](docs/images/acceptance-panel.png)

This screenshot replays a local test fixture. The `fix` task passed on its third attempt. The auditor finished on the first attempt. One of the two tasks needed a retry, giving a 50% retry rate. These timings do not measure model speed.

</details>

[Change settings for the next attempt](docs/reference.md#调整下一次执行) · [Panel development](panel-ui/README.md)

<a id="a-real-run"></a>

## Workflows

| Goal | Template | Division of work |
|---|---|---|
| Compare fixes | [`jury`](docs/recipes.md) | Compare proposals, select one implementer and get an independent review. |
| Verify a calculation | [`replicate`](docs/recipes.md#换成复算任务) | Compute independently and compare methods, units and discrepancies. Return reports only. |
| Investigate several modules | [`specialists`](docs/recipes.md#按专长拆分) | Split the investigation by specialty. One worker writes the patch. |

In a [real calibration run](docs/live-calibration.md), Codex and Muse fit the same synthetic absorbance data independently. The first Codex request failed, so the checker had to wait for a retry. Both estimates were 7.62755102 mg/L. A local Python program verified them against the exact fraction 1495/196 mg/L. The [54.3-second timeline](docs/images/calibration-timeline.svg) includes the retry gap.

## Connections and development

Five hosts share [20 MCP tools](docs/reference.md#工具). Choose from [nine local CLIs](docs/engines.md), [ten ACP presets](docs/bridge.en.md), Cursor Cloud and Devin. Cloud work requires explicit authorization and can incur fees.

- Use `sessions` to find local work. The `quota` tool can contact signed-in providers. A result of `unknown` means no reliable measurement was available.
- To share runs across windows, start `deno task hub` in the plugin directory before opening new sessions. Hub and cloud sessions need Deno 2.7+. Try the [offline ACP plan](examples/acp-plan.json).
- Run `deno task calibration` in the repository root with Deno and Python 3 to test the [checker](examples/check-calibration.py) on eight offline cases.

<details>
<summary>Architecture and native CLI examples</summary>

![Five hosts connect to Deno over MCP. Rust policy runs as Wasm. Deno manages worker adapters, Git worktrees and the local panel.](docs/images/orchestration.svg)

The [native Rust CLI](src/main.rs) needs no model account. Run these commands in Bash at the repository root. The first build may download Cargo dependencies.

```sh
cargo build --locked
cd examples
cli=../target/debug/worker-orchestrator
"$cli" plan < csv-plan.json
"$cli" compose < compose.json | "$cli" plan
"$cli" compare < paired.json
```

The native `plan` command reports checks inferred from risk alone. The MCP plugin also applies explicit `requireAcceptance` and `strictScope` settings. Use the plugin’s `risk` and `warnings` fields to verify the CSV example’s effective requirements.

[Engine registry](server/engines.ts) · [Build and test](docs/reference.md#开发与测试) · [Windows and Ubuntu CI](.github/workflows/ci.yml)

</details>

[Connections](docs/bridge.en.md) · [Five skills](docs/skills.md) · [Troubleshooting](docs/reference.md#排查问题) · [Paired experiments](docs/experiments.md) · [Design references](docs/references.md) · [MIT license](LICENSE)
