# Worker Orchestrator

[中文](README.md) · [Setup](#quick-start) · [Workflow](#workflow) · [Worker panel](#worker-panel) · [Tool reference](docs/reference.md#工具) · [v0.17.0](CHANGELOG.md)

Worker Orchestrator coordinates coding and research in a local workbench. Start with a question, a paired dataset or an existing Git project. Local workers use separate worktrees and reviews are tied to specific revisions and attempts.

## Quick start

[Choose a host and a worker](docs/hosts.md) or run `deno task host --list` from this checkout. Step Code, Qoder and Antigravity can each dispatch tasks and run as workers. Use `deno task host stepfun --check` to generate local settings and verify the stdio server without calling a model. Preview the [Step Code edit and Antigravity review](examples/stepfun-plan.json) with `plan`.

For Qoder, run `qoder plugins install .` in this checkout and start a fresh session. Sign in with `qoder login` to run `qoder` or `qoder-acp` workers. Preview the [edit and review example](examples/qoder-plan.json) with `plan` before dispatching.

For a new Codex installation, you need Git 2.38+, [Deno 2](https://deno.com/) and read access to this repository. The plugin includes the Wasm module. Run each command in PowerShell or Bash.

```sh
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

[Upgrade an existing installation](docs/installation.md#更新与验收) · [Qoder](docs/installation.md#qoder) · [Claude Code](docs/installation.md#claude-code) · [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh) · [Antigravity](docs/installation.md#antigravity) · [OpenCode](docs/installation.md#opencode)

Open a new session in the plugin repository. Try the [offline plan](examples/csv-plan.json) before connecting a worker account. This step makes no model calls.

> Read examples/csv-plan.json and pass the JSON unchanged to the harness plan tool. Which tasks run in parallel? Which task needs both reports? What evidence is required before landing? Do not dispatch any workers.

## Research workbench

Ask the plugin to open the research workbench without starting workers, or run `deno task studio --open` from the repository root. Use `deno task studio:window` for a window of its own, without tabs or an address bar. Keep the private loopback link to yourself. The interface is in Chinese. The [English guide](docs/research.en.md) maps the controls and includes tool examples.

| Area | What you can do |
|---|---|
| Study design | Preview a proposal or up to three experimental rounds using papers, code and datasets. |
| Mathematics | Work with problems, lemmas, independent reviewers and voting. Attach a specific proof to a study. Requires Node 22.19+ on 22.x or Node 24+. |
| Paired analysis | Paste a table or import CSV/TSV, compare up to three candidates, and inspect individual changes. |
| Runs and manuscripts | Check for missing or stale evidence and export the reviewed draft, measurements and local reproduction archive. |

![The workbench compares six synthetic timing pairs. Five improved and one regressed.](docs/images/paired-workbench.png)

Run `deno task study:demo` to reproduce the three-second mean improvement in this [synthetic example](examples/paired.json). This comparison makes no model calls. [Mathematics](docs/mathematics.md) starts with zero member turns.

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

- **Share worker slots.** Within one service or Hub, ready runs take turns when a slot opens. Each run retains its own priorities, critical path and engine limits. A large group of overlapping writers leaves independent scopes available. See the [offline measurements](docs/performance.md).
- **Schedule work.** The default `adaptive` mode staggers writers whose file scopes overlap. Set `dependsOn` to pass changes downstream. High-risk changes automatically require final acceptance. Try the [permissions example](examples/adaptive.json).
- **Review results as they arrive.** Pass the `runId` with `mode: "any"`, `format: "review"` and `batchSize: 3` to `wait` to collect up to three new results at a time. For large patches, set `maxDiffChars: 0` to read checks first. Use `result` to locate the full diff.
- **Recover from repeated failures.** After two matching failures on one task, supply new evidence in `recovery.evidence` and a testable adjustment in `recovery.change`. You can also explicitly select another authorized engine or model.
- **Apply and learn.** Once the checks pass, preview with `land` and `dryRun: true`. Applying the diff leaves it uncommitted. Use `retrospective` for timings and retries, and `lessons` for local project history. Plans include manual notes only on request.

[Risk and acceptance guide](docs/workflow.en.md) · [Review and retry rules](docs/collaboration.md#怎样避免用旧结果放行) · [Templates](docs/recipes.md)

## Worker panel

The panel opens on its own after `dispatch`. Each run says how far it has come and what to do next. A task that stopped says why, for example a missing sign-in, a spent quota or a failed check, and how to continue. The panel is in Chinese, and `status` gives the assistant the same information in English.

Select a status count to filter the board. Press `/` to search the current group by project, task, engine or model. Press `Esc` in the search box to clear filters. Active runs come first, with eight runs per group and up to 24 tasks per page. Usage coverage shows how many attempts reported tokens.

![Offline panel fixture with two working tasks, two waiting and one failed check. Three of four attempts reported usage.](docs/images/worker-panel-016.png)

The screenshot uses synthetic data. Stop-all and cleanup affect the entire run, including tasks hidden by the filter.

Use the pop-out button (弹出独立窗口) to move the panel into a window of its own, without tabs or an address bar. The checkbox next to it (以后都用独立窗口打开) makes that the default. This needs Chrome, Edge, Brave, Chromium or Vivaldi. Otherwise the panel stays in a normal tab. The reminder button (完成时提醒我) sends a system notification when work finishes or needs you.

In Antigravity the same panel also opens in the sidebar (调度与工人).

Stop one task or the whole run from the panel (停止, 全部停止). Edits are kept. Retry a failed task (重试) with a sentence on what to change. Clear a finished run (清理) once you no longer need it. The panel asks first when some of its work has not landed. A panel opened by typing its address cannot retry or clear and copies the request for your assistant instead.

Select a run in the review and acceptance section (复盘与验收) to see risk factors, the retry rate, verified fixes and checks for the integrated commit. Closing the page leaves workers running.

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
| Run a study | [`research`](docs/research.en.md) | Survey evidence, register a protocol, measure paired outcomes, review and write a manuscript. |
| Verify a calculation | [`replicate`](docs/recipes.md#换成复算任务) | Compute independently and compare methods, units and discrepancies. Return reports only. |
| Investigate several modules | [`specialists`](docs/recipes.md#按专长拆分) | Split the investigation by specialty. One worker writes the patch. |

In a [real calibration run](docs/live-calibration.md), Codex and Muse fit the same synthetic absorbance data independently. The first Codex request failed, so the checker had to wait for a retry. Both estimates were 7.62755102 mg/L. A local Python program verified them against the exact fraction 1495/196 mg/L. The [54.3-second timeline](docs/images/calibration-timeline.svg) includes the retry gap.

## Connections and development

[15 local hosts](docs/hosts.md) share [23 core MCP tools](docs/reference.md#工具). Choose from [twelve local CLIs](docs/engines.md), [thirteen ACP presets](docs/bridge.en.md), Cursor Cloud and Devin. Cloud work requires explicit authorization and can incur fees.

- Use `sessions` to find local work. The `quota` tool can contact signed-in providers. A result of `unknown` means no reliable measurement was available.
- To share runs across windows, start `deno task hub` in the plugin directory before opening new sessions. Hub and cloud sessions need Deno 2.7+. Try the [offline ACP plan](examples/acp-plan.json).
- Run `deno task calibration` in the repository root with Deno and Python 3 to test the [checker](examples/check-calibration.py) on eight offline cases.

<details>
<summary>Architecture and native CLI examples</summary>

![Hosts connect to Deno over MCP. Rust policy runs as Wasm. Deno manages worker adapters, Git worktrees and the local panel.](docs/images/orchestration.svg)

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

[Connections](docs/bridge.en.md) · [Six skills](docs/skills.md) · [Troubleshooting](docs/reference.md#排查问题) · [Paired experiments](docs/experiments.md) · [Design references](docs/references.md) · [MIT license](LICENSE)
