<div align="center">

<img src="icon.svg" alt="DeepSeek Harness" width="88" height="88">

# 调度与工人

<div>DeepSeek Harness · Dispatch &amp; Workers</div>

**让不同模型独立求解、交接真实代码、复核彼此的结论。用可执行的检查决定哪些改动能够写回。**

<p>
  <img src="https://img.shields.io/badge/version-v0.8.0-4D6BFE" alt="version">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="license">
  <img src="https://img.shields.io/badge/Rust-Wasm%20%2B%20CLI-B7410E" alt="Rust core">
  <img src="https://img.shields.io/badge/Deno-v2-000000?logo=deno&logoColor=white" alt="Deno v2">
  <img src="https://img.shields.io/badge/调度方-DSH%20·%20Claude%20Code%20·%20Antigravity%20·%20Codex%20·%20OpenCode-4D6BFE" alt="orchestrator hosts">
  <img src="https://img.shields.io/badge/工人引擎-dsh%20·%20claude%20·%20muse%20·%20codex%20·%20gemini%20·%20opencode%20·%20zcode%20·%20kimi%20·%20minimax-4D6BFE" alt="worker engines">
</p>

Parallel coding workers in isolated git worktrees, multi-engine by task — DeepSeek via `dsh`/`claude`, Muse via `muse`, plus `codex`, `gemini`, `opencode`, `zcode`, `kimi`, `minimax` and custom engines; orchestrators in DeepSeek Harness, Claude Code, Antigravity, Codex, and OpenCode.

</div>

<p align="center">
  <a href="#工人面板"><img src="docs/images/worker-panel.jpg" alt="工人面板实拍，显示已落地的 Muse 工人任务、模型与档位信息" width="960"></a>
</p>
<p align="center"><a href="#安装">安装到五个宿主</a> · <a href="#快速开始">快速试用</a> · <a href="#工人面板">工人面板</a></p>

## 先试一轮协作

> 用 harness-design 给这个仓库做离线计划。让 Codex 和 Muse 分别找反例和检查接口，再由 Codex 实现、Muse 独立复核。只用 compose 和 plan，告诉我每一步的输入、检查方法、写入范围和调用次数，先不派工。

| 你想做的事 | 从哪里开始 |
|---|---|
| 让两个模型分别算一遍，再由脚本验算 | [Codex × Muse 实测](docs/live-calibration.md) · [可复跑脚本](test/live-calibration.ts) |
| 给现有项目派活，处理依赖、拒绝与返工 | [多模型协作实战](docs/collaboration.md) · [三种组队模板](docs/recipes.md) |
| 直接在宿主中使用 | [五个技能与提示词](docs/skills.md) · [14 个 MCP 工具](#工具) |
| 判断增加一名工人究竟值不值 | [配对实验与成本](docs/experiments.md) · [大厂与开源设计对照](docs/references.md) |

新版用 **Rust** 处理任务图、交接、审核规则与统计。插件内置 Wasm，继续用 Deno 启动，另提供 Rust 原生离线 CLI。调度方查看 `plan` 后再发起 `dispatch`。复核者拿到真实提交和检查信息，交接时省略作者自评。开启 `requireReview` 后，已改动任务的全部直接复核者必须对当前版本给出通过结论。

同一仓库同时是五种插件，五种调度方共用同一份 harness 服务和 `deliver` 技能；工人引擎有九种内置加自定义，引擎、模型与推理档位都可按任务自由选、混合派发：

| 调度方（你在哪里下命令） | 插件形态 | 工人引擎（九种内置，可按任务混合，另可注册自定义引擎） |
|---|---|---|
| **DeepSeek Harness（DSH）** | DSH 插件 `dsh-parallel-workers`，含输入栏「并行」开关 | `dsh` / `claude`（DeepSeek）· `muse`（Muse Code）· `codex` · `gemini` · `opencode` · `zcode` · `kimi` · `minimax` |
| **Claude Code**（桌面 App / CLI） | Claude Code 插件 `deepseek-harness` | 同上 |
| **Antigravity**（App / IDE / CLI） | Antigravity 插件 `deepseek-harness` | 同上 |
| **Codex**（CLI / App / IDE） | Codex 插件 `deepseek-harness` | 同上 |
| **OpenCode**（CLI / 桌面 App） | 仓库根目录的 `opencode.json` 注册同一 MCP 服务器 | 同上 |

> Antigravity 只是**调度方**，没有同名工人引擎；Codex 和 OpenCode 既是调度方、也有同名工人引擎（`codex` / `opencode`）。各引擎的认证各走各的：`dsh` / `claude` 计费走 DeepSeek（需要 `DEEPSEEK_API_KEY`），`muse` 走本机 Muse 登录态（不需要 DeepSeek key），`minimax` 需要 `MINIMAX_API_KEY`，其余引擎用各自 CLI 的登录态与配置。

## 目录

- [先试一轮协作](#先试一轮协作)

- [流程长什么样](#流程长什么样)
- [特性](#特性)
- [需要什么](#需要什么)
- [安装](#安装)
  - [DeepSeek Harness（DSH）](#deepseek-harnessdsh)
  - [Claude Code](#claude-code)
  - [Antigravity](#antigravity)
  - [Codex](#codex)
  - [OpenCode](#opencode)
- [快速开始](#快速开始)
- [工人面板](#工人面板)
- [用法](#用法)
- [模型与档位选择](#模型与档位选择)
- [各引擎速查](#各引擎速查)
- [工具](#工具)
- [权限和安全](#权限和安全)
- [配置（环境变量）](#配置环境变量)
- [排查问题](#排查问题)
- [开发与测试](#开发与测试)
- [项目结构](#项目结构)
- [更新日志](#更新日志)

## 流程长什么样

```mermaid
flowchart TD
    O["调度方智能体<br/>DSH / Claude Code / Antigravity / Codex / OpenCode"]
    O -->|"dispatch：工作区快照基点<br/>每任务一个 worktree + 分支"| W["工人们并行执行（多引擎，可按任务混合）<br/>各自在 worktree 里改代码、自查、跑 verify"]
    W -->|"wait / result：报告、diff、检查结果"| O
    O -->|"不合格 → retry 续接同一工人对话"| W
    O -->|"integrate：集成 worktree 合并 + 整体检查"| I["冲突？改完 continue / abort<br/>干净则继续"]
    I --> L["land：写进你的工作区<br/>作为未提交改动，不替你 commit"]
    L --> C["cleanup：删 worktree 与分支<br/>日志保留在 runs 目录备查"]
```

展开成文字就是：

```
调度方
  │ dispatch：给工作区拍快照 → 为每个任务建 worktree + 分支 dsh/<run>/<task>
  ├─ 工人 stats ─ dsh headless（DeepSeek）────────────┐
  ├─ 工人 text  ─ codex exec（OpenAI Codex）──────────┤
  └─ 工人 dates ─ minimax（MiniMax 模型）────────────┘ harness 把各自的改动提交到自己分支，逐个跑 verify
     （每个任务可用自己的引擎，上面只是示意；实际派发见快速开始的混合引擎例子）
  │ wait / result：看报告、diff、检查结果；不合格就 retry（续接同一个工人对话）
  │ integrate：在集成 worktree 里合并所有分支，再跑一遍整体检查
  │ land：把结果写进你的工作区，作为未提交的改动（不替你 commit）
  └ cleanup：删掉 worktree 和 dsh/* 分支
```

## 特性

- **真并行，按墙钟算账**：`wait` 的状态表同时给出墙钟时间和工人总耗时之比（如 `3.2x`）。这个比值代表观测到的平均并发度。实际加速比要与同题单工人测量比较。
- **不碰你的分支**：所有内部提交只落在 `dsh/*` 分支上；`land` 只改工作区文件，提交与否永远由你决定。
- **基点是工作区快照**：dispatch 默认把未提交的改动一起快照给工人，共享接口、桩代码、测试可以先写好再分发，不用为了分发先提交一次。
- **冲突有标准流程**：集成冲突停在集成 worktree 里，改完 `continue`；落地时你与dispatch 之后改过的文件自动三方合并，合不了的给冲突标记和 `.harness-incoming` 副本，并逐项报告。
- **返工 cheap**：`retry` 默认续接同一个工人对话（含它的上下文），失败的检查输出自动附上；实在不行才换 `pro` 模型或自己接手。
- **沙箱隔离**（`dsh` 引擎）：每个工人独立的 `DSH_HOME` 和 `workspace-write` 沙箱，只能写自己的 worktree；无人值守时需要人工审批的操作自动拒绝。
- **多引擎混合派发**（见[模型与档位选择](#模型与档位选择)）：九种内置引擎（`dsh`、`claude`、`muse`、`codex`、`gemini`、`opencode`、`zcode`、`kimi`、`minimax`）加自定义引擎，每个任务可单独指定引擎、模型和推理档位；run 级引擎只是默认，第二波也可以加入别的引擎。派发前先用 `engines` 工具看清这台机器上有什么。
- **嵌套调度**：跑在 `claude` / `claude-api` / `codex` 引擎上的工人自己也能拿到 harness 工具再分发子工人（深度上限默认 3，`DS_WORKERS_NESTED=off` 可关）；对称结构意味着任何宿主既能当调度方也能当工人。
- **五宿主一套服务**：Claude Code、DSH、Antigravity、Codex、OpenCode 共用 `~/.deepseek-harness`，每个 run 记下驱动它的服务进程，另一个宿主只会提示不会接管。

## 需要什么

- Git 和 [Deno 2](https://deno.com)。合并多个上游快照需要 Git 2.38+。随包的 Rust/Wasm 不需要本机安装编译器。
- 工人引擎九选一（或自定义，见[自定义引擎](#自定义引擎)）：**DeepSeek Harness 桌面版**（`dsh` 引擎）、Claude Code CLI（`claude` 引擎）、**Muse Code CLI**（`muse` 引擎，需已登录 Muse 账户）、Codex CLI（`codex`）、Gemini CLI（`gemini`）、OpenCode（`opencode`）、ZCode（`zcode`）、Kimi Code CLI（`kimi`）、MiniMax（`minimax`，借 Claude Code 二进制）。都不指定时按 `dsh` → `claude` → `muse` → `codex` → `gemini` → `opencode` → `zcode` → `kimi` 顺序自动探测；派发前可用 `engines` 工具查看本机实际装了哪些、路径在哪。
- DeepSeek API key（仅 `dsh` / `claude` 引擎需要；`muse` 引擎走 Muse 登录态、不用此 key，`minimax` 引擎需要 `MINIMAX_API_KEY`，其余引擎用各自 CLI 的登录态与配置），DeepSeek key 放在环境变量 `DEEPSEEK_API_KEY` 里：
  - **Windows**：用 `setx` 设置后不用重启 App（服务端也会读用户注册表兜底）；
  - **macOS**：GUI 应用继承的是 launchd 环境而非 shell —— 在终端 `export` 后从终端启动宿主，或运行 `launchctl setenv DEEPSEEK_API_KEY "sk-..."` 让所有 GUI 应用可见（见[排查问题](#排查问题)）；
  - **Linux**：写进 shell 配置后重启会话。
- 目标项目得是一个 git 仓库，并且至少有一次提交。
-（仅 Antigravity / Codex / OpenCode 调度方需要）本机装有对应宿主（Antigravity App / IDE / CLI `agy`、Codex CLI / App，或 OpenCode）并已登录；宿主只负责下命令，工人跑在所选引擎上。

## 安装

五种调度方装的是同一个仓库的不同入口，装完都得到同一套工具：`dispatch`、`wait`、`status`、`result`、`retry`、`cancel`、`integrate`、`land`、`cleanup`、`engines`。工具名在不同宿主下可能带前缀（Claude Code / DSH 里是 `mcp__harness__*`，Antigravity / Codex 插件里按插件命名，如 Codex 里是 `harness/status`），以宿主实际给出的工具列表为准。

**更新到最新版**：用本地目录（软链/link 方式）安装的，`git pull` 到最新提交后**新开一个会话**即可（已在跑的 harness 服务进程不会热加载旧代码）；用 GitHub 仓库地址安装的，在宿主的插件页重新安装（或先卸载再装）同一仓库后新开会话。判断是否已更新：启动日志里会打印版本号（如 `deepseek-harness 0.8.0 started`），或调用 `engines` 工具看到新引擎行即为新版。

### DeepSeek Harness（DSH）

在 DSH 里打开 **插件 → 添加插件**，填 GitHub 仓库 `FelixJiashengFu/worker-orchestrator`，或 clone 下来的本地目录路径，点"安装"，再点"立即启用"。插件列表里会出现"DeepSeek 并行工人 (dsh-parallel-workers)"。

也可以用命令行安装，但要先完全退出 DSH 桌面版：

```bash
dsh plugin --profile desktop add github:FelixJiashengFu/worker-orchestrator
```

它在 DSH 里是这样接入的：

- `lib/index.js` 是一个很小的 cordis 宿主插件，用 DSH 自带的 `@deepseek-ai/dsh-mcp-client` 启动 harness 服务（`server/main.ts`）。工具名是 `mcp__harness__dispatch`、`mcp__harness__wait` 等。它还负责"并行"开关背后的 `/parallel` 命令、会话状态和系统提示段。
- `lib/client.js` 是浏览器端，把"并行"按钮放进输入栏右侧的 `conversation.input.right` 座位。
- 同时用 `@deepseek-ai/dsh-skill-filesystem` 加载 `skills/deliver`。
- DSH 的 MCP 工具默认 60 秒超时，插件把它调到 62 分钟，所以 `wait` 可以长时间阻塞。
- 插件配置里有 `deno`（deno 不在 PATH 上时填完整路径）、`toolCallTimeoutMinutes`，以及工人默认项 `defaultEngine` / `defaultModel` / `defaultEffort`（留空即引擎默认；逐任务参数仍可覆盖，见[模型与档位选择](#模型与档位选择)）。

### Claude Code

```bash
claude plugin marketplace add FelixJiashengFu/worker-orchestrator
```

```bash
claude plugin install deepseek-harness@deepseek-harness
```

装好后**新开一个会话**才会加载。桌面 App 和 CLI 都能用。想改代码的话，可以先 clone 下来，再用 `claude plugin marketplace add <本地路径>` 从本地目录安装，改动在新会话里生效。

### Antigravity

Antigravity（App / IDE / CLI）把技能和 MCP 服务器打包成插件安装；本仓库的入口是 `.antigravity-plugin/plugin.json`（声明 `deliver` 技能）加根目录的 `mcp_config.json`（声明 harness 服务器，路径用 `${PLUGIN_ROOT}`）。

**用插件安装（推荐）**——先 clone 到本地（插件要带上同仓库里的 `server/` 和 `skills/`）：

```bash
git clone https://github.com/FelixJiashengFu/worker-orchestrator.git
agy plugin install <clone 下来的本地目录路径>
```

在 Antigravity App 里也可以走插件页的 **+ Install from local directory...**，选择同一目录。装好后新开一个 Antigravity 会话即可：对智能体说"用 DeepSeek 并行把 X 做了"，或调用 `deliver` 技能（`/deliver`）。联网额度被锁（例如个人版 quota 用完）时调度方会直接报错，那与本插件无关——`agy plugin validate` 和安装本身不需要模型额度。

**只配 MCP（不想装插件时）**——把下面片段合并进**全局** `~/.gemini/config/mcp_config.json`，或某个工作区的 `.agents/mcp_config.json`（路径换成你 clone 的绝对路径；`deno` 不在 GUI 的 PATH 上时，把 `command` 换成 deno 的绝对路径）：

```json
{
  "mcpServers": {
    "harness": {
      "command": "deno",
      "args": ["run", "-A", "--no-config", "--quiet", "/绝对路径/deepseek-harness/server/main.ts"],
      "env": { "DENO_NO_UPDATE_CHECK": "1", "DEEPSEEK_API_KEY": "sk-..." }
    }
  }
}
```

技能可单独放：工作区 `.agents/skills/deliver/SKILL.md`，或全局 `~/.gemini/config/skills/deliver/SKILL.md`（内容就是本仓库的 `skills/deliver/SKILL.md`）。

> Claude Code 的入口已在 `.claude-plugin/plugin.json` 中显式指向 `.claude-plugin/mcp.json`。Antigravity 单独使用 `mcp_config.json`。

### Codex

Codex（CLI / App / IDE 扩展）同样以插件形式接入：`.codex-plugin/plugin.json` 声明 `deliver` 技能，`.codex-plugin/mcp.json` 声明 harness 服务器（Codex 方言：相对路径 + `cwd` + `env_vars` 转发 + 62 分钟工具超时；与 Claude Code 的`.claude-plugin/mcp.json` 是两份独立文件、互不干扰），插件市场清单在 `.agents/plugins/marketplace.json`。

```bash
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
```

本地 clone 后也可以从本地目录加市场：`codex plugin marketplace add <本地目录路径>`。装好后新开一个 Codex 会话即可，对智能体说"用 DeepSeek 并行把 X 做了"，或点名 `deliver` 技能。

两个与 Codex 相关的注意点：

- **工具审批**：插件的 `mcp.json` 已声明 `default_tools_approval_mode: "approve"`，harness 工具调用不再逐个弹窗（长阻塞的 `wait` 才能顺畅跑完）；想逐个确认时把该字段改成 `"prompt"` 后重装插件即可。完全只读的无头冒烟可用 `codex exec --sandbox read-only`（真实会话里照常让它先小步确认）。
- **环境转发**：`DEEPSEEK_API_KEY`、`MINIMAX_API_KEY` 与 `DS_WORKERS_*`（含各引擎的二进制覆盖与自定义引擎、嵌套深度变量）通过 `env_vars` 从启动 Codex 的环境转发（`muse` 引擎不需要 DeepSeek key）。GUI 启动的 Codex 若读不到变量，按[排查问题](#排查问题)里的办法处理。

**只配 MCP（不想装插件时）**：

```bash
codex mcp add harness --env DEEPSEEK_API_KEY=sk-... --env DS_WORKERS_ENGINE=muse -- deno run -A --no-config --quiet /绝对路径/deepseek-harness/server/main.ts
```

并在 `~/.codex/config.toml` 里给该服务器补上超时与审批默认：

```toml
[mcp_servers.harness]
tool_timeout_sec = 3720
default_tools_approval_mode = "approve"
```

技能可单独放：项目 `.agents/skills/deliver/SKILL.md`，或全局 `~/.codex/skills/deliver/SKILL.md`（内容就是本仓库的 `skills/deliver/SKILL.md`）。

### OpenCode

OpenCode 作为调度方不需要插件市场：仓库根目录的 `opencode.json` 已经把同一份 harness 服务器注册为 OpenCode 的本地 MCP 服务器（`deno run -A --no-config --quiet ./server/main.ts`，相对项目根目录）。把仓库 clone 下来，在该目录里启动 `opencode` 即可在会话里用上 harness 工具；也可以把这份 `opencode.json` 的 `mcp.harness` 片段合并进你自己的全局 OpenCode 配置（路径换成 clone 的绝对路径）。

```bash
git clone https://github.com/FelixJiashengFu/worker-orchestrator.git
cd worker-orchestrator
opencode
```

装好后新开一个 OpenCode 会话，让调度方按仓库里的 `skills/deliver/SKILL.md`（`deliver` 技能）流程干活即可。注意：OpenCode 既是调度方、也是同名工人引擎（`opencode run`，模型必须写 `provider/model`，见[模型怎么填](#模型怎么填)）；引擎的二进制覆盖与各家 key 通过启动 OpenCode 的环境里的 `DS_WORKERS_*` / `MINIMAX_API_KEY` 等变量传入。本机有哪些引擎可用，派发前用 `engines` 工具确认。

## 快速开始

1. 在任一调度方里打开你的 git 项目，说一句：**"用 DeepSeek 并行把 X 做了"**（或在 DSH 点亮输入栏的「并行」开关，见下文）。
2. 调度方先把共享接口/桩/测试写好（不用提交），按**互不重叠的文件**拆成 3–8 个任务，逐个 `dispatch` 给工人；每个任务可单独选引擎、工人模型与推理档位，不同任务可以用不同引擎（见[模型与档位选择](#模型与档位选择)）。
3. 工人跑的时候，调度方自己做没分出去的部分；用 `wait`（`mode: "any"`）边完成边审。
4. 审不过的用 `retry` 带具体反馈返工；全部合格后 `integrate`（有冲突就地解决并 `continue`）。
5. `land` 把结果写回工作区（未提交）→ 你在真实工作区跑测试、看 `git diff` → 满意再提交 → `cleanup` 收尾。

一个混合引擎派发长这样（一次 dispatch 调用里，三个任务各用一种引擎，文件互不重叠）：

```json
{
  "repo": "/你的/git/仓库",
  "verify": "deno task check && deno task test",
  "tasks": [
    {
      "id": "api",
      "title": "实现 users 接口",
      "engine": "dsh",
      "model": "pro",
      "effort": "high",
      "files": ["server/api/**"],
      "prompt": "按契约实现 users 接口；改完跑 verify 并修复失败项。"
    },
    {
      "id": "ui",
      "title": "前端列表页",
      "engine": "codex",
      "model": "gpt-5-codex",
      "files": ["panel-ui/src/**"],
      "prompt": "按设计稿实现列表页组件；只动 panel-ui/src 前缀目录，不要改构建配置。"
    },
    {
      "id": "docs",
      "title": "补使用文档",
      "engine": "minimax",
      "files": ["docs/**"],
      "prompt": "为已落地的接口补使用文档：含请求响应示例、错误码表与至少两个 curl 例。"
    }
  ]
}
```

要点：repo 是仓库内任意路径（会自动向上找仓库根）；files 声明每个任务的领地，越界改动会被单独报告；verify 是工人交卷时 harness 在其 worktree 里实际执行的检查命令（失败则该任务标记 failed，调度方可用 retry 返工）；engine 不写就继承 run 级默认，本例三个任务各写了自己的、互不影响。派发前先调 engines 工具确认这三个引擎的二进制在本机都找得到（minimax 还需要先设好 MINIMAX_API_KEY），找不到的引擎会在派发时直接报错，不会半路才发现。

## 工人面板

调度方第一次成功发出 `dispatch` 时，harness 服务会自动在本机弹出工人面板（浏览器打开 `http://127.0.0.1:37421/`；`dispatch` 的回复里也带面板地址，随时可再打开）。面板每秒刷新，逐个 run 展示每名工人的情况：

- **工作中**（蓝色呼吸点）：上工准备、执行中、收尾检查——并显示它此刻在做的事、已用步数/工具次数/耗时；
- **休息待命**（灰点）：排队等空位、或已结束停在那里的工人；
- **已完工**（绿点）：附改动文件数与检查结果；
- **失败 / 已超时**（红点）：附错误摘要与检查失败信息。

面板只监听 `127.0.0.1`，数据合并所有共用 `~/.deepseek-harness` 的 harness 服务状态（任一宿主发出的任务都看得到，正在跑任务的那个服务的数据最新鲜）。关闭浏览器页不影响工人继续工作，重新打开地址即可。

五个宿主均调用同一个 MCP 服务，并共用同一套浏览器面板。整块面板都使用 [Liquid Glass UI](https://liquidglass.onemorethink.dev/docs)（上游 [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)，MIT © 2026 Bilal Abdullah Gürşen，许可证随插件分发在 `server/panel-assets/liquid-glass-LICENSE.txt`）：顶部的概览卡、每张工人卡片、卡片上的「更换模型和档位」按钮和设置弹窗都是官方玻璃组件，以 WebGL2 真实折射渲染。浏览器不支持 WebGL2 或未加载前端脚本时，自动回退为原生面板样式，状态查看和设置保存不受影响。

每个工人卡片上都显示当前引擎、模型和推理档位。点「更换模型和档位」可按任务改引擎，选择建议模型，或直接输入该工人引擎支持的模型 ID。保存的设置会在工人下一次启动或重试时生效。对已启动的任务，改动模型或档位后重试会开始新会话，并保留原 worktree 的改动。保存本身不会发起重试。

<p align="center">
  <img src="docs/images/worker-settings.jpg" alt="真实 Muse 试跑任务的设置窗口，选择模型 muse-ember-1.1 和 high 推理档位" width="820">
</p>

上方两张图来自本机 Chrome 的实际运行（概览卡的玻璃由 WebGL2 实时绘制，图里显示的均为提交的请求档位）。概览中的三个开发工人使用 `muse-ember-1.1`，提交档位为 `ultra`（本机账户实际以 `xhigh` 执行）。设置图展示为另一个已完成的真实 Ember 试跑任务调整下次执行的档位。

开关（在启动宿主的环境里设置）：

| 变量 | 作用 |
|---|---|
| `DS_WORKERS_PANEL=0` | 完全关掉面板服务 |
| `DS_WORKERS_PANEL_OPEN=0` | 服务照常提供，但 `dispatch` 时不自动弹浏览器 |
| `DS_WORKERS_PANEL_PORT=<端口>` | 固定端口（默认 `37421`；被另一个 harness 面板占用时直接复用那个地址） |

## 用法

### DSH：输入栏右侧的"并行"开关

DSH 的输入栏右侧、模型选择器左边有一个 **并行** 按钮。点亮后，这个会话进入"并行交付模式"：之后你提的任务里，凡是能拆成三个以上互不相关部分的编码任务，智能体都会按 `deliver` 流程把它分给工人（引擎可在 DeepSeek、Muse、Codex 等之间按任务选）并行完成；小任务或耦合紧的任务照常自己做，并用一句话说明为什么没有拆。再点一下就关掉。

- 也可以输入 `/parallel on`、`/parallel off` 或 `/parallel`（切换）。
- 开关按会话记录，刷新页面或恢复会话后状态不变。
- 实现方式：宿主端在会话日志里写一条 `plugin:parallel-workers/mode` 记录，并通过 `parallel-workers` 投影把状态送到界面；开关打开时，系统提示里会多一段 "Parallel delivery mode is ON…" 的说明。按钮代码在 `lib/client.js`，宿主端代码在 `lib/index.js`。

### 直接说

不开开关也行，直接说："用 DeepSeek 并行把 X 做了"。在 DSH 里也可以用 `deliver` 技能，在 Claude Code 里可以用 `/deepseek-harness:deliver 把 X 做了`，在 Antigravity 里用 `/deliver 把 X 做了`，在 Codex 里点名 `deliver` 技能，在 OpenCode 里让调度方按同一份 `skills/deliver/SKILL.md` 执行。`deliver` 技能（`skills/deliver/SKILL.md`）会让调度方：

1. 先写好共享的接口、桩代码和测试（不用提交：dispatch 默认给工作区拍快照，未提交的改动也会带上）；
2. 按**互不重叠的文件**拆成 3 到 8 个任务，每个任务带完整的提示词和 `verify` 命令；
3. 工人跑的时候，调度方自己做没分出去的部分；
4. 逐个审核结果，不合格就带具体反馈 `retry`；
5. `integrate` 后再 `land`，在真实工作区跑测试，然后交给你决定要不要提交。

## 模型与档位选择

当 `DS_WORKERS_ENGINE=muse` 时，`DS_WORKERS_MODEL` 只给 Muse 任务使用。指定另一引擎时推荐显式传相应模型或 `model: ""` 使用该引擎的默认值。若未设置环境引擎，保留旧版环境模型回退。切换服务商必须先确认目标服务商可以接收这些文件与上游报告。

工人用哪个引擎、什么模型、花多少推理档位，由你（经调度方）自由指定，优先级从高到低：

1. **每任务参数**：`dispatch` 的任务里写 `engine` / `model` / `effort`（`retry` 也可临时换模型与档位）；
2. **本次 run 参数**：`dispatch` 顶层的 `engine` / `model` / `effort`——这里的 `engine` 只是**默认**，每个任务可用自己的 `engine` 覆盖，同一 run 里可以混合多个引擎；
3. **你的默认**：DSH 插件配置页的「默认工人引擎 / 默认模型 / 默认推理档位」，或环境变量 `DS_WORKERS_ENGINE` / `DS_WORKERS_MODEL` / `DS_WORKERS_EFFORT`（Claude Code / Antigravity / Codex / OpenCode 宿主下把它们放进各自的 MCP 配置或启动环境）；
4. **引擎默认**：DeepSeek 引擎默认 `flash`，Muse 引擎默认 `ember`，MiniMax 默认 `MiniMax-M2.5`，其余引擎用各自 CLI 配置的默认模型；档位默认 `max`（引擎没有档位 flag 时不生效，见下）。

### 模型怎么填

| 引擎 | 可用写法 | 默认 |
|---|---|---|
| `dsh` / `claude`（DeepSeek） | `flash` → `deepseek-flash`（claude 引擎为 `[1m]` 变体）、`pro` → `deepseek-v4-pro`、任意 `deepseek-*` 全名（如 `deepseek-chat`、`deepseek-v4-pro[1m]`）、前缀限定 `deepseek:` / `dsh:` / `claude:` | `flash` |
| `muse`（Muse Code） | `spark` → `muse-spark-1.3`、`ember` → `muse-ember-1.1`、`wonder` → `muse-wonder-1.0`、版本形 `spark-1.2` / `ember-1.0`、贡献者形 `spark-contributor`、任意 `muse-*` 全名（目录可用 `muse exec --list-models` 查）、前缀限定 `muse:` | `ember` |
| `codex`（Codex CLI） | 任意模型直接透传（如 `gpt-5-codex`），经 `-m` 传入；前缀限定 `codex:` / `openai:` | 不传则用你 Codex 配置的默认 |
| `gemini`（Gemini CLI） | 任意模型直接透传，经 `-m` 传入；前缀限定 `gemini:` / `google:` | 不传则用 CLI 默认 |
| `opencode`（OpenCode） | **必须写 `provider/model`**（如 `anthropic/claude-sonnet-4-5`、`moonshot/kimi-k2`、`minimax/minimax-m2`），经 `-m` 传入 | 无（必须显式指定） |
| `zcode`（Z.ai ZCode） | 没有模型 flag，不传模型——用 ZCode 配置的 GLM 模型 | ZCode 配置决定 |
| `kimi`（Kimi Code CLI） | 给定模型直接透传（如 `kimi-k2`）；前缀限定 `kimi:` / `moonshot:`；flag 随版本变化，best-effort | CLI 默认 |
| `minimax`（MiniMax） | 别名 `m2` / `m2.1` / `m2.5` 或任意透传模型名；借 Claude Code 二进制打 `https://api.minimax.io/anthropic` | `MiniMax-M2.5` |
| 自定义引擎 | 按你规格里的 `modelFlag` / `defaultModel` / `modelAliases` | 按规格 |

指向别的引擎的前缀写法会被直接拒绝并给出正确用法（例如给 `muse` 引擎传 `flash`、给 `dsh` 引擎传 `spark`，或给 `codex` 引擎传 `deepseek:` 限定），不会静默发错服务端；但 `provider/model` 里的冒号是模型名本身，会保留完整传入。计费上：`pro` 约为 `flash` 的 3–4 倍价格；Muse 档位不走 DeepSeek key，走本机 Muse 账户额度；`minimax` 走 `MINIMAX_API_KEY` 对应账户，其余引擎走各自 CLI 的账户与额度。注意 `mmx` CLI 是多模态工具、不是编程智能体，不能派编程任务——`minimax` 引擎借的是 Claude Code 二进制。

### 推理档位怎么填

八个档位名（`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra`）在支持档位的引擎里通用：`dsh` 就近映射（`none→off`、`minimal→low`、`medium→high`、`ultra→max`），`claude` 同理（`none/minimal→low`、`ultra→max`），`muse` 原样透传，`codex` 经 `-c model_reasoning_effort=<档位>` 传入并按规格映射。`gemini`、`opencode`、`zcode`、`kimi`、`minimax` 在规格里没有档位 flag，传了也不会生效——这些引擎上用更强的模型来提难度。机械性工作用 `low`，硬任务或返工升档到 `max`/`ultra` 是常用打法。

逐引擎的实际落点如下（横线表示该引擎没有对应 flag、档位被忽略）：

| 档位 | dsh | claude | muse | codex | 其余引擎 |
|---|---|---|---|---|---|
| none | off | low | none | minimal | — |
| minimal | low | low | minimal | minimal | — |
| low | low | low | low | low | — |
| medium | high | medium | medium | medium | — |
| high | high | high | high | high | — |
| xhigh | max | xhigh | xhigh | xhigh | — |
| max | max | max | max | xhigh | — |
| ultra | max | max | ultra | xhigh | — |

codex 经 -c model_reasoning_effort=<值> 生效，Codex 本身只认 minimal 到 xhigh，再往上的档位都收敛到 xhigh。claude-api 形态引擎（minimax 与自定义 claude-api）借 Claude Code 二进制，档位本应按 claude 那一行经 --effort 传入；但内置 minimax 规格未声明档位映射，effort 对它不生效，要调难度就换更强的 MiniMax 模型。

### 各引擎速查

派发前先用 `engines` 工具看本机实际装了哪些；下面是每个引擎的安装/鉴权要点与最容易踩的坑。

**dsh（DeepSeek Harness 无头）**：装 DeepSeek Harness 桌面版即有（`DS_WORKERS_DSH` 自定义位置）。需要 `DEEPSEEK_API_KEY`。模型给 `flash`/`pro`/`deepseek-*`，档位经 patch 覆盖生效，支持 `--session-id` 续接。dispatch 示例：`{"id":"t1","engine":"dsh","model":"pro","prompt":"..."}`。

**claude（Claude Code 借 DeepSeek 接口）**：装 Claude Code CLI（`DS_WORKERS_CLAUDE` 自定义）。同样需要 `DEEPSEEK_API_KEY`，harness 会把接口地址设为 `https://api.deepseek.com/anthropic`（`DS_WORKERS_BASE_URL` 可改）。模型名带 `[1m]` 变体（`flash` 实际落为 `deepseek-flash[1m]`）。这是唯一能用 `allowedTools` 细化 shell 白名单的引擎形态，`maxTurns` 对应 `--max-turns`。

**muse（Muse Code）**：装 Muse Code CLI 并登录本机 Muse 账户（`DS_WORKERS_MUSE` 自定义，`DS_WORKERS_MUSE_PROVIDER=echo` 是离线冒烟）。不需要 DeepSeek key。模型给 `spark`/`ember`/`wonder` 或 `muse-*` 全名（`muse exec --list-models` 查目录），`maxTurns` 对应 `--max-model-steps`。Windows 沙箱启动失败时给该任务加 `sandbox: "off"`。

**codex（OpenAI Codex CLI）**：装 Codex CLI 并登录（`codex login`；`DS_WORKERS_CODEX` 自定义）。模型透传给 `-m`（如 `gpt-5-codex`），留空用你 `~/.codex/config.toml` 的默认。事件走 `codex exec --json`，进度（步数/命令/用量）解析真实。续接用 `codex exec resume <会话id>`。嵌套派工使用当前进程的 `-c` 覆盖项。报告型角色开启只读沙箱，不注入嵌套工具。
**gemini（Google Gemini CLI）**：装 Gemini CLI 并登录（`DS_WORKERS_GEMINI` 自定义）。无头走 `-p <提示词> --output-format stream-json`，恒带 `--skip-trust`，沙箱开/关分别对应 `--approval-mode auto_edit`/`yolo`，续接走 `--resume <会话id或latest>`。模型透传给 `-m`，留空用 CLI 默认。没有推理档位 flag，`effort` 被忽略。

**opencode（OpenCode）**：装 OpenCode 并完成至少一家 provider 的鉴权（`opencode auth`；`DS_WORKERS_OPENCODE` 自定义）。模型**必须**写成 `provider/model`（如 `anthropic/claude-sonnet-4-5`、`moonshot/kimi-k2`、`minimax/minimax-m2`），裸名没有默认可落、会被所选 provider 拒绝。事件格式在版本间变化，harness 按纯文本容错解析（进度靠最后输出行，终局以退出码为准）。

**zcode（Z.ai ZCode）**：装 ZCode 桌面/终端包，命令名 `zcode`（`DS_WORKERS_ZCODE` 自定义），在其界面里配好 GLM 模型与登录。一次性模式为 `zcode -p <提示词> --cwd <worktree>`；无头 `-p` 默认自动批准，沙箱开时 harness 追加 `--mode edit` 把权限钉在可编辑。**没有模型 flag**：你在任务里写的 `model` 会被忽略并在 dispatch 回复里给警告，实际用的是 ZCode 配置的模型。

**kimi（Kimi Code，中国站 kimi.com）**：装 Kimi Code CLI（`curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash`，或 brew/npm），首次运行 `kimi` 后用 `/login` 登录（Kimi Code OAuth 或 Moonshot API key；`DS_WORKERS_KIMI` 自定义）。harness 以 `kimi -p <提示词>` 无头启动，给定模型时透传（如 `kimi-k2`）。注意：Kimi Code 的 flag 随版本变化，本规格是 best-effort——如果你的版本提示词参数不同，用[自定义引擎](#自定义引擎)按你的版本重写一份规格覆盖，不要改内置规格猜。

**minimax（MiniMax 模型）**：没有独立的编程智能体 CLI（`mmx` 是多模态工具、派不了编程任务），所以借 Claude Code 二进制打 MiniMax 的 Anthropic 兼容接口 `https://api.minimax.io/anthropic`（`DS_WORKERS_MINIMAX_BASE_URL` 可改）。需要 `MINIMAX_API_KEY`（或 `DS_WORKERS_MINIMAX_KEY`），二进制走 `DS_WORKERS_MINIMAX_BIN` 回退 `DS_WORKERS_CLAUDE`。默认模型 `MiniMax-M2.5`，别名 `m2`/`m2.1`/`m2.5` 可用。同样受嵌套调度注入（与 claude 同路径）。

**自定义引擎**：见下节。起名时避开上面九个保留 id；本机没装的引擎不要派发——`engines` 工具会先告诉你它不存在。
### 按任务混合引擎

`dispatch` 任务里写 `engine` 即为该任务单独选引擎；不写的任务继承 run 级默认（或环境/插件默认）。同一 run 的任务可以跑在不同引擎上，第二波（带同一 `runId`、`base: "integration"` 追加的任务）也可以加入别的引擎。派发前先调用 `engines` 工具查看这台机器实际有哪些引擎、二进制路径和规格，不要派给不存在的引擎。

### 自定义引擎

不用改代码，用环境变量 `DS_WORKERS_CUSTOM_ENGINES` 注册：值可以是 JSON 数组，也可以是存着数组（或单个规格）的 `.json` 文件路径。通用 CLI 规格示例：

```json
[{
  "id": "mycli",
  "label": "My CLI",
  "kind": "generic",
  "eventFormat": "plain",
  "promptDelivery": "prompt-arg",
  "promptFlag": "-p",
  "bin": "mycli",
  "binEnv": "DS_WORKERS_MYCLI",
  "cwdFlag": "--cwd",
  "modelFlag": "-m",
  "jsonFlag": "--json",
  "notes": "What this CLI is and any quirks."
}]
```

规格字段速查（都可选，必填的只有 id / label / kind / eventFormat / promptDelivery / bin）：

| 字段 | 作用 |
|---|---|
| id | 引擎 id：小写字母开头、小写字母数字与 - _ 、最长 40；不能与内置 id 撞名 |
| label | 展示名（状态表、面板、报错里用） |
| kind | generic（声明式 CLI）或 claude-api（借 Claude Code 二进制打兼容接口） |
| eventFormat | 事件解析形态：plain / codex / gemini / claude / dsh / muse / opencode；拿不准就用 plain（容错、退出码为准） |
| promptDelivery | 提示词怎么送：stdin / arg（位置参数）/ prompt-arg（某 flag 的值）/ prompt-file |
| promptFlag | prompt-arg 时提示词 flag（如 -p）；prompt-file 时文件 flag（默认 --prompt-file），如有 |
| prefixArgs | 固定前导子命令，如 ["exec"]、["run"] |
| bin / binEnv / binEnvFallback | 二进制名；覆盖它的环境变量名；主变量没设时的回退变量名 |
| cwdFlag | 传 worktree 目录的 flag（如 --cwd、-C）；进程当前目录本就是 worktree，多数 CLI 可以不填 |
| modelFlag | 模型 flag（--model / -m）；不填则不传模型、任务里的 model 会被忽略并给警告 |
| effortFlag / effortConfigKey | 档位 flag，或经 -c key=值 注入的配置键（如 codex 的 model_reasoning_effort） |
| effortMap | 档位名到该 CLI 取值的映射；没映射到的档位回退到 effortMap.default，再没有就省略档位 flag |
| jsonFlag / jsonFlagValue | 机器可读输出 flag（如 --json）及其取值（如 stream-json）；没有把握就不要填 |
| alwaysArgs | 每次启动恒追加的参数（如 --skip-trust） |
| sandboxOnArgs / sandboxOffArgs | 沙箱开/关时追加的完整参数令牌（按你 CLI 的真实 flag 写，如 -s workspace-write） |
| resumeFlag / resumeArgs | 续接 flag（值带会话 id）或续接参数模板（用 {session} 占位） |
| defaultModel | 不指定模型时的默认（留空 = CLI 自己配置的默认，不传 flag） |
| modelAliases | 别名到模型 id 的映射（大小写不敏感），如 {"m2.5": "MiniMax-M2.5"} |
| qualifiedAliases | 额外接受的前缀限定，如 moonshot: 对 kimi、openai: 对 codex；engine id 本身永远可作前缀 |
| baseUrlEnv / defaultBaseUrl | 仅 claude-api：覆盖接口地址的环境变量名与默认 Anthropic 兼容地址 |
| keyEnvs / keyLabel | 仅 claude-api：key 所在环境变量（按序尝试）与报错里的人类可读名 |
| notes | 规格说明（engines 工具会展示；写清版本差异与坑） |
有 Anthropic 兼容接口的服务商用 `claude-api` 形态：同为一个规格对象，但 `kind` 写 `"claude-api"`、`eventFormat` 写 `"claude"`、`promptDelivery` 写 `"stdin"`、`bin` 一般写 `"claude"`，另外给出 `defaultBaseUrl`（可用 `baseUrlEnv` 命名的环境变量覆盖）、`keyEnvs` / `keyLabel`（服务商 key 取自哪个环境变量）和 `defaultModel` / `modelAliases`，和内置的 `minimax` 引擎同一套字段。

id 规则：`^[a-z][a-z0-9_-]{0,39}$`——小写字母开头，只能含小写字母、数字、`-`、`_`，最长 40 字符；在你自己的列表里不能重复，也不能与内置 id（`dsh`、`claude`、`muse`、`codex`、`gemini`、`opencode`、`zcode`、`kimi`、`minimax`）撞名。`kind` 必须是 `"generic"` 或 `"claude-api"`，`promptDelivery` 是 `stdin` / `arg` / `prompt-arg` / `prompt-file` 之一（`prompt-arg` 时必须给 `promptFlag`），`label` 和 `bin` 必填；写错的条目在生成任何工人之前就报错并指出是第几条。没把握的 flag 不要填：规格里没有的能力会被省略而不是乱猜，因为错一个 flag 就能让无头工人起不来。

### 嵌套调度

结构是对称的：`claude`、`claude-api`（含 `minimax` 与自定义 claude-api 引擎）和 `codex` 引擎跑出的工人，可以拿到同一套 harness 工具，自己再 `dispatch` 子工人。深度由环境变量守护：`DS_WORKERS_DEPTH` 是当前深度，`DS_WORKERS_MAX_DEPTH` 是上限（默认 3），`DS_WORKERS_NESTED=off` 则完全不向工人注入 harness 工具、禁止嵌套。按同一条拆分标准：只有当某个子部分本身又能拆成 3 个以上独立部分时才值得再分发，嵌套的成本和延迟是乘上去的。

注入细节（按引擎）：

- **claude / claude-api（含 minimax）**：harness 为该工人写一份 MCP 配置文件，并以 --strict-mcp-config 叠加其上——只放 harness 这一个服务器（指向插件自带的 server/main.ts），其余 MCP 配置不加载；同时把 harness 工具名加入该工人的允许工具列表。DS_WORKERS_DEPTH 在工人环境里是父进程深度 +1。
- **codex** 通过进程级 `-c mcp_servers.harness=…` 指向插件内的入口，不再将用户配置或登录文件拷贝进运行目录。
- **其余引擎**（dsh / muse / gemini / opencode / zcode / kimi 与 generic 自定义）：本版不注入嵌套工具——它们要么没有可配置的 MCP 通道，要么委派被关；但 DS_WORKERS_DEPTH 仍会透传，子层级派发会被深度守卫拦下。
- **深度守卫**：调度方在 DS_WORKERS_DEPTH >= DS_WORKERS_MAX_DEPTH 时调用 dispatch 会直接报错（说明已到最大深度、请直接工作，不会生成任何工人）；默认上限 3。嵌套服务与父服务共用同一个 ~/.deepseek-harness 状态目录，所以子 run 与父 run 在同一面板可见、同一套日志里可查。
- **责任链不变**：子工人的结果先回到工人那里，由工人汇总进自己的报告；最上层调度方审核的仍是每个一级工人的最终 diff 与检查结果。嵌套适合「一个工人内部的活本身又能拆成 3 份以上」，不适合用来把单个小任务再切碎。

## 工具

| 工具 | 作用 |
|---|---|
| `compose` | 离线生成 `jury`、`replicate`、`specialists` 三类可编辑的派工参数 |
| `plan` | 检查完整任务图、输入依赖与文件重叠。给出最先可启动的任务与关键路径 |
| `insights` | 查看一个 run 的通过与未测结果、框架记录的重试、报告用量及审核缺口 |
| `compare` | 对照两组外部验收结果，报告配对通过率差、区间、精确检验与成本覆盖 |
| `dispatch` | 额外支持 `dependsOn`、`role`、`priority`、`engineLimits`、`maxTokens`、`requireReview` 与 `strictScope`。[参数和示例](docs/collaboration.md)。启动一批任务，可用 `runId` 追加第二波。参数有 `engine`（run 级默认引擎，九种内置或自定义 id，如 `codex`；**只是默认**，可用任务内的 `engine` 逐任务覆盖、混合派发，第二波也可加入别的引擎）、`context`、`verify`、`setup`、`link`、`model`（档位别名/完整 id/前缀限定，见[模型与档位选择](#模型与档位选择)，指向别家引擎的限定拒绝）、每个任务可单独带 `engine` / `model` / `effort`、`effort`（`none`…`ultra`）、`maxParallel`、`timeoutMin`（须为正数）、`permissionMode`、`sandbox`（`on`/`off`，见下） |
| `engines` | 列出本机引擎清单：每个引擎的规格要点（id、binary/env、模型与档位形态）以及二进制是否找到、实际路径。派发前先查这个，别派给不存在的引擎 |
| `wait` | 阻塞等待：`all` 等全部完成，`any` 等到有新任务完成就返回，方便边跑边审。返回状态表、墙钟时间、工人总耗时和 token 用量 |
| `status` | 查看某个 run 的状态；不带参数就列出所有 run |
| `result` | 工人报告、改动文件、越界文件、检查结果，以及 diff（截断显示，另给完整 patch 路径） |
| `retry` | 带反馈让工人返工。换引擎会开启新会话。用 `refreshInputs: true` 让未合并的任务从变更后的依赖重做。默认续接同一个对话（dsh 用 `--session-id`，claude 用 `--resume`），失败的检查输出会自动附上 |
| `cancel` | 停止任务，已做的部分保留在分支上 |
| `integrate` | 在集成 worktree 里合并各分支并跑整体检查。遇到冲突就停下，列出冲突文件，解决后用 `continue: true` 继续 |
| `land` | 把集成结果（或单个任务）写进你的工作区，作为未提交的改动。你在 dispatch 之后改过的文件会做三方合并 |
| `cleanup` | 落地后删除 worktree 和分支；日志保留在 `~/.deepseek-harness/runs/<run>` |

## 权限和安全

**`dsh` 引擎**

- 每个工人在 DSH 的 `workspace-write` 沙箱里运行（Windows 上是受限令牌加 ACL）。文件工具和 shell 命令都只能写自己的 worktree 和一个私有临时目录。
- 需要人工审批的操作，在无人值守时会自动拒绝。
- 每个工人有独立的 `DSH_HOME`（`runs/<run>/dsh/<task>`），不会碰你自己的 DSH 会话和设置。工人规则写在那里的 `AGENTS.md` 里，模型和推理强度通过一个 `--patch` 覆盖文件指定。
- 已知限制：沙箱禁止命名管道，所以 `deno test` 这类测试工具在工人里会直接崩溃。工人会改用类型检查、直接运行代码等方式自查；最终的 `verify` 由 harness 在沙箱外运行，不受影响。
- `link` 共享进来的依赖目录在沙箱里同样只能读、不能写。

**`claude` 引擎**

- 用 `--permission-mode acceptEdits --permission-prompts none` 运行：只能改自己 worktree 里的文件；shell 只允许白名单里的命令（git 只读命令，以及 deno、npm、python、pytest、cargo、go 等常见构建和测试工具），其他一律自动拒绝。
- 白名单只是防止误操作，**不是沙箱**：`node`、`python` 这类解释器本身什么都能执行。
- 工人不加载你的 MCP 服务和用户级设置（`--strict-mcp-config --setting-sources project,local`）。

**`muse` 引擎**

- 无头运行 `muse exec --json`，用 `--workspace` 把工具门控在本工人 worktree（`--worktree off`，不让 Muse 再建一层 worktree），提示词经 `--prompt-file` 投递（工人规则前置在提示词里）。
- 默认（`acceptEdits`）是沙箱保持开启、审批关闭（`--disable-approval`）：工具仍被沙箱限制在工作区内。`bypassPermissions` 对应 `--yolo`（审批与沙箱同时关），只在你明确同意时使用。
- `sandbox: "off"` 只关沙箱（`--disable-sandbox`，审批仍关、工作区门控仍在）。Windows 上 Muse 沙箱的 elevated exec 启动器不可用时，沙箱开着的工人会执行不了任何 shell 命令——dispatch/`retry` 带 `sandbox: "off"`、设环境变量 `DS_WORKERS_SANDBOX=off`，或在工人面板设置里把「沙箱」选关闭，都能让它自己跑测试命令。
- workers 的联网工具、子代理委派与提醒代理均被关掉（`--disable-web-tools` / `--disable-reminders`），登录态走本机 Muse 账户而非环境变量：不需要 `DEEPSEEK_API_KEY`，代码与提示词发往 Meta 而非 DeepSeek。
- 续接返工用 `muse exec --session-id` 回到同一会话；模型名以 `--model` 显式传入，`maxTurns` 对应 `--max-model-steps`；`-contributor` 档位会自动附带 `--contributor-mode on`。

**`codex` / `gemini` / `opencode` / `zcode` / `kimi` 引擎**

- 按 `server/engines.ts` 里的规格无头启动（提示词投递方式各异：位置参数、`-p`、stdin 或文件）：Codex 是 `codex -a never exec --json`，沙箱开时 `-s workspace-write`、关时 `-s danger-full-access`；Gemini 是 `-p … --output-format stream-json`（恒带 `--skip-trust`），审批档位开时 `--approval-mode auto_edit`、关时 `yolo`；OpenCode 是 `opencode run`（模型必须 `provider/model`，输出按纯文本容错解析）；ZCode 是一次性 `-p <提示词> --cwd <worktree> --mode edit`，不传模型、走它配置的 GLM；Kimi 是 `-p`，flag 随版本变化、属于 best-effort（与你本机版本不符时用自定义引擎规格覆盖）。
- 规格里没写明的限制不要假设它们存在：每个结果都要看 `Outside the task's scope`（越界文件）一节再下结论，审核标准对所有引擎一样（见[用法](#用法)的流程）。

**`minimax` 引擎**

- 借 Claude Code 二进制打 MiniMax 的 Anthropic 兼容接口：地址默认 `https://api.minimax.io/anthropic`（`DS_WORKERS_MINIMAX_BASE_URL` 可覆盖），key 取 `MINIMAX_API_KEY`（或 `DS_WORKERS_MINIMAX_KEY`），默认模型 `MiniMax-M2.5`，二进制走 `DS_WORKERS_MINIMAX_BIN`（回退 `DS_WORKERS_CLAUDE`）。`mmx` CLI 是多模态工具、不是编程智能体，请不要用它派编程任务。

**所有引擎都适用**

- `permissionMode: "bypassPermissions"` 会去掉所有限制（dsh 下就是 `danger-full-access`，muse 下是 `--yolo`），只在你明确同意时使用。
- 沙箱可与审批模式分开调整：`sandbox: "on" | "off"`（run 级默认值、单任务覆盖、环境变量 `DS_WORKERS_SANDBOX`、工人面板设置里的「沙箱」栏，下次启动/重试生效）。默认跟随审批模式——`acceptEdits` 开沙箱、`bypassPermissions` 关沙箱；显式 `on` 时即使审批模式是 `bypassPermissions` 也保持沙箱（muse 为沙箱开+审批关）。关沙箱的映射：dsh 同 `danger-full-access`，claude 映射为 `bypassPermissions`，通用引擎走各自规格的 `sandboxOffArgs`（如 codex `-s danger-full-access`、gemini `--approval-mode yolo`）。
- 内部提交只出现在 `dsh/*` 分支上，作者是 “DeepSeek Harness”，并且会跳过仓库的 hooks。**你的分支永远不会被提交**：`land` 只修改工作区文件。
- 代码和提示词会发到对应引擎的提供方服务器并按其账户计费（`dsh`/`claude` 走 DeepSeek，`muse` 走 Meta，`codex` 走 OpenAI，`gemini` 走 Google，`minimax` 走 MiniMax，其余走各自 CLI 的服务商）。只在你信任的仓库上用（宿主只负责调度，工人走哪家由任务所选引擎决定）。
- 关闭会话、或在 DSH 里关掉插件时，harness 服务会退出，正在运行的工人会被结束，避免在后台继续扣费；之后可以用 `retry` 接着做。
- Claude Code、DSH、Antigravity、Codex 与 OpenCode 可以同时开着，它们共用 `~/.deepseek-harness`。每个 run 会记下驱动它的服务进程；那个进程还活着时，另一边只会提示"由另一个 harness 服务在跑"，不会接管或改动这个 run。

## 配置（环境变量）

| 变量 | 默认值 | 作用 |
|---|---|---|
| `DS_WORKERS_ENGINE` | 自动探测：`dsh` → `claude` → `muse` → `codex` → `gemini` → `opencode` → `zcode` → `kimi` | 默认的工人引擎（九种内置 id 或自定义引擎 id；只是默认，任务的 `engine` 可覆盖。Antigravity 只是调度方，Codex / OpenCode 既是调度方也是同名引擎） |
| `DS_WORKERS_DSH` | Windows: `%LOCALAPPDATA%\Programs\DeepSeek Harness`；其余平台: PATH 与常见安装位置（含 macOS 的 `/Applications/DeepSeek Harness.app`） | DSH 的位置（目录、可执行文件或 macOS 的 `.app` 包） |
| `DS_WORKERS_HOME` | `~/.deepseek-harness` | 存放 worktree、日志和状态 |
| `DS_WORKERS_MAX_PARALLEL` | `12` | 全局同时运行的工人上限（每个 run 默认 6 个）；非数字或 ≤0 时回退到 12 |
| `DS_WORKERS_CLAUDE` | `~/.local/bin/claude(.exe)`，或 PATH 里找到的 | `claude` 引擎用的可执行文件 |
| `DS_WORKERS_MODEL` | 无（按引擎默认：`flash` / `ember` / `MiniMax-M2.5` 等） | 默认工人模型，写法见[模型与档位选择](#模型与档位选择)；DSH 插件里对应配置页的「默认模型」，Antigravity / Codex / OpenCode 侧放进各自 MCP 配置或启动环境 |
| `DS_WORKERS_EFFORT` | `max` | 默认推理档位（`none`…`ultra`）；非法值会被忽略并在 dispatch 时给出警告 |
| `DS_WORKERS_SANDBOX` | 无（跟随 `permissionMode`） | 默认沙箱开关（`on`/`off`），被 dispatch 的 `sandbox` 参数覆盖；非法值会被忽略并在 dispatch 时给出警告。Windows 上 muse 工人普遍跑不了 shell 命令时设 `off` |
| `DS_WORKERS_MUSE` | `~/.local/bin/muse(.exe)`，或 PATH 里找到的 | `muse` 引擎用的 `muse` 可执行文件 |
| `DS_WORKERS_MUSE_PROVIDER` | `meta` | `muse` 引擎的 provider；`echo` 是无需任何账户的离线冒烟模式（不走真实模型、拒绝 `--model`/`--reasoning-effort`） |
| `DS_WORKERS_BASE_URL` | `https://api.deepseek.com/anthropic` | `claude` 引擎用的 Anthropic 兼容接口地址 |
| `DS_WORKERS_VERIFY_TIMEOUT_MIN` | `15` | 单次 setup 或 verify 的时间上限（分钟）；非数字或 ≤0 时回退到 15 |
| `DS_WORKERS_CODEX` | PATH 里找到的 `codex` | `codex` 引擎用的可执行文件（Codex 宿主侧已在 `.codex-plugin/mcp.json` 的 `env_vars` 里转发） |
| `DS_WORKERS_GEMINI` | PATH 里找到的 `gemini` | `gemini` 引擎用的可执行文件 |
| `DS_WORKERS_OPENCODE` | PATH 里找到的 `opencode` | `opencode` 引擎用的可执行文件 |
| `DS_WORKERS_ZCODE` | PATH 里找到的 `zcode` | `zcode` 引擎用的可执行文件 |
| `DS_WORKERS_KIMI` | PATH 里找到的 `kimi` | `kimi` 引擎用的可执行文件 |
| `DS_WORKERS_MINIMAX_BIN` | 回退 `DS_WORKERS_CLAUDE`，再到 PATH 里的 `claude` | `minimax` 引擎借用的 Claude Code 二进制 |
| `DS_WORKERS_MINIMAX_BASE_URL` | `https://api.minimax.io/anthropic` | `minimax` 引擎的 Anthropic 兼容接口地址 |
| `MINIMAX_API_KEY`（或 `DS_WORKERS_MINIMAX_KEY`） | 无（必填） | `minimax` 引擎的服务商 key |
| `DS_WORKERS_CUSTOM_ENGINES` | 无 | 自定义引擎规格：JSON 数组，或存着数组/单个规格的 `.json` 文件路径（见[自定义引擎](#自定义引擎)） |
| `DS_WORKERS_DEPTH` | `0`（宿主派发工人时由 harness 设置） | 当前嵌套深度 |
| `DS_WORKERS_MAX_DEPTH` | `3` | 最大嵌套深度；超过后不再向工人注入 harness 工具 |
| `DS_WORKERS_NESTED` | 无（视为开） | 设为 `off` 完全禁止嵌套调度（工人不拿到 harness 工具） |

## 排查问题

- **每个任务的日志在哪？** 完整事件流在 `runs/<run>/<task>.jsonl`，stderr 在 `<task>.stderr.txt`，检查输出在 `<task>.verify.txt`，patch 在 `<task>.patch`。服务日志是 `~/.deepseek-harness/server.log`。`dsh` 工人的会话、规则（`AGENTS.md`）和模型覆盖文件（`worker.patch.yml`）在 `runs/<run>/dsh/<task>`。
- **`DEEPSEEK_API_KEY is not set`**：按上面[需要什么](#需要什么)里对应平台的办法设置后重启宿主会话。macOS 上 GUI 应用看不到 `~/.zshrc` 里 export 的变量，请用 `launchctl setenv DEEPSEEK_API_KEY "sk-..."`（对之后启动的 GUI 应用生效），或干脆从终端启动对应宿主。
- **MCP 服务器启不来 / 找不到 `deno`**：GUI 启动的宿主 PATH 往往没有 Homebrew。DSH 插件可直接在插件配置里把 `deno` 填成绝对路径（如 `/opt/homebrew/bin/deno`）；Claude Code / Antigravity 侧把 `.claude-plugin/mcp.json` / `mcp_config.json` 的 `command` 换成绝对路径；`DS_WORKERS_DSH`、`DS_WORKERS_CLAUDE` 同理填绝对位置。
- **找不到 `dsh`**：先确认桌面版已装。服务端会按 `DS_WORKERS_DSH` → PATH → Homebrew 常见位置 → macOS 应用包 `/Applications/DeepSeek Harness.app` 的顺序探测；都落空时把 `DS_WORKERS_DSH` 设为 `.app` 包路径（macOS）或安装目录（Windows）。
- **`link` 里的目录是指向主仓库的 junction（目录联接）**。需要改依赖时改用 `setup`。
- **Antigravity 里报错像"quota reached / RESOURCE_EXHAUSTED"**：那是 Antigravity 账户的模型额度问题，与本插件无关；等额度重置或换账号后再让它调度，工人的 DeepSeek 额度不受影响。
- **Codex 里 harness 工具不可用**：先 `codex mcp get harness` 看解析出的命令/参数/`cwd` 是否指向插件安装目录、默认工具超时是否 3720 秒。若工具调用被审批策略拦住（无头 `codex exec` 下的 `approval policy is never`），插件默认已声明 `default_tools_approval_mode: "approve"`；仍被拦时多半是本机 config.toml 里对该服务器另有策略覆盖。不要改用`.claude-plugin/mcp.json` 的写法给 Codex——它用 `${CLAUDE_PLUGIN_ROOT}`，Codex 不展开，会导致握手失败（Codex 的镜像行为若把 Claude marketplace 的同名插件也注册进来，以 Codex marketplace 安装的那份为准）。
- **`muse` 工人起不来或立刻失败**：先在终端跑 `muse --version` 和 `muse exec --provider echo --json "reply ok"` 检查本地 CLI。echo 不会验证真实模型访问权限或账户额度；二进制不在常见路径时设 `DS_WORKERS_MUSE` 为绝对路径。任务的 stderr 在 `<task>.stderr.txt`，事件流在 `<task>.jsonl`。
- **某个引擎的工人报「CLI not found」**：先调用 `engines` 工具看这台机器上每个引擎的二进制到底找到没有、路径是什么；找不到时装对应 CLI、把 `DS_WORKERS_CODEX` / `DS_WORKERS_GEMINI` / `DS_WORKERS_OPENCODE` / `DS_WORKERS_ZCODE` / `DS_WORKERS_KIMI`（或 `DS_WORKERS_MINIMAX_BIN`）设为绝对路径，或给这个任务换一个本机有的引擎。`minimax` 还要确认 `MINIMAX_API_KEY` 已设置（不要用 `mmx`，它不是编程智能体）。
- **`opencode` 任务的模型被拒或答非所问**：`opencode` 引擎要求模型写成 `provider/model`（如 `anthropic/claude-sonnet-4-5`），裸模型名没有默认可落。
- **工人写完代码却说跑不了检查命令**（Windows 上 Muse 沙箱启动失败、shell 全被拒）：dispatch 或 `retry` 带 `sandbox: "off"`，或在工人面板设置里把该工人的「沙箱」选关闭（下次启动/重试生效），或全局设 `DS_WORKERS_SANDBOX=off` 重启宿主。

- **工人面板没弹出来**：面板服务可能已经在跑（dispatch 回复里会写 (already open)），这时不会重复弹窗——直接打开 http://127.0.0.1:37421/ 即可（端口被 DS_WORKERS_PANEL_PORT 改过时用对应端口）。想让自己那次 dispatch 必弹浏览器，关掉已有的面板服务进程再派发；或设 DS_WORKERS_PANEL_OPEN=0 后永远不自动弹、只手动开地址。注意已打开的面板页面连的是启动它的那个服务进程：换了新版插件要新开会话才会看到新面板样式。
- **Unknown engine / 模型指向别家引擎被拒**：任务里的 engine 写了不存在的 id（拼错、或本机没装且没注册自定义）会在派发前报错并列出全部已知 id；模型带了别的引擎前缀（给 codex 传 deepseek:、给 muse 传 flash）同理被拒。先调 engines 工具确认 id 与本机可用性，再逐任务改对（opencode 记得写 provider/model）。
- **dispatch 提示已到最大嵌套深度**：说明当前进程的 DS_WORKERS_DEPTH 已达 DS_WORKERS_MAX_DEPTH（默认 3）——这是防无限递归的守卫，该层工人应直接把活做完。确需更深时在启动最上层宿主的环境里调大 DS_WORKERS_MAX_DEPTH 后重启，成本和延迟按层乘上去，不建议超过 3。
- **Codex 工人看不到嵌套工具**。核对深度、`DS_WORKERS_NESTED`、角色及 CLI 是否支持 `-c`。检查该任务的 stderr。调研与复核角色不注入嵌套工具。
- **zcode / kimi 工人行为不对（模型没变、参数报错）**：zcode 规格不传模型是设计如此（用它自己的 GLM 配置），任务里写 model 只会得到「被忽略」警告。kimi 的 -p 参数随版本变化；两者都不要指望 harness 猜对——按你的二进制版本用自定义引擎规格覆盖 prefixArgs/promptFlag/modelFlag 后再派发。
- **minimax 报缺少 key**：设好 MINIMAX_API_KEY（或 DS_WORKERS_MINIMAX_KEY）并重启宿主会话；不要用 mmx（多模态工具、不是编程智能体）。先用 engines 工具确认 minimax 行为 available（借的 claude 二进制找到没有），再单独验证 key 能调通该端点。

## 开发与测试

Rust 贡献者可按[构建说明](docs/collaboration.md#rust-和宿主各负责什么)运行 `cargo test --locked` 和 `deno task wasm`。修改内核后记得同步提交生成的 Wasm。CI 分别对随包版本和源码重建版执行离线测试。科学验算另有 `deno task calibration`，只使用合成数据。

`deno task test` 会按 DSH、Claude Code、Antigravity、Codex、OpenCode 的启动配置启动实际 MCP 子进程，检查工具列表（含 `engines`），并验证同一面板服务能提供内置静态资源和模型设置入口。运行插件只需要 Deno。修改前端时使用 `npm --prefix panel-ui ci` 和 `npm --prefix panel-ui run build` 重建随插件发布的资源。

```bash
deno task check   # 类型检查（server + 全部测试）
deno task lint    # server lint（零警告）
deno task test    # 离线单元测试，不消耗任何模型额度
```

`deno task test`（`test/unit.ts`）覆盖：`util.ts` 纯函数（环境变量整数解析、glob 作用域、行尾字节处理、格式化、多引擎模型解析矩阵与 effort 映射、环境默认项）、`engines.ts` 引擎注册表（内置规格、自定义引擎校验、嵌套深度守护、`engines` 清单工具）、`git.ts` 在临时仓库里的快照/hash/checkpoint、`dispatch` 的输入校验（坏任务 id、重复 id、非法 `effort`/`timeoutMin`/`maxParallel`、指向别家引擎的模型——都要求在生成任何工人之前抛错；逐任务引擎与第二波加入新引擎则合法）、`muse` 事件解析（会话/步数/工具/用量/终态）、用假 `muse` 二进制跑通的 muse 引擎全流程（提示词文件、环境默认模型/档位落盘、无 DeepSeek key），以及五宿主插件清单的可解析性与版本号一致性。

两项需要真实 DeepSeek key 的端到端测试（会花少量额度）：

```bash
deno run -A --no-config test/e2e.ts <一个空的临时目录> [engine]（任意引擎 id，缺省自动探测；内置示例 dsh / claude / muse）
```

这个测试会建一个小的 Deno 库，派出 5 个工人（其中两个故意改同一行，用来测试冲突处理），然后把集成、落地（主工作区同时有一处并发修改）和清理整个流程走一遍，最后逐项打印 PASS/FAIL。历史实测记录（2026-10-23，10 项检查全部通过）：`dsh` 引擎墙钟 44 秒、工人耗时合计 1 分 54 秒；`claude` 引擎墙钟 29 秒。结论见仓库提交历史（`f0d6811`）。

```bash
deno run -A --no-config test/plugin-smoke.ts <一个空的临时目录>
```

这个测试会用 `--plugin-dir` 启动一个真实的 Claude Code 会话（跑在 DeepSeek 上），确认 harness 工具能加载，并确认 150 秒的 `wait` 不会被客户端的 MCP 超时打断。

Antigravity 插件清单本地校验：

```bash
agy plugin validate <本仓库目录> --strict   # skills 5 · mcpServers 1
```

Codex 插件清单本地校验（会把市场与插件装进本机 Codex 配置，可用 `codex plugin remove` / `codex plugin marketplace remove` 还原）：

```bash
codex plugin marketplace add <本仓库目录>
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness   # 确认解析出 deno 启动命令、3720 秒工具超时与 approve 审批模式
```

## 项目结构

```
worker-orchestrator/
├── Cargo.toml               # 原生 CLI 和 Wasm 共用的 Rust 库
├── src/                     # compose、plan、evidence、eval 和两个入口
├── scripts/build-core.ts    # 离线构建和模块导出检查
├── examples/                # 协作参数、配对样本、精确验算程序
├── server/                  # harness MCP 服务（Deno，零外部依赖，五宿主共用）
│   ├── core.ts              # 调用随包的 worker_orchestrator.wasm
│   ├── main.ts              #   stdio JSON-RPC 入口 + 工具的 schema（含 engines 清单工具）
│   ├── panel.ts             #   工人状态面板（本地网页，dispatch 成功后自动打开）
│   ├── harness.ts           #   run/任务模型、调度器、工具的实现
│   ├── git.ts               #   worktree、快照基点、checkpoint、diff/落地
│   ├── engines.ts           #   引擎注册表：内置九引擎 + 自定义引擎、模型/档位解析、嵌套深度守护
│   └── util.ts              #   路径、进程、环境变量、引擎探测、模型与档位解析
├── lib/                     # DSH 插件宿主端 + 浏览器端
│   ├── index.js             #   挂 MCP 客户端与技能、并行模式投影与 /parallel 命令
│   └── client.js            #   输入栏「并行」开关（conversation.input.right）
├── skills/                  # deliver 与规划、复核、复算、评测技能
├── opencode.json            # OpenCode 调度方注册（同一 MCP 服务器，相对项目根）
├── .claude-plugin/          # Claude Code 插件清单 + marketplace
├── .antigravity-plugin/     # Antigravity 插件清单（plugin.json）
├── .codex-plugin/           # Codex 插件清单（plugin.json）+ Codex 方言 MCP 配置（mcp.json）
├── .agents/plugins/         # Codex marketplace 清单（marketplace.json，插件源为仓库根 "./"）
├── .claude-plugin/mcp.json  # Claude Code 方言的 MCP 配置（${CLAUDE_PLUGIN_ROOT}，Codex 不读）
├── mcp_config.json          # Antigravity 插件的 MCP 配置（deno + ${PLUGIN_ROOT}）
├── cordis.patch.yml         # DSH bundle 挂载行
├── locale/                  # DSH 插件中英文元信息
├── test/                    # unit.ts（离线，含假 muse 全流程与引擎注册表）/ e2e.ts / plugin-smoke.ts（需真实 key）
└── icon.svg                 # 插件图标（双叉扇出：一个调度方分出多路工人）
```

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。当前版本 **v0.8.0** 采用 Rust 协作内核，保留九种内置引擎、五个宿主入口与现有面板。

## 许可证

[MIT](LICENSE)
