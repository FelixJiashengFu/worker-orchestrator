<div align="center">

<img src="server/mobile/icon-192.png" width="58" height="58" alt="">

<h1>Worker Orchestrator</h1>

<p><strong>A local AI workspace for project chats, model comparisons and 15 coding assistants.</strong></p>

<p><a href="README.md">简体中文</a> · <a href="#downloads"><strong>Download v0.20.0</strong></a> · <a href="#quick-start">Quick start</a> · <a href="#phone-pairing">Mobile</a> · <a href="#coding-agents">Agents</a></p>

<p align="center"><a href="https://github.com/FelixJiashengFu/worker-orchestrator#start-of-content" title="Open the repository and select Star at the top right"><img src=".github/star.svg" width="192" height="36" alt="Star on GitHub · worker-orchestrator"></a></p>

<p><a href="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/ci.yml"><img src="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/ci.yml/badge.svg?branch=main" alt="Core tests"></a> <a href="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/desktop.yml"><img src="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/desktop.yml/badge.svg?branch=main" alt="Desktop builds"></a> <a href="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/mobile.yml"><img src="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/mobile.yml/badge.svg?branch=main" alt="Mobile builds"></a></p>

</div>

**v0.20.0 · [Download the offline scheduling lab][dl-lab]**　Compare two schedules with identical priorities and worker limits. No login or model required. The lab has a Chinese interface. [See the example](#scheduling-and-retries)

![A project chat beside an editable summary. The interface is in Chinese and the conversation uses sample spectroscopy notes.](docs/images/assistant-canvas.png)

**The desktop app runs independently of Alma.** Share documents and instructions across chats in a personal project without Git. Link a repository to delegate implementation and review. Each local worker gets a separate Git worktree, so you can inspect the patch and test results before applying it.

## Downloads

| Desktop build | After extracting, run |
| --- | --- |
| **macOS** · [Apple silicon][dl-mac] · [Intel][dl-intel] | `Worker Orchestrator.app` |
| **Windows** · [x64][dl-win] · [ARM64][dl-winarm] | `Open Worker Orchestrator.cmd` |
| **Linux** (glibc) · [x64][dl-linux] · [ARM64][dl-linuxarm] | `./open-orchestrator` |

Desktop bundles include Deno and a local inference engine. First launch does not download a model or call a paid service. The Apple silicon build needs macOS 13.3+ and the Intel build needs macOS 13+. Both use ad hoc signatures and lack Apple notarization.

[All release files](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.20.0) · [Setup and migration](docs/desktop.md) · [SHA-256 checksums][dl-hashes] · [Verify a download](docs/desktop.md#核对下载文件) · [Source ZIP][dl-source] · [Feature coverage](docs/coverage.md)

[Projects](docs/projects.md) · [Models and tools](docs/assistant.md) · [Workflow](#workflow) · [Worker panel](#worker-panel) · [Research workbench](#research-workbench) · [Release verification](#release-verification)

## Quick start

### First launch

The interface is in Chinese. The labels below match the buttons in the app.

1. **Choose a model.** In **模型与连接** (Models), select Qwen3 0.6B (about 640 MB) or Qwen3 4B Instruct (about 2.5 GB). Confirm the download, start the model and click **开始对话** once it is ready. You can also [connect Ollama, LM Studio or a cloud API](docs/assistant.md#选一个模型).
2. **Create a project.** Select **项目 → 新建项目** and name it “Spectroscopy review.” Keep the local-only option. Under **项目知识 → 粘贴文本**, save the sample record below as “Sample A” and leave the option to reference it enabled.
3. **Check the source.** Ask the sample question in the project. Click the send arrow to review the model, document excerpts and conversation history before confirming the request.

> **Sample record** — Sample A was measured at 400 MHz using CDCl3 as the solvent and TMS as the reference. Peak positions and integrals have not been recorded.
>
> **Try asking** — Turn the experimental conditions for sample A into a review checklist. What is still missing for a structural assignment? Cite only the project record.

**Reuse the answer in another thread.** In a wide window, click **在侧边编辑回复** to edit the summary, then **保存版本** to save a version. In the artifact's top-right menu, choose **更多产物操作 → 加入项目知识**. Check the text and save it. Start another chat in the project to see the summary in the next message preview.

| Goal | Where to start |
| --- | --- |
| Compare answers | Select **并排对比** in the model picker. Choose 2–4 models. Each gets a separate request and may incur a charge. |
| Organize work | Set [project instructions and memory](docs/projects.md), save prompts, track tasks on a board and record decisions. |
| Add tools | Open **自定义** to manage roles, groups, skills and [MCP servers](docs/assistant.md#连接-mcp). Review the arguments before approving each tool call. |
| Find a past answer | Search **所有对话** with `model:name`, `is:saved` or `before:2026-12-31`. You can [branch, import and back up conversations](docs/assistant.md#搜索备份和迁移). |
| Edit an artifact | Open a code block as an artifact, preview a table or chart, and save or restore versions. Chat supports equations and chemical formulas. |
| Read source material | Browse public pages in an isolated browser or [import documents](docs/projects.md#文件与预览). Mac builds use PDFKit and support Chinese and English OCR. |

<details>
<summary>Project page, model comparison and dark mode</summary>

These are screenshots of the running app using a local test service and sample data.

![Project chat with instructions, memory and files in the right panel](docs/images/assistant-project.png)
![Two model responses to the same question and evidence](docs/images/assistant-compare.png)
![Recent conversations and model selection in dark mode](docs/images/assistant-dark.png)

</details>

**Data and costs.** Chats and project data live in `~/.deepseek-harness/` by default. Set `DS_WORKERS_HOME` to use another directory. External providers receive the content you approve and may charge for requests. Passphrase protection covers manually saved model keys. Keep chat files, attachments and exported backups private.

### Run from source

Extract the [full source ZIP][dl-source] and install [Deno 2.7+](https://deno.com/). In the directory containing `deno.json`, run the following command. The source package includes prebuilt Wasm.

```sh
deno task app
```

The source package omits the inference binary. Connect a running provider or set `WO_LLAMA_SERVER` to the absolute path of a local `llama-server` executable. Use `deno task app --browser` to open the assistant in your default browser. See [other commands](#connections-and-development).

## Phone pairing

[Android preview APK][dl-android] · [Mobile web app][dl-mobile] · [iOS source project][dl-ios] · [iOS Simulator build][dl-simulator]

1. On your computer, open **连接其他设备 → 离线配对**. Paste the invitation into the phone client, tap **请求配对** and paste the response back on your computer.
2. Match the six digits on both screens. The default shares titles and progress only. Grant access to messages, replies or new conversations in a specific project on your computer.
3. Keep both clients open on networks that can reach each other. You can follow several computers, share a selected terminal, browser page or screen, and disconnect at any time.

**iPhone and iPad** users can open the web app or sign the source project in Xcode. The simulator build runs only on an Apple silicon Mac. Android uses a preview signing key. There is no hosted relay, system-wide keyboard or mouse control, or always-on push service. [Pairing, QR codes and network settings](docs/mobile.md)

<details>
<summary>Mobile project chat and the desktop activity feed</summary>

<img src="docs/images/assistant-phone.png" width="318" alt="Reviewing the sample checklist and preparing a reply on a phone">

![Today's feed of worker requests, pending tools and unread answers](docs/images/assistant-today.png)

</details>

## Coding agents

The assistant that assigns a task is the **host**. The assistants it calls are **workers**. The same tool can play either role. For example, Codex can ask Qoder to implement a change and another agent to review it. Dispatch needs Git 2.38+, a repository with an initial commit, and access to the selected CLIs and providers.

| Host and worker IDs | How to connect |
| --- | --- |
| [Codex](docs/installation.md#codex)<br>`codex` | Use the [marketplace commands](#install-or-upgrade-in-codex) below. |
| [Claude Code](docs/installation.md#claude-code)<br>`claude`, `claude-acp` | Install the plugin or [configure MCP in your project](docs/hosts.md#宿主与工人对照). |
| [Qoder](docs/installation.md#qoder)<br>`qoder`, `qoder-acp` | Extract the [Qoder plugin][dl-qoder] and run `qoder plugins install .` in that directory. |
| [Step Code](docs/installation.md#step-code)<br>`stepfun`, `stepfun-acp` | Import the [Step Code ZIP][dl-step] or generate TOML. |
| [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh)<br>`dsh`, `dsh-acp` | Add this repository in the desktop plugin manager or download the [DSH package][dl-dsh]. |
| [Antigravity](docs/installation.md#antigravity)<br>`antigravity`, `antigravity-acp` | Install from the extracted [source directory][dl-source]. |

The [full host list](docs/hosts.md) also covers OpenCode, Muse, Gemini, Kimi, ZCode, Cursor, Devin CLI, MiniMax Code and Grok. Choose one method per host to avoid registering `harness` twice.

### Install or upgrade in Codex

For a first install, run these commands in PowerShell or Bash.

```sh
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

For an existing installation, run `codex plugin marketplace upgrade deepseek-harness`, check the path with `codex mcp get harness` and start a new session. [Upgrade guide](docs/installation.md#更新与验收)

### Check the connection and preview a task

Run the following commands from the source root. The check prints the Step Code configuration, starts a temporary MCP server and runs the planner. It leaves client settings unchanged, makes no model calls and does not check account quotas.

```sh
deno task host --list
deno task host stepfun --check
```

Look for `routes: 25` and two waves, `edit` followed by `audit`. The 15 assistants expose 25 local worker entries because some support both CLI and ACP.

Try this prompt in your host. The host itself may use credits.

> Use only the harness engines and plan tools. Check whether stepfun and antigravity-acp are available. Plan an edit task for stepfun to add a one-sentence description to README.md and an audit task for antigravity-acp that depends on edit. Show the execution order without dispatching workers or changing files.

[Expected plan](examples/stepfun-plan.json) · [Qoder example](examples/qoder-plan.json) · [Six skills and prompts](docs/skills.md)

<a id="workflow-tree"></a>

## Workflow

In this [CSV parser example](examples/csv-plan.json), `"a,b"` should count as one field. Muse finds the smallest failing input while Codex checks the callers. The implementation waits for both reports. Muse then reviews the actual diff.

<a href="docs/images/workflow-tree.en.svg">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/workflow-compact.svg">
    <img src="docs/images/workflow-tree.en.svg" alt="Two investigations feed a patch and a review. The dashed arrow shows a deliberate retry. The integrated commit goes through acceptance before preview and application.">
  </picture>
</a>

Pass the [CSV plan](examples/csv-plan.json) to the MCP `plan` tool. Expect three waves, `[["edge","contract"],["patch"],["audit"]]`. The coordinator requests integration, acceptance and landing separately once the tasks finish.

| Check | What must happen |
| --- | --- |
| `requireReview` | Every direct reviewer approves the author's current patch. Retrying the author invalidates the old approval. |
| `requireAcceptance` | The independent audit, CI results and runtime checks all refer to the same integrated commit. |
| `land` | Preview with `dryRun: true`. Applying the changes leaves them uncommitted in your checkout. |

**Check permissions and budget before dispatch.** The default snapshot includes uncommitted edits. Providers may receive code, prompts and upstream reports. Worktrees do not isolate operating system permissions. Only run commands you trust.

[Dispatch guide](docs/collaboration.md#用同一份计划派工) · [Risk and acceptance](docs/workflow.en.md) · [Review and retry rules](docs/collaboration.md#怎样避免用旧结果放行)

## Scheduling and retries

**Preview before dispatch.** Open the [standalone HTML lab][dl-lab] or `Schedule-Lab.html` in a desktop package. From source, run `deno task schedule:lab` and open `dist/worker-schedule.html`. It runs the plugin's Rust/Wasm core offline. Change task weights and worker limits, edit the graph as JSON or export the results.

![Two schedules for the same tasks. The default finishes at 11 relative units and balanced finishes at 9.](docs/images/schedule-lab-020.png)

Pass the [example](examples/weighted-plan.json) to `plan`. The default `critical` strategy starts the benchmark first. Add only `"scheduling": "balanced"` at the top level. Codex now checks the interface first so Muse can edit while Codex runs the benchmark. The projected finish moves from **11 to 9 relative work units**. Actual duration depends on the models and competing runs.

- Task `weight` defaults to 1. Balanced compares up to four orders within each priority level and switches only for a shorter forecast. Set `timeline: true` to see the intervals and peak concurrency. See `optimization.lowerBound` for the projected lower bound.
- Use `insights` to preview a different strategy without changing an active run. For execution, set `scheduling` on `dispatch` and omit `timeline`. After an upstream retry, inspect `schedule.stale`, refresh affected tasks in dependency order and retry blocked consumers. A new attempt invalidates old inputs even at the same commit.
- If a dispatch record cannot be saved, the new batch will not start. Existing workers can continue. Check disk space and write permissions before retrying.
- The default `adaptive` mode staggers writes to overlapping files. Set `dependsOn` to pass changes downstream. High-risk changes require final acceptance.
- Within a service or Hub, ready runs take turns using free slots. Each run respects priorities, dependency chains and engine limits. [Example](examples/adaptive.json) · [Offline measurements](docs/performance.md)
- To review up to three new results at a time, call `wait` with `runId`, `mode: "any"`, `format: "review"` and `batchSize: 3`. For large patches, use `maxDiffChars: 0` to see checks first and `result` to locate the full diff.
- After two matching failures, supply `recovery.evidence` and `recovery.change` or explicitly select another authorized engine or model. Use `retrospective` for timing and retries and `lessons` for local project history.

## Worker panel

The panel opens automatically after dispatch by default. You can also open it with `deno task panel --window`. Select **需要处理** to see failed, timed-out or blocked tasks. Press `/` to search and `Esc` to clear filters. Usage coverage counts the attempts that reported tokens.

![Worker panel showing two active tasks, two waiting tasks and one failed check using sample data](docs/images/worker-panel-016.png)

**Filters only change the view.** Stop-all and cleanup affect the entire run. Stopping preserves edits. Add feedback or [change the model and effort](docs/reference.md#调整下一次执行) before retrying. Cleanup asks for confirmation when a run contains unapplied work.

<details>
<summary>Separate windows, reminders, history and acceptance metrics</summary>

Use **弹出独立窗口** to open an app window in Chrome, Edge, Brave, Chromium or Vivaldi. Other browsers open a tab. Enable **以后都用独立窗口打开** to remember your choice and **完成时提醒我** for completion notifications. The same panel is available in the Antigravity sidebar.

Closing the tab leaves workers running. Exiting the service can interrupt tasks it started. Open the panel from the launcher or a connected host to retry or clean up work. Active runs appear first, with eight runs per group and up to 24 tasks per page.

![A replay showing one retried task out of two, a 50% retry rate and three passing acceptance checks](docs/images/acceptance-panel.png)

Select a run in **复盘与验收** to see risk, retries and checks for the integrated commit. The screenshot uses a historical test fixture. These timings do not measure model speed.

</details>

## Session Bot

Open **会话 Bot** on the panel or run `deno task bot`. Use `/active dsh` to find workers, `/attention` to triage failures or `/archive` to find retained history. Queries stay local.

With the `bot` MCP tool, preview `/stop RUN/TASK` or `/retry RUN/TASK feedback` first. After the operator approves, repeat the command from the same client with `confirm` set to the single-use preview token within 60 seconds. Retries can use credits.

[Command reference](docs/session-bot.md) · [Inbox and herdr](docs/agent-inbox.md) · [Window settings and reminders](docs/reference.md#独立窗口与提醒)

<a id="a-real-run"></a>

## Workflows

| Task template | Division of work |
| --- | --- |
| [`jury`](docs/recipes.md) · Compare fixes | Compare proposals, choose an implementer and request independent review. |
| [`research`](docs/research.en.md) · Run a study | Survey evidence, register a protocol, measure paired outcomes, review and write. |
| [`replicate`](docs/recipes.md#换成复算任务) · Verify a result | Compute independently, compare methods and units, and report discrepancies. |
| [`specialists`](docs/recipes.md#按专长拆分) · Debug across modules | Divide the investigation by specialty and assign one worker to write the patch. |

In a [live calibration run](docs/live-calibration.md), Codex and Muse independently fit the same synthetic absorbance data. The first Codex request failed. After a retry both estimates were 7.62755102 mg/L, verified locally against the exact fraction 1495/196 mg/L. The [54.3-second timeline](docs/images/calibration-timeline.svg) includes the retry gap.

## Research workbench

Run `deno task studio --open` or `deno task studio:window` for a separate window. Keep the control URL private. To try a [synthetic experiment](examples/paired.json) without calling a model, run this command from the repository root.

```sh
deno task study:demo
```

Of six paired measurements, five improved and one regressed. Mean runtime fell from 15 seconds to 12 seconds.

<details>
<summary>Paired analysis, mathematical review and manuscript export</summary>

![A paired comparison of six synthetic timing measurements](docs/images/paired-workbench.png)

The [research workbench](docs/research.en.md) supports proposal previews, 1–3 experimental rounds and comparisons of up to three candidates. Check for missing or stale evidence before exporting the reviewed draft, data and local reproduction archive.

![The mathematical workbench in proof and lemma mode, with an example involving the sum of odd numbers](docs/images/math-workbench.png)

[Mathematics](docs/mathematics.md) has six modes and requires Node.js 22.19+ on the 22.x line or Node.js 24+. Running member turns also requires a signed-in Codex CLI. Assess calculations, reviewer agreement and formal proofs separately.

[Offline evidence example](examples/research-evidence.json) · [Paired experiments](docs/experiments.md)

</details>

## Connections and development

| From the source root | Purpose |
| --- | --- |
| `deno task app` | Open the standalone assistant. |
| `deno task projects` | Open the project directory in worker mode. |
| `deno task inbox` | Read worker conversations and pending questions. |
| `deno task inbox:herdr` | Observe a running local herdr-core instance. |
| `deno task hub` | Start a shared service before opening additional sessions. |
| `deno task check`, `deno task lint`, `deno task test` | Check types, lint and run integration tests. |
| `deno task calibration` | Use Python 3 to run eight offline [checker cases](examples/check-calibration.py). |

The orchestrator exposes [25 core MCP tools](docs/reference.md#工具) and supports [12 local CLIs](docs/engines.md) and [13 ACP presets](docs/bridge.en.md). Use `sessions` for local history. The `quota` tool can contact signed-in providers. A result of `unknown` means no reliable reading was available. Cursor Cloud and Devin cloud sessions require explicit authorization and may incur charges.

<details>
<summary>Architecture and native Rust CLI examples</summary>

![Hosts connect to Deno over MCP. Rust and Wasm handle scheduling and acceptance. Deno manages adapters, Git worktrees and the panel.](docs/images/orchestration.svg)

Run these Bash commands from the repository root without a model account. The first build may download Cargo dependencies.

```sh
cargo build --locked
cd examples
cli=../target/debug/worker-orchestrator
"$cli" plan < csv-plan.json
"$cli" compose < compose.json | "$cli" plan
"$cli" compare < paired.json
```

The native `plan` command reports checks inferred from risk. The MCP plugin also applies explicit `requireAcceptance` and `strictScope` settings. Check the plugin's `risk` and `warnings` fields for the effective requirements.

[Engine registry](server/engines.ts) · [Rust source](src/) · [Panel builds and browser tests](panel-ui/README.md)

</details>

## Release verification

[Release notes and checksums](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.20.0) · [Compare v0.19.0 with v0.20.0](https://github.com/FelixJiashengFu/worker-orchestrator/compare/v0.19.0...v0.20.0) · [Changelog](CHANGELOG.md)

| Check | What to verify |
| --- | --- |
| [Rust and Wasm](https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/ci.yml) | Run `cargo test --locked` for native checks and `deno task test` for dispatch, review and failure recovery. Rebuild the bundled core with `deno task wasm` after Rust changes. |
| [Offline scheduling](docs/performance.md) | `deno task scale` includes a 1,024-task forecast. It measures planning overhead. Actual worker durations are separate. |
| [Desktop packages](https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/desktop.yml) | Startup checks load the packaged Wasm, compare the lab binary and exercise both scheduling modes. The main CI workflow handles the Windows and Linux x64 builds. |
| [Mobile clients](https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/mobile.yml) | Launch checks run in Android and iPhone simulators. Physical phones, cross-carrier pairing and paid provider availability require separate checks. |

The Apple silicon Qwen3 project tests were performed for v0.19.0. This release tests scheduling with offline workers in temporary Git repositories. Screenshots use sample data. [Detailed coverage](docs/coverage.md#如何复验)

<details>
<summary>Earlier live dispatch tests and provider access</summary>

In [v0.17.0](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.17.0), Codex → Antigravity and Qoder → DSH ran live tasks in disposable repositories. Qoder ACP reviewed Qoder CLI's changes in a separate worktree before integration and landing. Step Code 0.3.1 used a local mock model to test host calls, file edits and ACP responses. The live request returned `no active step plan subscription`. Check your subscription and model access if you see this message.

</details>

[Build and test](docs/reference.md#开发与测试) · [Connections](docs/bridge.en.md) · [Troubleshooting](docs/reference.md#排查问题) · [Design references](docs/references.md) · [MIT license](LICENSE)

[dl-mac]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-macos-arm64-0.20.0.zip
[dl-intel]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-macos-x64-0.20.0.zip
[dl-win]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-windows-x64-0.20.0.zip
[dl-winarm]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-windows-arm64-0.20.0.zip
[dl-linux]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-linux-x64-0.20.0.zip
[dl-linuxarm]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-linux-arm64-0.20.0.zip
[dl-android]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-android-preview-0.20.0.apk
[dl-ios]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-ios-source-0.20.0.zip
[dl-simulator]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-ios-simulator-arm64-0.20.0.zip
[dl-mobile]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-mobile-web-0.20.0.zip
[dl-source]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-0.20.0.zip
[dl-step]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-stepcode-0.20.0.zip
[dl-qoder]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-qoder-0.20.0.zip
[dl-dsh]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/dsh-parallel-workers-0.20.0.tgz
[dl-hashes]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/SHA256SUMS
[dl-lab]: https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-schedule-lab-0.20.0.html
