# 六个技能怎么选

下面的提示词可以直接发给已加载本插件的助手。先试第一条，它只做本地规划。即使只做调研，实际派工也可能把代码、上下文和上游资料交给各自的模型提供方，并产生费用。

| 任务 | 可直接使用的提示词 |
|---|---|
| [harness-research](../skills/harness-research/SKILL.md) | 打开研究工作台，为配对数据设计实验。用数学研究检查差值定义，先不联网或派工。 |
| [harness-design](../skills/harness-design/SKILL.md) | 用 harness-design 给这个改动排任务。只调用 plan，列出依赖、文件冲突、关键路径和预计调用次数，不启动工人。 |
| [deliver](../skills/deliver/SKILL.md) | 用 deliver 让 Codex 按模块实现，让 DSH 独立复核。最多并发两个，限制改动范围，通过复核和集成测试后再落地，不提交。 |
| [harness-review](../skills/harness-review/SKILL.md) | 用 harness-review 复核这个 run 的实现和测试。找一个能推翻当前结论的输入，只给证据和待修清单，不落地。 |
| [harness-replicate](../skills/harness-replicate/SKILL.md) | 用 harness-replicate 让 Codex 和 DSH 用两种方法独立复算校准数据，统一单位后对比分歧。只交报告。 |
| [harness-evaluate](../skills/harness-evaluate/SKILL.md) | 用 harness-evaluate 读已有 run 的 insights。区分检查通过、未验证、失败和用量缺失，不追加模型调用。 |

如果助手只列出旧版 10 个工具，先更新插件并重开会话。确认能看到 `plan`、`insights`、`compare` 和 `dispatch.tasks[].dependsOn`。旧服务可能忽略新字段，让依赖任务提前启动。

## 示例一　给代码和测试加一道复核

[示例批次](../skills/harness-review/assets/batch.json)让 Codex 先写稀释换算函数，再让另一会话依据约定和边界值写单元测试。在仓库根目录运行下列命令，可以离线生成和检查复核任务。首次构建 Rust CLI 需要获取 Cargo 依赖。

```sh
deno run --no-config skills/harness-review/scripts/attach-review.ts dsh=pro \
  < skills/harness-review/assets/batch.json | cargo run --locked -- plan
```

预期顺序为 `library → tests → audit_1`。去掉最后的管道可查看完整 JSON。生成器只处理标准输入，不读取密钥、不启动工人。每个 `引擎[=模型]` 参数增加一位联合复核者。它只接收还没有审核任务的新批次，为所有可写任务添加直接复核，打开 `requireReview`，并为复核者指定 `sandbox: "on"`。省略模型时使用该引擎默认值。调度器不会把其他复核者的答卷注入提示词，所有直接复核者都要通过。

实际派工前，将 `repo` 换成有初始提交的**独立演示仓库**绝对路径，确认 Python 3、Codex 登录、DSH 凭据和费用范围。示例会写入 `calibration.py` 和 `test_calibration.py`。检查命令会在宿主机执行，只使用可信的测试与依赖。将**生成后的请求 JSON** 交给 `dispatch`，不要把 `plan` 的输出当成请求。检查 `wait`、`result` 和完整补丁，再决定是否执行 `integrate` 和 `land`。

| 现象 | 处理 |
|---|---|
| 上游失败，下游 `blocked` | 先修上游，成功后按依赖顺序显式 `retry` 尚未执行的下游。若预算已到，先核实成本和剩余额度。 |
| 审核给出 `VERDICT: REVISE` | 用可复现输入核对分歧。修改后让审核者重新查看最新提交和尝试。干净、未集成的写入任务可用 `refreshInputs: true` 在新分支重做。 |
| 审核合格，集成检查失败 | 保留复现日志，定位组合后才出现的故障。修好以后重新验证相关改动和集成结果，再预演落地。 |

审核者拿到依赖的代码快照与元数据，作者报告正文会省略。请把验收规则写进共享 `context`。报告必须先列证据，最后独占一行写 `VERDICT: PASS` 或 `VERDICT: REVISE`。程序能检查格式和版本，证据是否可靠仍须核实。两个 CLI 也可能连接同一模型。比如本项目的 `claude` 引擎使用 DeepSeek 接口，和 `dsh` 未必构成跨模型验证。

## 示例二　两种算法独立复算标准曲线

[合成数据与任务](../skills/harness-replicate/assets/calibration.json)将两个初始任务并行安排，分别使用中心化求和与精确分数解正规方程。第三个任务等两份报告都完成后，检查单位、稀释倍数和代回结果。所有任务都是 `research`，无需集成或落地。角色规则检查文件改动，不能代替操作系统只读隔离。

```sh
cargo run --locked -- plan < skills/harness-replicate/assets/calibration.json
```

应看到首批任务 `centered`、`normal`，下一批为 `check`。此命令只检查计划。实际派工也应在独立演示仓库中进行，避免把不相关的私人文件交给模型。

<details>
<summary>展开独立验算结果，建议在完成两份计算后再看</summary>

对浓度 x 和吸光度 y 拟合带截距直线，得到 y = 0.021 + 0.196x。原液浓度为 5 × (0.32 − 0.021) / 0.196 = 1495/196 ≈ **7.627551 mg/L**。除以 5 后代回校准线得到 0.32。两算法一致仅说明数值计算相符，无法验证真实样本是否满足线性与等方差假设。示例容差是数值核对标准，不代表测量不确定度。

</details>

评估这类协作是否比单工人更有效，参见[配对实验指南](experiments.md)。同一批工人的总工时与墙钟时间之比只反映并行程度。

## 宿主怎样发现技能

- [Codex](https://developers.openai.com/plugins/build/plugins) 和 [Antigravity](https://antigravity.google/docs/plugins/) 的清单指向根目录 `skills/`。[Claude Code](https://code.claude.com/docs/en/plugins/manifest-reference) 默认扫描该目录，可使用 `/deepseek-harness:harness-design`。DSH 由 [lib/index.js](../lib/index.js) 注册自定义技能目录。
- [Qoder](installation.md#qoder) 的插件会自动发现根目录 `skills/`，可用 `qoder skills list` 检查六个技能。
- [OpenCode](https://opencode.ai/docs/skills/) 可直接让助手阅读对应的 `skills/<名称>/SKILL.md`。如需自动发现，可将选定的整个技能子目录复制到项目 `.agents/skills/`，保留附带的 `assets/` 和 `scripts/`。只注册 MCP 服务无法保证宿主发现技能。
- 批量生成复核的[脚本](../skills/harness-review/scripts/attach-review.ts)可独立测试。执行 `deno test --no-config skills/harness-review/scripts/attach-review_test.ts` 即可。

## 借鉴了哪些项目

这些项目提供设计思路和可对照的实现。本仓库中的提示词、示例和复核脚本独立编写，无需安装第三方插件。

| 上游资料 | 在这里的具体用法 |
|---|---|
| [Agent Skills 规范](https://agentskills.io/specification)、[OpenAI Skills](https://github.com/openai/skills)、[Anthropic Skill Creator](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md) | 每个流程单独声明触发条件，示例数据和脚本放在技能目录中，单独验算示例。 |
| [Superpowers](https://github.com/obra/superpowers/blob/main/skills/subagent-driven-development/SKILL.md)、[Aider Architect](https://github.com/Aider-AI/aider/blob/main/aider/website/docs/usage/modes.md)、[Agent Conductor](https://github.com/eeeGen/agent-conductor) | 区分设计、实现与复核，让作者和审核者各有上下文。 |
| [Claude Code Review](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/README.md)、[Review Council](https://github.com/deployhq/review-council)、[Abe](https://github.com/yonk-labs/abe) | 给不同审核者分配验收覆盖、反例和兼容性检查。记录少数意见，按可复现证据处理分歧。 |
| [Agentic Research Skills](https://github.com/SystemicVoid/agentic-research-skills)、[Scientific Agent Skills](https://github.com/K-Dense-AI/scientific-agent-skills) | 固定输入、单位和容差，让不同方法分别复算，再由第三个任务核对原始数据与结论。 |
