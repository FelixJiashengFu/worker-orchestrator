[首页](../README.md) · [模型与引擎](engines.md) · [协作实战](collaboration.md) · [工具手册](reference.md) · [技能](skills.md)

# 安装与升级

宿主负责调度，工人引擎负责执行。同一台机器可以同时使用多个宿主，先安装你日常使用的那一个。

## 需要什么

本版本内置[研究工作台](research.md)和[数学研究](mathematics.md)。研究设计与配对计算使用 Deno 和随包提供的 Wasm。数学页按需启动 Node.js 22.19+（22.x）或 24+。实际启动数学成员还需要已登录的 Codex CLI。数学内核随插件交付，无需另装数学插件。

0.11.0 新增[风险调度、经验库与最终验收](workflow.md)。[连接指南](bridge.md)介绍 Hub、额度和云端使用。Hub 和云端会话需要 Deno 2.7+。额度检测按需启用。

- Git、[Deno 2](https://deno.com/) 和目标仓库的访问权限。合并多个上游快照需要 Git 2.38+。插件已经包含 Rust/Wasm。
- 在有初始提交的 Git 项目中试用。选择一个能启动 MCP 的宿主和至少一个可用的工人引擎。规划时无需启动工人。
- 每家提供方分别认证。下表列出实际派工的要求。使用前确认哪些引擎有权接收代码及上游报告。

| 工人引擎 | 所需认证 |
|---|---|
| `dsh`、`claude` | 两者都走 DeepSeek，需 `DEEPSEEK_API_KEY` |
| `muse` | 本机 Muse 账户 |
| `codex`、`gemini`、`opencode`、`zcode`、`kimi`、`qoder`、`qoder-acp`、`stepfun`、`stepfun-acp`、`antigravity`、`antigravity-acp` | 对应 CLI 的登录或服务商配置 |
| `minimax` | Claude Code 可执行文件与 `MINIMAX_API_KEY` |

未指定引擎时，调度器依次尝试 `dsh`、`claude`、`muse`、`codex`、`gemini`、`opencode`、`zcode`、`kimi`、`qoder`。用 `engines` 检查程序路径，再用[引擎指南](engines.md)选择任务模型。找到程序不代表额度可用。

通过宿主的受信配置传递所需环境变量，避免把密钥写进项目、命令历史或提示词。Windows 可用用户环境变量，服务也会查询用户注册表。macOS 图形应用可能读不到终端的 `export`，可从已配置的终端启动宿主。Linux 可使用启动进程的环境。

## 安装

| 选择入口 | 如何接入 |
|---|---|
| [Codex](#codex) | 插件市场，支持 CLI、App 和 IDE |
| [Step Code](#step-code) | StepFun 插件包或 TOML 配置 |
| [其他本地助手](hosts.md) | 按宿主生成独立的 JSON 或 TOML |
| [Qoder](#qoder) | IDE 导入本地插件，CLI 用 `qoder plugins install .` |
| [Claude Code](#claude-code) | 插件市场，桌面与 CLI 共用 |
| [DeepSeek Harness](#deepseek-harnessdsh) | DSH 插件并提供会话级并行开关 |
| [Antigravity](#antigravity) | 安装本地插件目录或单独配置 MCP |
| [OpenCode](#opencode) | 项目级 `opencode.json` 或全局配置 |

每个宿主连接同一套 [25 个工具](reference.md#工具)。工具前缀依宿主而异。Claude Code 与 DSH 常用 `mcp__harness__*`，以宿主列出的名称为准。[主控与工人对照表](hosts.md)列出每个本地工具的两个调用方向。

### Step Code

StepFun 的 [Step Code CLI](https://platform.stepfun.com/docs/zh/step-code/installation) 使用 `step` 命令。运行 `step --version`、`step auth check --provider step` 核实程序与账号。未登录时运行 `step login`。

使用支持本地插件的版本时，导入发布附件中的 Step Code ZIP。根目录的 [step.plugin.json](../step.plugin.json) 声明六个技能，并以插件目录为工作目录启动 `server/main.ts`。如果客户端只支持[配置 MCP](https://platform.stepfun.com/docs/zh/step-code/customization/mcp)，请在解压后的完整仓库中运行 `deno task host stepfun --check`，将生成的 TOML 部分合并到 `~/.stepcode/config.toml`。两种方式选择一种即可。

原生插件中的工具名通常形如 `deepseek-harness__harness__plan`。直接配置 MCP 时通常为 `harness__plan`。看到 `no active step plan subscription` 说明当前账号不具备所选服务的推理权限，需核对已有套餐或选择已配置且获准使用的模型。

在新会话里让 Step Code 用 `harness` 的 `plan` 预演[两阶段样例](../examples/stepfun-plan.json)。从其他主控派工时可选 `stepfun` 或 `stepfun-acp`，两者共用本机登录或 `STEP_API_KEY`。如果本机另有同名的证书管理命令，请用 `DS_WORKERS_STEPFUN` 指定 Step Code 可执行文件的完整路径。

### Qoder

**作为主控**。安装 Git 和 Deno 2，确保从 Qoder 启动时也能找到 `deno`。按 [Qoder 官方指南](https://docs.qoder.com/cli/installation)安装 CLI。在本仓库根目录运行以下命令。登录只需在首次使用或登录过期时完成。

```sh
qoder login
qoder plugins validate . --strict
qoder plugins install .
qoder plugins list
```

在 [Qoder IDE 的插件设置](https://docs.qoder.com/zh/extensions/plugins)中也可从本地文件夹导入。如果列表已显示启用的 `deepseek-harness`，直接新开会话，避免重复注册同名 MCP。按 [Qoder 插件规范](https://docs.qoder.com/zh/developers/plugins/specification)，清单在 [plugin.json](../.qoder-plugin/plugin.json)，[MCP 配置](../.qoder-plugin/mcp.json) 使用 `${QODER_PLUGIN_ROOT}` 定位服务，超时 62 分钟。CLI 从插件根目录自动发现六个技能。

用以下请求检查主控。也可先运行 `qoder --plugin-dir .` 临时加载，再决定是否安装。预演不会启动工人，主控模型本身可能消耗额度。

> 只用 harness 的 engines 和 plan。看看 qoder 与 qoder-acp 是否可用，再规划一个由 qoder 写 README.md、qoder-acp 独立复核的流程。不要派工或改文件。

**作为工人**。需要单独完成 [Qoder CLI 登录](https://docs.qoder.com/cli/authentication)。执行 `qoder status` 和 `qoder --list-models` 核对账号及可用模型。插件会优先找 Windows 原生入口 `~/.qoder/bin/qodercli/qodercli.exe`，仅安装 IDE 不足以执行工人任务。

- `qoder` 使用标准输入和流式 JSON，支持指定模型、`maxTurns` 和续接。`qoder-acp` 使用 [ACP v1](https://docs.qoder.com/cli/acp)，模型 ID 必须由会话声明。
- 两个入口默认沿用 Qoder 的模型。若 Auto 被拒绝，可将 `DS_WORKERS_QODER_MODEL` 设为账号已配置的模型 ID。任务中的显式模型优先。自定义模型的显示名称和 ID 可能不同。不要把个人配置或令牌提交到仓库。
- 工人启用 `--strict-mcp-config`，只加载用户级设置。调研与复核请求 Read、Glob、Grep，写入任务增加 Edit 和 Write。两种权限模式均不开放终端或嵌套派工。工具限制不提供系统级隔离。测试命令可交给调度方的 `verify`。

将[写入与复核示例](../examples/qoder-plan.json)交给 `plan` 即可离线预演。需要真实测试时，在本仓库中运行 `deno run -A --no-config test/qoder-smoke.ts --live`。它会在临时仓库中改一行、独立复核、合并并核对结果，调用两个工人并可能消耗额度。可在 `--live` 后依次指定 CLI 和 ACP 模型 ID。

### Codex

Codex（CLI / App / IDE 扩展）同样以插件形式接入：`.codex-plugin/plugin.json` 指向包含六个技能的 `skills/` 目录，`.codex-plugin/mcp.json` 声明 harness 服务器（Codex 方言：相对路径 + `cwd` + `env_vars` 转发 + 62 分钟工具超时；与 Claude Code 的 `.claude-plugin/mcp.json` 是两份独立文件、互不干扰），插件市场清单在 `.agents/plugins/marketplace.json`。

```bash
codex plugin marketplace add FelixJiashengFu/worker-orchestrator
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness
```

本地 clone 后也可以从本地目录加市场：`codex plugin marketplace add <本地目录路径>`。装好后新开一个 Codex 会话即可，对智能体说"用 harness-design 规划一次协作，只预览，不派工"，或点名 `deliver` 技能。

两个与 Codex 相关的注意点：

- **工具审批**：插件的 `mcp.json` 已声明 `default_tools_approval_mode: "approve"`，harness 工具调用不再逐个弹窗（长阻塞的 `wait` 才能顺畅跑完）；想逐个确认时把该字段改成 `"prompt"` 后重装插件即可。完全只读的无头冒烟可用 `codex exec --sandbox read-only`（真实会话里照常让它先小步确认）。
- **环境转发**：`DEEPSEEK_API_KEY`、`MINIMAX_API_KEY` 与 `DS_WORKERS_*`（含各引擎的二进制覆盖与自定义引擎、嵌套深度变量）通过 `env_vars` 从启动 Codex 的环境转发（`muse` 引擎不需要 DeepSeek key）。GUI 启动的 Codex 若读不到变量，按[排查问题](reference.md#排查问题)里的办法处理。

**只配 MCP（不想装插件时）**：

```bash
codex mcp add harness --env DS_WORKERS_ENGINE=muse -- \
  deno run -A --no-config --quiet /绝对路径/worker-orchestrator/server/main.ts
```

并在 `~/.codex/config.toml` 里给该服务器补上超时与审批默认：

```toml
[mcp_servers.harness]
tool_timeout_sec = 3720
default_tools_approval_mode = "approve"
```

技能可单独放：项目 `.agents/skills/deliver/SKILL.md`，或全局 `~/.codex/skills/deliver/SKILL.md`（内容就是本仓库的 `skills/deliver/SKILL.md`）。

### Claude Code

```bash
claude plugin marketplace add FelixJiashengFu/worker-orchestrator
claude plugin install deepseek-harness@deepseek-harness
```

装好后**新开一个会话**才会加载。桌面 App 和 CLI 都能用。想改代码的话，可以先 clone 下来，再用 `claude plugin marketplace add <本地路径>` 从本地目录安装，改动在新会话里生效。

### DeepSeek Harness（DSH）

在 DSH 里打开 **插件 → 添加插件**，填 GitHub 仓库 `FelixJiashengFu/worker-orchestrator`，或 clone 下来的本地目录路径，点"安装"，再点"立即启用"。插件包名是 `dsh-parallel-workers`。

也可以用命令行安装，请先完全退出 DSH 桌面版：

```bash
dsh plugin --profile desktop add github:FelixJiashengFu/worker-orchestrator
```

它在 DSH 里是这样接入的：

- `lib/index.js` 是一个很小的 cordis 宿主插件，用 DSH 自带的 `@deepseek-ai/dsh-mcp-client` 启动 harness 服务（`server/main.ts`）。工具名是 `mcp__harness__dispatch`、`mcp__harness__wait` 等。它还负责"并行"开关背后的 `/parallel` 命令、会话状态和系统提示段。
- `lib/client.js` 是浏览器端，把"并行"按钮放进输入栏右侧的 `conversation.input.right` 座位。
- 同时用 `@deepseek-ai/dsh-skill-filesystem` 从 `skills/` 发现全部六个技能。
- DSH 的 MCP 工具默认 60 秒超时，插件把它调到 62 分钟，所以 `wait` 可以长时间阻塞。
- 插件配置里有 `deno`（deno 不在 PATH 上时填完整路径）、`toolCallTimeoutMinutes`，以及工人默认项 `defaultEngine` / `defaultModel` / `defaultEffort`（留空即引擎默认；逐任务参数仍可覆盖，见[模型与档位选择](engines.md)）。

### Antigravity

Antigravity（App / IDE / CLI）把技能和 MCP 服务器打包成插件安装；本仓库的入口是 `.antigravity-plugin/plugin.json`（指向 `skills/`）加根目录的 `mcp_config.json`（声明 harness 服务器，路径用 `${PLUGIN_ROOT}`）。

**用插件安装（推荐）**——先 clone 到本地（插件要带上同仓库里的 `server/` 和 `skills/`）：

```bash
git clone https://github.com/FelixJiashengFu/worker-orchestrator.git
agy plugin install ./worker-orchestrator
```

在 Antigravity App 里也可以走插件页的 **+ Install from local directory...**，选择同一目录。装好后新开一个 Antigravity 会话即可：对智能体说"用 DeepSeek 并行把 X 做了"，或调用 `deliver` 技能（`/deliver`）。联网额度被锁（例如个人版 quota 用完）时调度方会直接报错，那与本插件无关——`agy plugin validate` 和安装本身不需要模型额度。

装好后，侧边栏和侧面板的「+」菜单里会出现「调度与工人」，点开就是实时的工人面板，可以停止、重试和更换模型。对智能体说「打开工人面板」也可以。它和网页版是同一个面板，跟随 Antigravity 的深浅主题。只配 MCP 时，在 `env` 里加上 `"DS_WORKERS_PANEL_APP": "1"` 才会出现。

**只配 MCP（不想装插件时）**——把下面片段合并进**全局** `~/.gemini/config/mcp_config.json`，或某个工作区的 `.agents/mcp_config.json`（路径换成你 clone 的绝对路径；`deno` 不在 GUI 的 PATH 上时，把 `command` 换成 deno 的绝对路径）：

```json
{
  "mcpServers": {
    "harness": {
      "command": "deno",
      "args": ["run", "-A", "--no-config", "--quiet", "/绝对路径/worker-orchestrator/server/main.ts"],
      "env": { "DENO_NO_UPDATE_CHECK": "1" }
    }
  }
}
```

技能可单独放：工作区 `.agents/skills/deliver/SKILL.md`，或全局 `~/.gemini/config/skills/deliver/SKILL.md`（内容就是本仓库的 `skills/deliver/SKILL.md`）。

> Claude Code 的入口已在 `.claude-plugin/plugin.json` 中显式指向 `.claude-plugin/mcp.json`。Antigravity 单独使用 `mcp_config.json`。

### OpenCode

OpenCode 作为调度方不需要插件市场：仓库根目录的 `opencode.json` 已经把同一份 harness 服务器注册为 OpenCode 的本地 MCP 服务器（`deno run -A --no-config --quiet ./server/main.ts`，相对项目根目录）。把仓库 clone 下来，在该目录里启动 `opencode` 即可在会话里用上 harness 工具；也可以把这份 `opencode.json` 的 `mcp.harness` 片段合并进你自己的全局 OpenCode 配置（路径换成 clone 的绝对路径）。

```bash
git clone https://github.com/FelixJiashengFu/worker-orchestrator.git
cd worker-orchestrator
opencode
```

装好后新开一个 OpenCode 会话，让调度方按仓库里的 `skills/deliver/SKILL.md`（`deliver` 技能）流程干活即可。注意：OpenCode 既是调度方、也是同名工人引擎（`opencode run`，模型必须写 `provider/model`，见[模型怎么填](engines.md#模型怎么填)）；引擎的二进制覆盖与各家 key 通过启动 OpenCode 的环境里的 `DS_WORKERS_*` / `MINIMAX_API_KEY` 等变量传入。本机有哪些引擎可用，派发前用 `engines` 工具确认。

如需让 OpenCode 自动发现技能，参见[技能安装说明](skills.md#宿主怎样发现技能)。只配置 MCP 时可以直接调用工具。

## 更新与验收

先让旧版正在执行的任务完成。使用本地链接安装时，在插件仓库中执行 `git pull --ff-only`。通过 Git 市场安装的 Codex 插件可用以下命令单独更新。

```sh
codex plugin marketplace upgrade deepseek-harness
codex plugin list --marketplace deepseek-harness
codex mcp get harness
```

若已显示 `0.18.0`、`installed, enabled`，且 `harness` 的工作目录为新版缓存，更新就已完成。只在仍未安装或仍指向旧版时使用 `codex plugin add deepseek-harness@deepseek-harness`。Windows 下重复安装同一版本可能因运行中的目录被占用而报缓存备份失败，先核对实际版本与路径。

其他宿主可在插件页更新或重新安装。**新开会话**，从启动日志确认版本，例如 `deepseek-harness 0.18.0 started`。确认 `math`、`sources` 和 `research` 都能列出。使用 [Hub](bridge.md#本机-hub) 时，一并重启同版本的服务。

以下提示仅做预演，预期先显示两个并行任务，再由一名负责人汇总。

> 只使用 compose 和 plan。用 replicate 模式生成两个独立复算任务，分别交给 Codex 和 Muse，再让 Codex 核对结果。展示 waves、依赖和预计调用次数，不派工。

还可以直接在插件仓库内运行 `deno task calibration`，用 Python 3 做[八组离线验算](live-calibration.md#如何复现)。

---

[首页](../README.md) · [模型与引擎](engines.md) · [协作实战](collaboration.md) · [工具手册](reference.md) · [技能](skills.md)
