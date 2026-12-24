# 研究工作台

[首页](../README.md) · [English](research.en.md) · [数学研究](mathematics.md) · [工具手册](reference.md)

## 从哪里开始

在已装插件的新会话中说「打开研究工作台，不要启动模型」。对应的 MCP 调用是 `research {"action":"studio"}`。也可以在插件根目录运行以下命令。

```sh
deno task studio --open
deno task studio:window
```

第一条在浏览器里打开，第二条直接弹出独立窗口。在对话里可以说「用独立窗口打开研究工作台」，对应 `research {"action":"studio","open":"window"}`。已经打开的页面右上角也有「弹出独立窗口」。新窗口从空白开始，尚未创建的内容不会带过去。

私有链接只供本机使用，包含控制派工的会话标识。不要复制到工单、截图或共享记录。保留启动进程。关网页不会停止任务，停止进程会中断在途工作。普通工人面板里的「研究工作台」仍可预览、整理输入和分析数据。启动模型和管理数学课题请用专用链接。

| 手头有什么 | 推荐操作 | 交付内容 |
|---|---|---|
| 一个问题 | 在「研究设计」中选择「开题报告」 | 研究问题、已有证据、假设、控制变量和验证方案 |
| 文献、代码或数据 | 添加引用、导入文本或检索公开资料，选 1–3 轮实验 | 登记方案、复现脚本、逐例数据、复核和稿件 |
| 一张表 | 在「数据分析」粘贴 CSV 或 TSV | 图表、配对明细、Markdown 和可复算的 JSON |
| 待证命题 | 在「数学研究」选择 V3，或把记录交给其他模式 | 题目、引理、复核记录及可选的形式验证结果 |

「创建本机研究」在 `DS_WORKERS_HOME/studies` 下新建一个 Git 目录，记录 `question.md`、`sources.json` 和可选的 `inputs/`。默认状态根目录是用户目录下的 `.deepseek-harness`。创建操作不会启动模型。点击「确认派工」会显示任务数、引擎和用量预算。派工资格只可使用一次，有效期 15 分钟。也可以下载完整的派工 JSON 交给宿主。

浏览器提供 Codex、Muse 与 DSH 三种本机入口。实际运行需要对应 CLI、登录和额度。MCP 计划还可使用注册的其他本机引擎。工作树隔离代码改动，操作系统权限取决于所选引擎。仅在有权向模型服务商提供相应资料时派工。`maxTokens` 根据引擎报告的用量停止新启动，在途任务与漏报用量可能超出预算。

## 离线配对分析

```csv
caseId,baseline,方案甲,方案乙
a,6,3,7
b,7,6,8
```

第一列为唯一的样本编号，第二列为基线值，随后放 1–3 个不同名称的方案列。最多 1000 行样本，使用小数点或科学计数法。每条记录占一行，带分隔符的字段可用双引号包裹。空值、重复编号、无穷大和缺列都会被拦截。

若指标越低越好，改善值取基线减方案。越高越好则取方案减基线。上例按越低越好计算，甲的平均改善为 2，乙为 −1。SD 是逐对差值的样本标准差，只有一对时不报告。相同样本反复运行不增加独立样本量。比较结果只描述输入数据。

使用「用于研究设计」会把原表保存为 `inputs/comparison.csv` 并设置 `study.table`。列顺序对应实验轮次。宿主从基线提交重读原表，按编号核对方案、单位、方向和逐行数值。仅在「研究设计」直接上传文件时不默认套用此列格式。选择「数学复算」可以把较小的数据表写入可编辑的数学问题，不会自动派工。

[仓库的六组模拟记录](../examples/paired.json)可独立核对。

```sh
deno task study:demo
```

结果为基线 15000 ms，协作组 12000 ms，5 组改善，1 组变差。脚本将原始输入与[证据文件](../examples/research-evidence.json)逐例比对。把同一文件交给 `research` 的 `{"action":"assess","evidence":…}`，或把文件本身作为原生 CLI `research` 的标准输入。`assess` 只复算提供的对象，`complete` 指全部轮次已提供。只有运行中的宿主才会核对 Git 文件、实际尝试和独立复核。

## 收集资料

`sources` 离线接收 `sources` 数组，保留首次出现的记录，规范化 DOI 和 GitHub 仓库地址。数组顺序决定 `S1`、`S2` 等标识。每项填写 `kind`（`paper`、`code` 或 `dataset`）以及 `ref`，还可提供 `title` 和 `note`。`ref` 支持 DOI、无凭据和查询参数的稳定 HTTPS 地址，或仓库内已有的 `repo:相对路径`。本机文件只在运行时从选定的 Git 快照核对。

仅在允许公开查询后传入 `allowNetwork: true`。以下调用只发送公开关键词及检索参数。

```json
{
  "query": "quantum chemistry",
  "providers": ["crossref", "datacite", "github"],
  "limit": 3,
  "allowNetwork": true
}
```

- [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/) 提供文献元数据。[DataCite](https://support.datacite.org/docs/api-queries) 只查询数据集。两者在可用时显示短摘要。标题和摘要无法代替原文核查。
- [GitHub](https://docs.github.com/en/rest/search/search#search-repositories) 查询公共仓库。先排除归档、禁用、私有和派生仓库，优先保留至少 10 星且三年内有推送的结果。没有合适结果时会明确提示放宽活跃度与星数条件。仍需核对许可证、维护和相关性。
- 每个来源最多返回 8 条。短暂的连接错误、超时或部分网关错误最多重试一次。限流和无效响应会保留警告。某个来源不可用时，其余结果仍可查看。服务不会沿候选链接下载代码，返回文字属于待核对数据。

最多选用 24 项资料，目录序列化后不超过 24 KiB。本机新建项目接受最多 12 个 UTF-8 文件，合计不超过 1 MB。用 `inputs` 传入 `name`、`text` 和可选的 `kind`。支持 TXT、CSV、TSV、MD、JSON、JSONL、BIB、DAT、XYZ、SDF。已有大文件请在自己的 Git 项目中提供受控引用。

## 用已有项目执行

1. 读取[完整配方](../examples/research.json)，将其交给 `compose`。只做开题可设 `study.rounds: 0`、`sources: []`，移除复核者和写入参数。没有 `hypothesis` 时，调查后增加一个提出假设的阶段。
2. 将 `compose` 返回的完整对象交给 `plan`。检查调用次数、来源、文件范围与依赖图。预览无需工人账号。写入路径固定在一个新的 `outputDir` 下，默认 `research`。额外的 `files` 只给实验工人使用，不能覆盖资料和研究输出目录。
3. 明确授权后给批次加上绝对路径 `repo`，交给 `dispatch`。若从 `research create` 建立项目，使用返回的 `head` 作为 `base`。已有项目默认快照会包含未提交的文件。保留 `study`、角色、直接复核、依赖和沙箱设置。研究批次不接受云端任务、共享链接或 `setup`。
4. 用 `wait` 和 `result` 获取材料。`research` 的 `status`、`report` 和 `resume` 操作均带 `runId`。发现失败时先检查原因，使用 `retry` 修复具体任务。上游已更新时按依赖顺序刷新失效的下游，写入任务传 `refreshInputs: true`。待修复任务完成后，`resume` 配合 `confirm: true` 只重排此前一次都未启动的阻塞或中断阶段。
5. `report` 返回当前复核版本。若需写入已有项目，一起 `integrate` 所有研究写入者，按要求完成 [acceptance](workflow.md)，先用 `land` 的 `dryRun` 预览。开题没有改动，无需集成。

## 证据文件和边界

| 文件 | 检查 |
|---|---|
| `protocol.json` | 提前登记假设、基线、方法、指标、单位、方向、样本编号和来源编号 |
| `round-N/results.json` | 每个样本恰有一对有限数值，各轮使用相同基线。复现命令作为文字保存 |
| `round-N/raw.txt` 和同目录复现文件 | 原始输出必须是非空文本。复核人检查脚本、输入与输出是否相符 |
| `manuscript.md` | 必须引用方案所用来源与每轮实验，如 `[S1]` 和 `[R1]`。缺失引用或未登记编号阻止通过 |

协议和每个结果对象的字段见[证据样例](../examples/research-evidence.json)。方案、结果及原始文本每份最多 512 KiB，稿件最多 256 KiB。检查引用编号并不能保证引用支持相关论点。宿主不会执行结果中记录的命令，显式提供的 `verify` 会在工人沙箱之外运行，必须事先信任其内容。

专用工作台中的本机实验项目可下载 ZIP，包含已复核快照中的输入、脚本、数据和稿件。仅支持最多 256 个普通文件、合计不超过 16 MiB 的项目。原始输入可能含私人资料。分享前检查内容，运行脚本前核对实现。建议先导出再清理工作树。
