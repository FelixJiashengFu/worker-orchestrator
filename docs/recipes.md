# 用 compose 生成协作任务

先定团队，再检查每个模型会看到什么、能改哪些文件，最后决定是否派工。`compose` 是离线的 Rust 任务生成器，只解析输入并校验依赖关系。它不会读取仓库、选择服务商、启动 CLI 工人或执行输入中的命令。

| 目标 | 模式 | 谁能改代码 | 如何处理分歧 |
|---|---|---|---|
| 两种方案都说得通，希望有人找反例 | `jury` | 仅 `lead` | 工人独立提出方案，负责人用能区分方案的测试做选择，再交至少一名复核者 |
| 核对一组数值、复现观测结果 | `replicate` | 全员只交报告 | 保留每份原始结果、单位、方法和容差，负责人逐项核对差异 |
| 修复横跨多个模块的问题 | `specialists` | 仅 `lead` | 工人分别调查接口、边界或性能，负责人根据跨模块约束统一修改，可选复核 |
| [开题或实验](research.md) | `research` | 开题全员只读，实验按阶段分配文件 | 登记配对样本和评价方向，保留负结果，逐轮复核后再写稿 |

## 三分钟离线试用

在仓库根目录运行。首次编译需获取 Cargo 依赖。

```sh
cargo build --locked
target/debug/worker-orchestrator compose < examples/compose.json
target/debug/worker-orchestrator compose < examples/compose.json | target/debug/worker-orchestrator plan
```

[示例](../examples/compose.json)假定目标项目有一个 Rust CSV 导入器。两位工人从不同角度定位引号解析问题，第三次调用负责改代码，第四次调用负责复核。计划应为以下三轮。

```text
worker-1 (codex) ─┐
                  ├──► lead (codex) ──► review-1 (dsh, pro)
worker-2 (dsh) ───┘
```

只有 `lead` 获得 `src/csv.rs`、`tests/csv.rs` 的写入范围。它的工作区和集成工作区会运行显式指定的检查命令。报告任务通过空的任务级 `verify` 覆盖批次默认值，避免在尚未修复的快照上执行同一验收命令。复核者仍应自行核对反例和测试证据。

### 换成复算任务

这组输入直接用本仓库的[合成观察值](../examples/paired.json)。把下面的对象交给 `compose` 即可。这里的复算要求使用两种算法，方便发现把缺失数据当作零、重复计数等问题。

```json
{
  "pattern": "replicate",
  "goal": "读取 examples/paired.json，计算协作组减对照组的通过率差、平均耗时差（毫秒）及两组每次通过所耗 token。纳入失败成本，按 caseId 配对。给出未经四舍五入的中间结果，通过率差的绝对容差为 1e-9。",
  "workers": [
    {"engine":"codex","focus":"直接分别计算各组分子、分母与均值。"},
    {"engine":"dsh","model":"flash","focus":"逐对计算差值，按双方都通过、仅一方通过和双方都失败分组复核。"}
  ],
  "lead":{"engine":"codex"}
}
```

所有角色均为 `research`，获取 `lead` 的 `result` 后即可结束，无需集成或落地。独立核对可用 `target/debug/worker-orchestrator compare < examples/paired.json`。[实验指南](experiments.md)解释了为什么两份相同的回答不增加有效样本量。

### 按专长拆分

把 CSV 示例的 `pattern` 换成 `specialists`，让一个工人追踪调用方是否依赖旧行为，另一个工人查找已有回归样本。可以移除 `reviewers`。保留它时，每位指定的直接复核者都必须通过才能集成有改动的任务。需要多名工人各自写代码时，请直接用 `dispatch` 定义互不重叠的文件范围，见[技能示例](skills.md)。

## 参数及实际派工

- `goal` 必填，最多 8192 个 UTF-8 字节。写清目标、固定输入和验收条件。每名工人都会收到这段内容。
- `workers` 为 2–8 人，`lead` 为一人，`reviewers` 最多 4 人。`jury` 要求至少一名复核者。`replicate` 不接受复核、写入范围和检查命令。
- 每人都要显式给出 `engine`。可选 `model` 最多 256 字节，省略时输出空字符串，让相应引擎使用自身默认值。可选 `focus` 最多 1024 字节，直接写入对应成员的任务提示。`specialists` 对未指定方向的工人按顺序提供代码路径、边界测试、数值、资源、兼容性、并发、异常处理、文档等视角。
- 可选 `files` 是相对路径或 glob，最多 64 项，每项最多 512 字节。非空时启用 `strictScope`。未填写时普通编程写入者没有路径约束。研究模式始终约束各阶段的产物，额外范围只给实验工人。报告任务如果留下可检测的文件改动会失败。
- 可选 `verify` 必须是可信用户明确提供的完整命令，最多 4096 字节。生成器不从目标、模型回答或文件名构造命令。派工后宿主可能在工人沙箱外执行检查，使用前先检查脚本和依赖。
- `maxParallel` 自动取初始工人数和复核人数中的较大值，仍受宿主全局上限约束。可选 `maxTokens` 是正的 JavaScript 安全整数。收到的用量达到阈值后，调度器将排队任务标记为 `blocked`。已在运行的任务和缺失的用量可能使实际消耗超出阈值。

准备好后，先用 `engines` 确认本机安装、模型和权限，用 `plan` 核对依赖。把 **compose 输出的对象** 加上目标仓库绝对路径 `repo` 后，作为新批次交给 `dispatch`。不能把 `plan` 的摘要发给 `dispatch`。请使用支持角色和依赖的新版服务。派工会向所选提供方发送任务资料，可能产生费用。

## 证据能证明什么

协作顺序由程序固定，借鉴 [OpenAI Agents SDK 的代码编排](https://openai.github.io/openai-agents-python/multi_agent/#orchestrating-via-code)和 [Google ADK 的独立并行分支](https://adk.dev/agents/workflow-agents/parallel-agents/#independent-execution-and-state-management)。多个视角、负责人综合和单独评价参考 [Anthropic 的工作流模式](https://www.anthropic.com/research/building-effective-agents)与[多代理研究系统](https://www.anthropic.com/research/multi-agent-research-system)。这些是设计参考，运行无需安装上述框架。更多对照见[设计依据](references.md)。

复核者依据上游提交、差异和检查元数据做判断，交接内容省略作者的自评。相同提供方、相同数据、相同错误假设仍会使多个模型一起出错。复核结论需要证据和明确的最终裁决行，程序能核验格式和提交版本，证据真伪仍需检查。所有任务明确请求 `sandbox: "on"`，实际权限由各引擎决定。只交报告的约束无法阻止所有外部副作用。涉及不可信仓库时请额外使用隔离环境。
