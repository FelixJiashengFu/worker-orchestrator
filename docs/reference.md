[首页](../README.md) · [安装](installation.md) · [模型与引擎](engines.md) · [协作实战](collaboration.md) · [技能](skills.md)

# 运行与工具手册

按任务查看派工、交接、验收和清理方法。搭建新环境请先看[安装指南](installation.md)。

[派工示例](#快速开始) · [面板](#工人面板) · [工具](#工具) · [权限](#权限和安全) · [配置](#配置环境变量) · [排障](#排查问题) · [开发](#开发与测试)

## 协作流程

```mermaid
flowchart TD
    P["compose / plan · 预览任务图"] --> D["dispatch · 按依赖启动工人"]
    D --> A["独立工作树 A"]
    D --> B["独立工作树 B"]
    A --> R["wait / result · 查看提交、检查与报告"]
    B --> R
    R -->|返工| T["retry · 刷新复核"]
    T --> R
    R -->|需要交付代码| I["integrate · 合并并检查"]
    I -->|未通过| T
    I -->|通过| G{"需要最终验收？"}
    G -->|是| E["acceptance · 同一提交的独立复核、CI 和运行验证"]
    G -->|否| L["land · 预览后写回未提交的改动"]
    E -->|证据有效且通过| L
    E -->|缺项或过期| H["补齐证据或重新集成"]
    H --> E
    L --> C["cleanup · 清理分支与工作树"]
    R -->|只交报告| C
```

**示例**　将统计、文本和日期模块分别交给 DSH、Codex 和 MiniMax。各自的提交在 `dsh/<run>/<task>` 分支中。让另一个工人直接依赖这些提交，它就能在新的工作树里检查组合结果。查看[依赖和返工指南](collaboration.md)了解如何阻止过期审核放行。

## 特性

- **真并行，按墙钟算账**：`wait` 的状态表同时给出墙钟时间和工人总耗时之比（如 `3.2x`）。这个比值代表观测到的平均并发度。实际加速比要与同题单工人测量比较。
- **保留工作分支**：所有内部提交只落在 `dsh/*` 分支上；`land` 只改工作区文件，提交与否永远由你决定。
- **基点是工作区快照**：dispatch 默认把未提交的改动一起快照给工人，共享接口、桩代码、测试可以先写好再分发，不用为了分发先提交一次。
- **冲突有标准流程**：集成冲突停在集成 worktree 里，改完 `continue`；落地时你在 dispatch 之后改过的文件自动三方合并，合不了的给冲突标记和 `.harness-incoming` 副本，并逐项报告。
- **保留工作现场**：`retry` 默认续接同一个工人对话（含它的上下文），失败的检查输出自动附上；也可以按授权切换引擎和模型。
- **沙箱隔离**（`dsh` 引擎）：每个工人独立的 `DSH_HOME` 和 `workspace-write` 沙箱，只能写自己的 worktree；无人值守时需要人工审批的操作自动拒绝。
- **多引擎混合派发**（见[模型与档位选择](engines.md)）：12 种本地 CLI、[13 个 ACP 预设与两个云端引擎](bridge.md)，也支持自定义引擎，每个任务可单独指定引擎、模型和推理档位；run 级引擎只是默认，第二波也可以加入别的引擎。派发前先用 `engines` 工具看清这台机器上有什么。
- **嵌套调度**：跑在 `claude` / `claude-api` / `codex` 引擎上的工人自己也能拿到 harness 工具再分发子工人（深度上限默认 3，`DS_WORKERS_NESTED=off` 可关）；调研和复核任务不注入嵌套工具。
- **多窗口协作**。Claude Code、DSH、Antigravity、Codex、OpenCode 默认共用 `~/.deepseek-harness`。本地独立进程保留各自运行的控制权。需要多个客户端管理同一批任务时，请先[启动共享 Hub](bridge.md#本机-hub)。

## 快速开始

1. 在任一调度方里打开你的 git 项目，说一句：**"用 DeepSeek 并行把 X 做了"**（或在 DSH 点亮输入栏的「并行」开关，见下文）。
2. 调度方先把共享接口/桩/测试写好（不用提交），按**互不重叠的文件**拆成 3–8 个任务，用一次 `dispatch` 分给不同工人；每个任务可单独选引擎、工人模型与推理档位，不同任务可以用不同引擎（见[模型与档位选择](engines.md)）。
3. 工人跑的时候，调度方自己做没分出去的部分；用 `wait`（`mode: "any"`）边完成边审。
4. 审不过的用 `retry` 带具体反馈返工；全部合格后 `integrate`（有冲突就地解决并 `continue`）。
5. 如果 `requireAcceptance` 已开启，按[验收步骤](workflow.md#同一版本上的三项验收)核对集成提交的独立复核、CI 和运行验证。待 `ready` 为真再继续。
6. 先用 `land` 的 `dryRun: true` 预览，再写回工作区。运行测试并查看 `git diff`，自行决定是否提交。确认无需保留工作树后再 `cleanup`。

下面是混合引擎派工示例（一次 dispatch 调用里，三个任务各用一种引擎，文档任务等待接口实现）：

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
      "model": "",
      "files": ["panel-ui/src/**"],
      "prompt": "按设计稿实现列表页组件；只动 panel-ui/src 前缀目录，不要改构建配置。"
    },
    {
      "id": "docs",
      "title": "补使用文档",
      "dependsOn": ["api"],
      "engine": "minimax",
      "files": ["docs/**"],
      "prompt": "为上游提交的接口补使用文档：含请求响应示例、错误码表与至少两个 curl 例。"
    }
  ]
}
```

要点：repo 是仓库内任意路径（会自动向上找仓库根）；files 声明每个任务的领地，越界改动会被单独报告；verify 是工人交卷时 harness 在其 worktree 里实际执行的检查命令（失败则该任务标记 failed，调度方可用 retry 返工）；engine 不写就继承 run 级默认，本例三个任务各写了自己的、互不影响。派发前先调 engines 工具确认这三个引擎的二进制在本机都找得到（minimax 还需要先设好 MINIMAX_API_KEY），找不到的引擎会在派发时直接报错，不会半路才发现。

## 工人面板

默认情况下，首次成功派工时服务会在浏览器打开本机面板。实际地址见 `dispatch` 的返回值。进行中的运行靠前，同类按创建时间倒序排列，每组最多八次未清理的运行。用「运行组」两侧的箭头往前或往后翻。

- **筛选和搜索**　点状态数字筛选，再点一次取消。按 `/` 聚焦搜索框，输入项目名、运行编号、任务编号、标题、引擎或模型。多个关键词用空格分隔，需要同时匹配。搜索覆盖当前组的所有任务，每页最多显示 24 条。在搜索框按 `Esc` 清除筛选。
- **用量和范围**　用量、状态总数和验收信息保持整次运行的统计范围。上报的 token 包括输入和输出，覆盖次数只计报告了正数用量的尝试。部分引擎不提供完整用量，预算检查也无法叫停已经开始的调用。「全部停止」和「清理」始终作用于整次运行。
- **刷新和恢复**　前台有任务时约每秒刷新，空闲时约每三秒刷新。浏览器转到后台后每五秒检查一次，嵌入侧栏隐藏时暂停轮询。断线保留上次内容，自动延长重试间隔，也可以点「重新连接」。
- **排队**　同一服务或 Hub 中的运行轮流使用新空出的并发名额。不会中止已经启动的工人。任务内部仍按优先级和依赖链排序。多个未连接 Hub 的独立服务各自执行并发上限。

### 复盘与验收

在运行选择器中切换记录，可查看风险原因、返工率、已验证修复、累计等待和耗时最长的工人。开启最终验收时，面板还显示集成提交、代码复核、CI 与运行验证的状态。旧记录没有流程数据时会隐藏该区域。提交变化或审核者重试后，请通过 `acceptance` 的 `status` 操作重新核对版本和缺项。

[查看 0.11.0 离线回放截图](images/acceptance-panel.png) · [验收操作说明](workflow.md#同一版本上的三项验收)

### 任务状态

- **工作中**（蓝色呼吸点）：上工准备、执行中、收尾检查——并显示它此刻在做的事、已用步数/工具次数/耗时；
- **休息待命**（灰点）：说明在等谁、等什么，或者停在哪里；
- **已完工**（绿点）：附改动文件数与检查结果；
- **失败 / 已超时 / 还没开始**（红点）：写明原因和下一步，下方保留原始信息。

每次运行顶部有一句总的进展，说明该等待、处理问题、合并，还是写回。橙色底表示需要有人处理。工人超过 5 分钟没有新动静时会提示。`status` 用英文给助手同样的信息，见结尾的 `Needs attention` 和 `Where it stands`。原因根据命令行输出判断，可能有误，请结合原始信息核对。

### 停止、重试与清理

- **停止**：停下一个任务，或用「全部停止」停下整次运行。任务由另一个窗口或应用运行时也有效，通常几秒内停下。已做的改动会保留。
- **重试**：出现在失败、超时、中断、取消的任务上，也出现在前置任务已经完成的受阻任务上。沿用原来的引擎和模型，可能产生费用。同样的问题连续出现两次后，需要写明核对到的情况。
- **清理**：出现在已经结束的运行上。删除工人用过的临时工作区和临时分支，把记录从面板上移除。你的项目文件不受影响，运行日志会保留。有改动没写回项目时，会列出是哪些任务，需要勾选「这些改动我不要了」。找不到项目文件夹时也能清理，如果只是磁盘没接上，建议先接上。
- 重试和清理需要由插件打开的面板。直接输入网址打开的页面没有启动工人的权限，「复制给助手」会生成一句可以直接发送的话。
- 从面板重试的任务由提供面板的服务运行，那个会话关闭时任务会中断。研究课题、云端任务和最终审核请在各自的入口重试。

### 嵌在宿主里的面板

支持 MCP Apps 的宿主可以把面板直接显示在自己的侧栏里，目前在 Antigravity 的规范下实现。内容和按钮与网页版相同，数据经由宿主的 MCP 连接传递，不需要打开端口。宿主声明支持 `io.modelcontextprotocol/ui`，或设置 `DS_WORKERS_PANEL_APP=1` 时，会多出 `panel` 和仅供面板使用的 `panel_request` 两个工具。其他宿主的工具列表不变。侧栏里没有「完成时提醒我」和研究工作台入口。

### 独立窗口与提醒

从源码目录运行 `deno task panel --window` 可直接打开独立面板，`deno task bot` 直接进入[会话 Bot](session-bot.md)。两者都会启动自己的本机服务，无需先派工。

「弹出独立窗口」使用 Chrome、Edge、Brave、Chromium 或 Vivaldi 的应用模式，不需要另外安装。勾选「以后都用独立窗口打开」会记在 `DS_WORKERS_HOME/preferences.json`，对 `dispatch` 自动打开的面板和 `deno task studio --open` 都有效。没有这些浏览器时退回标签页。Safari 和 Firefox 不支持这种窗口。

「完成时提醒我」使用浏览器的系统通知，页面在后台时也有效，关掉页面后不再提醒。

面板只监听 `127.0.0.1`，数据合并所有共用 `~/.deepseek-harness` 的 harness 服务状态（任一宿主发出的任务都看得到，正在跑任务的那个服务的数据最新鲜）。关闭浏览器页不影响工人继续工作，重新打开地址即可。

[15 个本地主控入口](hosts.md)共用同一套面板。概览、工人列表和设置弹窗使用 [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass)（MIT © 2026 Bilal Abdullah Gürşen）。前端组件未加载时可以使用原生控件。复盘与验收区域由服务端提供的页面脚本渲染。详见[面板开发说明](../panel-ui/README.md)。

### 调整下一次执行

点击任务右侧的「更换模型和档位」，可以修改**当前引擎**的模型、请求档位与沙箱。保存后会在下次启动或重试时应用。正在运行的任务不会中断，保存也不会触发付费调用。若要切换引擎，在授权范围内使用 `retry` 的 `engine` 与 `model` 参数。切换引擎会另开会话，默认保留原工作树。

<p align="center">
  <img src="images/calibration-settings.png" alt="Muse 的下一次执行设置，模型 muse-ember-1.1，请求档位 max，沙箱开启" width="480">
</p>

[查看这次 Codex 与 Muse 的复算记录](live-calibration.md)。截图由 0.8.0 面板回放真实记录生成，任务显示名和运行编号已整理，未改变耗时或结论。

<details>
<summary>历史截图 · 早期 Muse 开发任务与模型设置</summary>

![早期 Muse 工人完成开发任务后的状态面板](images/worker-panel.jpg)

![早期 Muse 工人的模型与请求档位设置](images/worker-settings.jpg)

上方两张图来自本机 Chrome 的实际运行（概览卡的玻璃由 WebGL2 实时绘制，图里显示的均为提交的请求档位）。概览中的三个开发工人使用 `muse-ember-1.1`，提交档位为 `ultra`（本机账户实际以 `xhigh` 执行）。设置图展示为另一个已完成的真实 Ember 试跑任务调整下次执行的档位。

</details>

### 面板开关

在启动宿主前设置相应环境变量。

| 变量 | 作用 |
|---|---|
| `DS_WORKERS_PANEL=0` | 完全关掉面板服务 |
| `DS_WORKERS_PANEL_OPEN=0` | 服务照常提供，但 `dispatch` 时不自动打开 |
| `DS_WORKERS_PANEL_OPEN=window` 或 `browser` | 固定用独立窗口或标签页打开，优先于页面上的选择 |
| `DS_WORKERS_PANEL_APP=1` | 提供嵌在宿主里的面板。Antigravity 插件已默认开启 |
| `DS_WORKERS_PANEL_PORT=<端口>` | 固定端口（默认 `37421`）。共用同一状态目录的面板已在运行时复用它。端口被其他程序占用时改用空闲端口，以 `dispatch` 返回的地址为准 |

## 用法

### DSH：输入栏右侧的"并行"开关

DSH 的输入栏右侧、模型选择器左边有一个 **并行** 按钮。点亮后，这个会话进入"并行交付模式"：之后你提的任务里，凡是能拆成三个以上独立部分的编码任务，智能体都会按 `deliver` 流程把它分给工人（引擎可在 DeepSeek、Muse、Codex 等之间按任务选）并行完成；小任务或耦合紧的任务照常自己做，并用一句话说明为什么没有拆。再点一下就关掉。

- 也可以输入 `/parallel on`、`/parallel off` 或 `/parallel`（切换）。
- 开关按会话记录，刷新页面或恢复会话后状态不变。
- 实现方式：宿主端在会话日志里写一条 `plugin:parallel-workers/mode` 记录，并通过 `parallel-workers` 投影把状态送到界面；开关打开时，系统提示里会多一段 "Parallel delivery mode is ON…" 的说明。按钮代码在 `lib/client.js`，宿主端代码在 `lib/index.js`。

### 直接说

不开开关也行，直接说："用 DeepSeek 并行把 X 做了"。在 DSH 里也可以用 `deliver` 技能，在 Claude Code 里可以用 `/deepseek-harness:deliver 把 X 做了`，在 Antigravity 里用 `/deliver 把 X 做了`，在 Codex 里点名 `deliver` 技能，在 OpenCode 里让调度方按同一份 `skills/deliver/SKILL.md` 执行。`deliver` 技能（`skills/deliver/SKILL.md`）会让调度方：

1. 先写好共享的接口、桩代码和测试（不用提交：dispatch 默认给工作区拍快照，未提交的改动也会带上）；
2. 按**互不重叠的文件**拆成 3 到 8 个任务，每个任务带完整的提示词和 `verify` 命令；
3. 工人跑的时候，调度方自己做没分出去的部分；
4. 逐个审核结果，不合格就带具体反馈 `retry`；
5. `integrate` 后按本轮要求完成[最终验收](workflow.md#同一版本上的三项验收)，用 `land` 预览并写回，在真实工作区复验，再决定是否提交。

## 分批复核

派工后向 `wait` 传入以下参数。将 `runId` 换成实际运行编号。

```json
{"runId":"your-run-id","mode":"any","format":"review","batchSize":3,"maxDiffChars":3000}
```

- `mode` 决定何时返回。`any` 在有新结果时返回，`all` 等待所选任务结束。超时也会交付已完成的部分。
- `batchSize` 默认 3，可取 1 到 10。若 7 项同时完成，连续调用会返回 3、3、1 项。即使显示 7/7，也要读到 `0 more ready`。保持相同的 `taskIds` 筛选范围。
- `maxDiffChars` 仅限制每项补丁预览，默认 3000，范围 0 到 12000。设为 0 可先看报告和检查。完整补丁路径仍可用，截断时请读完再验收。
- 同一服务中的 `wait` 和 `result` 共享已读标记。进度查询用 `status`，回看用 `result` 指定任务。重试完成会再次报告。重启服务后可能重放结果。
- 省略 `format` 保留原来的状态表、耗时和用量。减少工具往返不会自动减少工人推理时间。

## 工具

| 工具 | 作用 |
|---|---|
| [`retrospective`](workflow.md) | 读自动复盘，找出瓶颈、返工原因、已验证修复和未完成事项 |
| [`lessons`](workflow.md) | 列出本项目经验，确认后记录带证据的笔记或按 ID 删除 |
| [`acceptance`](workflow.md) | 在集成提交上执行独立审核、CI 与运行验证，用 `status` 查看缺项 |
| [`inbox`](agent-inbox.md) | 收件箱和多轮会话，按需查看消息及补丁，确认后发起新的报告任务 |
| [`bot`](session-bot.md) | 会话总览、筛选、归档和尝试记录。预览并确认单个工人的停止或重试 |
| [`sessions`](bridge.md#本机-hub) | 按运行、偏移量和条数列出任务、引擎、会话 ID 与尝试次数，不返回提示词或代码 |
| [`quota`](bridge.md#额度检测) | 按引擎查询余额、剩余比例、重置时间和读数来源。支持刷新缓存 |
| [`cloud`](bridge.md#云端会话) | 显式管理 Cursor Cloud 和 Devin 会话、报告和远端分支。与本地 Git 集成分开 |
| [`sources`](research.md) | 离线整理与去重，显式允许后可检索 Crossref、DataCite 和 GitHub |
| [`research`](research.md) | 打开工作台、新建项目、复算数据、查状态、恢复未启动阶段和读取复核后的稿件 |
| [`math`](mathematics.md) | 管理六种数学课题、工具目录、成员回合、事件、证明和研究记录 |
| `compose` | 离线生成 `jury`、`replicate`、`specialists` 和 `research` 四类派工参数 |
| `plan` | 检查依赖与文件重叠，给出首批任务、原图关键路径和剩余加权路径。`scheduling: "balanced"` 返回候选比较结果 `optimization`，可另传 `timeline: true` [预演各任务占用区间](collaboration.md#按工作量预演排队) |
| `insights` | 查看一次运行的检查、重试、已报告用量及审核缺口。`schedule.stale` 列出输入已过期的已完成任务。`scheduling` 只影响本次预演，`timeline: true` 会返回 `schedule.timeline` |
| `compare` | 对照两组外部验收结果，报告配对通过率差、区间、精确检验与成本覆盖 |
| `dispatch` | 支持 [`workflow` 与 `requireAcceptance`](workflow.md)、`scheduling`、`quotaPolicy`、`dependsOn`、`role`、`priority`、`weight`、`engineLimits`、`maxTokens`、`requireReview` 与 `strictScope`。[参数和示例](collaboration.md)。启动一批任务，可用 `runId` 追加第二波。参数有 `engine`（run 级默认引擎，内置或自定义 id，如 `codex`；**只是默认**，可用任务内的 `engine` 逐任务覆盖、混合派发，第二波也可加入别的引擎）、`context`、`verify`、`setup`、`link`、`model`（档位别名/完整 id/前缀限定，见[模型与档位选择](engines.md)，指向别家引擎的限定拒绝）、每个任务可单独带 `engine` / `model` / `effort`、`effort`（`none`…`ultra`）、`maxParallel`、`timeoutMin`（须为正数）、`permissionMode`、`sandbox`（`on`/`off`，见下） |
| `engines` | 列出内置与自定义引擎、程序路径和云端配置情况。仅在 `includeQuota: true` 时查询服务商额度 |
| `wait` | [分批复核](#分批复核)可在一次调用中取回新结果。默认阻塞等待，`all` 等全部完成，`any` 等到有新任务完成就返回，方便边跑边审。返回状态表、墙钟时间、工人总耗时和 token 用量 |
| `status` | 查看某个 run 的状态；省略参数列出最近的运行 |
| `result` | 工人报告、改动文件、越界文件、检查结果，以及 diff（截断显示，另给完整 patch 路径） |
| `retry` | 带反馈让工人返工。直接或间接下游仍在执行时需先等待。换引擎会开启新会话。用 `refreshInputs: true` 让未合并的任务从变更后的依赖重做。在支持的引擎上默认尝试续接原对话，报告型任务使用新会话（dsh 用 `--session-id`，claude 用 `--resume`），失败的检查输出会自动附上 |
| `cancel` | 停止任务，已做的部分保留在分支上 |
| `integrate` | 在集成 worktree 里合并各分支并跑整体检查。遇到冲突就停下，列出冲突文件，解决后用 `continue: true` 继续 |
| `land` | 把集成结果（或无依赖的单个写入任务）写进你的工作区，作为未提交的改动。你在 dispatch 之后改过的文件会做三方合并 |
| `cleanup` | 无需再保留分支时删除 worktree 和分支；日志保留在 `~/.deepseek-harness/runs/<run>` |

### 调度参数

- 顶层 `scheduling` 默认 `"critical"`。`"balanced"` 在相同 `priority` 下最多比较[四种排序](collaboration.md#同优先级的任务如何排序)，包括默认排序。`dispatch` 保存策略，追加时省略便沿用。`insights` 可临时指定另一策略，原有派工不受影响。
- `plan` 的 `optimization` 和 `insights` 的 `schedule.optimization` 只在 `balanced` 下出现。`strategy` 给出选中的排序，`baselineMakespan`、`makespan` 和 `lowerBound` 分别给出默认工期、选中工期和理论下界，单位均为相对工作量。即使未请求逐任务时间线也可比较这三项。
- 任务的 `weight` 默认 1，可填 1 到 1,000,000 之间的整数。`timeline: true` 只用于查询。每次实际派工都会根据当前任务状态和可用资源重新判断，未来区间可能变化。

## 权限和安全

> [!WARNING]
> 工作树隔离 Git 改动。每种引擎的实际权限不同，`setup` 和 `verify` 由宿主执行。只对可信仓库使用这类命令，不要自动执行模型报告中的指令。日志和上游快照可能包含敏感数据。

**`dsh` 引擎**

- 每个工人在 DSH 的 `workspace-write` 沙箱里运行（Windows 上是受限令牌加 ACL）。默认请求限制写入范围为自己的工作树和私有临时目录，具体限制取决于引擎和平台。
- 需要人工审批的操作，在无人值守时会自动拒绝。
- 每个工人有独立的 `DSH_HOME`（`runs/<run>/dsh/<task>`），不会碰你自己的 DSH 会话和设置。工人规则写在那里的 `AGENTS.md` 里，模型和推理强度通过一个 `--patch` 覆盖文件指定。
- 已知限制：沙箱禁止命名管道，所以 `deno test` 这类测试工具在工人里在部分环境可能失败。工人会改用类型检查、直接运行代码等方式自查；最终的 `verify` 由 harness 在沙箱外运行，不受影响。
- `link` 共享进来的依赖目录由工人按只读约定使用，链接本身没有额外的强制只读保护。

**`claude` 引擎及 `claude-api` 适配器**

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

- 按 `server/engines.ts` 里的规格无头启动（提示词投递方式各异：位置参数、`-p`、stdin 或文件）：Codex 报告类工人请求 `read-only`。其他角色使用 `codex -a never exec --json`，沙箱开时 `-s workspace-write`、关时 `-s danger-full-access`；Gemini 是 `-p … --output-format stream-json`（恒带 `--skip-trust`），审批档位开时 `--approval-mode auto_edit`、关时 `yolo`；OpenCode 是 `opencode run`（模型必须 `provider/model`，输出按纯文本容错解析）；ZCode 是一次性 `-p <提示词> --cwd <worktree> --mode edit`，不传模型、走它配置的 GLM；Kimi 是 `-p`，flag 随版本变化、属于 best-effort（与你本机版本不符时用自定义引擎规格覆盖）。
- 规格里没写明的限制不要假设它们存在：每个结果都要看 `Outside the task's scope`（越界文件）一节再下结论，审核标准对所有引擎一样（见[用法](#用法)的流程）。

**`qoder` / `qoder-acp` 引擎**

[Qoder 接入与验证](installation.md#qoder)说明登录、选模及文件工具的权限。切换 `sandbox` 不会开启自动放行或终端工具。

**`minimax` 引擎**

- 借 Claude Code 二进制打 MiniMax 的 Anthropic 兼容接口：地址默认 `https://api.minimax.io/anthropic`（`DS_WORKERS_MINIMAX_BASE_URL` 可覆盖），key 取 `MINIMAX_API_KEY`（或 `DS_WORKERS_MINIMAX_KEY`），默认模型 `MiniMax-M2.5`，二进制走 `DS_WORKERS_MINIMAX_BIN`（回退 `DS_WORKERS_CLAUDE`）。`mmx` CLI 是多模态工具、不是编程智能体，请不要用它派编程任务。

**所有引擎都适用**

- `permissionMode: "bypassPermissions"` 会放宽对应引擎的权限限制（dsh 下就是 `danger-full-access`，muse 下是 `--yolo`），只在你明确同意时使用。
- 沙箱可与审批模式分开调整：`sandbox: "on" | "off"`（run 级默认值、单任务覆盖、环境变量 `DS_WORKERS_SANDBOX`、工人面板设置里的「沙箱」栏，下次启动/重试生效）。默认跟随审批模式——`acceptEdits` 开沙箱、`bypassPermissions` 关沙箱；显式 `on` 时即使审批模式是 `bypassPermissions` 也保持沙箱（muse 为沙箱开+审批关）。关沙箱的映射：dsh 同 `danger-full-access`，claude 映射为 `bypassPermissions`，通用引擎走各自规格的 `sandboxOffArgs`（如 codex `-s danger-full-access`、gemini `--approval-mode yolo`）。
- 内部提交只出现在 `dsh/*` 分支上，作者是 “DeepSeek Harness”，并且会跳过仓库的 hooks。**你的分支永远不会被提交**：`land` 只修改工作区文件。
- 代码和提示词会发到对应引擎的提供方服务器并按其账户计费（`dsh`/`claude` 走 DeepSeek，`muse` 走 Meta，`codex` 走 OpenAI，`gemini` 走 Google，`minimax` 走 MiniMax，其余走各自 CLI 的服务商）。只在你信任的仓库上用（宿主只负责调度，工人走哪家由任务所选引擎决定）。
- 关闭会话、或在 DSH 里关掉插件时，harness 服务会退出，正在运行的工人会被结束，已发出的请求仍可能计费；之后可以用 `retry` 接着做。
- Claude Code、DSH、Antigravity、Codex 与 OpenCode 可以同时开着，它们共用 `~/.deepseek-harness`。每个 run 会记下驱动它的服务进程；那个进程还活着时，另一边只会提示"由另一个 harness 服务在跑"，不会接管或改动这个 run。

## 配置（环境变量）

| 变量 | 默认值 | 作用 |
|---|---|---|
| `DS_WORKERS_LESSONS` | 开启 | `off` 停止自动读写本地经验。运行记录与复盘仍按原清理规则保留 |
| `DS_WORKERS_HUB` | `auto` | 在连接时发现本机 Hub。可选 `required` 或 `off` |
| `DS_WORKERS_CLOUD` | 关闭 | 只有 `on` 且任务授权并配置服务商凭据时才允许云端调用 |
| `DS_WORKERS_QUOTA_COMMANDS` | 无 | 由本机用户配置的额度查询程序，见[连接说明](bridge.md#额度检测) |
| `DS_WORKERS_ENGINE` | 自动探测：`dsh` → `claude` → `muse` → `codex` → `gemini` → `opencode` → `zcode` → `kimi` → `qoder` | 默认的工人引擎（内置 id 或自定义引擎 id；只是默认，任务的 `engine` 可覆盖。Step Code 和 Antigravity 也能当工人，需显式选择） |
| `DS_WORKERS_DSH` | Windows: `%LOCALAPPDATA%\Programs\DeepSeek Harness`；其余平台: PATH 与常见安装位置（含 macOS 的 `/Applications/DeepSeek Harness.app`） | DSH 的位置（目录、可执行文件或 macOS 的 `.app` 包） |
| `DS_WORKERS_HOME` | `~/.deepseek-harness` | 存放 worktree、日志和状态 |
| `DS_WORKERS_MAX_PARALLEL` | `12` | 每个服务进程内同时运行的工人上限（每个 run 默认 6 个）；非数字或 ≤0 时回退到 12 |
| `DS_WORKERS_CLAUDE` | `~/.local/bin/claude(.exe)`，或 PATH 里找到的 | `claude` 引擎用的可执行文件 |
| `DS_WORKERS_MODEL` | 无（按引擎默认：`flash` / `ember` / `MiniMax-M2.5` 等） | 默认工人模型，写法见[模型与档位选择](engines.md)；设置了 `DS_WORKERS_ENGINE` 时只应用于对应引擎。DSH 插件里对应配置页的「默认模型」，Antigravity / Codex / OpenCode 侧放进各自 MCP 配置或启动环境 |
| `DS_WORKERS_EFFORT` | `max` | 默认推理档位（`none`…`ultra`）；非法值会被忽略并在 dispatch 时给出警告 |
| `DS_WORKERS_SANDBOX` | 无（跟随 `permissionMode`） | 默认沙箱开关（`on`/`off`），被 dispatch 的 `sandbox` 参数覆盖；非法值会被忽略并在 dispatch 时给出警告。关闭会放宽权限，请先查明限制并取得授权 |
| `DS_WORKERS_MUSE` | `~/.local/bin/muse(.exe)`，或 PATH 里找到的 | `muse` 引擎用的 `muse` 可执行文件 |
| `DS_WORKERS_MUSE_PROVIDER` | `meta` | `muse` 引擎的 provider；`echo` 是无需任何账户的离线冒烟模式（不走真实模型、拒绝 `--model`/`--reasoning-effort`） |
| `DS_WORKERS_BASE_URL` | `https://api.deepseek.com/anthropic` | `claude` 引擎用的 Anthropic 兼容接口地址 |
| `DS_WORKERS_VERIFY_TIMEOUT_MIN` | `15` | 单次 setup 或 verify 的时间上限（分钟）；非数字或 ≤0 时回退到 15 |
| `DS_WORKERS_CODEX` | PATH 里找到的 `codex` | `codex` 引擎用的可执行文件（Codex 宿主侧已在 `.codex-plugin/mcp.json` 的 `env_vars` 里转发） |
| `DS_WORKERS_GEMINI` | PATH 里找到的 `gemini` | `gemini` 引擎用的可执行文件 |
| `DS_WORKERS_OPENCODE` | PATH 里找到的 `opencode` | `opencode` 引擎用的可执行文件 |
| `DS_WORKERS_ZCODE` | PATH 里找到的 `zcode` | `zcode` 引擎用的可执行文件 |
| `DS_WORKERS_STEPFUN` / `DS_WORKERS_STEPFUN_ACP` | Step Code 官方安装目录 | 显式指定 `step` 的完整路径，ACP 设置优先 |
| `DS_WORKERS_ANTIGRAVITY` / `DS_WORKERS_ANTIGRAVITY_ACP` | `~/.gemini/bin` 或 PATH | 显式指定 `agy` 的完整路径，ACP 设置优先 |
| `DS_WORKERS_QODER` | 原生安装目录或 PATH 中的 CLI | 两种 Qoder 工人共用的程序路径 |
| `DS_WORKERS_QODER_ACP` | 同上 | 仅覆盖 ACP 程序路径 |
| `DS_WORKERS_QODER_MODEL` | Qoder 默认模型 | 仅供 Qoder 两种工人使用的模型 ID |
| `DS_WORKERS_KIMI` | PATH 里找到的 `kimi` | `kimi` 引擎用的可执行文件 |
| `DS_WORKERS_MINIMAX_BIN` | 回退 `DS_WORKERS_CLAUDE`，再到 PATH 里的 `claude` | `minimax` 引擎借用的 Claude Code 二进制 |
| `DS_WORKERS_MINIMAX_BASE_URL` | `https://api.minimax.io/anthropic` | `minimax` 引擎的 Anthropic 兼容接口地址 |
| `MINIMAX_API_KEY`（或 `DS_WORKERS_MINIMAX_KEY`） | 无（必填） | `minimax` 引擎的服务商 key |
| `DS_WORKERS_CUSTOM_ENGINES` | 无 | 自定义引擎规格：JSON 数组，或存着数组/单个规格的 `.json` 文件路径（见[自定义引擎](engines.md#自定义引擎)） |
| `DS_WORKERS_DEPTH` | `0`（宿主派发工人时由 harness 设置） | 当前嵌套深度 |
| `DS_WORKERS_MAX_DEPTH` | `3` | 最大嵌套深度；超过后不再向工人注入 harness 工具 |
| `DS_WORKERS_NESTED` | 无（视为开） | 设为 `off` 关闭本插件对工人的嵌套工具注入 |

面板地址与自动打开选项见[面板开关](#面板开关)。

## 排查问题

- **只看到十个工具**。按[更新与验收](installation.md#更新与验收)确认服务版本。旧进程可能忽略依赖字段。
- **任务被阻塞**。先检查 `status` 与 `insights` 的 `schedule.stale`。如果上游已重试，按依赖顺序刷新旧结果，再显式重试被阻塞的任务，详见[恢复方法](collaboration.md#怎样避免用旧结果放行)。
- **派工无法写入 `run.json`**。本波工人未启动。检查磁盘空间、目录写入权限和文件占用。追加失败时，已有工人可以继续，修复后可用相同的任务 ID 重新提交。见[保护范围](collaboration.md#派工记录写入失败)。

- **每个任务的日志在哪？** 完整事件流在 `runs/<run>/<task>.jsonl`，stderr 在 `<task>.stderr.txt`，检查输出在 `<task>.verify.txt`，patch 在 `<task>.patch`。服务日志是 `~/.deepseek-harness/server.log`。`dsh` 工人的会话、规则（`AGENTS.md`）和模型覆盖文件（`worker.patch.yml`）在 `runs/<run>/dsh/<task>`。
- **`DEEPSEEK_API_KEY is not set`**：按上面[需要什么](installation.md#需要什么)里对应平台的办法设置后重启宿主会话。macOS 上 GUI 应用看不到 `~/.zshrc` 里 export 的变量，请用 `launchctl setenv DEEPSEEK_API_KEY "sk-..."`（对之后启动的 GUI 应用生效），或干脆从终端启动对应宿主。
- **MCP 服务器启不来 / 找不到 `deno`**：GUI 启动的宿主 PATH 往往没有 Homebrew。DSH 插件可直接在插件配置里把 `deno` 填成绝对路径（如 `/opt/homebrew/bin/deno`）；Claude Code / Antigravity 侧把 `.claude-plugin/mcp.json` / `mcp_config.json` 的 `command` 换成绝对路径；`DS_WORKERS_DSH`、`DS_WORKERS_CLAUDE` 同理填绝对位置。
- **找不到 `dsh`**：先确认桌面版已装。服务端会按 `DS_WORKERS_DSH` → PATH → Homebrew 常见位置 → macOS 应用包 `/Applications/DeepSeek Harness.app` 的顺序探测；都落空时把 `DS_WORKERS_DSH` 设为 `.app` 包路径（macOS）或安装目录（Windows）。
- **`link` 里的目录是指向主仓库的 junction（目录联接）**。需要改依赖时改用 `setup`。
- **Antigravity 里报错像"quota reached / RESOURCE_EXHAUSTED"**：那是 Antigravity 账户的模型额度问题，与本插件无关；等额度重置或换账号后再让它调度，工人的 DeepSeek 额度不受影响。
- **Codex 里 harness 工具不可用**：先 `codex mcp get harness` 看解析出的命令/参数/`cwd` 是否指向插件安装目录、默认工具超时是否 3720 秒。若工具调用被审批策略拦住（无头 `codex exec` 下的 `approval policy is never`），插件默认已声明 `default_tools_approval_mode: "approve"`；仍被拦时多半是本机 config.toml 里对该服务器另有策略覆盖。不要改用 `.claude-plugin/mcp.json` 的写法给 Codex——它用 `${CLAUDE_PLUGIN_ROOT}`，Codex 不展开，会导致握手失败（Codex 的镜像行为若把 Claude marketplace 的同名插件也注册进来，以 Codex marketplace 安装的那份为准）。
- **`muse` 工人起不来或立刻失败**：先在终端跑 `muse --version` 和 `muse exec --provider echo --json "reply ok"` 检查本地 CLI。echo 不会验证真实模型访问权限或账户额度；二进制不在常见路径时设 `DS_WORKERS_MUSE` 为绝对路径。任务的 stderr 在 `<task>.stderr.txt`，事件流在 `<task>.jsonl`。
- **某个引擎的工人报「CLI not found」**：先调用 `engines` 工具看这台机器上每个引擎的二进制到底找到没有、路径是什么；找不到时装对应 CLI、把 `DS_WORKERS_CODEX` / `DS_WORKERS_GEMINI` / `DS_WORKERS_OPENCODE` / `DS_WORKERS_QODER` / `DS_WORKERS_ZCODE` / `DS_WORKERS_KIMI`（或 `DS_WORKERS_MINIMAX_BIN`）设为绝对路径，或给这个任务换一个本机有的引擎。`minimax` 还要确认 `MINIMAX_API_KEY` 已设置（不要用 `mmx`，它不是编程智能体）。
- **`opencode` 任务的模型被拒或答非所问**：`opencode` 引擎要求模型写成 `provider/model`（如 `anthropic/claude-sonnet-4-5`），裸模型名没有默认可落。
- **工人无法执行检查**。先读 stderr 和验证日志。若 Windows 上的 Muse 无法启动沙箱，可由宿主运行独立检查。关闭沙箱会放宽权限，只能在获得明确授权后进行。

- **检查结束后，自己启动的服务不见了**：`setup`、`verify`、验收命令和工人退出后，它们留在后台的进程会一并停止（macOS 和 Linux）。需要长期运行的服务请在插件之外启动。
- **项目的 Git 钩子没有执行**：插件自己的工作树和内部提交不运行钩子，也不签名。准备工作请写进 `setup`。你自己提交时一切照常。
- **工人面板没弹出来**。检查 `DS_WORKERS_PANEL` 和 `DS_WORKERS_PANEL_OPEN` 是否设为 `0`。已有面板服务时不会重复弹窗。执行 `deno task panel --window` 可重开窗口，不用停止原有服务。
- **Unknown engine / 模型指向别家引擎被拒**：任务里的 engine 写了不存在的 id（拼错、或本机没装且没注册自定义）会在派发前报错并列出全部已知 id；模型带了别的引擎前缀（给 codex 传 deepseek:、给 muse 传 flash）同理被拒。先调 engines 工具确认 id 与本机可用性，再逐任务改对（opencode 记得写 provider/model）。
- **dispatch 提示已到最大嵌套深度**：说明当前进程的 DS_WORKERS_DEPTH 已达 DS_WORKERS_MAX_DEPTH（默认 3）——这是防无限递归的守卫，该层工人应直接把活做完。确需更深时在启动最上层宿主的环境里调大 DS_WORKERS_MAX_DEPTH 后重启，成本和延迟按层乘上去，不建议超过 3。
- **Codex 工人看不到嵌套工具**。核对深度、`DS_WORKERS_NESTED`、角色及 CLI 是否支持 `-c`。检查该任务的 stderr。调研与复核角色不注入嵌套工具。
- **zcode / kimi 工人行为不对（模型没变、参数报错）**：zcode 规格不传模型是设计如此（用它自己的 GLM 配置），任务里写 model 只会得到「被忽略」警告。kimi 的 -p 参数随版本变化；两者都不要指望 harness 猜对——按你的二进制版本用自定义引擎规格覆盖 prefixArgs/promptFlag/modelFlag 后再派发。
- **minimax 报缺少 key**：设好 MINIMAX_API_KEY（或 DS_WORKERS_MINIMAX_KEY）并重启宿主会话；不要用 mmx（多模态工具、不是编程智能体）。先用 engines 工具确认 minimax 行为 available（借的 claude 二进制找到没有），再单独验证 key 能调通该端点。

## 开发与测试

Rust 贡献者可按[构建说明](collaboration.md#rust-和宿主各负责什么)运行 `cargo test --locked` 和 `deno task wasm`。修改内核后记得同步提交生成的 Wasm。CI 分别对随包版本和源码重建版执行离线测试。科学验算另有 `deno task calibration`，只使用合成数据。

`deno task test` 会按 DSH、Claude Code、Antigravity、Codex、OpenCode 的启动配置启动实际 MCP 子进程，检查工具列表（含 `engines`），并验证同一面板服务能提供内置静态资源和模型设置入口。运行插件只需要 Deno。修改前端时使用 `npm --prefix panel-ui ci` 和 `npm --prefix panel-ui run build` 重建随插件发布的资源。

```bash
deno task check   # 类型检查（server + 全部测试）
deno task lint    # 静态检查
deno task test    # 离线单元与集成测试
deno task calibration  # 8 组数值验算，需要 Python 3
```

`deno task test`（`test/unit.ts`）覆盖：`util.ts` 纯函数（环境变量整数解析、glob 作用域、行尾字节处理、格式化、多引擎模型解析矩阵与 effort 映射、环境默认项）、`engines.ts` 引擎注册表（内置规格、自定义引擎校验、嵌套深度守护、`engines` 清单工具）、`git.ts` 在临时仓库里的快照/hash/checkpoint、`dispatch` 的输入校验（坏任务 id、重复 id、非法 `effort`/`timeoutMin`/`maxParallel`、指向别家引擎的模型——都要求在生成任何工人之前抛错；逐任务引擎与第二波加入新引擎则合法）、`muse` 事件解析（会话/步数/工具/用量/终态）、用假 `muse` 二进制跑通的 muse 引擎全流程（提示词文件、环境默认模型/档位落盘、无 DeepSeek key），以及五宿主插件清单的可解析性与版本号一致性。

下列端到端测试会调用真实模型，可能产生费用。请使用空的临时目录与对应引擎的认证。

```bash
deno run -A --no-config test/e2e.ts "$(mktemp -d)" dsh
```

在 macOS 或 Linux 上，可将末尾的 `dsh` 替换为实际引擎 ID，省略时使用默认引擎。这个测试会建一个小的 Deno 库，派出 5 个工人（其中两个故意改同一行，用来测试冲突处理），然后把集成、落地（主工作区同时有一处并发修改）和清理整个流程走一遍，最后逐项打印 PASS/FAIL。历史实测记录（2026-10-23，10 项检查全部通过）：`dsh` 引擎墙钟 44 秒、工人耗时合计 1 分 54 秒；`claude` 引擎墙钟 29 秒。结论见仓库提交历史（`f0d6811`）。

```bash
deno run -A --no-config test/plugin-smoke.ts "$(mktemp -d)"
```

这个测试会用 `--plugin-dir` 启动一个真实的 Claude Code 会话（使用 DeepSeek），确认 harness 工具能加载，并确认 150 秒的 `wait` 不会被客户端的 MCP 超时打断。

Antigravity 插件清单本地校验：

```bash
agy plugin validate . --strict   # skills 5 · mcpServers 1
```

Codex 插件清单本地校验（会把市场与插件装进本机 Codex 配置，可用 `codex plugin remove` / `codex plugin marketplace remove` 还原）：

```bash
codex plugin marketplace add .
codex plugin add deepseek-harness@deepseek-harness
codex mcp get harness   # 确认解析出 deno 启动命令、3720 秒工具超时与 approve 审批模式
```

## 项目结构

```
worker-orchestrator/
├── Cargo.toml               # 原生 CLI 和 Wasm 共用的 Rust 库
├── src/                     # compose、plan、evidence、eval 和两个入口
├── scripts/build-core.ts    # 离线构建和模块导出检查
├── docs/                    # 安装、手册、实测和设计依据
├── examples/                # 协作参数、配对样本、精确验算程序
├── server/                  # harness MCP 服务（Deno，零外部依赖，五宿主共用）
│   ├── core.ts              # 调用随包的 worker_orchestrator.wasm
│   ├── main.ts              #   stdio JSON-RPC 入口 + 工具的 schema（含 engines 清单工具）
│   ├── panel.ts             #   工人状态面板（本地网页，dispatch 成功后自动打开）
│   ├── explain.ts           #   把任务和运行状态说成大白话：发生了什么、下一步做什么
│   ├── window.ts            #   用独立窗口或标签页打开本机页面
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

---

[首页](../README.md) · [安装](installation.md) · [模型与引擎](engines.md) · [协作实战](collaboration.md) · [技能](skills.md)
