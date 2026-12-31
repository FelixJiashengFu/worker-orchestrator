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

## 按工作量预演排队

把[工作量示例](../examples/weighted-plan.json)交给 `plan`。示例有两个名额，每个引擎最多一个工人。`spec` 和 `bench` 都要用 Codex，只有 `spec` 完成后 Muse 才能开始修改。先按原样运行，再给 `spec` 加上 `"priority": 1`。预演不调用模型。

| 安排 | Codex 占用区间 | Muse 占用区间 | 预计结束位置 |
|---|---|---|---:|
| 优先级相同 | bench 0–6，spec 6–8，review 10–11 | docs 0–1，edit 8–10 | 11 |
| 先做 spec | spec 0–2，bench 2–8，review 8–9 | docs 0–1，edit 2–4 | 9 |

第二种安排让 `bench` 和 `edit` 同时推进。这也说明局部优先推进最长链未必产生最短总工期。可以先预演几种优先级，再决定是否派工。

- 每项任务的 `weight` 为 1 到 1,000,000 的整数，默认 1。就绪任务先按 `priority` 从高到低排，再按从该任务起仍能执行的最长链的权重之和从高到低排，最后按输入顺序排。失败、取消、预算耗尽等原因导致的不可执行分支不参与计分。追加任务和重试保留已有权重。
- `criticalPath` 始终按原图任务个数计算。新字段 `remainingPath` 与 `remainingWeight` 给出剩余工作量最大的依赖链及权重之和。示例中前者为 `spec → edit → review`，后者对应独立的 `bench`，权重为 6。全部完成后，剩余路径为空、权重为 0。
- 传入 `timeline: true` 可查看 `plan` 的 `timeline` 或 `insights` 的 `schedule.timeline`。`tasks` 以相对工作量为单位列出每个区间的 `start` 和 `end`，`peakParallel` 是同时工作的最大数量，`makespan` 是最后的结束位置。准备中、运行中和收尾中的任务标为 `active: true`，从 0 起按完整权重占用资源。已完成和受阻任务不计入区间。
- 预演使用本次运行的并发上限、引擎上限、文件范围规则和已报告用量。它假定后续任务成功，未预测其他运行争用名额、未来 token 消耗、模型实际耗时或后续重试。`timeline` 仅用于查询，调用 `dispatch` 时去掉这个开关。

这次风险为常规。计划显式开启 `requireReview` 和 `requireAcceptance`，因此既要复核作者的补丁，也要验收集成提交。最终审核工人需要另行发起，不在原计划的四个任务中。

## 用同一份计划派工

1. 用 `engines` 检查可执行文件。模型访问权限、账号额度和推理档位仍须依赖真实返回。只选择允许接触本仓库及上下游报告的引擎。
2. 检查 `plan` 的提示。相同文件或可能重叠的通配符会触发警告。涉及多处写入时，明确每人的 `files` 和依赖顺序。复杂任务最多 1024 个节点，实际使用应远小于这个上限。
3. 确认后向 `dispatch` 提交**原始任务参数**，另加 `repo` 绝对路径。需要联合检查时加可信的顶层 `verify`，例如 `cargo test --locked --offline`。它也会成为每个任务的默认检查，包括没有改文件的任务。如果旧代码必须先复现失败，调研任务可以显式设置 `"verify":""`。不要把模型报告里的命令自动填入 `setup` 或 `verify`。
4. 用 `wait` 和 `result` 看报告、差异、提交和检查日志。用 `insights` 查用量缺口，用 `retrospective` 看返工与恢复。只交报告的运行可直接跳到清理。
5. 确认每项改动都通过直接复核后，执行 `integrate`，检查合并结果。示例中的 `audit` 只检查 `patch`，无法替代下一步。
6. 按[同一版本上的三项验收](workflow.md#同一版本上的三项验收)调用 `acceptance`。先用 `action: "audit"` 指定获准的本地审核工人，这会额外调用模型。审阅结果后，用 `action: "check"` 提交可信的 CI 与运行验证。最后用 `action: "status"` 核对集成提交和 `ready`。
7. 通过后先用 `land` 的 `dryRun: true` 预览，再写回工作区并复验。写回不会替你提交改动。
8. `cleanup` 会删除该轮工作树和分支。确认无需保留旧版工作后再清理。日志默认保留，可能含提示、代码与模型输出。不要上传整个运行目录。

## 怎样避免用旧结果放行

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
