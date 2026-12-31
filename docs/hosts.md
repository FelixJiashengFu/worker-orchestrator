# 从其他编程助手调度工人

[首页](../README.md) · [安装和升级](installation.md) · [工人模型与登录](engines.md) · [ACP 连接](bridge.md)

主控通过本机 MCP 连接 Worker Orchestrator，调用 `plan`、`dispatch`、`wait` 等工具。工人由调度器在独立 Git 工作树中启动。两端可以是同一种产品，也可以不同。主控能列出工具后，还要通过 `engines` 确认目标工人的 CLI 已安装，并核对其登录、模型权限和额度。

## 生成本机配置

保留一份可信的仓库检出或完整解压的源码，在其根目录运行以下命令。需要 Deno 2 及 Git 2.38 或更新版本。

```sh
deno task host --list
deno task host stepfun --check
deno task host muse --out muse-harness.json
```

- `--list` 显示宿主标识及默认配置位置。只传标识时，标准输出是可以复制的 JSON 或 TOML。只想查看配置，也可运行 `deno run --no-config --allow-read scripts/host.ts stepfun`。
- `--check` 在临时目录运行此包的 MCP 服务，执行握手、列举工具、两阶段离线预演，并检查 25 个本地工人入口能否全部排入计划。预期 `edit` 先运行，`audit` 等待它。检查结果写入标准错误，标准输出仍是配置。该检查不启动模型，也不读取目标宿主的配置。
- `--out <新文件>` 只创建新文件，目录须已存在。遇到已有文件会停止。对已有配置，只把生成的 `harness` 项合并到对应位置。已有同名服务时，先核对其来源及路径，不要同时启用插件和手工配置两份服务。
- 本机配置包含 Deno 和 `server/main.ts` 的绝对路径，不含账号或令牌。生成后保留两个路径不变。迁移目录或升级导致 Deno 路径变化时请重新生成。启动命令 `deno run -A` 以当前用户权限执行，请先核对来源，不要把个人路径提交到共享仓库。

## 宿主与工人对照

表中左栏可传给 `deno task host`。项目文件名以项目根目录为基准，`~` 表示当前用户目录。每个链接给出对应宿主的配置格式。第三列是 `dispatch.tasks[].engine` 可选值，需与本机 `engines` 输出核对。

| 主控标识 | MCP 配置入口 | 作为工人 |
|---|---|---|
| [`stepfun`](https://platform.stepfun.com/docs/zh/step-code/customization/mcp)（别名 `step`） | `~/.stepcode/config.toml` 的 `[mcp_servers.harness]` | `stepfun`、`stepfun-acp` |
| [`muse`](https://dev.meta.ai/docs/muse-code/extending) | [用户设置](https://dev.meta.ai/docs/muse-code/configuration) `~/.config/muse/settings.json` 的 `mcp_servers`，设置了 `XDG_CONFIG_HOME` 时使用其下的 `muse/settings.json` | `muse`、`muse-acp` |
| [`gemini`](https://geminicli.com/docs/tools/mcp-server/) | `~/.gemini/settings.json` 的 `mcpServers` | `gemini` |
| [`kimi`](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/mcp) | `~/.kimi-code/mcp.json` 或受信项目 `.kimi-code/mcp.json` 的 `mcpServers` | `kimi`、`kimi-acp` |
| [`zcode`](https://zcode.z.ai/en/docs/mcp-services) | `~/.zcode/cli/config.json` 或 `.zcode/config.json` 的 `mcp.servers` | `zcode`、`zcode-acp` |
| [`cursor`](https://cursor.com/guides/coding-agent-mcp) | `~/.cursor/mcp.json` 或 `.cursor/mcp.json` 的 `mcpServers` | `cursor-acp` |
| [`devin`](https://docs.devin.ai/cli/reference/configuration/global-vs-local) | Devin CLI v3000.3 起用 `~/.config/devin/mcp_config.json` 或 `.devin/mcp_config.local.json` 的 `mcpServers` | `devin-acp` |
| [`minimax`](https://github.com/MiniMax-AI/minimax-code/blob/main/packages/local-runtime-v2/docs/project-mcp.md)（别名 `mcode`） | MiniMax Code 主工作目录 `.mcp.json` 的 `mcpServers` | MCode 用 `minimax-acp`，`minimax` 使用 Claude Code 和 MiniMax 接口 |
| [`grok`](https://docs.grok.com/build/settings/reference) | 终端使用 `~/.grok/config.toml` 的 `[mcp_servers.harness]`，[Agents Window](https://docs.grok.com/build/agents-window/mcp) 可以复用上方 Cursor 配置 | `grok-acp` |
| [`codex`](https://developers.openai.com/codex/mcp) | `~/.codex/config.toml` 的 `[mcp_servers.harness]` | `codex` |
| [`claude`](https://code.claude.com/docs/en/mcp) | 项目 `.mcp.json` 的 `mcpServers` | `claude` 走 DeepSeek，`claude-acp` 使用 ACP 客户端登录 |
| [`qoder`](https://docs.qoder.com/cli/mcp-reference) | `~/.qoder/settings.json` 的 `mcpServers` | `qoder`、`qoder-acp` |
| [`opencode`](https://opencode.ai/docs/mcp-servers/) | 项目 `opencode.json` 的 `mcp` | `opencode`、`opencode-acp` |
| [`antigravity`](installation.md#antigravity)（别名 `agy`） | MCP 设置下 `mcp_config.json` 的 `mcpServers`，包含嵌入式面板开关 | `antigravity`、`antigravity-acp` |

[DSH 桌面版](installation.md#deepseek-harnessdsh)直接安装仓库自带的原生插件，工人入口为 `dsh` 和 `dsh-acp`。Codex、Claude Code、Step Code、Qoder 和 Antigravity 也可使用[原生插件](installation.md)加载技能。仅添加 MCP 服务时，宿主不一定自动发现技能。其他支持本机 stdio 的客户端可从 `deno task host stdio` 获取通用 `mcpServers` 配置。

上述 Cursor 和 Devin 设置适用于本机客户端。云端执行入口 `cursor-cloud` 与 `devin-cloud` 仅作工人，需要另行[授权](bridge.md)。不要把本机服务、Hub 地址或控制令牌暴露到公网。

## 从独立助手连接工具

在「自定义 → MCP 与工具」中使用 stdio 或 Streamable HTTP 服务。配置和确认流程见[助手指南](assistant.md)。只需要提供一组项目文档时，可从「项目 → 更多 → 只读 MCP 连接」生成独立配置。该连接可以[随时撤销](projects.md#分享备份与撤销)。

## 验证两个方向

1. 以 Step Code 主控为例，使用[原生插件](installation.md#step-code)，或将生成的 TOML 段合并后执行 `step mcp get harness`，重开会话，用 `/mcp` 检查工具。其他宿主可在各自的 MCP 页面检查连接。
2. 请主控「调用 harness 的 engines，再用 plan 规划 stepfun 改 README.md、qoder-acp 等待并复核。只预演，不派工」。查看实际工具记录，确认返回了两批依赖。主控模型本身可能消耗额度。
3. 在另一宿主反向选择 `stepfun` 或 `stepfun-acp`，先检查本机为阶跃星辰的 Step Code CLI，并已登录。确认目标服务可以接收项目内容后，在临时 Git 仓库试派一项只读任务，核对 `wait` 和 `result` 中的引擎、报告和文件变化。若宿主单次调用超时较短，改用短时 `wait` 和 `status` 分次查询。

运行 `deno test -A --no-config test/hosts_test.ts` 可复测生成配置中的实际启动命令。测试从独立目录运行真实 MCP 服务，不代表每家客户端都已在本机安装、登录或通过付费模型测试。
