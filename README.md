<h1 align="center">
  <img src="docs/images/orchestration.svg" width="1200" alt="调度与工人 · Worker Orchestrator">
</h1>

<p align="center">
  <a href="README.en.md">English</a> · <a href="#快速开始">安装</a> · <a href="#工作流程树状图">流程图</a> · <a href="#工人面板">实测</a> · <a href="docs/reference.md">手册</a> · <a href="docs/skills.md">技能</a>
</p>

**调度与工人**让不同模型在同一个 Git 项目里分工。比如让 Codex 改解析器，Muse 用边界样例找反例。每个工人都有独立的工作树。开启强制复核后，复核者检查实际提交，作者返工后需要重新复核。

[5 种宿主](docs/installation.md) · [9 种本地 CLI](docs/engines.md) · [10 个 ACP 预设与 2 个云端引擎](docs/bridge.md) · [20 个工具](docs/reference.md#工具) · [Rust 内核](docs/collaboration.md#rust-和宿主各负责什么)

## 0.11.0 · 从返工中改进下一轮

**先试一个离线计划。** 把[权限变更示例](examples/adaptive.json)交给 `plan`，观察哪些工人先启动、谁在等共享文件、写回前要核对哪些证据。预演不调用模型。

- 新运行默认使用自适应调度。高风险改动先集成，再对同一提交执行独立复核、CI 和运行验证。
- 两次同类失败后，用新的证据和修复思路返工，或明确选择获准使用的其他引擎或模型。
- 用 `retrospective` 核对耗时、失败类型和已验证修复。用 `lessons` 查询项目经验，只有明确要求时才将人工笔记带入计划。

[完整工作流程](docs/workflow.md) · [English](docs/workflow.en.md)

## 模型连接与共享 Hub

在 Codex 输入「用 `quota` 查 Codex 和 Muse 的剩余额度，再用 `sessions` 列出最近五个任务，不派工」。额度查询可能访问已登录的服务商，不会启动模型推理。

- **多窗口协作**　在插件仓库运行 `deno task hub`，再开 Codex 或 Claude Code 会话。不同窗口可以独立阅读同一批结果。
- **ACP**　用 [示例计划](examples/acp-plan.json) 试排 Muse、Codex 和 Claude。未安装对应 CLI 也可以离线预演。
- **云端**　可显式授权 Cursor Cloud 和 Devin 处理远端仓库。默认关闭，支持报告和经过检查的文本补丁。

[连接与安全说明](docs/bridge.md) · [Windows 与 Ubuntu 测试](.github/workflows/ci.yml)

## 快速开始

用 **Codex** 安装前，准备好 Git 2.38+、[Deno 2](https://deno.com/) 和仓库读取权限。插件内置 Wasm，无需安装 Rust。

```sh
codex plugin marketplace add \
  FelixJiashengFu/worker-orchestrator
codex plugin add \
  deepseek-harness@deepseek-harness
codex mcp get harness
```

其他宿主可直接查看 [DeepSeek Harness](docs/installation.md#deepseek-harnessdsh) · [Claude Code](docs/installation.md#claude-code) · [Antigravity](docs/installation.md#antigravity) · [OpenCode](docs/installation.md#opencode) 的安装步骤。

**新开一个会话，先预览计划。** 复制下面这段话，调度器只生成方案，不启动工人。

> 用 harness-design 规划一次 CSV 解析器修复。Codex 查接口，Muse 找反例，两者并行。再由 Codex 修复，Muse 独立复核。只用 compose 和 plan，给我任务依赖、文件范围和验收标准。先不派工。

[查看完整派工示例 →](docs/collaboration.md)

> [!IMPORTANT]
> 真正调用 `dispatch` 前，用 `engines` 确认本机有哪些 CLI，并核对账号、额度和数据授权。代码、提示及上游报告可能送往对应提供方。默认快照包含未提交的改动。

## 边执行边复核

> 派工后用 `wait` 的 `mode: "any"` 和 `format: "review"`，每次最多看 3 个新结果。先处理失败的上游任务。补丁被截断时查看完整文件，检查通过后再集成。

任务一完成，调度器就能同时拿到报告、越界文件、检查结果和补丁预览。以前需要先等通知，再单独取结果。现在一批小改动可以一次读完。对大型补丁，可设 `maxDiffChars: 0` 先看检查结果，再按任务取完整补丁。

## 工作流程树状图

修复 CSV 解析器时，Codex 和 Muse 在各自的 Git 工作树里并行调查。**两份报告都到齐后**，Codex 才开始修复。随后 Muse 独立复核实际提交。

![Codex 和 Muse 并行调研，Codex 根据两份报告修复，Muse 独立复核提交。复核或集成检查失败时由调度方发起返工，通过后再预览和写回。](docs/images/workflow-tree.svg)

图中启用了 `requireReview` 和 `verify`。**虚线表示返工**。复核要求修改或集成测试失败时，调度方可调用 `retry` 让作者返工。即使提交内容没变，作者重试后也要重新复核。

[放大流程图](docs/images/workflow-tree.svg) · [任务配置](docs/collaboration.md#先做离线规划) · [失败与重试](docs/collaboration.md#怎样避免用旧结果放行)

## 工人面板

**Codex 和 Muse 能独立算出同一个结果吗？** 我们让它们用两种方法拟合同一组模拟吸光度数据，再由 Python 用精确分数核对两份答案。

[![真实任务记录回放。Codex 第二次尝试成功，Muse 一次完成，本地 Python 等两份报告到齐后验算。](docs/images/calibration-panel.png)](docs/live-calibration.md)

| 执行者 | 方法 | 原液浓度 |
|---|---|---:|
| Codex | 中心化求和 | 7.62755102 mg/L |
| Muse Ember 1.1 | 解正规方程 | 7.62755102 mg/L |
| Python | 有理数验算 | 1495/196 mg/L |

第一次 Codex 调用因账号不支持指定模型而失败，验算随即暂停。换用 CLI 默认模型重试后，两份答案都在容差内。Codex 未回报具体模型名。

<details>
<summary><b>展开 54.3 秒的执行时间线</b>　查看失败、重试和最终验算</summary>

![Codex 首次执行 8.24 秒后失败，间隔 31.11 秒重试。Muse 用时 15.57 秒，最后的 Python 检查耗时 127 毫秒。](docs/images/calibration-timeline.svg)

虚线表示等待。把工人累计的 39 秒除以含重试间隔的 54 秒，就是面板显示的平均并发度 `0.7×`。这一次运行只能说明交接和验算成功。比较速度与正确率需要[配对实验](docs/experiments.md)。

</details>

[复现实验](docs/live-calibration.md) · [面板设置](docs/reference.md#调整下一次执行) · [验算代码](examples/check-calibration.py)

## 选择协作方式

| 你的目标 | 模板 | 工作分配 |
|---|---|---|
| 比较几种修复方案 | [`jury`](docs/recipes.md) | 各自提方案，一人实现，另设复核者 |
| 复现数据或科学计算 | [`replicate`](docs/recipes.md#换成复算任务) | 独立复算，逐项比对单位、方法与分歧，只交报告 |
| 排查跨模块问题 | [`specialists`](docs/recipes.md#按专长拆分) | 按专长调查，由同一个工人统一修改 |

要让多人同时写代码，直接用 [`dispatch` 声明任务依赖和文件范围](docs/collaboration.md)。开启 `requireReview` 后，每份改动都需要直接复核，相关复核者必须全部通过。配置可信的 `verify` 检查整体结果，再用 `land` 的 `dryRun` 预览。写回只修改工作区，是否提交由你决定。

## 文档与开发

- **首次配置**　[安装与升级](docs/installation.md) · [模型与推理档位](docs/engines.md) · [自定义引擎](docs/engines.md#自定义引擎)
- **日常使用**　[五个技能与提示词](docs/skills.md) · [复核与返工](docs/collaboration.md#怎样避免用旧结果放行) · [排查问题](docs/reference.md#排查问题)
- **原理与评测**　[大厂与开源项目对照](docs/references.md) · [配对实验](docs/experiments.md) · [Rust 源码](src/) · [构建与测试](docs/reference.md#开发与测试)

在仓库根目录离线检查验算器，需要 Deno 和 Python 3。命令只跑八组合成用例，不会调用模型。

```sh
deno task calibration
```

<p align="center">
  <a href="LICENSE">MIT License</a> · <a href="CHANGELOG.md">v0.11.0 更新日志</a> · <a href=".github/workflows/ci.yml">持续集成</a>
</p>
