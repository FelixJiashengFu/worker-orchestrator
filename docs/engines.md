[首页](../README.md) · [安装](installation.md) · [协作实战](collaboration.md) · [工具手册](reference.md) · [技能](skills.md)

# 模型与推理档位

下表说明 12 个本地 CLI 引擎。[连接指南](bridge.md)列出 13 个 ACP 预设、2 个云端引擎和授权方式。不同入口可能连接同一产品，`engines` 返回的是适配器列表。

[模型写法](#模型怎么填) · [档位映射](#推理档位怎么填) · [本地 CLI](#各引擎速查) · [混合派工](#按任务混合引擎) · [自定义引擎](#自定义引擎) · [嵌套调度](#嵌套调度)

当 `DS_WORKERS_ENGINE=muse` 时，`DS_WORKERS_MODEL` 只给 Muse 任务使用。指定另一引擎时推荐显式传相应模型或 `model: ""` 使用该引擎的默认值。若未设置环境引擎，保留旧版环境模型回退。切换服务商必须先确认目标服务商可以接收这些文件与上游报告。

工人用哪个引擎、什么模型、花多少推理档位，由你（经调度方）自由指定，优先级从高到低：

1. **每任务参数**：`dispatch` 的任务里写 `engine` / `model` / `effort`（`retry` 也可临时换模型与档位）；
2. **本次 run 参数**：`dispatch` 顶层的 `engine` / `model` / `effort`——这里的 `engine` 只是**默认**，每个任务可用自己的 `engine` 覆盖，同一 run 里可以混合多个引擎；
3. **你的默认**：DSH 插件配置页的「默认工人引擎 / 默认模型 / 默认推理档位」，或环境变量 `DS_WORKERS_ENGINE` / `DS_WORKERS_MODEL` / `DS_WORKERS_EFFORT`（Claude Code / Antigravity / Codex / OpenCode / Qoder 宿主下把它们放进各自的 MCP 配置或启动环境）；
4. **引擎默认**：DeepSeek 引擎默认 `flash`，Muse 引擎默认 `ember`，MiniMax 默认 `MiniMax-M2.5`，其余引擎用各自 CLI 配置的默认模型；档位默认 `max`（引擎没有档位 flag 时不生效，见下）。

## 模型怎么填

| 引擎 | 可用写法 | 默认 |
|---|---|---|
| `dsh` / `claude`（DeepSeek） | `flash` → `deepseek-flash`（claude 引擎为 `[1m]` 变体）、`pro` → `deepseek-v4-pro`、任意 `deepseek-*` 全名（如 `deepseek-chat`、`deepseek-v4-pro[1m]`）、前缀限定 `deepseek:` / `dsh:` / `claude:` | `flash` |
| `muse`（Muse Code） | `spark` → `muse-spark-1.3`、`ember` → `muse-ember-1.1`、`wonder` → `muse-wonder-1.0`、版本形 `spark-1.2` / `ember-1.0`、贡献者形 `spark-contributor`、任意 `muse-*` 全名（目录可用 `muse exec --list-models` 查）、前缀限定 `muse:` | `ember` |
| `codex`（Codex CLI） | 任意模型直接透传（如 `gpt-5-codex`），经 `-m` 传入；前缀限定 `codex:` / `openai:` | 不传则用你 Codex 配置的默认 |
| `gemini`（Gemini CLI） | 任意模型直接透传，经 `-m` 传入；前缀限定 `gemini:` / `google:` | 不传则用 CLI 默认 |
| `opencode`（OpenCode） | 显式选模型时用 `provider/model`（如 `anthropic/claude-sonnet-4-5`、`moonshot/kimi-k2`、`minimax/minimax-m2`），经 `-m` 传入 | 无（必须显式指定） |
| `stepfun` / `stepfun-acp` | Step Code 模型 ID。CLI 支持 `provider/id` 和 `--thinking`，ACP 采用会话声明的选项 | Step Code 默认 |
| `antigravity` / `antigravity-acp` | 用 `agy models` 核对 CLI 模型，ACP 按会话选项协商 | Antigravity 默认 |
| `qoder` / `qoder-acp` | Qoder 模型 ID。命令行用 `--model`，ACP 会核对会话声明的选项 | `DS_WORKERS_QODER_MODEL`，缺省使用 Qoder 默认 |
| `zcode`（Z.ai ZCode） | 没有模型 flag，以 ZCode 的 GLM 配置为准 | ZCode 配置决定 |
| `kimi`（Kimi Code CLI） | 允许 `kimi:` / `moonshot:` 限定，内置规格未设置 `modelFlag`，以 CLI 配置为准 | CLI 默认 |
| `minimax`（MiniMax） | 别名 `m2` / `m2.1` / `m2.5` 或任意透传模型名；借 Claude Code 二进制打 `https://api.minimax.io/anthropic` | `MiniMax-M2.5` |
| 自定义引擎 | 按你规格里的 `modelFlag` / `defaultModel` / `modelAliases` | 按规格 |

显式限定模型前缀会检查所属引擎。比如给 `muse` 传 `flash` 或给 `codex` 传 `deepseek:pro` 都会报错。使用 OpenCode 时按 `provider/model` 填写。收费按实际服务商和账户计算，派工前请确认额度。

## 推理档位怎么填

八个请求档位（`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra`）在支持档位的引擎里通用：`dsh` 就近映射（`none→off`、`minimal→low`、`medium→high`、`ultra→max`），`claude` 同理（`none/minimal→low`、`ultra→max`），`muse` 原样透传，`codex` 经 `-c model_reasoning_effort=<档位>` 传入并按规格映射。`gemini`、`opencode`、`qoder`、`zcode`、`kimi` 在规格里没有档位 flag，传了也不会生效——可通过引擎或 CLI 配置选择支持的模型。

逐引擎的实际落点如下（横线表示该引擎没有对应 flag、档位被忽略）：

| 档位 | dsh | claude / minimax | muse | codex | stepfun | 其余 CLI |
|---|---|---|---|---|---|---|
| none | off | low | none | minimal | off | — |
| minimal | low | low | minimal | minimal | minimal | — |
| low | low | low | low | low | low | — |
| medium | high | medium | medium | medium | medium | — |
| high | high | high | high | high | high | — |
| xhigh | max | xhigh | xhigh | xhigh | xhigh | — |
| max | max | max | max | xhigh | max | — |
| ultra | max | max | ultra | xhigh | max | — |

表中是插件生成的参数。提供方是否支持请求值要看模型和实际返回。Codex 的插件映射上限为 `xhigh`。根据 [claudeApiLaunch](../server/harness.ts)，MiniMax 和自定义 `claude-api` 复用 Claude 启动器并传递 `--effort`，服务商可能忽略它。

## 各引擎速查

派发前先用 `engines` 工具看本机实际装了哪些；下面是每个引擎的安装/鉴权要点与最容易踩的坑。

**dsh（DeepSeek Harness 无头）**：装 DeepSeek Harness 桌面版即有（`DS_WORKERS_DSH` 自定义位置）。需要 `DEEPSEEK_API_KEY`。模型给 `flash`/`pro`/`deepseek-*`，档位经 patch 覆盖生效，支持 `--session-id` 续接。dispatch 示例：`{"id":"t1","engine":"dsh","model":"pro","prompt":"..."}`。

**claude（Claude Code 借 DeepSeek 接口）**：装 Claude Code CLI（`DS_WORKERS_CLAUDE` 自定义）。同样需要 `DEEPSEEK_API_KEY`，harness 会把接口地址设为 `https://api.deepseek.com/anthropic`（`DS_WORKERS_BASE_URL` 可改）。模型名带 `[1m]` 变体（`flash` 实际落为 `deepseek-flash[1m]`）。它和 `claude-api` 都可以用 `allowedTools` 调整工具白名单，`maxTurns` 对应 `--max-turns`。

**muse（Muse Code）**：装 Muse Code CLI 并登录本机 Muse 账户（`DS_WORKERS_MUSE` 自定义，`DS_WORKERS_MUSE_PROVIDER=echo` 只检查本地启动）。不需要 DeepSeek key。模型给 `spark`/`ember`/`wonder` 或 `muse-*` 全名（`muse exec --list-models` 查目录），`maxTurns` 对应 `--max-model-steps`。Windows 上遇到沙箱启动失败，先看[排查问题](reference.md#排查问题)。

**codex（OpenAI Codex CLI）**：装 Codex CLI 并登录（`codex login`；`DS_WORKERS_CODEX` 自定义）。模型透传给 `-m`（如 `gpt-5-codex`），留空用你 `~/.codex/config.toml` 的默认。事件走 `codex exec --json`，进度（步数/命令/用量）解析真实。续接用 `codex exec resume <会话id>`。嵌套派工使用当前进程的 `-c` 覆盖项。报告型角色开启只读沙箱，不注入嵌套工具。

**gemini（Google Gemini CLI）**：装 Gemini CLI 并登录（`DS_WORKERS_GEMINI` 自定义）。无头走 `-p <提示词> --output-format stream-json`，恒带 `--skip-trust`，沙箱开/关分别对应 `--approval-mode auto_edit`/`yolo`，续接走 `--resume <会话id或latest>`。模型透传给 `-m`，留空用 CLI 默认。没有推理档位 flag，`effort` 被忽略。

**opencode（OpenCode）**：装 OpenCode 并完成至少一家 provider 的鉴权（`opencode auth`；`DS_WORKERS_OPENCODE` 自定义）。模型**必须**写成 `provider/model`（如 `anthropic/claude-sonnet-4-5`、`moonshot/kimi-k2`、`minimax/minimax-m2`），裸名没有默认可落、会被所选 provider 拒绝。事件格式在版本间变化，harness 按纯文本容错解析（进度靠最后输出行，终局以退出码为准）。

**zcode（Z.ai ZCode）**：装 ZCode 桌面/终端包，命令名 `zcode`（`DS_WORKERS_ZCODE` 自定义），在其界面里配好 GLM 模型与登录。一次性模式为 `zcode -p <提示词> --cwd <worktree>`；沙箱设为开时 harness 追加 `--mode edit`，实际隔离能力取决于 CLI。**没有模型 flag**：你在任务里写的 `model` 会被忽略并在 dispatch 回复里给警告，实际用的是 ZCode 配置的模型。

**kimi（Kimi Code，中国站 kimi.com）**：装 Kimi Code CLI（通过上游发布渠道或包管理器），首次运行 `kimi` 后用 `/login` 登录（Kimi Code OAuth 或 Moonshot API key；`DS_WORKERS_KIMI` 自定义）。harness 以 `kimi -p <提示词>` 无头启动，当前内置规格没有 `modelFlag`，任务模型不会传给 CLI，需使用 CLI 配置或自定义规格。注意：Kimi Code 的 flag 随版本变化，本规格是 best-effort——如果你的版本提示词参数不同，用[自定义引擎](#自定义引擎)按你的版本重写一份规格覆盖，不要改内置规格猜。

**stepfun（Step Code）** 使用 [JSON 模式](https://platform.stepfun.ai/docs/en/step-code/reference/cli)，通过标准输入接收任务。CLI 的 `none` 映射为 `off`，`ultra` 映射为 `max`，其他推理档位同名。使用文件工具，禁用项目自定义项和扩展，禁止无人确认的提权。请用 `step login` 或受信环境中的 `STEP_API_KEY` 登录。为避免与同名证书工具混淆，非标准安装请显式指定 `DS_WORKERS_STEPFUN`。

**antigravity（Antigravity CLI）** 需要 `agy`，可用 `agy login --status` 检查登录。使用 [stream-json](https://antigravity.google/docs/cli/headless/) 传递任务、处理进度和终态。CLI 用工具权限限制命令和 MCP，调研及复核另限制写入。检查命令由可信的宿主 `verify` 运行。两种新引擎均须明确选择，原有自动选择顺序保持不变。

**qoder（Qoder CLI）**：在 [Qoder 登录](installation.md#qoder) 后使用。提示词经标准输入传入工作树中的 [`qoder --print --output-format stream-json`](https://docs.qoder.com/cli/run-in-scripts)。支持 `maxTurns`、会话续接和工具进度。缺少终态结果或收到错误终态时，退出码为零也会报告失败。部分模型返回的用量全为零，此时统计按未报告处理。使用 `qoder-acp` 时按 [ACP 规则](bridge.md#接入-acp)协商模型和续接。

**minimax（MiniMax 模型）**：此适配器使用 Claude Code 二进制访问 MiniMax 的 Anthropic 兼容接口 `https://api.minimax.io/anthropic`（`DS_WORKERS_MINIMAX_BASE_URL` 可改）。需要 `MINIMAX_API_KEY`（或 `DS_WORKERS_MINIMAX_KEY`），二进制走 `DS_WORKERS_MINIMAX_BIN` 回退 `DS_WORKERS_CLAUDE`。默认模型 `MiniMax-M2.5`，别名 `m2`/`m2.1`/`m2.5` 可用。同样受嵌套调度注入（与 claude 同路径）。

**自定义引擎**：参见[字段表](#自定义引擎)。起名时请避开 `engines` 列出的所有内置 ID。

## 按任务混合引擎

`dispatch` 任务里写 `engine` 即为该任务单独选引擎；不写的任务继承 run 级默认（或环境/插件默认）。同一 run 的任务可以跑在不同引擎上，第二波（带同一 `runId`、`base: "integration"` 追加的任务）也可以加入别的引擎。派发前先调用 `engines` 工具查看这台机器实际有哪些引擎、二进制路径和规格，不要派给不存在的引擎。

## 自定义引擎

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

注册普通 CLI 时请提供 `id`、`label`、`kind`、`eventFormat`、`promptDelivery` 和 `bin`。其他字段取决于 CLI 的接口。

| 字段 | 作用 |
|---|---|
| id | 引擎 id：小写字母开头、小写字母数字与 - _ 、最长 40；不能与内置 id 撞名 |
| label | 展示名（状态表、面板、报错里用） |
| kind | generic、claude-api 或 [acp](bridge.md#接入-acp) |
| eventFormat | 事件解析形态：plain / codex / gemini / claude / dsh / muse / opencode / stepfun；拿不准就用 plain（容错、退出码为准） |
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

引擎 ID 必须符合 `^[a-z][a-z0-9_-]{0,39} 且唯一。`generic` 和 `claude-api` 使用 `promptDelivery`，`prompt-arg` 还需要 `promptFlag`。`acp` 自动使用标准输入输出，详见[连接指南](bridge.md)。

## 嵌套调度

仅向可写角色注入嵌套工具。`claude`、`claude-api`（含 `minimax` 与自定义 claude-api 引擎）和 `codex` 引擎跑出的工人，可以拿到同一套 harness 工具，自己再 `dispatch` 子工人。深度由环境变量守护：`DS_WORKERS_DEPTH` 是当前深度，`DS_WORKERS_MAX_DEPTH` 是上限（默认 3），`DS_WORKERS_NESTED=off` 关闭本插件的嵌套注入。按同一条拆分标准：只有当某个子部分本身又能拆成 3 个以上独立部分时才值得再分发，嵌套的成本和延迟是乘上去的。

注入细节（按引擎）：

- **claude / claude-api（含 minimax）**：harness 为该工人写一份 MCP 配置文件，并以 --strict-mcp-config 叠加其上——只放 harness 这一个服务器（指向插件自带的 server/main.ts），其余 MCP 配置不加载；同时把 harness 工具名加入该工人的允许工具列表。DS_WORKERS_DEPTH 在工人环境里是父进程深度 +1。
- **codex** 通过进程级 `-c mcp_servers.harness=…` 指向插件内的入口，不再将用户配置或登录文件拷贝进运行目录。
- **其余引擎**（dsh / muse / gemini / opencode / zcode / kimi 与 generic 自定义）：本版不注入嵌套工具——它们要么没有可配置的 MCP 通道，要么委派被关；但 DS_WORKERS_DEPTH 仍会透传，子层级派发会被深度守卫拦下。
- **深度守卫**：调度方在 DS_WORKERS_DEPTH >= DS_WORKERS_MAX_DEPTH 时调用 dispatch 会直接报错（说明已到最大深度、请直接工作，不会生成任何工人）；默认上限 3。嵌套服务与父服务共用同一个 ~/.deepseek-harness 状态目录，所以子 run 与父 run 在同一面板可见、同一套日志里可查。
- **责任链不变**：子工人的结果先回到工人那里，由工人汇总进自己的报告；最上层调度方审核的仍是每个一级工人的最终 diff 与检查结果。嵌套适合「一个工人内部的活本身又能拆成 3 份以上」，不适合用来把单个小任务再切碎。

---

[首页](../README.md) · [安装](installation.md) · [协作实战](collaboration.md) · [工具手册](reference.md) · [技能](skills.md)
