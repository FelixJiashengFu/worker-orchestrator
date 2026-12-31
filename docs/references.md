# 多模型协作的设计依据与取舍

**外部资料于 0.8 版核对，日期为 2026-12-12。下文的本地调度说明包含尚未发布的改动。**

假设两个工人同时改解析器和导出器。它们各自的测试都通过了，但一个把时间写成毫秒，另一个按秒读取。再加一个只读两份总结的模型，仍可能漏掉这个错误。更有用的安排是让复核者拿到**两个实际提交**，用已知时长的样例跑一次完整的解析、导出和重读。任何一方重试后，旧的复核结论都需要更新。

本页对照公开项目和工程文档，说明哪些思路能解决这类问题，哪些仍值得试验。许可证标注针对所列代码仓库或具体插件，商业服务和模型权重另有条款。列为参考的框架不会随插件安装，也不表示已接通它们的服务或协议。

## 谁决定何时启动工人

[调度器](../src/plan.rs)对任务快照做拓扑排序。直接依赖全部成功且输入版本仍有效时，工人就有资格启动，无须等同一层的其他任务。默认策略 `critical` 按显式优先级、剩余可执行依赖链的最大工作量、输入顺序排序。每项任务的工作量默认是 1，可用 [`weight` 调整](collaboration.md#按工作量预演排队)。实际用时需要另行测量。

若某个引擎名额紧张，先执行短任务有时能让另一引擎提早开工。[`balanced`](../src/plan/dispatch.rs) 在不改变显式优先级的前提下，对同一快照尝试最多四种排序，分别优先考虑剩余链工作量、后续链工作量、短任务和写入冲突较少的任务。每种安排都按同一套资源限制预演，选预计总工期最短的一种。达到由依赖链和并发容量算出的下界时即可停止比较。候选数量有限，通常无法证明全局最优，且预演会增加调度开销。[示例和计算方式](collaboration.md#同优先级的任务如何排序)

| 一手资料 | 可借鉴的机制 | 本项目的选择与代价 |
|---|---|---|
| OpenAI [Symphony 规范](https://github.com/openai/symphony/blob/main/SPEC.md) · Apache-2.0 | 为每个工单分配工作区，限制同时运行的任务数 | 每个任务有独立 Git worktree，按运行和引擎限制并发。派工由宿主发起，没有常驻工单轮询器。 |
| DeepSeek [Agent Team](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/team/agent-team) · MIT | 持久化共享任务板，认领前先核对任务当前归属，避免重复认领 | 宿主管理任务归属和依赖。跨进程会检查运行归属，未实现多台机器同时认领任务的分布式锁。 |
| Google [ADK 并行工作流](https://adk.dev/agents/workflow-agents/parallel-agents/) · [Python SDK](https://github.com/google/adk-python) Apache-2.0 | 并行分支分别保存结果，再交给汇总者 | 任务 ID 标识来源，`dependsOn` 选取汇总所需的输入。遇到 Git 冲突先修上游，避免下游在残缺代码上继续。 |
| AWS [Strands Graph](https://strandsagents.com/latest/documentation/docs/user-guide/concepts/multi-agent/graph/) · [SDK](https://github.com/strands-agents/harness-sdk) Apache-2.0 | 明确区分任一前驱完成和全部前驱完成两种条件 | 固定采用全部前驱成功。任一必需输入失败都会阻断后继，不支持“最先返回者胜出”。 |
| [Apache Airflow 优先权重](https://airflow.apache.org/docs/apache-airflow/stable/administration-and-deployment/priority-weight.html) · 工程文档 | 按下游工作量调整排队顺序 | 默认比较从当前任务起的最重依赖链。`balanced` 还会考虑扣除本任务自身权重后的链工作量。 |
| 微软 [AutoGen](https://github.com/microsoft/autogen)（已归档，[代码 MIT](https://github.com/microsoft/autogen/blob/main/LICENSE-CODE)）与 [Agent Framework](https://github.com/microsoft/agent-framework) · MIT | 从对话式委派到显式工作流和检查点 | 用有向无环图表达已知顺序，修订走显式重试。允许追加任务，但不允许形成依赖环。 |
| [LangGraph 持久化](https://docs.langchain.com/oss/python/langgraph/persistence) · [项目](https://github.com/langchain-ai/langgraph) MIT | 按会话保存图状态，支持恢复执行 | [宿主](../server/harness.ts)先保存新波次再启动工人。重启后标记失去宿主的未完成任务以便重试。无法回滚工人的外部副作用。 |

## 交给下一个模型的内容

[Git 快照合并](../server/git.ts)负责让下游看到上游代码。[交接与复核规则](../src/evidence.rs)负责选择可见的报告、校验提交和尝试编号。复核者能看到改动和检查信息，交接消息省略作者自评。共享提示、提交内容和测试结果仍可能影响判断，因此只能称为部分遮蔽。

[输入版本检查](../src/plan/snapshots.rs)在派工前沿依赖关系传播过期标记。即便 Git 提交相同，尝试编号变化也可能意味着报告或验证结果已经改变。对于依赖密集的图，宿主为同一份快照里重复的提交和尝试编号组合分配临时编号，避免在每条边上重复传输哈希。集成时仍逐项核对原始记录和直接复核结论。

| 一手资料 | 本项目如何使用这一思路 | 仍需注意 |
|---|---|---|
| OpenAI [Agents SDK 交接过滤](https://openai.github.io/openai-agents-python/handoffs/) · [Python SDK](https://github.com/openai/openai-agents-python) MIT | 按角色筛选交接信息，限制上游报告长度，并将报告标为待查证材料 | 重要证据被截断时，回看原始结果和提交。提示里的标记无法隔离恶意指令。 |
| [Codex 子代理](https://developers.openai.com/codex/subagents/) · [CLI](https://github.com/openai/codex) Apache-2.0，Anthropic [多代理研究系统](https://www.anthropic.com/engineering/multi-agent-research-system) · 工程文章 | 将独立探索分给多个 `research` 工人，再由一个工人综合证据。写入路径重叠时，计划会提示风险 | 同一个关键文件尽量只交给一名工人修改。范围提示不会锁文件，报告型角色也不提供操作系统级只读保护。 |
| 字节跳动 [DeerFlow](https://github.com/bytedance/deer-flow) · MIT | 区分子任务上下文、文件环境与授权。这里用独立工作区和引擎自身的权限选项 | Git worktree 共享仓库对象，不能代替容器。每种引擎具体传递哪些参数见[引擎定义](../server/engines.ts)。 |
| [A2A 规范](https://a2a-protocol.org/latest/specification/) · [规范仓库](https://github.com/a2aproject/A2A) Apache-2.0 | 分开记录任务状态、报告和产物标识。提交哈希与尝试编号一起确定复核对象 | 目前由本地 MCP 工具和工人 CLI 交换数据。没有远端 Agent Card 发现、A2A 身份验证或事件订阅。 |
| 阿里巴巴 [Qwen Code 的 Agent Arena](https://github.com/QwenLM/qwen-code#capabilities) · Apache-2.0 | 同题多解可以在独立工作区比较。互斥方案用不同运行和同一份验收脚本 | 上游将 Arena 标为实验功能。本项目不自动选优。验收后只集成选定的方案。 |

## 哪些插件和工具值得配合使用

下列项目提供可单独试验的组件。先确定缺的是复核视角、外部证据还是测量手段，再选择相应工具。插件安装和数据访问权限独立管理。内置流程与提示词见[技能指南](skills.md)。

| 参考组件 | 适用场景和本地对应机制 |
|---|---|
| Anthropic [Code Review](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/code-review) 与 [PR Review Toolkit](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/pr-review-toolkit) · 两个插件均为 Apache-2.0 | 分别检查测试覆盖和异常处理。开启 `requireReview` 后，每个有改动的写入任务都需直接复核，所有相关复核者均须通过。模型给出的置信度不会抵消失败检查。 |
| [GitHub MCP Server](https://github.com/github/github-mcp-server#read-only-mode) · MIT | 需要核对工单约定或评审记录时，可以另行授权宿主只读查询，再把验收条件和来源交给工人。仓库远端访问与本地 Git 集成分开，项目没有自动发表评论的步骤。 |
| Google DeepMind [Science Skills](https://github.com/google-deepmind/science-skills) 与 [AlphaEvolve 最小实现](https://github.com/google-deepmind/alphaevolve) · 均为 Apache-2.0 | 前者为科学查询提供专用方法，后者展示如何独立评估候选程序。可把原始数据版本和单位写入报告，用可信的 `verify` 脚本复算。调度器不附带科学数据库或进化搜索器。 |
| NVIDIA [NeMo Relay](https://github.com/NVIDIA/NeMo-Relay) 与 [NeMo Helix](https://github.com/NVIDIA-NeMo/nemo-helix) · 均为 Apache-2.0 | 分开看执行轨迹与可重复评测。原 [NeMo Agent Toolkit](https://github.com/NVIDIA/NeMo-Agent-Toolkit) 已公告弃用。本地[统计模块](../src/eval.rs)只分析传入的记录，无需将提示和源码上传到观测平台。 |
| [Promptfoo](https://github.com/promptfoo/promptfoo) 与 [SWE-bench](https://github.com/SWE-bench/SWE-bench) · 代码均为 MIT | 前者适合批量比较提示与模型，后者展示如何在固定环境评测补丁。用外部验收结果生成配对记录，交给 `compare`，避免把进程正常退出计作修复成功。 |

## Rust 与 Deno 的分工

[Rust 库](../src/lib.rs)封装纯计算，供[原生 CLI](../src/main.rs)和 [WebAssembly 适配层](../server/core.ts)复用。这样可以保留现有插件的启动方式、模型 CLI 适配和面板，代价是要同步发布 Wasm，并测试 JSON 往返。若将来单独发行原生 MCP 服务，可对照官方 [Rust MCP SDK](https://github.com/modelcontextprotocol/rust-sdk) 和 [goose 的 Rust 组件](https://github.com/aaif-goose/goose)（均为 Apache-2.0）。当前 [Cargo 依赖](../Cargo.toml)只有 Serde 与 serde_json。两种入口共享规则，实际速度仍需单独测量。

## 四个可以推翻设计假设的实验

下表给出待验证的假设。[离线测试](../test/collaboration.ts)用可控的命令行程序检查 Git 和状态变化，无法回答真实模型是否表现更好。具体配对方法和样本格式见[实验指南](experiments.md)。

| 要回答的问题 | 怎么测 | 何时改变做法 |
|---|---|---|
| 哪些任务值得并行？[Scaling Agent Systems](https://arxiv.org/abs/2512.08296) 发现收益随任务结构变化。 | 将独立模块修改、长串行依赖和工具密集型案例分组。以相同总预算比较单工人、同模型多工人、异模型多工人。分别看独立验收通过率、耗时和每次成功成本。 | 只在有稳定收益的分组扩大并行。若同模型组也有相同收益，就没有充分证据把提升归因于模型多样性。 |
| 哪一环最容易出错？[MAST](https://arxiv.org/abs/2503.13657) 将失败归纳到系统设计、协作错位和任务验证三类。 | 分别注入循环依赖、重试后过期的复核和仅在合并后失败的测试。记录首次发现错误的环节、额外工人调用数、错误交付数。 | 任何错误交付都要保留最小复现。若能在启动前识别的错误仍消耗模型调用，将检查前移。 |
| 遮蔽作者自评能否减少误判？[MT-Bench 研究](https://arxiv.org/abs/2306.05685) 讨论了评判模型的多种偏差。 | 同时使用含已知缺陷的补丁和正确补丁，固定评审模型与验收要求，在对照实验中只改变是否附作者自评。分别记录错误放行率和误拒率。 | 若漏报减少但误拒过多，检查遮蔽时是否连验收约束也一起丢失。把独立规范移至共享上下文。 |
| 两份答案的顺序会改变胜者吗？[位置偏差研究](https://arxiv.org/abs/2406.07791) 提示要区分顺序效应和重复采样波动。 | 匿名呈现同一对候选，以 AB、BA 两种顺序分别重复评判。映射回原候选身份，比较换序翻转率与同序重复翻转率。 | 若换序造成明显额外翻转，把争议项交给可执行验证或人工复查，保留两种原始判断。 |
