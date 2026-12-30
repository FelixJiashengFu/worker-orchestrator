# Worker Orchestrator

[English](README.en.md) · [安装](#快速开始) · [工作流程](#工作流程) · [工人面板](#工人面板) · [工具手册](docs/reference.md) · [v0.17.0](CHANGELOG.md)

**调度与工人**把编程协作、科研任务和数学研究放在同一个本机工作台里。你可以从一个问题、一张数据表或现有 Git 项目开始。工人在独立工作树里执行任务，复核结果与实际提交和尝试次数对应。

[研究工作台](docs/research.md) · [数学研究](docs/mathematics.md) · [离线实验样例](examples/research-evidence.json) · [编程协作](#工作流程)

## 快速开始

[主控与工人对照表](docs/hosts.md)列出 15 种本地接入方式。Step Code、Qoder 和 Antigravity 均可发起任务，也能接收其他主控派发的任务。先在仓库根目录运行 `deno task host --list`。运行 `deno task host stepfun --check` 可生成 Step Code 配置，并在本地预演，不调用模型。

[Step Code 安装说明](docs/installation.md#step-code) · [Step Code 写入、Antigravity 复核样例](examples/stepfun-plan.json)

首次在 Codex 安装，准备好 Git 2.38+、[Deno 2](https://deno.com/) 和本仓库的读取权限。插件已包含 Wasm，无需安装 Rust。在 PowerShell 或 Bash 中逐行执行。

```sh
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

[升级已有插件](docs/installation.md#更新与验收) · [Qoder](docs/installation.md#qoder) · [Claude Code](docs/installation.md#claude-code) · [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh) · [Antigravity](docs/installation.md#antigravity) · [OpenCode](docs/installation.md#opencode)

在 Qoder 中当主控，可从仓库根目录运行 `qoder plugins install .`，然后新开会话。要让 Qoder 当工人，先运行 `qoder login`，再选择 `qoder` 或 `qoder-acp`。[写入与复核示例](examples/qoder-plan.json)可以交给 `plan` 离线预演。

在插件仓库打开一个新会话，先试一次[离线预演](examples/csv-plan.json)。这一步无需登录工人账号，也不会调用模型。

> 读取 examples/csv-plan.json，把原始 JSON 交给 harness 的 plan。告诉我哪些任务并行、谁要等两份报告，以及写回前需要哪些证据。不要派工。

## 研究工作台

向已加载插件的助手说「打开研究工作台，不启动模型」。也可以在仓库根目录运行 `deno task studio --open`。不喜欢浏览器标签页，可以说「用独立窗口打开研究工作台」，或运行 `deno task studio:window`。链接可以控制派工，请勿分享。数学功能另需 Node.js 22.19+（22.x）或 24+。

| 页面 | 可以直接做的事 |
|---|---|
| 研究设计 | 输入问题或已有假设，选择文献、代码和数据，预览开题或 1–3 轮实验 |
| 数学研究 | 管理题库、引理和证明，查看独立复核和投票记录，把指定成果加入研究资料 |
| 数据分析 | 从 Excel 粘贴配对观测，比较最多三个方案，查看每个样本的变化 |
| 运行与稿件 | 检查缺失或过期的证据，导出稿件、数据和本机项目的复现包 |

![研究工作台用六组模拟数据比较耗时。五组变快，一组变慢，平均改善三秒。](docs/images/paired-workbench.png)

图中是[六组模拟记录](examples/paired.json)。运行 `deno task study:demo` 可在本机复算。数学项目从零个成员回合开始。公开检索、授权成员回合和启动编程工人各自独立。

<details>
<summary>查看数学研究的六种模式</summary>

![数学研究界面。已填写奇数求和的证明示例，当前选择 V3 证明与引理。](docs/images/math-workbench.png)

在「数据分析」中选择「数学复算」，或从已复核稿件选择「数学复核」。检查问题后再建课题。计算结果、成员共识和形式证明需要分别判断。

</details>

<a id="工作流程树状图"></a>

## 工作流程

CSV 解析器应把 `"a,b"` 当作一个字段。示例中，`edge` 和 `contract` 同时启动，`patch` 等两份报告，`audit` 复核实际补丁。图中虚线表示调度方明确发起的返工。

<a href="docs/images/workflow-tree.svg">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/workflow-compact.svg">
    <img src="docs/images/workflow-tree.svg" alt="CSV 修复流程。两项调查汇合后修复并复核，集成提交通过独立复核、CI 和运行验证后，先预览再写回。">
  </picture>
</a>

[放大流程图](docs/images/workflow-tree.svg) · [查看完整计划](examples/csv-plan.json) · [从预演到派工](docs/collaboration.md#用同一份计划派工)

示例主动开启了两项检查。`plan` 输出的三批任务只包含调查、修复和补丁复核。集成、最终验收和写回由调度方另行发起。

| 检查 | 检查对象 | 放行条件 |
|---|---|---|
| `requireReview` | 作者本次提交的补丁 | 所有直接复核者都要通过。作者重试后需要重新复核。 |
| `requireAcceptance` | 合并后的集成提交 | 独立复核、CI 和运行验证必须对应同一个提交，且证据仍有效。 |

实际派工前，先用 `engines` 核对可用引擎、账号权限和预算。默认快照包含未提交的改动，代码、提示和上游报告可能发给模型服务商。Git 工作树不隔离系统权限。只执行你信任的检查命令。

## 调度与返工

- **多次运行共享名额。** 同一服务或 Hub 内，有任务就绪的运行轮流获得空闲名额。每次运行内部仍按优先级、依赖链和引擎上限排队。大量写入任务集中在同一目录时，其他目录仍能并行。[离线规模测试](docs/performance.md)
- **安排任务。** 默认的 `adaptive` 模式会错开写入范围重叠的任务。要让后一个任务拿到前一个任务的改动，需声明 `dependsOn`。高风险改动会自动要求最终验收。可用[权限变更示例](examples/adaptive.json)预演。
- **边执行边复核。** 给 `wait` 传入 运行编号和 `mode: "any"`、`format: "review"`、`batchSize: 3`，每次最多取三份新结果。大补丁可用 `maxDiffChars: 0` 先看检查结果，再用 `result` 查看完整补丁路径。
- **处理重复失败。** 同一任务连续两次出现相同失败后，用 `recovery.evidence` 提供新证据，用 `recovery.change` 说明要验证的调整。也可以明确切换到获准的引擎或模型。
- **写回和复盘。** 验收通过后，先用 `land` 的 `dryRun: true` 预览。写回后改动保留为未提交状态。用 `retrospective` 查耗时和返工，用 `lessons` 查本机项目经验。人工笔记需显式选择才会出现在计划里。

[风险判定与验收步骤](docs/workflow.md) · [复核失效与重试](docs/collaboration.md#怎样避免用旧结果放行) · [协作模板](docs/recipes.md)

## 工人面板

派工后，面板会自动打开。每次运行都写明进展到哪、接下来该做什么。任务停下时会说明原因，例如还没登录、额度用完、检查没通过，以及怎样继续。

点顶部「需要处理」只看失败、超时或受阻的任务。按 `/` 搜索本组的项目、任务、引擎或模型，按 `Esc` 清除筛选。进行中的运行优先显示，历史记录每组 8 次，每页最多 24 个任务。用量旁的覆盖次数告诉你有多少次尝试实际报告了 token。

![工人面板离线示例。两个任务正在运行，两个在等待，一个检查未通过。四次尝试中三次报告了用量。](docs/images/worker-panel-016.png)

图中为模拟运行。筛选只改变显示内容。「全部停止」与「清理」仍作用于整次运行。

点「弹出独立窗口」，面板就会变成一个没有地址栏和标签页的单独窗口。勾选「以后都用独立窗口打开」后，下次自动这样弹出。需要装有 Chrome、Edge、Brave、Chromium 或 Vivaldi，没有时照常用标签页。打开「完成时提醒我」，做完或需要你处理时会收到系统提醒。关闭窗口不会终止工人。在 Antigravity 里，侧边栏的「调度与工人」会直接显示同一个面板。

跑偏了可以直接点「停止」或「全部停止」，改动都会留着。失败的任务点「重试」，写一句想让它怎么改。不想再看的旧记录点「清理」，有改动没写回时会先请你确认。自己输入网址打开的面板不能重试和清理，会改为把要求复制给助手。

在「复盘与验收」中选择一次运行，可以查看风险原因、返工率、已验证修复和集成提交的检查结果。

<details>
<summary>查看 0.11.0 面板截图和指标说明</summary>

![本地离线示例。两个任务中有一个重试，返工率为 50%，一个修复通过验证，三项验收均通过。](docs/images/acceptance-panel.png)

这是离线测试记录的回放。两个任务中，`fix` 在第三次尝试时通过检查，审核任务一次完成。返工率按重试过的任务计，为 1/2。运行耗时不代表模型速度。

</details>

[调整下次运行的模型与档位](docs/reference.md#调整下一次执行) · [面板开发说明](panel-ui/README.md)

## 协作示例

| 目标 | 模板 | 分工 |
|---|---|---|
| 比较修复方案 | [`jury`](docs/recipes.md) | 分别提出方案，选一人实现，另请一人复核 |
| 从问题到稿件 | [`research`](docs/research.md) | 并行调查、登记方案、实验、独立复核、汇总与写作 |
| 核对计算结果 | [`replicate`](docs/recipes.md#换成复算任务) | 独立复算，比对方法、单位和分歧，只交报告 |
| 排查跨模块问题 | [`specialists`](docs/recipes.md#按专长拆分) | 按专长调查，由一个工人统一修改 |

[一次真实复算](docs/live-calibration.md)中，Codex 和 Muse 分别拟合了相同的模拟吸光度数据。首次 Codex 请求失败，验算任务等待重试。两份报告最终都得到 7.62755102 mg/L，本地 Python 用精确分数 1495/196 mg/L 验证了结果。[执行时间线](docs/images/calibration-timeline.svg)记录了这 54.3 秒里的等待和重试。

## 连接与开发

[15 个本地主控入口](docs/hosts.md)共用 [23 个核心 MCP 工具](docs/reference.md#工具)，可接入 [12 种本地 CLI](docs/engines.md)、[13 个 ACP 预设](docs/bridge.md#接入-acp)以及 Cursor Cloud 和 Devin。云端调用默认关闭，需要明确授权，可能产生费用。

- 用 `sessions` 查本机任务。`quota` 按需访问已登录服务商，`unknown` 表示未取得可靠读数。
- 多个窗口需要共享运行时，在插件根目录运行 `deno task hub`，再打开新会话。Hub 和云端会话需要 Deno 2.7+。可先预演 [ACP 示例](examples/acp-plan.json)。
- 用 Deno 和 Python 3 在仓库根目录运行 `deno task calibration`，离线检查八组[验算用例](examples/check-calibration.py)。

<details>
<summary>查看宿主、调度内核和执行引擎的关系</summary>

![本地主控连接到 Deno MCP 服务。Rust 和 Wasm 负责调度与验收规则，Deno 管理执行引擎、Git 工作树和面板。](docs/images/orchestration.svg)

原生 CLI 的 `plan` 只报告内核根据风险推断的检查。MCP 插件还会合并显式的 `requireAcceptance` 和 `strictScope`。核对示例的最终要求时，请查看插件返回的 `risk` 和 `warnings`。

[内核与宿主分工](docs/collaboration.md#rust-和宿主各负责什么) · [Rust 源码](src/) · [构建与测试](docs/reference.md#开发与测试) · [Windows 和 Ubuntu CI](.github/workflows/ci.yml)

</details>

[连接指南](docs/bridge.md) · [六个技能](docs/skills.md) · [排查问题](docs/reference.md#排查问题) · [配对实验](docs/experiments.md) · [设计参考](docs/references.md) · [MIT 许可](LICENSE)
