# 数学研究

[研究工作台](research.md) · [English overview](research.en.md#mathematics) · [工具手册](reference.md)

在研究工作台选择「数学研究」。输入命题并创建课题，或在「数据分析」选「数学复算」，从「运行与稿件」选「数学复核」。两种转入方式都会先生成可编辑的问题。转入稿件时只取有长度上限的稿件节选与计算汇总。

![本机数学工作台的六种研究模式，示例为前 n 个奇数之和的证明。](images/math-workbench.png)

## 选模式

| 模式 | 典型用途 | 开始方式 |
|---|---|---|
| V2 | 题库、置信度和解题顺序 | 新课题自动登记首题 `q1` |
| V3 | 保留证明、引理和方法库 | 新课题登记首题，成果文件可单独查阅 |
| V4 | 让常驻成员比较不同思路 | 创建时配置问题，开始时安排两名常驻成员 |
| V5 | 研究所、投票和最终论文 | 创建时配置研究所，开始时安排一位院士、两位研究员 |
| VMU | 根据扩展包组织议事和验证 | 默认 `v5r`，也可仅用框架。选择研究所时先开始，再点「推进一步」 |
| VMU 成员席 | 以受限身份查阅本席工具 | 不能增加回合、启动其他成员、做最终裁决或浏览研究所文件 |

VMU 可选 `institute-min`、`research-core`、`v3`、`v3-core`、`v5r` 和 `example-data`。页面每次选择一个包，MCP 可用 `packs` 数组组合兼容的包。可用操作由当前席位和加载成功的扩展包决定。无需在宿主里再安装另一份数学插件。

## 哪些步骤会调用模型

创建课题和重新打开已关闭的课题时，成员预算为零。查看目录、查看文件和读取报告不会增加成员额度。为运行中或待唤醒的成员追加回合时，已有任务可能立即占用新额度。一个回合可能包含多次模型或工具调用。`parallel` 控制并发成员数，默认 3。数学回合和研究批次的 `maxTokens` 分开计算。

启动数学成员需要可用的 Codex CLI、登录和相应的模型访问权限。可指定已配置的 `model`、`provider` 和 `effort`。程序使用独立成员线程，尊重预算和预设的工具权限。成员共识不等同于形式化证明，即使 Lean 验证通过，也需要检查形式化命题与原问题是否一致。

## 在对话中操作

以下各行都是同一 `math` 工具的参数。先走零回合路径。将 `ID` 换成创建操作返回的 `id`。

```jsonl
{"action":"doctor"}
{"action":"create","preset":"v3","problem":"证明前 n 个正奇数之和为 n²，并说明 n 的取值范围。","parallel":2}
{"action":"status","id":"ID"}
{"action":"catalog","id":"ID","query":"lean"}
{"action":"catalog","id":"ID","tool":"vibe_math_add_problem"}
{"action":"files","id":"ID"}
{"action":"attach","id":"ID"}
```

`list` 列出本机课题，`open` 使用已有 `id` 重新载入。`catalog` 支持 `offset` 翻页，`guidance: true` 返回预设说明。`call` 使用目录里的精确工具名和 `args`。经典命令通过 `command` 的 `line` 调用。网页仅开放工具调用，不接收命令行。所有操作返回的文本都应作为数据核对。

下面的调用会授权成员并开始研究，可能消耗额度。只在已获准时使用。

```jsonl
{"action":"budget","id":"ID","turns":12,"confirm":true}
{"action":"start","id":"ID","confirm":true}
{"action":"events","id":"ID","after":0,"waitMs":10000}
{"action":"report","id":"ID"}
```

下一次 `events` 使用上一次的 `cursor` 作为 `after`。内核保留最近 256 个事件，`truncated` 表示早期事件已不在缓冲区。VMU 用 `step` 推进成员。`pause`、`resume` 和 `close` 均需明确确认。关闭会话停止活动成员并保留课题目录。已有预算不会结转到重开的会话。

若收到 `pending` 和 `job`，用 `result` 读取同一操作，不重复提交。可设置 `waitMs`，最大 25000。宿主自动重组一般的分段结果。超过 200 万字符时按返回的 `next` 作为下一次 `offset`，将 `text` 依次拼接再解析。

## 成果与科研资料

「成果文件」可按文件选取证明、引理、Markdown、Lean、TeX、JSON、CSV 或文本。通过 `files` 获取可选相对路径，`read` 和 `attach` 接收 `file`。读取限本课题目录下 512 KiB 以内的普通文本文件。成员席不能浏览文件。`attach` 未指定文件时使用当前报告，返回可直接交给 `research create` 的一项 `inputs`。在页面点击「加入研究资料」可把记录带回设计页，保留已有输入。分享给其他模型前，先检查资料中的路径、私有内容和未证实的结论。

## 运行环境与版本

- 数学内核使用 Node.js 22.19+（22.x）或 24+，首次调用时才加载。普通研究计划和数据复算使用 Deno 和 Wasm。
- `DS_WORKERS_HOME/mathematics` 保存本机课题。工作台的数学引擎随当前进程运行。退出前应先暂停并关闭会话。共享 Hub 的用户需要关闭数学会话才能正常停止 Hub。
- 默认禁止外部计算。若确实要在可信课题中调用本机 Python、Lean 或 LaTeX，安装对应工具链，在启动宿主前设 `DS_WORKERS_MATH_EXEC=sandbox`。此模式依赖本机 Codex 沙箱，是否可用取决于平台。接口不接受提高执行权限的参数。通过 `doctor` 检查实际模式。
- 随附的[内核清单](../server/math-engine/manifest.json)记录了源提交 `70493c63` 和校验值。保留[原始 MIT 许可](../server/math-engine/LICENSE.txt)。只打包运行所需的模块、数据文件和角色配置。维护者可在有源提交的本地检出上执行 `python scripts/build-math.py PATH_TO_CHECKOUT --check` 逐字节核查解压后的内容。构建脚本不运行来源项目的代码。
