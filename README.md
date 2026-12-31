# Worker Orchestrator

[English](README.en.md) · [下载 v0.18.0](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.18.0) · [快速开始](#快速开始) · [主控与工人](docs/hosts.md) · [工作流程](#工作流程) · [工人面板](#工人面板) · [研究工作台](#研究工作台) · [工具手册](docs/reference.md#工具)

**在一个对话里调度多个编程助手。** 例如，你可以在 Qoder 里让 DeepSeek Harness（DSH）排查问题，也可以在 Codex 里让 Step Code 写补丁、Antigravity 复核。每个本地工人使用独立的 Git 工作树，你可以先看差异和测试结果，再决定是否写回。

v0.18.0 支持 **15 种本地助手双向协作**。发起任务的助手叫主控，接收任务的助手叫工人。同一个助手可以在不同任务中担任两种角色。

**新版会话 Bot**　运行 `deno task bot`，或从工人面板进入[会话管理](docs/session-bot.md)，可以查看历史、跟进进度，确认后停止或重试单个任务。

## 会话中心 · 开发版

在这个分支运行 `deno task inbox`，或双击 `Open Agent Inbox.command`。可以按工作区浏览工人聊天，查看待处理问题、Git 文件和补丁，保存项目记忆，再选择工人继续。通过 `@昵称` 或 `@全体` 邀请 Bot 讨论。每次派工先预览，再确认。

[会话中心、herdr 与资料库使用指南](docs/agent-inbox.md) · [设计参考与实现范围](docs/agent-inbox.md#设计参考)

上方和下方的 v0.18.0 下载链接指向稳定版。会话中心需要本分支代码。

![会话中心，含测试项目的示例对话和待答复选项](docs/images/agent-inbox.png)

## 快速开始

准备 Git 2.38+ 和 [Deno 2](https://deno.com/)。发布包已包含 Wasm，无需安装 Rust。先选一个主控，再为实际接收任务的工人安装并登录相应的 CLI。

| 在哪里发起任务 | 如何接入主控 | 作为工人时的 `engine` |
|---|---|---|
| [Codex](docs/installation.md#codex) | 使用下方插件市场命令 | `codex` |
| [Qoder](docs/installation.md#qoder) | 解压 [Qoder 插件](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.18.0/worker-orchestrator-qoder-0.18.0.zip)，在解压目录运行 `qoder plugins install .` | `qoder`、`qoder-acp` |
| [StepFun Step Code](docs/installation.md#step-code) | 导入 [Step Code 插件 ZIP](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.18.0/worker-orchestrator-stepcode-0.18.0.zip)，或生成 TOML 配置 | `stepfun`、`stepfun-acp` |
| [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh) | 在桌面版插件页添加本仓库，或下载 [DSH 插件包](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.18.0/dsh-parallel-workers-0.18.0.tgz) | `dsh`、`dsh-acp` |
| [Antigravity](docs/installation.md#antigravity) | 在插件页选择从本地目录安装，指向解压后的完整仓库 | `antigravity`、`antigravity-acp` |

[查看全部 15 种接入方式](docs/hosts.md)，包括 Claude Code、OpenCode、Muse、Gemini、Kimi、ZCode、Cursor、Devin CLI、MiniMax Code 和 Grok。每个主控只需选一种接入方式，避免重复注册 `harness`。

### 在 Codex 中安装或升级

首次安装时在 PowerShell 或 Bash 中逐行执行。

```sh
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

已安装的用户运行 `codex plugin marketplace upgrade deepseek-harness`，再用 `codex mcp get harness` 核对服务路径。若仍显示旧版本，参见[升级与验收](docs/installation.md#更新与验收)。新开会话后使用新版。

### 先检查连接，再预演任务

**在终端离线检查。** 解压[完整仓库 ZIP](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.18.0/worker-orchestrator-0.18.0.zip)，在包含 `deno.json` 的根目录运行以下命令。

```sh
deno task host --list
deno task host stepfun --check
```

第一条列出主控和工人标识。第二条输出 Step Code 的 TOML 配置，启动临时 MCP 服务并检查全部 25 个本地工人入口能否排入计划。预期看到 `routes: 25` 和 `edit` → `audit`。这一步不修改客户端设置、不调用模型，也不检查账号额度。

**在主控里预演。** 新开会话，试着发出下面的请求。主控可能使用模型额度，`plan` 本身不会启动工人。

> 只调用 harness 的 engines 和 plan。先检查 stepfun 和 antigravity-acp 是否可用，再安排 stepfun 为 README.md 追加一句项目介绍，任务名为 edit。把复核任务 audit 交给 antigravity-acp，设置它依赖 edit。列出执行顺序，不要派工或修改文件。

预期先执行 `edit`，再执行 `audit`。可对照[这份计划](examples/stepfun-plan.json)，或换用 [Qoder 写入和复核](examples/qoder-plan.json)。实际派工还需要一个已有初始提交的 Git 项目，以及对应服务商的模型权限。

<details>
<summary>v0.17.0 实测范围与账号要求</summary>

- Codex → Antigravity、Qoder → DSH 均在临时仓库中完成了真实派工。工人读取随机值，主控收到的结果与文件内容一致。
- Qoder CLI 修改文件后，Qoder ACP 在独立工作树复核，随后验证了集成和写回。
- Step Code 0.3.1 使用真实客户端和本机模拟模型验证了主控调用、文件写入和 ACP 回传。在线测试遇到 `no active step plan subscription`。如果看到这条消息，请核对所选账号和模型权限。
- 所有本地入口均通过配置和任务预演检查。未逐一测试每种主控与工人的在线组合。[查看发布版 Windows 和 Ubuntu 测试](https://github.com/FelixJiashengFu/worker-orchestrator/actions/runs/52861110248)。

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
- **边执行边复核。** 给 `wait` 传入 `runId` 和 `mode: "any"`、`format: "review"`、`batchSize: 3`，每次最多取三份新结果。大补丁可用 `maxDiffChars: 0` 先看检查结果，再用 `result` 查看完整补丁路径。
- **处理重复失败。** 同一任务连续两次出现相同失败后，用 `recovery.evidence` 提供新证据，用 `recovery.change` 说明要验证的调整。也可以明确切换到获准的引擎或模型。
- **写回和复盘。** 验收通过后，先用 `land` 的 `dryRun: true` 预览。写回后改动保留为未提交状态。用 `retrospective` 查耗时和返工，用 `lessons` 查本机项目经验。人工笔记需显式选择才会出现在计划里。

[风险判定与验收步骤](docs/workflow.md) · [复核失效与重试](docs/collaboration.md#怎样避免用旧结果放行) · [协作模板](docs/recipes.md)

## 会话 Bot

在源码目录运行 `deno task bot`，或在工人面板点「会话 Bot」。输入 `进行中 dsh` 查找工人，打开详情跟进状态，输入 `归档` 找回已清理任务的记录。停止与重试按单个任务预览，确认后执行。查询本身不调用模型。

[指令表与 DSH 配置](docs/session-bot.md) · [面板独立启动](docs/reference.md#独立窗口与提醒)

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

## 研究工作台

[工作台指南](docs/research.md) · [数学研究](docs/mathematics.md) · [离线实验样例](examples/research-evidence.json)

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

## 连接与开发

[15 个本地主控入口](docs/hosts.md)共用 [25 个核心 MCP 工具](docs/reference.md#工具)，可接入 [12 种本地 CLI](docs/engines.md)、[13 个 ACP 预设](docs/bridge.md#接入-acp)以及 Cursor Cloud 和 Devin。云端调用默认关闭，需要明确授权，可能产生费用。

- 用 `sessions` 查本机任务。`quota` 按需访问已登录服务商，`unknown` 表示未取得可靠读数。
- 多个窗口需要共享运行时，在插件根目录运行 `deno task hub`，再打开新会话。Hub 和云端会话需要 Deno 2.7+。可先预演 [ACP 示例](examples/acp-plan.json)。
- 用 Deno 和 Python 3 在仓库根目录运行 `deno task calibration`，离线检查八组[验算用例](examples/check-calibration.py)。

<details>
<summary>查看宿主、调度内核和执行引擎的关系</summary>

![本地主控连接到 Deno MCP 服务。Rust 和 Wasm 负责调度与验收规则，Deno 管理执行引擎、Git 工作树和面板。](docs/images/orchestration.svg)

原生 CLI 的 `plan` 只报告内核根据风险推断的检查。MCP 插件还会合并显式的 `requireAcceptance` 和 `strictScope`。核对示例的最终要求时，请查看插件返回的 `risk` 和 `warnings`。

[内核与宿主分工](docs/collaboration.md#rust-和宿主各负责什么) · [Rust 源码](src/) · [构建与测试](docs/reference.md#开发与测试) · [Windows 和 Ubuntu CI](.github/workflows/ci.yml)

</details>

[连接指南](docs/bridge.md) · [六个技能](docs/skills.md) · [排查问题](docs/reference.md#排查问题) · [配对实验](docs/experiments.md) · [设计参考](docs/references.md) · [更新日志](CHANGELOG.md) · [MIT 许可](LICENSE)
