# 多模型协作实战

0.11.0 起，新运行默认按风险调度。写入范围重叠时会错开启动，不会自动传递对方的改动。高风险版本需要[最终验收](workflow.md#同一版本上的三项验收)。以下示例的直接复核仍然有效。

先选一个能由第三方判断对错的问题。用两个模型独立分析，各自提交依据。代码类任务由一个人负责整合改动，另一个人在拿到实际代码后尝试找出反例。数值类任务可以让脚本直接验算两份报告。

- 想先看一次真实的成功与失败记录，读 [Codex 与 Muse 的吸光度复算](live-calibration.md)。
- 想从目标生成可编辑的任务，读 [compose 的三个模板](recipes.md)。
- 想在助手里用一句话启动，读 [六个技能和调用示例](skills.md)。
- 想衡量收益，读 [配对实验](experiments.md)和[开源项目对照](references.md)。

## 先做离线规划

用 [CSV 解析器示例](../examples/csv-plan.json)验证调度顺序。目标项目假设有 `src/csv.rs` 和 `tests/csv.rs`，预演不要求这些文件实际存在。

在插件仓库打开新会话，读取该文件，将整个 JSON 对象交给 MCP 的 `plan`。只预演时不需要启动工人、连接模型或填写 `repo`。返回结果中的关键字段如下。

```json
{
  "start": ["edge", "contract"],
  "waves": [["edge", "contract"], ["patch"], ["audit"]],
  "risk": {
    "level": "normal",
    "strictScope": true,
    "requireAcceptance": true
  }
}
```

<a href="images/workflow-tree.svg">
  <picture>
    <source media="(max-width: 600px)" srcset="images/workflow-compact.svg">
    <img src="images/workflow-tree.svg" alt="两名工人并行查证，作者修复，Muse 复核实际补丁。集成后另行验收，最后预览并写回。">
  </picture>
</a>

| 任务 | 执行者 | 需要交付的结果 |
|---|---|---|
| `edge` | Muse | 给出带引号逗号的最小输入和预期字段列表，不改文件 |
| `contract` | Codex | 查调用方、接口类型和兼容约束，不改文件 |
| `patch` | Codex | 收到两份报告后，修复解析器并加入回归测试。只允许改动上述两个文件 |
| `audit` | Muse | 检查补丁，验证空字段、转义引号和引号内的逗号，附可复现的证据 |

示例限定同时最多两个工人，每种引擎最多一个。`waves` 表示依赖层级。运行时每完成一个任务，调度器便重新判断谁能启动。任务之间没有依赖时，较慢的任务不会让其他任务等完整批次。

这次风险为常规。计划显式开启 `requireReview` 和 `requireAcceptance`，因此既要复核作者的补丁，也要验收集成提交。最终审核工人需要另行发起，不在原计划的四个任务中。

## 按工作量预演排队

把[工作量示例](../examples/weighted-plan.json)原样交给 `plan`，再只在顶层加上 `"scheduling": "balanced"` 预演一次。两次都不调用模型。示例有两个名额，每个引擎最多一个工人。`spec` 和 `bench` 都要用 Codex，只有 `spec` 完成后 Muse 才能开始修改。

| 安排 | Codex 占用区间 | Muse 占用区间 | 预计结束位置 |
|---|---|---|---:|
| 原样运行，默认 `critical` | bench 0–6，spec 6–8，review 10–11 | docs 0–1，edit 8–10 | 11 |
| 只加 `balanced`，优先级保持相同 | spec 0–2，bench 2–8，review 8–9 | docs 0–1，edit 2–4 | 9 |

先做 `spec` 可以让 `bench` 和 `edit` 同时推进，预计总工期从 11 个单位缩短到 9 个。也可以保留默认策略，单独给 `spec` 加上 `"priority": 1`，这个例子会得到相同的区间。**这些数字是相对工作量，不能直接换算成分钟。**

每项任务的 `weight` 是 1 到 1,000,000 的整数，默认 1。追加任务和重试保留已有权重。`criticalPath` 始终按原图的任务个数计算，本例为 `spec → edit → review`。`remainingPath` 取仍能执行的链中权重之和最大的一条，本例只有 `bench`，所以 `remainingWeight` 为 6。失败、取消、输入过期或预算耗尽导致的不可执行分支不再贡献权重。全部完成时，剩余路径为空、权重为 0。

### 同优先级的任务如何排序

每种排序都先按 `priority` 从高到低考虑就绪任务，并检查并发、引擎和文件范围限制。默认 `scheduling: "critical"` 只用第一种排序。`scheduling: "balanced"` 最多预演以下四种顺序。

| `optimization.strategy` | 同优先级时先考虑谁 |
|---|---|
| `critical` | 从本任务起，剩余依赖链的权重之和最大者 |
| `downstream` | 扣除本任务自身权重后，剩余链权重最大者 |
| `shortest` | 自身权重最小者 |
| `independent` | 写入范围冲突表中关联任务最少者。仅在 `adaptive` 模式存在写入重叠时比较 |

候选排序中仍然并列时，先比较 `critical` 的链权重，再按输入顺序排。调度器跳过与默认顺序相同的候选，保留预计结束最早的安排。结束位置相同时保留先试的安排。`balanced` 不保证全局最优。

本例在 `balanced` 下返回的 `optimization` 如下。即使省略 `timeline`，仍可看到这份比较。

```json
{"strategy":"downstream","baselineMakespan":11,"makespan":9,"lowerBound":9}
```

`baselineMakespan` 是默认排序的预计结束位置，`makespan` 是选中方案的预计结束位置。`lowerBound` 是当前预演的工期下界，取以下各项中的最大值。

- `remainingWeight`，即仍能执行的最重依赖链的工作量。
- 剩余总工作量除以本次运行的并发名额，向上取整。
- 对每个受限引擎，计算分给它的剩余工作量除以该引擎名额，再向上取整。

若调低上限时已有更多工人在执行，计算下界时按现有占用数计。本例 Codex 只有一个名额，要完成 2 + 6 + 1 个单位，至少需要 9 个单位。预演达到下界就停止比较。

### 在已有运行上比较

向 `insights` 传入 `{"runId":"your-run-id","scheduling":"balanced","timeline":true}` 即可查看 `schedule.optimization` 和 `schedule.timeline`。这次查询只临时覆盖策略。省略 `scheduling` 时使用运行保存的策略。实际派工时，`dispatch` 保存顶层的 `scheduling`，追加波次时可显式更换，省略时沿用原值。`timeline` 只用于 `plan` 和 `insights`，派工时去掉该开关。

`timeline.tasks` 列出每项的 `start` 和 `end`，`timeline.peakParallel` 是同时工作的最大数量，`timeline.makespan` 是最后一项的结束位置。准备中、执行中和收尾中的任务标为 `active: true`，从 0 起按完整权重占用资源。已完成和受阻任务不计入区间。

宿主只启动此刻获准的任务，完成、追加、取消或重试后再按新快照排队，后续顺序可能改变。预演假定后续任务成功，使用本次运行的并发上限、引擎上限、文件范围规则和已报告用量，未预测其他运行争用名额、未来 token 消耗、模型实际耗时或后续重试。

## 用同一份计划派工

1. 用 `engines` 检查可执行文件。模型访问权限、账号额度和推理档位仍须依赖真实返回。只选择允许接触本仓库及上下游报告的引擎。
2. 检查 `plan` 的提示。相同文件或可能重叠的通配符会触发警告。涉及多处写入时，明确每人的 `files` 和依赖顺序。复杂任务最多 1024 个节点，实际使用应远小于这个上限。
3. 确认后向 `dispatch` 提交**原始任务参数**，另加 `repo` 绝对路径。需要联合检查时加可信的顶层 `verify`，例如 `cargo test --locked --offline`。它也会成为每个任务的默认检查，包括没有改文件的任务。如果旧代码必须先复现失败，调研任务可以显式设置 `"verify":""`。不要把模型报告里的命令自动填入 `setup` 或 `verify`。
4. 用 `wait` 和 `result` 看报告、差异、提交和检查日志。用 `insights` 查用量缺口，用 `retrospective` 看返工与恢复。只交报告的运行可直接跳到清理。
5. 确认每项改动都通过直接复核后，执行 `integrate`，检查合并结果。示例中的 `audit` 只检查 `patch`，无法替代下一步。
6. 按[同一版本上的三项验收](workflow.md#同一版本上的三项验收)调用 `acceptance`。先用 `action: "audit"` 指定获准的本地审核工人，这会额外调用模型。审阅结果后，用 `action: "check"` 提交可信的 CI 与运行验证。最后用 `action: "status"` 核对集成提交和 `ready`。
7. 通过后先用 `land` 的 `dryRun: true` 预览，再写回工作区并复验。写回不会替你提交改动。
8. `cleanup` 会删除该轮工作树和分支。确认无需保留旧版工作后再清理。日志默认保留，可能含提示、代码与模型输出。不要上传整个运行目录。

### 派工记录写入失败

首次派工和追加波次时，宿主先把新状态写入临时文件，再原子替换 `run.json`。写入或替换失败时，`dispatch` 返回错误，本波工人不会启动。追加失败也不会占用新任务 ID、改写原有策略或停止原来的工人。检查磁盘空间和目录写入权限，排除文件占用后再提交这一波。若在追加检查期间，原工人发现了新的高风险改动，宿主会按最新风险重新检查本波写入范围。

`retry` 和研究阶段恢复也要先保存队列，成功后才更新任务与已读记录。云端补丁换分支后若保存失败，只有工作树仍干净、分支和提交仍匹配时才切回。若检测到并发编辑或忽略文件冲突，宿主会保留现场并提示检查工作树。

运行中的进度仍可能延迟写入，不保证断电后保留最后一次进度，也不提供跨进程互斥。宿主重启后请用 `status` 检查中断任务和工作树，再决定是否重试。

## 怎样避免用旧结果放行

假设 `spec → edit → review` 已完成，后来重试了 `spec`。即使提交哈希相同，尝试编号也变了。`insights` 的 `schedule.stale` 会按依赖顺序列出 `edit` 和 `review` 及过期原因。它们原来的 `done` 记录仍在。此时追加依赖 `review` 的 `leaf`，它会在准备工作树前变成 `blocked`，不会调用模型。独立分支仍可继续。

先核对 `spec` 的新结果。若 `edit` 的工作树干净，且尚未集成或写回，就用 `retry` 加 `refreshInputs: true` 重建 `edit`。等它完成后再重跑 `review`，确认 `schedule.stale` 中不再有这条链的记录，再显式重试 `leaf`。每次返工都要提供 `feedback`。查看各任务的当前状态和具体错误可用 `status` 和 `result`。

| 情况 | 正确处理 |
|---|---|
| 父任务失败、超时或被取消 | 后继标为 `blocked`，不会自动重试。先修父任务，再按依赖顺序显式 `retry` 被阻塞的任务。 |
| 重试时仍有下游在工作 | 在 A → B → C 中，即使 B 已经完成，C 仍在准备、执行或收尾时也要等它结束才能重试 A。不依赖 A 的任务可以继续。 |
| 原引擎不能访问模型 | 核对实际错误。在授权范围内用 `retry` 指定 `engine` 与 `model`。切换引擎会新开会话，原工作树仍在。目标服务商会接收任务与必要的上下文。 |
| 一个评审要求返工 | 先核对证据。修好后重跑相关评审。评审结尾必须是单独一行 `VERDICT: PASS` 或 `VERDICT: REVISE`，前面必须有说明。程序检查格式、版本和检查结果，无法判定证据是否真实。 |
| 评审通过后作者又重试 | 提交哈希或尝试次数变化都会令旧批准失效。复核任务重试会使用新会话和当前输入。联合评审覆盖的改动必须一起集成。 |
| 已执行的下游写入任务需要换输入 | 干净、未集成、未落地时可在 `retry` 指定 `refreshInputs: true`，从新输入开一条分支重做。旧分支保留到清理。已集成或有未提交修改时，先保存现场再开新运行。 |
| 依赖分支互相冲突 | 下游不会先调用模型。修正冲突源后重试。集成阶段遇到冲突可按提示继续或中止。手动解冲突产生的新代码仍需核对和测试。 |
| 整体测试失败 | 先返工，再复核和集成。传 `taskIds: []` 只重查当前集成提交。检查前后需要保持集成工作树干净，不能在未提交的修复上跑绿后写出旧代码。 |

`requireReview` 默认关闭。开启后，每个改动任务都要有直接复核者，所有直接复核者均须通过。失败、过期、只覆盖联合改动的一部分都不能放行。任务交接用 Git 提交和尝试编号绑定输入。多分支用 [git merge-tree](https://git-scm.com/docs/git-merge-tree) 在创建下游工作树前计算合并结果。需要 Git 2.38 或更新版本。下游的差异从合并后的基点计算，避免把父任务的文件算成越界修改。

未显式设置且未触发风险升级或最终验收时，`strictScope` 默认关闭。开启后对具有非空 `files` 声明的任务检查最终差异。调研和审核任务强制检查记录到的文件改动，Codex 还会使用只读沙箱。其他引擎的权限能力各异，忽略文件、工作树以外的操作及外部副作用不在 Git 检查范围内。工作树不提供容器级隔离。报告传递有长度上限，复核者只取代码与元数据，不读作者自评。跨提供方的交接仍会共享项目内容。

`maxTokens` 依据各引擎已上报的输入加输出阻止新启动，含重试。未上报的用量、已经开始的调用和独立嵌套运行可能使实际开销超出阈值。需要严格控制时，同时降低并发、限制任务数，关闭嵌套派工，使用服务商侧的预算限制。

## Rust 和宿主各负责什么

[Rust 库](../src/lib.rs)提供一个 JSON 接口。原生 CLI 与插件执行同一套编排、调度、交接、验收和统计逻辑。[Deno](../server/core.ts)在本地加载随包分发的 `server/worker_orchestrator.wasm`，无 WASI 导入。MCP 通信、CLI 事件流、Git、面板和宿主扩展仍由 Deno 与现有 JS 组件负责。插件使用者无需安装 Cargo。离线 CLI 一次接收一个不超过 16 MiB 的 JSON 对象。

原生 CLI 的 `plan` 报告内核根据风险推断的要求。MCP 在此基础上还会合并显式设置、检查直接复核者，并在提供项目路径时查询本机经验。因此本例在原生 CLI 中可以看到相同的 `waves`，而 `risk.requireAcceptance` 的最终取值以插件预演为准。

对于较大的已变更文件清单，宿主按批调用 Rust 的 `classify`，例如输入 `{"files":["guide.md","src/parser.ts"]}` 得到 `{"reasons":[],"nonDocs":true}`。宿主合并所有批次的风险类别，只要有一批包含非文档，合并结果就保留该标记。调度快照只需携带摘要，原始清单仍在本机运行记录里。单次输入上限仍为 16 MiB。

依赖很多时，宿主在每次调度快照内给相同的 `(headSha, attempt)` 组合分配同一个编号。`revision` 表示任务版本，`inputRevisions` 按 `dependsOn` 顺序列出它使用的版本。编号只在这次调用内有效，0 表示缺失或有歧义。这样每条依赖边无需重复携带整份提交信息。集成时仍要核对原始提交、尝试编号和复核证据。只含依赖关系的预演和没有 `workflow` 元数据的旧记录无法据此判断输入版本是否过期。

以下命令在 Bash 中从仓库根目录执行。

```sh
cargo build --locked --release
target/release/worker-orchestrator plan < examples/csv-plan.json
target/release/worker-orchestrator plan < examples/weighted-plan.json
target/release/worker-orchestrator compose < examples/compose.json | target/release/worker-orchestrator plan
target/release/worker-orchestrator compare < examples/paired.json
# 修改 Rust 源码后需要同步构建随包的 Wasm
rustup target add wasm32-unknown-unknown
deno task wasm
cargo test --locked
deno task check
deno task lint
deno task test
deno task calibration
```

参考 [Rust 的 wasm32 目标](https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html)、[Deno WebAssembly](https://docs.deno.com/runtime/reference/wasm/)、[Serde JSON](https://docs.rs/serde_json/latest/serde_json/) 和 [Cargo 锁定构建](https://doc.rust-lang.org/cargo/commands/cargo-build.html)。设计对照与尚未接入的协议见[开源参考](references.md)。
