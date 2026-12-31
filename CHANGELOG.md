# Changelog

本项目所有值得记录的用户可见变更都写在这里，格式遵循 [Keep a Changelog](https://keepachangelog.com/)，版本号遵循 [语义化版本](https://semver.org/)。

## [0.20.0] - 2026-12-31

- 桌面包附带 `Schedule-Lab.html`，也可以用 `deno task schedule:lab` 生成离线调度实验台。直接编辑工作量、优先级、并发上限或 JSON 任务图，即可对照两种策略并导出预计排期。
- 默认派工跳过完整预演的数据结构。均衡策略按仍能参与调度的任务计算文件冲突，排除已完成任务的干扰。
- 调度器按仍能执行的依赖链安排同优先级任务。可为任务填写相对工作量 `weight`，在 `plan` 和 `insights` 中用 `timeline: true` [预演排队过程](docs/collaboration.md#按工作量预演排队)。
- 默认保留 `critical` 排序。可选 `scheduling: "balanced"` 比较最多四种排队顺序，并报告默认工期、选中工期和下界。`insights` 支持临时切换预演策略，不改变实际派工。
- `insights` 新增 `schedule.stale`。即使上游重试后提交相同，依赖旧结果的任务也会被识别。尚未启动的后继会在准备工作树前受阻。调度快照为重复版本去重，集成仍核对原始证据。
- 复核时检查全部相关依赖是否形成环，并要求每项直接依赖恰好对应一份当前版本记录。下游任务仍在执行时，禁止重试它的任意上游。云端补丁切换分支时暂停该轮新增派工。
- 首次派工或追加波次时，若 `run.json` 写入失败，宿主会报错且不启动本波工人。已有任务可继续执行。追加期间发现的新风险也会在启动前重新核对。
- 重试与研究阶段恢复先保存队列，再更新已有记录。云端补丁无法安全切回原分支时保留本地编辑并提示检查。
- 大批文件分段判定风险，保留每段中的非文档改动与风险类别，减少多任务快照超出 Wasm 输入上限的情况。

## [0.19.0] - 2026-12-31

- 增加独立的[聊天助手](docs/assistant.md)。支持直接连接模型、流式回复、对话分支、模型对比、角色讨论、可选记忆、技能、提示词、MCP、工具确认和用量统计。启动、存储和模型调用均不需要 Alma。
- [项目](docs/projects.md)支持指令、知识检索、记忆、对话归属、看板、决策、导入导出和可撤销的只读 MCP 连接。可先创建个人项目，派工前再关联 Git。
- 界面采用明暗主题、可折叠侧栏、居中输入框、今日动态和并排编辑区。可预览和保存不同版本的产物，渲染表格、数学式、化学式和高亮代码。
- [会话中心](docs/agent-inbox.md)集中显示多宿主工人、提问和交接。支持单轮附件、待发列表、可选 herdr-core 终端观察、子终端导航、受管助手的消息和文件确认。
- 增加 macOS 原生窗口、Windows 和 Linux 便携包。内置 Deno、本机推理引擎和隔离浏览器驱动，模型按需下载。Mac 桌面包内置系统 PDF 读取和中英文 OCR。
- 增加[随身工作台](docs/mobile.md)。经双方核对后可查看多台电脑的进度、回复消息、附照片或查看主动共享的画面。Android 提供预览 APK，iOS 提供源码和模拟器包。
- 原工人派发、复核、研究工作台与会话 Bot 继续可用。迁移方式、已测平台和未覆盖项见[发布说明](docs/coverage.md)。

## [0.18.0] - 2026-12-31

- [会话 Bot](docs/session-bot.md) 支持跨宿主会话检索、归档、详情跟进以及停止和重试的二次确认。新增 `bot` MCP 工具、`deno task bot` 和 `deno task panel --window`。
- 面板按页收集匹配任务。会话概览复用历史状态计数。ACP 在发出任务前记录协商结果，取消后仍可查看模型和推理档位。
- 可用 `DS_WORKERS_DSH_ACP_PATCH` 为 DSH ACP 工人选择本机配置覆盖文件。

## [0.17.0] - 2026-12-30

- [15 种本地主控接入方式](docs/hosts.md)均有对应工人。运行 `deno task host --list` 查看配置入口，`--check` 验证本地服务。云端任务仍需要单独授权。
- Step Code、Qoder 可从插件加载六个技能和同一套 MCP 工具。新增 `stepfun`、`stepfun-acp`、`antigravity` 和 `antigravity-acp`。单次运行可混用这些引擎，原有自动选择顺序保持不变。
- 新增 `qoder` 命令行工人和 `qoder-acp` 会话工人。两者只使用文件工具，调研和复核只读。可通过 `DS_WORKERS_QODER_MODEL` 单独设置 Qoder 模型。
- 增加跨宿主预演、模拟工人回归测试和可选的真实写入、复核及合并检查。见 [Qoder 安装说明](docs/installation.md#qoder)。

## [0.16.1] - 2026-12-29

修复 Windows 上 Hub 意外退出后多个窗口同时恢复时，个别窗口仍会尝试连接旧地址的问题。自动模式确认 Hub 已经停止后，即使有其他进程暂时占用旧地址文件，也会转到本地执行。后续会话会继续清理旧记录。正在运行的 Hub 和明确设置的 `required`、`off` 模式行为不变。

## [0.16.0] - 2026-12-29

### 调度和重试

- 同一服务或 Hub 内，有可执行任务的运行轮流获得空闲名额。每次运行内部继续遵循优先级、依赖链、文件范围和引擎限制。面板区分所有运行共用的上限与单次运行上限。
- 修复文件重叠超过 4,096 对后，无关目录也被迫串行的问题。预演、风险判断和实际文件检查统一处理路径里的重复斜杠和 `./`。每批改动只编译一次范围规则。
- `plan` 和 `dispatch` 现在都检查任务格式、文件范围和并发数。`maxParallel` 要求正整数，请将原来会向下取整的小数改为整数。
- 取消整次运行时先标记全部目标，防止排队中的工人趁空启动。准备过程中取消，重试时会重新执行尚未成功的 `setup`。
- MiniMax ACP 按模型隔离额度读数。上一轮额度查询即使较晚返回，也不会覆盖任务完成后的新读数。

### 面板和历史记录

- 进行中的运行优先显示。每组八次运行，每页最多 24 个任务。点状态数字筛选，按 `/` 搜索本组，搜索框内按 `Esc` 清除条件。网页跟随系统深浅色，侧栏跟随宿主。
- 预算、用量、验收和操作范围按整次运行计算。面板显示实际报告 token 的尝试次数。修复文本形式的用量被拼接以及复盘与预算统计不一致的问题。
- `sessions` 和面板能看到其他窗口新建、修改、清理或删除的记录。刷新时按需读取记录，空闲与断线时降低频率，保留上次成功显示的内容。

### 配对数据分析

- 按样本编号搜索，查看改善、持平或变差的样本，按差值排序。图表与明细一起翻页，调整窗口时保留展开状态。统计与导出仍使用全部观测。

[离线规模测试和复现说明](docs/performance.md) · [更新与验收](docs/installation.md#更新与验收)

## [0.15.0] - 2026-12-24

- 修复 `link` 在 macOS 和 Linux 上每次都失败的问题。用它共享 `node_modules` 等目录的任务，之前一开工就会报 `File exists`。重试时会补上缺少的共享目录。
- 项目文件夹已移动、删除或所在磁盘没有接上时，`cleanup` 不再报错，会清掉这次运行自己的工作区和记录。面板和 `status` 会说明找不到项目。
- 面板的每次运行增加「清理」按钮。有改动没写回时，会列出是哪些任务，并要求先勾选确认。只有插件自己打开的面板可以清理。
- 任务列表里混入空项时，`dispatch` 会说明问题。

## [0.14.0] - 2026-12-24

- Antigravity 的侧边栏和侧面板可以直接显示工人面板，与网页版是同一套页面，包含原因说明、停止、重试和更换模型，并跟随深浅主题。支持 MCP Apps 的其他宿主也可使用，其余宿主的工具列表不变。
- 服务中断后，未完成的任务不再继续累计用时。已写回的运行不再一直提示需要处理。很长的检查命令只显示开头。

## [0.13.0] - 2026-12-23

### 更好懂，更顺手

- 面板和 `status` 用大白话说明每个任务为什么停下、下一步怎么办，并给每次运行一句总的进展。能认出未登录、额度用完、模型名不对、网络不通和命令行版本不匹配。
- 面板和研究工作台可以弹出独立窗口，没有地址栏和标签页，并能记住选择。终端用 `deno task studio:window`，对话里可说「用独立窗口打开」。
- 面板可以停止和重试工人。停止对其他窗口里运行的任务也有效。重试只对插件自己打开的页面开放，其他页面改为复制一句话给助手。
- 面板新增「完成时提醒我」，标签页标题会显示工作中或需要处理。窄屏下任务信息不再被截断。
- 研究工作台的英文报错改为中文说明。每个阶段写明卡在哪里，断线后保留内容并自动重连，展开的复核意见不再自己收起。

### 修复

- 取消一次 `wait`（例如按 Esc）或中途断开，不再丢掉之后完成的报告。宿主关闭后，等待中的服务不再滞留。
- 检查命令或工人留下后台进程时不再一直挂起，超时重新有效。macOS 和 Linux 上，留下的进程会一并停止。
- `land` 不再顺着符号链接写到项目外面。文件夹改成文件、仅改大小写的重命名、去掉可执行权限都能正确写回，被你的文件挡住时会列为冲突。
- `commit.gpgsign`、外部 diff 工具、`status.showUntrackedFiles=no`、会失败的 `post-checkout` 钩子以及继承的 `GIT_DIR` 不再影响工作树、补丁和快照。GBK 等编码的补丁可以正常应用。
- 工人上报小数或文本形式的用量、改动数万个文件时，服务不再退出。报告在表情符号中间截断时，下游任务和复核不再失败。
- 重复失败按检查输出判断，不再被命令里的 `scope`、`balance` 等字样误导，也不受线程编号和时间影响。作者改过代码后的再次复核不算重复。服务商限流不再把文件标成高风险。
- 稿件中带页码或中文标点的来源引用会逐个核对，`[S99, p. 3]`、`[S99 第3页]` 这类未登记的来源不再漏过。合并复核会列出全部上游提交。摘要里的 `p<0.01` 不再被当成标签删掉。
- 风险识别补上 `oauth2`、`@auth`、`(auth)`、`OpenAPI`、`Gemfile`、`Pipfile` 等写法，说明文档不再误报。`files: ["."]` 表示整个仓库。
- Hub 被强行结束后，新会话会自动改用本地模式。关闭终端时会正常停止工人。
- 云端追问被拒绝时保留原来的结果。取消云端任务会等待轮询让出，不再直接失败。
- ACP 会话失效时自动重新开始。工具调用前后的消息不再粘在一起，避免合格的复核被判失败。
- 面板端口被其他程序占用时改用空闲端口，不再把你带到别人的页面。数学研究的暂停和关闭始终有效。

### Added

- **Rust 核心与风险识别增强**：`src/plan.rs` 文件重叠检测归一化重复斜杠与 `./` 段；`src/workflow.rs` 新增驼峰分词与更多发布/依赖/凭据敏感路径（如 `Dockerfile.*`、`*.tf`、`bun.lock`、`requirements*.txt`、`id_rsa`、`authService.ts`、`usePayments.ts` 等），保持 `author.ts` 不误报；`src/research.rs` 支持 `[S1, S2]` / `[R1; R2]` 组合引用校验并忽略非引用方括号表达式，同步重建 `server/worker_orchestrator.wasm`。
- **研究工作台多引擎开放**：`server/studio.ts` 与前端改为动态读取全部本地非云端引擎（不再硬编码仅 `codex` / `muse` / `dsh`），同时在 `panel-ui/src/glass-runs.tsx` 补齐任务引擎标签展示并重新构建 `server/panel-assets/liquid-glass.js`。
- **回归测试扩充**：Deno 离线测试增至 139 项，Rust 测试增至 53 项，覆盖远端 URL 归一化、Codex/Muse 瞬时错误恢复、自定义引擎文件热更新、`files` 越界拒绝、`exec` 输出截断排水、面板端口冲突恢复与安全响应头、`.harness-incoming` 父目录自动创建与冲突保留、POSIX 孙进程树清理、Hub 头大小写与幂等键排序、CSV 引号内制表符检测、`acceptance` 审计前 `maxTokens` 校验等。

### Fixed

- **进程树与跨平台可靠性**：POSIX `killTree()` 递归终止子进程树并在宽限期后升级 `SIGKILL`；`exec()` 支持尾窗口输出上限并持续排水防止死锁；Windows PowerShell 回退 `shellArgs()` 正确透传 `$LASTEXITCODE` / `$?`；`findOnPath()` 过滤目录与非执行文件；`deepseekKey()` 优先读取当前环境变量。
- **Git、验收与落地安全**：`acceptance.ts` 对并行 `ci`/`smoke` 的 `git worktree add/remove` 加锁并保留脱敏错误原因，消除并发锁竞态；`prepareInputs()` 的 `G.combine` 加仓库锁；`doLand()` 写入 `.harness-incoming` 前补齐父目录，且存在冲突或跳过项时标记为部分落地，防止 `cleanup` 无 `force` 误删分支；`doCleanup()` 先清理防抖 `save()` 定时器；`save()` 改用唯一临时文件并在 Windows 上有限重试；`newRunId()` 改用随机 UUID 片段防碰撞；`runWorker()` 安全管理日志文件句柄、完整写入并钳制 `setTimeout` 溢出。
- **安全与权限**：`dispatch()`/`retry()` 统一校验 `files` 相对路径边界，拒绝越界/绝对/`.git` 路径及跨波次篡改 `link` 或转写 `study`；`panel.ts` 转义内联 JSON 并补齐 CSP/`nosniff` 头；运行日志与临时提示文件统一 `0o600` 权限，`server.log` 支持 5 MiB 轮转；`experience.ts` 扩展密钥检测正则并跨斜杠归一化路径。
- **Hub、引擎、云端、数学与前端体验**：`hub.ts` 规范化 `Content-Type`/`Accept` 解析与幂等键 canonical JSON 摘要；`engines.ts` 支持单对象 JSON 并按 `mtime`/大小失效文件缓存，校验全类型参数数组；`quota.ts` 覆盖 `minimax-acp` 并显式提示损坏的 `DS_WORKERS_QUOTA_COMMANDS`；`cloud.ts` 调整轮询退避并清理遗留 `.lock`；`mathematics.ts` 清理初始化失败的半成品会话，`math-engine.ts` 支持路径回退定位 `node`；`studio/app.js` 与 `math.js` 修复文件总大小累计校验、搜索取消竞态、`<select>` 事件、短标签截断与轮询失败断连；修正 `lib/client.js`、`locale/*.json`、`.antigravity-plugin/plugin.json`、`skills/harness-review/SKILL.md` 及 `kimi` 说明中的过时文案。
- **DSH 0.2/0.3+ 双向兼容（PR #1）**：`lib/index.js` 动态探测 `@deepseek-ai/dsh-session-store` 与 `@deepseek-ai/dsh-session`，任一包缺省均可正常加载，两个 peer dependency 均设为可选。

## [0.12.0] - 2026-12-19

- 新增[研究工作台](docs/research.md)。可从问题、已有假设、数据表或 Git 项目开始，先预览再派工。
- `sources` 支持离线整理及可选的公开检索。`compose` 新增 `research` 模式，按登记方案检查每轮样本、基线和单位。复核失效后会阻止稿件导出与写回。
- [数学研究](docs/mathematics.md)内置 V2 至 V5、VMU 及成员席，可将证明和引理交给研究流程。模型回合默认关闭。
- 配对分析直接接受 CSV 和 TSV，支持逐行核对、方向一致的改善值、样本标准差和复现包下载。
- 兼容 DSH 0.3 的会话记录接口，同时保留旧版导出路径。科研任务的 Codex 提示通过标准输入传递。

## [0.11.0] - 2026-12-14

- `plan` 和 `dispatch` 结合写入范围、风险标签与历史失败分配并发。新运行默认自适应，可选择 `workflow: "advisory"`。
- 新增 `retrospective` 和工人面板的复盘与验收区。分开统计等待、执行和检查，显示返工率、重复失败与有验证记录的修复。
- 新增按项目与文件范围匹配的本地经验库 `lessons`。支持记录、查询、删除和关闭。人工笔记只在明确请求时进入预览。
- 同类错误连续两次后，要求调整返工方案或明确变更获准的模型。不会自动切换服务商。
- 新增 `acceptance`。对高风险集成提交收集最终代码复核、CI 与运行证据。检查命令使用独立检出目录，可选核对 GitHub Actions。
- 修复返工后旧验证结果可能继续有效的问题。相同提交的不同尝试、改动后的审核和手工解决冲突后的新版本均需重新核验。

## [0.10.0] - 2026-12-14

- Windows 和 Ubuntu 运行完整 CI，覆盖发行包与重建后的 Wasm、离线模型、Git 复核与验算。
- 新增 10 个 ACP v1 入口和自定义适配器。支持模型设置、流式进度、会话续接、权限策略与取消。
- `quota` 查询额度和重置时间，派工可配置 `quotaPolicy`。未取得有效读数时保留未知状态。
- 可选本机 Hub 共享任务与会话，支持鉴权 HTTP、事件流、签名回调与独立阅读进度。新增 `sessions`。
- `cloud` 管理 Cursor Cloud 和 Devin。显式授权后可将远端报告或经过范围检查的补丁接入本地任务。详见[连接指南](docs/bridge.md)。
- 取消任务时先记录 Git 改动，再发出结束通知。

## [0.9.0] - 2026-12-12

- `wait` 新增 [分批复核](docs/reference.md#分批复核)。调度器可以一次读取新完成的报告、检查结果、越界文件和补丁预览。默认状态表保持兼容。
- `deliver` 优先使用分批复核。修复运行结束后重新读取磁盘状态导致同一批结果重复出现的问题。
- 只读取补丁预览所需的文件前缀。提交与基线一致时跳过三次 Git 差异查询和空补丁写入，保留验收命令和快照校验。

## [0.8.0] - 2026-12-12

### Added

- [Rust 协作内核](docs/collaboration.md)，原生 CLI 与五个宿主内置的 Wasm 共用。支持依赖图、关键路径、优先级、引擎并发上限和按已上报 token 暂停新任务。
- `compose`、`plan`、`insights`、`compare` 四个工具。[五项技能](docs/skills.md)覆盖计划、执行、独立复核、复算与配对实验。
- 依赖任务自动组合上游提交。复核隐藏作者自评，按提交和尝试次数校验结论。新增 `requireReview` 和 `strictScope`，默认关闭。支持显式换引擎与 `refreshInputs` 返工。
- [Codex 与 Muse 的合成校准算例](docs/live-calibration.md)，附本地 Python 分数验算器。默认测试不调用模型。

### Changed

- `taskIds: []` 只重跑集成检查。失败任务不能强行集成。集成检查失败或工作树与已验证提交不符时禁止落地。验证命令也会用于无文件变动的任务。
- Claude Code MCP 配置移到 `.claude-plugin/mcp.json`，由清单显式加载。自定义脚本如直接引用旧根目录 `.mcp.json`，请更新路径。
- Codex 审批参数位置与续接参数修正。嵌套入口指向插件，使用进程级配置，避免在运行目录复制登录文件。Gemini 识别流式文本和末尾统计。混合引擎按实际任务选择环境模型。
- 修改前请等旧版运行结束。不同版本的宿主不应同时驱动同一次运行。

## [0.7.0] - 2026-12-09

### Added

- **多引擎工人注册表**：新增 `server/engines.ts` 作为唯一引擎目录——内置引擎从三种扩到九种：`dsh`、`claude`、`muse` 之外新增 `codex`（`codex exec --json`，推理档位走 `-c model_reasoning_effort=`）、`gemini`（`-p` + stream-json，无档位 flag）、`opencode`（`opencode run`，模型必须写 `provider/model`）、`zcode`（`-p --cwd ... --mode edit`，不传模型、走其配置的 GLM）、`kimi`（`-p`，best-effort）、`minimax`（借 Claude Code 二进制打 `https://api.minimax.io/anthropic`，key 取 `MINIMAX_API_KEY`，默认 `MiniMax-M2.5`；`mmx` 不是编程智能体）。通用引擎（二进制覆盖、提示词投递、沙箱 flag）全部声明在规格里，规格没写的 flag 不乱传。
- **按任务混合引擎**：`dispatch` 的每个任务可单独写 `engine`（以及 `model` / `effort`），run 级 `engine` 降级为只是默认；第二波任务也可以加入别的引擎，不再是每个 run 固定一种。模型前缀指向别的引擎仍会被拒绝并给出正确用法，`provider/model` 的冒号则保留完整传入。
- **`engines` 工具**：列出本机引擎清单（每个引擎的规格要点、二进制是否找到及实际路径），调度方派发前先看这台机器实际有什么，不要派给不存在的引擎。
- **自定义引擎**：环境变量 `DS_WORKERS_CUSTOM_ENGINES` 可注册新引擎（JSON 数组，或 `.json` 文件路径），支持通用 CLI 规格（`kind: "generic"`）与 Anthropic 兼容服务商规格（`kind: "claude-api"`）。id 须为小写字母开头、最长 40 字符、不能与内置 id 撞名；规格不合法在生成任何工人之前报错。
- **嵌套调度（对称编排）**：跑在 `claude`、`claude-api`、`codex` 引擎上的工人也能拿到 harness 工具再分发子工人。深度由 `DS_WORKERS_DEPTH`（当前深度）与 `DS_WORKERS_MAX_DEPTH`（上限，默认 3）守护，`DS_WORKERS_NESTED=off` 可完全关闭。结构上任何宿主既能当调度方也能当工人。
- **OpenCode 调度方宿主**：仓库根目录新增 `opencode.json`，把同一份 harness 服务器注册为 OpenCode 的本地 MCP 服务器。至此五种宿主（DSH、Claude Code、Antigravity、Codex、OpenCode）共用同一服务与 `deliver` 技能。Codex 与 Antigravity 的 MCP 配置同时扩展了引擎相关环境变量的转发（`DS_WORKERS_CODEX` 等二进制覆盖、`MINIMAX_API_KEY`、`DS_WORKERS_CUSTOM_ENGINES`、`DS_WORKERS_DEPTH` / `DS_WORKERS_MAX_DEPTH` / `DS_WORKERS_NESTED`）。
- **面板按任务改引擎**：工人卡片与设置弹窗现在能显示并修改单个工人的引擎（与模型、推理档位一起），在下一次启动或重试时生效。

## [Unreleased]

### Added

- 工人沙箱可独立于审批模式调整：`dispatch` 的 `sandbox: "on" | "off"`（run 级默认 + 单任务覆盖）、`retry` 的同名参数、工人面板设置弹窗新增「沙箱」栏（跟随默认/开启/关闭，工人卡片也会显示当前沙箱状态），以及环境变量 `DS_WORKERS_SANDBOX`。默认跟随审批模式不变。关沙箱时 muse 走 `--disable-sandbox`（审批仍关、工作区门控仍在）、dsh 走 `danger-full-access`、claude 走 `bypassPermissions`。

### Fixed

- Windows 上 muse 工人无法执行任何 shell 命令、因此不能自查测试：Muse 沙箱的 elevated exec 启动器在 Windows 上不可用，沙箱一开 shell 就失败（此前只能整体 `bypassPermissions`/`--yolo` 绕过）。现在可单独关沙箱（见上），审批关闭与工作区门控保持不变。

- Windows 上找不到 Muse Code：`muse` 官方安装的是 `muse.cmd` + 版本化的 `muse-bin-<ver>.exe`，而查找只认 `muse.exe`，导致 `engine: "muse"` 一律报「Muse Code CLI not found」。现在按 `muse.exe` → `muse.cmd` → `muse.bat` 依次查找（真 `.exe` 优先于 `.cmd` 转发脚本），并在同目录兜底识别版本化二进制。

## [0.6.0] - 2026-12-08

### Added

- DSH、Claude Code、Antigravity 和 Codex 共用 Liquid Glass 工人面板：概览卡、工人卡片、玻璃按钮和设置弹窗均为官方玻璃组件（WebGL2 折射渲染，不支持时自动回退原生样式）。静态资源随插件分发，使用面板时无需下载前端依赖。
- 工人卡片显示模型和推理档位，并可为下一次启动或重试保存设置。跨宿主的面板和调度进程共用同一份设置。

### Fixed

- 面板默认监听本机端口 37421。
- `land` 正确创建新文件的父目录，支持写回根目录与新子目录。

## [0.5.0] - 2026-12-08

### Added

- **工人面板（调度与工人）**：harness 服务自带一个只监听 `127.0.0.1` 的本地面板页，调度方第一次 `dispatch` 成功后自动在浏览器打开（默认端口 37421，`dispatch` 回复里也带地址），每秒刷新：每个 run 的工人在工作（准备/执行/收尾，含当前动作、步数、工具次数、耗时）、休息待命、已完工或失败（附检查结果、改动与越界文件数）。数据合并内存状态与共享状态目录里的全部 run，四个宿主共用。可用 `DS_WORKERS_PANEL=0` 关闭、`DS_WORKERS_PANEL_OPEN=0` 只不弹浏览器、`DS_WORKERS_PANEL_PORT` 改端口；端口被另一 harness 面板占用时直接复用。单测新增面板快照阶段映射与 HTTP 端点测试，并用真实 MCP 服务进程冒烟验证（dispatch 回执含面板地址、状态接口可见任务推进到 done）。

### Changed

- 项目展示名改为「调度与工人」：README 标题与图注、DSH 插件语言包标题、Antigravity/Codex 插件 `displayName`、Codex marketplace 展示名、`deliver` 技能标题、MCP 服务器说明与启动日志。技术标识保持不变——插件 id（`deepseek-harness` / `dsh-parallel-workers`）、MCP 服务器名（`harness`）、仓库地址与导入路径都不变，现有安装无需迁移。

## [0.4.0] - 2026-12-08

### Added

- **Muse 工人引擎**（`engine: "muse"`）：无头运行 `muse exec --json`，提示词经 `--prompt-file` 投递（工人规则前置）、事件流解析（会话/步数/工具/用量/终态）、`--session-id` 续接返工。`acceptEdits` 对应沙箱开启 + 审批关闭（`--disable-approval`），`bypassPermissions` 对应 `--yolo`；`maxTurns` 对应 `--max-model-steps`；`-contributor` 档位自动附带 `--contributor-mode on`。Muse 工人不需要 `DEEPSEEK_API_KEY`（走本机 Muse 登录态），新增 `DS_WORKERS_MUSE` 与离线冒烟模式 `DS_WORKERS_MUSE_PROVIDER=echo`。
- **模型与推理档位自由选择**：`dispatch`/`retry` 的 `model` 接受档位别名（DeepSeek：`flash`/`pro`；Muse：`spark`/`ember`/`wonder`，含版本形与 contributor 形）、任意完整模型 id、以及 `deepseek:`/`muse:`（含 `dsh:`/`claude:`）前缀限定；跨家族模型在生成任何工人之前直接报错并给出正确用法。`effort` 档位扩到 `none`…`ultra` 八档并按引擎就近映射（DSH 的 `off/low/high/max`、Claude 的五档、Muse 全档）。新增环境默认 `DS_WORKERS_MODEL` / `DS_WORKERS_EFFORT` 与 DSH 插件配置页的默认引擎/模型/档位三项（经环境变量透传给服务端）。
- **Codex 调度方插件**：新增 `.codex-plugin/plugin.json`、Codex 方言的 `.codex-plugin/mcp.json`（相对路径 + `cwd` + `env_vars` 转发、3720 秒工具超时、`default_tools_approval_mode: "approve"`）与 `.agents/plugins/marketplace.json`。与 Claude Code 共用根目录 `.mcp.json` 不可行（Claude 忽略 `cwd`、Codex 不展开 `${CLAUDE_PLUGIN_ROOT}`），故两宿主各用一份 MCP 配置。已在本机验证 marketplace 添加、插件安装、`codex mcp get harness` 解析与一次真实无头工具调用。
- 离线单测扩到 16 项：模型解析矩阵、effort 映射、环境默认、Muse 事件解析、假 `muse` 二进制全流程、四宿主清单可解析性与版本号一致性（版本号不一致会直接红灯）。

### Fixed

- 模型家族校验与引擎二进制/DeepSeek key 探测的顺序对齐：跨家族模型、坏任务参数现在总在最前面报错，不再因本机缺某个 CLI 而给出无关错误（CI 首跑时捕获）。

## [0.3.0] - 2026-12-08

### Added

- **Antigravity 调度方支持**：新增 `.antigravity-plugin/plugin.json` 与根目录 `mcp_config.json`，同一仓库现在同时是 DSH 插件、Claude Code 插件和 Antigravity 插件。Antigravity（App / IDE / CLI）里用 `agy plugin install` 即可装上 `deliver` 技能与 harness MCP 服务器；工人仍是 DeepSeek 的 `dsh` / `claude` 引擎。
- 离线单元测试 `test/unit.ts`（9 项，覆盖 util 纯函数、git 快照/checkpoint、dispatch 输入校验与每-run 引擎强制），不消耗 DeepSeek 额度。
- GitHub Actions CI：`deno check` + `deno lint` + 离线单测 + `lib/*.js` 语法检查。
- `deno.json` 任务脚本（`deno task check` / `test` / `lint`）。

### Fixed

- macOS 上找不到桌面版 DSH：引擎探测新增 `/Applications/DeepSeek Harness.app`（与 Windows 版同样的 exe + app.asar 方式）以及 Homebrew 常见路径，GUI 启动、PATH 里没有 `dsh` 时也能命中。DSH 宿主插件寻找 `deno` 时同样补齐这些路径。
- macOS GUI 应用读不到 shell 里 export 的 `DEEPSEEK_API_KEY`：服务端新增从 `launchctl getenv` 读取（`launchctl setenv` 设置后可见），缺 key 的错误提示按 Windows / macOS / Linux 分别给出可操作的设置方式。
- `dispatch` 第二波任务可以传入与首波不同的 `engine`（工具描述承诺引擎每 run 固定，代码却没强制）：现在不一致直接报错，状态头也不会再误报引擎。
- `timeoutMin` / `maxParallel` 传入 0、负数或非数字会被静默接受（`timeoutMin: 0` 等于立刻超时杀工人）：现在统一校验为正数。
- `DS_WORKERS_MAX_PARALLEL` / `DS_WORKERS_VERIFY_TIMEOUT_MIN` 写了非数字值时 `Number(...)` 变 NaN 并静默禁用调度比较：改为非法值回退默认值。
- run 归属探活在 POSIX 上用 SIGCONT，会把被暂停的宿主进程误唤醒：改用 signal 0 只探活、不投递信号。
- `test/plugin-smoke.ts` 写死了 Windows 的 `claude.exe` 路径与注册表读法，在 macOS/Linux 上无法运行：改为复用 `findClaude()` 并按平台分支；测试脚本的路径处理兼容空格。

### Changed

- README 全面改版：徽章、目录、三种调度方（DSH / Claude Code / Antigravity）的安装并列成章、Mermaid 流程图、快速开始、排查手册。
- `deliver` 技能文案注明工具名在不同宿主下可能被加前缀（如 `mcp__harness__*`），按宿主实际工具列表调用。

## [0.2.0] - 2026-10-23

第一个公开版本（见 git 历史）：

- 同一仓库兼作 DSH 插件（`dsh-parallel-workers`）与 Claude Code 插件（`deepseek-harness`），共用同一份 Deno MCP 服务器与 `deliver` 技能。
- 两种 DeepSeek 工人引擎：`dsh`（DSH headless，默认）与 `claude`（Claude Code CLI 指向 DeepSeek 接口）。
- DSH 输入栏的「并行」开关：按会话记录并行交付模式，打开时系统提示自动引导智能体分发大任务。
- 完整流程工具：`dispatch` / `wait` / `status` / `result` / `retry` / `cancel` / `integrate` / `land` / `cleanup`，含 worktree 快照基点、冲突处理、三方合并落地。
