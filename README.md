<div align="center">

<img src="server/mobile/icon-192.png" width="58" height="58" alt="">

<h1>Worker Orchestrator</h1>

<p><strong>在本机管理项目、对比模型，让 15 种编程助手协作写代码和审补丁。</strong></p>

<p><a href="README.en.md">English</a> · <a href="#下载"><strong>下载 v0.20.0</strong></a> · <a href="#快速开始">快速开始</a> · <a href="#手机配对">手机配对</a> · <a href="#编程助手">编程助手</a></p>

<p align="center"><a href="https://github.com/FelixJiashengFu/worker-orchestrator#start-of-content" title="打开仓库后，点击右上角的 Star"><img src=".github/star-zh.svg" width="182" height="36" alt="在 GitHub 点星 · worker-orchestrator"></a></p>

<p><a href="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/ci.yml"><img src="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/ci.yml/badge.svg?branch=main" alt="主分支测试"></a> <a href="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/desktop.yml"><img src="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/desktop.yml/badge.svg?branch=main" alt="桌面构建"></a> <a href="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/mobile.yml"><img src="https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/mobile.yml/badge.svg?branch=main" alt="移动端构建"></a></p>

</div>

**v0.20.0 · [下载离线调度实验台][dl-lab]**　无需登录或启动模型。用相同的任务、优先级和并发限制，查看不同排队顺序如何影响完工时间。[查看示例](#调度与返工)

![项目对话与可编辑的摘要并排显示。截图使用模拟的光谱记录。](docs/images/assistant-canvas.png)

**桌面版可独立运行，无需安装 Alma。** 在个人项目里放入文档和指令，多条对话就能共用。个人项目无需 Git。要派工时再关联仓库，让不同助手在独立的 Git 工作树中实现和复核改动。看过补丁和测试结果后，由你决定是否写回。

## 下载

| 下载桌面包 | 解压后打开 |
| --- | --- |
| **macOS**　[Apple 芯片][dl-mac] · [Intel][dl-intel] | `Worker Orchestrator.app` |
| **Windows**　[x64][dl-win] · [ARM64][dl-winarm] | `Open Worker Orchestrator.cmd` |
| **Linux**（glibc）　[x64][dl-linux] · [ARM64][dl-linuxarm] | `./open-orchestrator` |

桌面包自带 Deno 和本机推理引擎，首次启动不会自动下载模型或调用付费服务。Apple 芯片版需要 macOS 13.3+，Intel 版需要 macOS 13+。Mac 应用使用临时签名，未经 Apple 公证。

[全部发布文件](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.20.0) · [安装与迁移](docs/desktop.md) · [SHA-256 清单][dl-hashes] · [校验方法](docs/desktop.md#核对下载文件) · [完整源码][dl-source] · [本版功能与限制](docs/coverage.md)

[项目与知识](docs/projects.md) · [模型与工具](docs/assistant.md) · [派工流程](#工作流程) · [工人面板](#工人面板) · [研究工作台](#研究工作台) · [版本验证](#版本验证)

## 快速开始

### 第一次打开

1. **选模型。** 打开「模型与连接」，选 Qwen3 0.6B（约 640 MB）或 Qwen3 4B Instruct（约 2.5 GB），确认下载并启动。看到「已就绪」后点「开始对话」。也可[连接 Ollama、LM Studio 或云端 API](docs/assistant.md#选一个模型)。
2. **建项目。** 在「项目 → 新建项目」中填写「光谱复核」。选择「仅在本机保存对话和资料」，然后在「项目知识 → 粘贴文本」中把下面的记录保存为「样品 A」。保留「允许在项目对话中引用」的勾选。
3. **核对来源。** 在项目里提问，点发送箭头，检查实际选中的模型、文档片段和历史消息。确认后才会发出请求。

> **模拟记录**　样品 A 的核磁测量频率为 400 MHz，溶剂为 CDCl3，参考物为 TMS。尚未记录峰位和积分。
>
> **试着提问**　把样品 A 的实验条件整理成复核清单。哪些信息还不足以完成结构归属？请只引用项目记录。

**复用修改后的摘要。** 在宽屏窗口点击「在侧边编辑回复」，修改摘要并点「保存版本」。再从产物右上角选择「更多产物操作 → 加入项目知识」，核对正文并保存。新开一条项目对话，就能在发送预览中查看这份摘要。

| 想做什么 | 在哪里操作 |
| --- | --- |
| 让不同模型回答同一个问题 | 输入框右下角选「并排对比」，选择 2–4 个模型。每个模型都会收到请求，可能分别计费。 |
| 整理长期项目 | 在[项目](docs/projects.md)中设置指令和记忆，用提示词、看板、决策记录跟进工作。 |
| 使用技能、角色或工具 | 在「自定义」中管理角色、讨论组、技能和 [MCP 服务](docs/assistant.md#连接-mcp)。工具请求会先显示参数。 |
| 找回旧消息 | 在「所有对话」中搜索 `model:模型名`、`is:saved` 或 `before:2026-12-31`，支持[分支、导入与备份](docs/assistant.md#搜索备份和迁移)。 |
| 编辑产物 | 从代码块查看产物、预览表格或图表，保存和恢复版本。对话支持数学公式与化学式。 |
| 查资料、处理文档 | 用隔离浏览器阅读公开网页，或在项目里[导入文档](docs/projects.md#文件与预览)。Mac 桌面包支持 PDFKit 和中英文 OCR。 |

<details>
<summary>查看项目主页、模型对比和深色界面</summary>

以下是应用运行截图，对话使用本机测试服务和模拟资料。

![在项目中直接提问，右侧管理指令、记忆和文档](docs/images/assistant-project.png)
![并排查看两个模型对同一份资料的回答](docs/images/assistant-compare.png)
![深色模式下的最近对话与模型选择器](docs/images/assistant-dark.png)

</details>

**数据与费用**　 默认数据目录为 `~/.deepseek-harness/`，可用 `DS_WORKERS_HOME` 指定其他目录。对话和项目保存在本机，使用外部服务会把确认过的内容发给对应提供方。口令加密适用于手动保存的模型密钥，聊天、附件和导出文件仍需自行保管。

### 从源码启动

解压[完整源码][dl-source]，在包含 `deno.json` 的目录使用 [Deno 2.7+](https://deno.com/) 运行以下命令。源码已包含 Wasm，无需先编译 Rust。

```sh
deno task app
```

源码包不含推理程序。可连接现有模型服务，或将 `WO_LLAMA_SERVER` 指向本机 `llama-server` 的绝对路径。要在默认浏览器中打开，运行 `deno task app --browser`。其他入口见[命令表](#连接与开发)。

## 手机配对

[Android 预览 APK][dl-android] · [随身网页版][dl-mobile] · [iOS 源码项目][dl-ios] · [iOS 模拟器包][dl-simulator]

1. 在电脑端打开「连接其他设备 → 离线配对」，把邀请粘贴到手机。手机点「请求配对」，再把应答粘贴回电脑。
2. 核对两端的六位数字。默认仅共享标题和进度。需要查看正文、回复或从指定项目新建对话时，在电脑上单独授权。
3. 保持两端开启并确保网络互通。可把多台电脑的动态合并查看，也能另行共享指定终端、网页或屏幕。随时可以断开。

**iPhone 和 iPad** 可使用浏览器版，真机安装源码项目需要在 Xcode 签名。模拟器包仅用于 Apple 芯片 Mac 上的 iOS 模拟器。Android 采用预览签名。当前不提供托管中继、系统级远程键鼠或常驻推送。[配对、二维码与网络设置](docs/mobile.md)

<details>
<summary>查看手机上的项目对话和电脑端的今日动态</summary>

<img src="docs/images/assistant-phone.png" width="318" alt="在手机端阅读样品复核清单并准备回复">

![今日动态汇总等待确认的事项、工人进度和未读对话](docs/images/assistant-today.png)

</details>

## 编程助手

发起任务的助手叫**主控**，接收任务的助手叫**工人**。同一款助手可以在不同任务中担任两种角色。例如，可以从 Codex 把实现交给 Qoder，再让另一个助手复核。实际派工需要 Git 2.38+、已有初始提交的仓库和对应 CLI 的登录权限。不同服务商分别授权。

| 主控与工人标识 | 如何接入 |
| --- | --- |
| [Codex](docs/installation.md#codex)<br>`codex` | 使用下方[插件市场命令](#在-codex-中安装或升级) |
| [Claude Code](docs/installation.md#claude-code)<br>`claude`、`claude-acp` | 安装插件或[配置项目 MCP](docs/hosts.md#宿主与工人对照) |
| [Qoder](docs/installation.md#qoder)<br>`qoder`、`qoder-acp` | 解压 [Qoder 插件][dl-qoder]，在该目录执行 `qoder plugins install .` |
| [Step Code](docs/installation.md#step-code)<br>`stepfun`、`stepfun-acp` | 导入 [Step Code ZIP][dl-step] 或生成 TOML |
| [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh)<br>`dsh`、`dsh-acp` | 在桌面插件页添加仓库或下载 [DSH 插件][dl-dsh] |
| [Antigravity](docs/installation.md#antigravity)<br>`antigravity`、`antigravity-acp` | 在插件页从[源码目录][dl-source]安装 |

[全部主控与工人对照](docs/hosts.md)还包括 OpenCode、Muse、Gemini、Kimi、ZCode、Cursor、Devin CLI、MiniMax Code 和 Grok。每个主控只需选一种方式注册 `harness`。

### 在 Codex 中安装或升级

首次安装时，在 PowerShell 或 Bash 逐行执行。

```sh
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

已安装时运行 `codex plugin marketplace upgrade deepseek-harness`，再用 `codex mcp get harness` 核对路径。新开会话后使用新版。[升级与验收](docs/installation.md#更新与验收)

### 先检查连接，再预演任务

在源码根目录运行以下命令，列出可用的主控类型，再用临时 MCP 服务验证 Step Code 配置和任务规划。这个检查不改动客户端设置，不调用模型，也不检查账号额度。

```sh
deno task host --list
deno task host stepfun --check
```

预期看到 `routes: 25` 和 `edit` → `audit` 两批任务。15 种助手合计提供 25 个本地工人入口，部分助手同时支持 CLI 和 ACP。

可以在已接入的主控里试一句话。主控本身可能使用模型额度。

> 只用 harness 的 engines 和 plan，先检查 stepfun 和 antigravity-acp 是否可用。规划两项任务，让 stepfun 负责给 README.md 追加一句介绍（edit），让 antigravity-acp 复核改动（audit，依赖 edit）。显示执行顺序，不派工、不修改文件。

[查看对应计划](examples/stepfun-plan.json) · [Qoder 示例](examples/qoder-plan.json) · [六个技能与提示词](docs/skills.md)

<a id="工作流程树状图"></a>

## 工作流程

以[修复 CSV 解析器](examples/csv-plan.json)为例，`"a,b"` 应当只占一个字段。让 Muse 找到最小复现输入，让 Codex 同时检查调用方。两份报告齐了再修改代码，最后请 Muse 审查实际差异。

<a href="docs/images/workflow-tree.svg">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/workflow-compact.svg">
    <img src="docs/images/workflow-tree.svg" alt="edge 和 contract 并行，patch 等待两份报告，audit 复核补丁。虚线表示明确发起的返工。集成提交通过验收后，先预览再写回。">
  </picture>
</a>

把 [CSV 示例](examples/csv-plan.json)交给 MCP 的 `plan`，预期得到 `[["edge","contract"],["patch"],["audit"]]`。这三批任务完成后，由调度方依次发起集成、验收和写回。

| 检查 | 放行条件 |
| --- | --- |
| `requireReview` | 所有直接复核者都要通过作者的当前补丁。作者重试会使旧结论失效。 |
| `requireAcceptance` | 独立复核、CI 和运行验证的证据必须对应同一个集成提交。 |
| `land` | 先用 `dryRun: true` 预览。确认写回后，修改留在工作区等待提交。 |

**派工前请检查权限和预算。** 默认快照包含未提交的改动，代码、提示和上游报告可能发给模型服务商。Git 工作树不隔离系统权限。只运行你信任的命令。

[从预演到派工](docs/collaboration.md#用同一份计划派工) · [风险与验收](docs/workflow.md) · [如何避免旧结果放行](docs/collaboration.md#怎样避免用旧结果放行)

## 调度与返工

**先看再派工。** [下载实验台][dl-lab] 后用浏览器打开 HTML，也可以在桌面包中找 `Schedule-Lab.html`。从源码运行 `deno task schedule:lab` 会生成 `dist/worker-schedule.html`。页面使用随包的 Rust/Wasm 内核，断网时也能编辑任务图、调整权重与并发、导出对比结果。

![调度实验台对照图，关键路径策略预计 11 个单位，均衡调度预计 9 个单位](docs/images/schedule-lab-020.png)

将[示例](examples/weighted-plan.json)交给 `plan`。默认策略 `critical` 先让 Codex 做基准测试，修改任务需要等待接口检查。只在顶层加入 `"scheduling": "balanced"`，调度器会让 Codex 先检查接口，随后 Muse 修改代码，Codex 同时跑基准测试。预演从 **11 降到 9 个相对工作量单位**。这是当前示例的工期估计，实际耗时还取决于模型和其他运行。

- 任务 `weight` 默认为 1。均衡模式在相同优先级内比较最多四种顺序，只有工期缩短才换方案。用 `timeline: true` 查看每项任务的区间和峰值并发。`optimization.lowerBound` 给出预计工期下界。
- 用 `insights` 临时比较运行中的策略。实际派工时在 `dispatch` 中指定 `scheduling`，去掉 `timeline`。上游重试后先查看 `schedule.stale`，按依赖顺序刷新过期结果，再重试受阻后继。即使提交未变，新的尝试编号也会让旧输入过期。
- 若派工记录写入失败，系统会拒绝启动本批新任务。原有任务仍可继续。请检查磁盘空间和写入权限后重试。
- 默认的 `adaptive` 模式错开写入范围重叠的任务。要把上游改动传给下一位工人，显式声明 `dependsOn`。高风险变更会要求最终验收。
- 同一服务或 Hub 中，就绪的运行轮流获得名额。每次运行内部考虑优先级、依赖链和引擎上限。[调度示例](examples/adaptive.json) · [规模测试](docs/performance.md)
- 给 `wait` 传入 `runId`、`mode: "any"`、`format: "review"`、`batchSize: 3`，分批读取新结果。大补丁可用 `maxDiffChars: 0` 先看检查结论，再用 `result` 定位完整差异。
- 同一任务连续两次出现相同失败时，用 `recovery.evidence` 提供新证据，用 `recovery.change` 说明要验证的调整，或明确切换到已获准的引擎或模型。用 `retrospective` 查看耗时和返工，用 `lessons` 查找本机项目经验。

## 工人面板

派工后面板默认自动打开，也可以单独运行 `deno task panel --window`。点「需要处理」查看失败、超时和受阻的任务。按 `/` 搜索，按 `Esc` 清除筛选。用量旁的覆盖次数表示有多少次尝试实际报告了 token。

![工人面板示例。两项任务正在运行，两项等待，一项检查未通过。](docs/images/worker-panel-016.png)

**筛选只改变显示内容。** 「全部停止」和「清理」仍作用于整次运行。停止会保留改动。重试前可填写反馈并[调整模型和档位](docs/reference.md#调整下一次执行)。未写回的修改在清理前需要确认。

<details>
<summary>独立窗口、提醒、历史记录与验收指标</summary>

点击「弹出独立窗口」可使用 Chrome、Edge、Brave、Chromium 或 Vivaldi 的应用窗口，缺少兼容浏览器时会退回普通标签页。可勾选「以后都用独立窗口打开」和「完成时提醒我」。Antigravity 的「调度与工人」侧栏也能打开面板。

关闭网页不会终止工人。退出启动服务可能中断由它启动的任务。手动输入网址打开的面板不能重试或清理。请使用启动器或已连接的宿主。历史记录每组 8 次运行，每页最多 24 个任务。

![早期版本的本机回放。两个任务中有一个重试，返工率为 50%，三项验收均通过。](docs/images/acceptance-panel.png)

在「复盘与验收」中检查风险、重试和集成提交。图中是一组模拟记录，耗时不代表模型速度。

</details>

## 会话 Bot

在工人面板点击「会话 Bot」或运行 `deno task bot`。输入 `进行中 dsh` 查找工人，输入 `归档` 找回已清理任务的记录。查询无需调用模型，停止和重试需要逐项确认。

使用 `bot` MCP 工具时，先预览 `/stop RUN/TASK` 或 `/retry RUN/TASK 反馈`。操作者确认后，在 60 秒内从同一客户端提交相同命令和一次性 `confirm` 令牌。重试可能产生费用。

[指令表与 DSH 配置](docs/session-bot.md) · [会话中心与 herdr](docs/agent-inbox.md) · [窗口与提醒](docs/reference.md#独立窗口与提醒)

## 协作示例

| 任务模板 | 分工 |
| --- | --- |
| [`jury`](docs/recipes.md) · 比较修复方案 | 分别提出方案，选一人实现，另请一人复核 |
| [`research`](docs/research.md) · 从问题到稿件 | 并行调查、登记方案、实验、独立复核、汇总与写作 |
| [`replicate`](docs/recipes.md#换成复算任务) · 核对计算结果 | 独立复算，比对方法、单位和分歧，只交报告 |
| [`specialists`](docs/recipes.md#按专长拆分) · 跨模块排查 | 按专长调查，由一个工人统一修改 |

[真实复算记录](docs/live-calibration.md)中，Codex 和 Muse 分别拟合同一组模拟吸光度数据。首次 Codex 请求失败，重试后两份报告都得到 7.62755102 mg/L。Python 以精确分数 1495/196 mg/L 验证了结果。[54.3 秒的执行时间线](docs/images/calibration-timeline.svg)包含等待和重试。

## 研究工作台

运行 `deno task studio --open`，或运行 `deno task studio:window` 打开独立窗口。工作台链接可以控制派工，请勿分享。可以先在源码根目录复算一组[模拟数据](examples/paired.json)。

```sh
deno task study:demo
```

预期结果为 6 组配对记录，5 组变快、1 组变慢，平均耗时从 15 秒降至 12 秒。这个例子不调用模型。

<details>
<summary>查看配对分析、数学研究与稿件导出</summary>

![配对实验页面中的六组模拟耗时数据](docs/images/paired-workbench.png)

[研究工作台](docs/research.md)支持预览开题和 1–3 轮实验，比较最多三个方案，检查过期或缺失的证据，再导出稿件、数据及本机项目的复现包。

![数学研究界面中的奇数求和示例，当前选择证明与引理模式](docs/images/math-workbench.png)

[数学研究](docs/mathematics.md)支持六种模式，需 Node.js 22.19+（22.x）或 24+。实际启动成员还需要已登录的 Codex CLI。计算结果、成员共识和形式证明分别核对。

[离线实验样例](examples/research-evidence.json) · [配对实验指南](docs/experiments.md)

</details>

## 连接与开发

| 在源码根目录运行 | 用途 |
| --- | --- |
| `deno task app` | 打开独立助手 |
| `deno task projects` | 从工人模式进入项目目录 |
| `deno task inbox` | 按对话查看工人进度和待答复问题 |
| `deno task inbox:herdr` | 只读连接本机已运行的 herdr-core |
| `deno task hub` | 启动共享服务，供随后打开的会话使用 |
| `deno task check`、`deno task lint`、`deno task test` | 类型检查、静态检查和集成测试 |
| `deno task calibration` | 用 Python 3 离线检查八组[验算用例](examples/check-calibration.py) |

调度器提供 [25 个核心 MCP 工具](docs/reference.md#工具)，可接入 [12 种本地 CLI](docs/engines.md) 和 [13 个 ACP 预设](docs/bridge.md#接入-acp)。`sessions` 查询本机记录，`quota` 按需联系已登录的服务商，`unknown` 表示没有可靠读数。Cursor Cloud 与 Devin 云端会话默认关闭，需要明确授权，可能产生费用。

<details>
<summary>查看架构和 Rust 命令行示例</summary>

![宿主通过 MCP 连接 Deno。Rust 和 Wasm 处理调度与验收，Deno 管理执行引擎、Git 工作树和面板。](docs/images/orchestration.svg)

以下 Bash 命令在仓库根目录执行，无需模型账号。首次构建可能需要下载 Cargo 依赖。

```sh
cargo build --locked
cd examples
cli=../target/debug/worker-orchestrator
"$cli" plan < csv-plan.json
"$cli" compose < compose.json | "$cli" plan
"$cli" compare < paired.json
```

原生 CLI 的 `plan` 只报告按风险推断的检查。MCP 插件还会合并显式的 `requireAcceptance` 与 `strictScope`。核对示例要求时，请以插件返回的 `risk` 和 `warnings` 为准。

[内核与宿主分工](docs/collaboration.md#rust-和宿主各负责什么) · [Rust 源码](src/) · [面板开发与浏览器测试](panel-ui/README.md)

</details>

## 版本验证

[发布说明与校验文件](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.20.0) · [比较 v0.19.0 到 v0.20.0 的改动](https://github.com/FelixJiashengFu/worker-orchestrator/compare/v0.19.0...v0.20.0) · [更新日志](CHANGELOG.md)

| 检查 | 如何复验 |
| --- | --- |
| [Rust 与 Wasm](https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/ci.yml) | 用 `cargo test --locked` 运行原生测试，再用 `deno task test` 检查派工、复核和故障恢复。升级内核时用 `deno task wasm` 重建随包模块。 |
| [离线调度](docs/performance.md) | `deno task scale` 包含 1,024 个任务的完整排期测试。记录的是计算耗时，工人的实际执行时间另计。 |
| [桌面包](https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/desktop.yml) | 启动检查从解压后的文件加载 Wasm，核对实验台内核、默认预演和均衡预演。Windows 与 Linux 的 x64 包由主 CI 检查。 |
| [移动客户端](https://github.com/FelixJiashengFu/worker-orchestrator/actions/workflows/mobile.yml) | Android 和 iPhone 模拟器启动测试。实体手机、跨运营商配对及各付费服务的可用性需另行核实。 |

v0.19.0 在 Apple 芯片 Mac 上验证过两个 Qwen3 模型的项目问答。本版的调度回归使用离线工人和临时 Git 仓库。截图使用示例数据。[详细验证范围](docs/coverage.md#如何复验)

<details>
<summary>历史派工实测与账号要求</summary>

在 [v0.17.0](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.17.0) 的临时仓库测试中，Codex → Antigravity 和 Qoder → DSH 完成了真实派工。Qoder CLI 的修改经 Qoder ACP 在独立工作树复核，随后通过集成和写回验证。Step Code 0.3.1 的主控调用、写入与 ACP 回传使用本地模拟模型，在线请求返回 `no active step plan subscription`。遇到这条信息时请核对订阅和模型权限。

</details>

[构建与测试](docs/reference.md#开发与测试) · [连接指南](docs/bridge.md) · [排查问题](docs/reference.md#排查问题) · [设计参考](docs/references.md) · [MIT 许可](LICENSE)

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
