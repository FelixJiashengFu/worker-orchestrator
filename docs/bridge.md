# ACP、额度、共享 Hub 和云端任务

[首页](../README.md) · [English](bridge.en.md) · [工具手册](reference.md) · [引擎](engines.md)

## 先试本机功能

建议使用最新的 Deno 2。Hub 和云端会话使用跨进程文件锁，需要 Deno 2.7 或更新版本。Windows 上的 shell 测试使用 Git for Windows 自带的 Bash。

升级到 0.18.0 后，新建会话，试着对 Codex 说下面几句话。

- 用 `engines` 列出本机可用的 ACP 客户端，先不要派工。
- 用 `quota` 查询 Codex 和 Muse 的剩余比例及重置时间，标明数据来源。
- 用 `sessions` 列最近五个任务，拿给我看第一个任务的报告和检查结果。
- 把 [acp-plan.json](../examples/acp-plan.json) 交给 `plan`，只看依赖，不启动任何模型。

`plan` 与 `compose` 离线运行。`engines` 默认只看本地，发现程序或环境变量不代表账号可用。`quota` 可能访问已登录的服务商。任何真正派发的任务都可能产生费用。

## 会话管理

在面板点击「会话 Bot」，或调用 `bot` 并发送 `{"command":"进行中 dsh"}`。查询、归档、单任务确认与 DSH 配置见[使用说明](session-bot.md)。

## 接入 ACP

[ACP v1](https://agentclientprotocol.com/protocol/v1/initialization) 工人使用标准输入输出。安装并登录所选 CLI 后，将任务的 `engine` 设为下表中的 ID。CLI 与 ACP 入口可在同一个任务图中混用。

| 引擎 | 预设命令 |
|---|---|
| `muse-acp` | `muse acp` |
| `claude-acp` | `claude-agent-acp` |
| `opencode-acp` | `opencode acp` |
| `stepfun-acp` | [`step --mode acp`](https://platform.stepfun.ai/docs/en/step-code/reference/cli) |
| `antigravity-acp` | [`agy acp`](https://antigravity.google/docs/ide/extensions/acp/) |
| `qoder-acp` | [`qoder --acp`](https://docs.qoder.com/cli/acp)，与 `qoder` 共用 CLI 登录 |
| `kimi-acp` | `kimi acp` |
| `cursor-acp` | `cursor-agent acp` |
| `devin-acp` | `devin acp` |
| `dsh-acp` | `dsh --profile acp` |
| `minimax-acp` | `mcode acp` |
| `zcode-acp` | `zcode-acp-server` |
| `grok-acp` | `grok --no-auto-update agent --no-leader stdio` |

使用 `DS_WORKERS_MUSE_ACP` 等同名大写环境变量指定程序的绝对路径。其余参数仍按预设传入。CLI 版本不同导致参数不匹配时，可在可信的宿主环境中配置 `DS_WORKERS_CUSTOM_ENGINES`。例如在 PowerShell 中设置只对当前进程生效的声明。

```powershell
$env:DS_WORKERS_CUSTOM_ENGINES = '[{"id":"my-acp","kind":"acp","label":"Local ACP","bin":"my-agent","prefixArgs":["acp"],"permissionPolicy":"deny"}]'
```

- 用 `model: ""` 选择客户端默认模型。显式选择的模型 ID 必须由会话声明。推理档位只在客户端声明支持时设置，`result` 区分请求值和确认值。
- 普通写入任务重试时优先 `session/load`。不支持加载时新开会话，并重新发送完整任务。历史回放和思考内容不进入本次报告。调研与复核重试仍使用新会话。
- 未声明客户端文件系统或终端能力。默认拒绝权限请求，调研和复核始终拒绝。可信的自定义配置可以设置 `permissionPolicy: "allow-once"`，这会自动批准工人提出的每一个可单次授权的请求，风险较高。
- ACP 程序仍可使用其自身的系统权限。工作树不提供系统级隔离。预设不会自动关闭沙箱。自定义入口可提供 `sandboxOnArgs` 和 `sandboxOffArgs`。取消时发送 `session/cancel`，随后关闭进程并记录局部改动。

## 额度检测

```json
{"engines":["codex","muse"],"refresh":true}
```

以上为 `quota` 参数。也可使用 `engines` 的 `includeQuota: true`。按需查询通常比一次查询全部引擎更快。每条结果含 `status`、`source`、`checkedAt` 和 `cached`。窗口含 `remainingPercent` 和可选的 ISO 时间 `resetsAt`。

| 入口 | 来源与限制 |
|---|---|
| `codex` | [Codex app-server](https://developers.openai.com/codex/app-server) 的 `account/rateLimits/read`。非通用类别单独列出，不阻止普通代码任务 |
| `muse`、`muse-acp` | [Muse 用量](https://dev.meta.ai/docs/muse-code/subscriptions) 的 `muse usage --json`。API Key 登录可能不提供订阅额度 |
| `dsh`、`claude` | 已配置 DeepSeek 官方端点及密钥时查询[可用余额](https://api-docs.deepseek.com/api/get-user-balance/)。这里的 `claude` 使用 DeepSeek 接口，Claude 原生订阅额度另计 |
| `kimi`、`kimi-acp` | 需 `KIMI_CODE_API_KEY`。只识别 Kimi Code 返回的已知窗口 |
| `minimax` | 国际站官方端点。可指定单个 `model`，只使用明确的剩余比例，计数含义不明时返回未知 |
| 其他 | 可使用本地受信任程序。未配置时返回 `unknown` |

自定义探测用 `DS_WORKERS_QUOTA_COMMANDS`，例如 `{"my-acp":["C:\\Tools\\quota.exe","--json"]}`。仅管理员配置程序和参数，MCP 请求不能指定命令。程序的标准输出应为 `{"status":"ok","windows":[{"label":"5h","remainingPercent":45}]}`。不要把密钥放进参数或输出。

派工顶层的 `quotaPolicy` 支持 `off`（默认）、`warn` 和 `block`。后两者在派工、排队后启动、返工时检查。仅 `block` 会阻止已确认耗尽的任务。未知、超时或不支持均不表示余额为零。正常读数最多缓存 60 秒，未知读数 10 秒，重置时间到达或任务完成后失效。`maxTokens` 仍独立限制本轮用量。额度查询不能保证原子扣费或预留额度。

## 本机 Hub

需要多个窗口持续管理同一批任务时，在插件根目录启动 Hub，保留该终端，再打开新的宿主会话。GitHub 安装的 Windows Codex 插件通常位于下列目录。

```powershell
Set-Location "$env:USERPROFILE\.codex\plugins\cache\deepseek-harness\deepseek-harness\0.18.0"
deno task hub
```

在第二个终端进入同一目录。以下操作只查询状态和离线预演。最后一个命令会在空闲时停止服务。

```powershell
deno task hub:status
'{"limit":5}' | deno task call sessions
Get-Content -Raw examples/acp-plan.json | deno task call plan
deno task hub:stop
```

- `DS_WORKERS_HUB=auto` 为默认值。客户端在启动时查找同一 `DS_WORKERS_HOME` 的 Hub。`required` 要求连接，`off` 只使用本地进程。连接丢失时不会自动改为本地重复执行。嵌套工人不使用管理员代理。
- 任务、会话和并发限制由一个 Hub 管理，以 Hub 进程的模型设置、CLI、凭据及沙箱配置为准。客户端断开后运行继续。不同窗口各自确认 `wait` 和 `result` 的阅读进度。重新连接可用 `sessions` 和 `result` 找回记录，`retry` 使用任务 ID 返工。
- `hub:stop` 在忙碌时拒绝关闭。异常重启后，未完成的本地任务标记为中断，不自动重新计费。先检查远端是否仍在运行，再决定是否重试。运行记录和面板可能含项目内容，只在可信单用户环境使用。

### HTTP 和签名通知

Hub 只绑定 `127.0.0.1` 随机端口。发现记录在 `$DS_WORKERS_HOME/hub/hub.json`，默认根目录为 `~/.deepseek-harness`。文件中的令牌有权执行本机工具及用户配置的检查命令。不要复制到项目、浏览器或提示词，不要把端口转发到公网。令牌随重启更换。使用独立的系统用户或访问控制保护整个状态目录。

| 路由 | 用途 |
|---|---|
| `GET /v1/health` | 版本、运行状态和回调队列统计 |
| `GET /v1/tools`、`GET /v1/sessions?limit=50&offset=0` | 工具和会话列表，可用 `runId` 过滤会话 |
| `POST /v1/tools/{name}` | JSON 请求体为工具参数。响应 `{"result":"..."}` 或 `{"error":"..."}`。支持 `Accept: application/x-ndjson` 读取进度 |
| `GET /v1/events` | SSE 任务结束通知，支持 `Last-Event-ID` 回放最近 256 条。收到 `reset` 时重新查询状态 |
| `POST /v1/stop` | 空闲时停止 |

以上接口需要 `Authorization: Bearer <token>`。设置固定的 `X-Worker-Client` 可隔离 REST 读者。`deno task call` 默认共用 `cli` 阅读进度，设置 `DS_WORKERS_CLIENT_ID` 可区分不同终端。`dispatch` 可发送 `Idempotency-Key`。同一客户端、同一键与相同 JSON 复用派工响应，参数不同会拒绝。没有派出去的请求不占用这个键，解决问题后可以原样重发。去重只保留当前进程最近的 256 项，重启后应先查询状态。

需要回调时只在启动 Hub 的可信环境中配置 `DS_WORKERS_WEBHOOK_URL` 和至少 32 字节的 `DS_WORKERS_WEBHOOK_SECRET`。地址须为直接 HTTPS 端点，测试可用 `http://127.0.0.1`。禁止重定向、查询串和 URL 凭据。请使用专用的接收地址，避免向无关系统发送任务 ID。

回调只含事件 ID、运行和任务 ID、尝试次数、引擎、状态与时间。接收方用原始请求体核验 `X-Worker-Signature`，值为 `sha256=` 加 `HMAC-SHA256(secret, X-Worker-Timestamp + "." + rawBody)` 的小写十六进制。使用常量时间比较，拒绝偏差大于五分钟的时间戳，并按 `X-Worker-Event` 去重。失败后间隔 1、2、4 秒再试，最多四次。未送达的记录保存在 `hub/outbox`，重启后仅向相同目标恢复未耗尽的重试。

## 云端会话

云端默认关闭。在可信宿主或 Hub 环境设置 `DS_WORKERS_CLOUD=on`。Cursor 需要 `CURSOR_API_KEY`。Devin 需要 `DEVIN_API_KEY` 和 `DEVIN_ORG_ID`。只给服务商授权必要的远端仓库。不要把凭据写进工具参数、配置示例、工作树或项目日志。`engines` 只报告配置是否齐全，不会启动计费任务。

### 独立会话

`cloud` 独立工作时只发送明确给出的远端地址、提示和选项，不访问本地工作树。下面是参数模板，默认拒绝实际派工。确认费用与授权后才将 `allowCloud` 改为 `true`，并把示例 URL 换成实际地址。

```json
{"action":"start","provider":"cursor","repo":"https://github.com/example/project","ref":"main","prompt":"Review the public API. Report findings only.","allowCloud":false}
```

- `start` 返回本地 `cloudId`。可以事先生成 UUID 作为 `cloudId`，同一请求重发时复用同一记录。网络中断后若状态为 `uncertain`，先去服务商侧核实。不要盲目再发。
- 用 `{"action":"list","limit":10}` 查看本地记录，用 `{"action":"wait","cloudId":"…","timeoutSec":60}` 等待，或用 `status` 查询。等待超时和关闭窗口都不会停止独立云端任务，可能继续计费。
- `followup` 需要 `cloudId`、`allowCloud: true` 和新 `prompt`。`cancel` 需要 `cloudId` 和明确授权。Cursor 只取消当前运行。**Devin 取消会终止整个会话，无法续接。** `forget` 仅移除本地终态记录，不影响服务商的会话。会话记录默认保存在 `cloud/`，可能含远端响应和 PR 地址。
- [Cursor Cloud v1](https://cursor.com/docs/cloud-agent/api/endpoints) 按运行 ID 判断状态，创建时关闭自动 PR 和直接写入起始分支。远端仍可能产生新分支。分支与 PR 是整个 Agent 的快照。用量为可用时的当前运行统计。
- [Devin v3](https://docs.devin.ai/v3-openapi.json) 可设置 `model` 为支持的 Devin 模式，可用 `maxAcuLimit` 限制单会话 ACU。`ref` 写入提示，远端选用的实际版本仍需核实。`waiting` 表示需要用户输入或批准。插件不会代为批准。`acusConsumed` 是会话累计用量。

### 接入本地任务图

在 `dispatch` 的单个任务中指定 `engine: "cursor-cloud"` 或 `"devin-cloud"`。每个云端任务单独提供 `cloud` 参数。下面展示单个任务对象。

```json
{
  "id": "inspect",
  "engine": "devin-cloud",
  "role": "research",
  "prompt": "Read the parser contract and report boundary cases.",
  "cloud": {
    "repo": "https://github.com/example/project",
    "ref": "main",
    "maxAcuLimit": 2,
    "delivery": "report",
    "allowCloud": false
  }
}
```

- `delivery: "report"` 要求 `role: "research"`。回传文本可以供下游参考，但不能充当本地提交的复核结论。
- `delivery: "patch"` 需要顶层 `base: "head"`、明确的 `files`、无 `setup` 及 `link`。远端仓库必须匹配本地 `origin`。省略 `ref` 可自动指定 HEAD 的 SHA。先确保该提交已在远端，插件不负责推送。请让本地复核者检查实际差异，并设置 `requireReview: true` 和可信的 `verify`。
- 插件要求云端返回单个带 `diff` 或 `patch` 标记的统一差异代码块。先在临时索引中检查并拒绝越界、符号链接等非普通文件，再应用到独立工作树。只有分支或 PR 链接时不会自动拉取或落地。远端代码仍需审查，`verify` 在宿主执行，必须确保检查命令与执行环境可信。
- 不发送本地文件、共享上下文或检查日志。任务提示、声明的写入范围和主动提供的返工反馈会发往服务商。只允许显式 `shareReports: true` 后发送上游调研报告，每份最多 4000 字符。云端任务不能替本地任务批准提交。
- 使用 `retry` 返工时再次传 `allowCloud: true`。写入任务保留旧分支并从原始基点重新应用完整补丁。调研任务按独立复核规则开启新会话。取消、超时和正常关闭任务所属进程会尝试取消远端工作，网络中断或强制结束进程时不保证成功。请用 `cloud` 再核查。

## 测试

`deno task check`、`deno task lint`、`deno task test` 和 `deno task calibration` 使用离线样例。GitHub Actions 在 Windows 和 Ubuntu 上运行 Rust、随包 Wasm 和重新构建后的 Wasm。模拟的 ACP 客户端、云端响应与本机回调不需要付费账户。CI 不能验证你的账号权限、额度或特定 CLI 版本。
