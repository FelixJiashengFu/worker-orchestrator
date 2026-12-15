# 多模型协作实战

0.11.0 起，新运行默认按风险调度。写入范围重叠时会错开启动，不会自动传递对方的改动。高风险版本需要[最终验收](workflow.md#同一版本上的三项验收)。以下示例的直接复核仍然有效。

先选一个能由第三方判断对错的问题。用两个模型独立分析，各自提交依据。代码类任务由一个人负责整合改动，另一个人在拿到实际代码后尝试找出反例。数值类任务可以让脚本直接验算两份报告。

- 想先看一次真实的成功与失败记录，读 [Codex 与 Muse 的吸光度复算](live-calibration.md)。
- 想从目标生成可编辑的任务，读 [compose 的三个模板](recipes.md)。
- 想在助手里用一句话启动，读 [五个技能和调用示例](skills.md)。
- 想衡量收益，读 [配对实验](experiments.md)和[开源项目对照](references.md)。

## 先做离线规划

在已加载新版的会话中，向 `plan` 传入下列对象。这个例子假设目标仓库有一个 Rust 的 CSV 解析模块。规划不需要读取项目文件或登录模型账户。

```json
{
  "maxParallel": 2,
  "engineLimits": { "codex": 1, "muse": 1 },
  "maxTokens": 120000,
  "strictScope": true,
  "requireReview": true,
  "tasks": [
    {
      "id": "edge",
      "engine": "muse",
      "model": "muse-ember-1.1",
      "role": "research",
      "prompt": "独立寻找能证明或推翻引号内逗号处理错误的最小输入，给出预期字段列表，不改文件。"
    },
    {
      "id": "contract",
      "engine": "codex",
      "model": "",
      "role": "research",
      "prompt": "从调用方和测试确定 CSV 解析的输入约定、返回类型及历史兼容约束。只给证据。"
    },
    {
      "id": "patch",
      "role": "synthesize",
      "engine": "codex",
      "model": "",
      "dependsOn": ["edge", "contract"],
      "files": ["src/csv.rs", "tests/csv.rs"],
      "prompt": "用反例复现缺陷，补回归测试并修复。保留现有接口，说明采用了哪条上游证据。"
    },
    {
      "id": "audit",
      "role": "review",
      "engine": "muse",
      "model": "muse-ember-1.1",
      "dependsOn": ["patch"],
      "prompt": "独立检查代码差异，验证引号内逗号、空字段和转义引号。给出文件行号和可复现证据。证据不足时要求返工。"
    }
  ]
}
```

预期会看到 `waves = [["edge","contract"],["patch"],["audit"]]`。这是依赖层级。运行时每完成一个任务就重新判断其他任务能否启动。没有依赖的慢任务不会拖住另一条链。并发已满时，先按 `priority` 从高到低排，再按剩余链长和输入顺序排。关键路径按任务数计，实际用时需要测量。

```mermaid
flowchart LR
  a["Muse · 最小反例"] --> c["Codex · 修复与回归测试"]
  b["Codex · 接口约定"] --> c
  c --> d["Muse · 独立复核"]
  d -->|PASS| e["集成检查"]
  d -->|REVISE| f["查证后显式返工"]
  e -->|通过| g["预览并写回"]
  e -->|失败| f
```

## 用同一份计划派工

1. 用 `engines` 检查可执行文件。模型访问权限、账号额度和推理档位仍须依赖真实返回。只选择允许接触本仓库及上下游报告的引擎。
2. 检查 `plan` 的提示。相同文件或可能重叠的通配符会触发警告。涉及多处写入时，明确每人的 `files` 和依赖顺序。复杂任务最多 1024 个节点，实际使用应远小于这个上限。
3. 确认后向 `dispatch` 提交**原始任务参数**，另加 `repo` 绝对路径。需要联合检查时加可信的顶层 `verify`，例如 `cargo test --locked --offline`。它也会成为每个任务的默认检查，包括没有改文件的任务。如果旧代码必须先复现失败，调研任务可以显式设置 `"verify":""`。不要把模型报告里的命令自动填入 `setup` 或 `verify`。
4. 用 `wait` 等待，`result` 查报告、提交、差异和检查日志，`insights` 看失败、重试和用量缺口。纯调研可在此结束并清理。需要写回时先执行 `integrate`，检查联合测试，接着 `land(dryRun: true)` 预览，再 `land`，最后在真实工作区复验。默认不会提交用户分支。
5. `cleanup` 会删除该轮工作树和分支。确认无需保留旧版工作后再清理。日志默认保留，可能含提示、代码与模型输出。不要上传整个运行目录。

## 怎样避免用旧结果放行

| 情况 | 正确处理 |
|---|---|
| 父任务失败、超时或被取消 | 后继标为 `blocked`，不会自动重试。先修父任务，再按依赖顺序显式 `retry` 被阻塞的任务。 |
| 原引擎不能访问模型 | 核对实际错误。在授权范围内用 `retry` 指定 `engine` 与 `model`。切换引擎会新开会话，原工作树仍在。目标服务商会接收任务与必要的上下文。 |
| 一个评审要求返工 | 先核对证据。修好后重跑相关评审。评审结尾必须是单独一行 `VERDICT: PASS` 或 `VERDICT: REVISE`，前面必须有说明。程序检查格式、版本和检查结果，无法判定证据是否真实。 |
| 评审通过后作者又重试 | 提交哈希或尝试次数变化都会令旧批准失效。复核任务重试会使用新会话和当前输入。联合评审覆盖的改动必须一起集成。 |
| 已执行的下游写入任务需要换输入 | 干净、未集成、未落地时可在 `retry` 指定 `refreshInputs: true`，从新输入开一条分支重做。旧分支保留到清理。已集成或有未提交修改时，先保存现场再开新运行。 |
| 依赖分支互相冲突 | 下游不会先调用模型。修正冲突源后重试。集成阶段遇到冲突可按提示继续或中止。手动解冲突产生的新代码仍需核对和测试。 |
| 整体测试失败 | 先返工，再复核和集成。传 `taskIds: []` 只重查当前集成提交。检查前后需要保持集成工作树干净，不能在未提交的修复上跑绿后写出旧代码。 |

`requireReview` 默认关闭。开启后，每个改动任务都要有直接复核者，所有直接复核者均须通过。失败、过期、只覆盖联合改动的一部分都不能放行。任务交接用 Git 提交和尝试编号绑定输入。多分支用 [git merge-tree](https://git-scm.com/docs/git-merge-tree) 在创建下游工作树前计算合并结果。需要 Git 2.38 或更新版本。下游的差异从合并后的基点计算，避免把父任务的文件算成越界修改。

`strictScope` 默认关闭。开启后对具有非空 `files` 声明的任务检查最终差异。调研和审核任务强制检查记录到的文件改动，Codex 还会使用只读沙箱。其他引擎的权限能力各异，忽略文件、工作树以外的操作及外部副作用不在 Git 检查范围内。工作树不提供容器级隔离。报告传递有长度上限，复核者只取代码与元数据，不读作者自评。跨提供方的交接仍会共享项目内容。

`maxTokens` 依据各引擎已上报的输入加输出阻止新启动，含重试。未上报的用量、已经开始的调用和独立嵌套运行可能使实际开销超出阈值。需要严格控制时，同时降低并发、限制任务数，关闭嵌套派工，使用服务商侧的预算限制。

## Rust 和宿主各负责什么

[Rust 库](../src/lib.rs)提供一个 JSON 接口。原生 CLI 与插件执行同一套编排、调度、交接、验收和统计逻辑。[Deno](../server/core.ts)在本地加载随包分发的 `server/worker_orchestrator.wasm`，无 WASI 导入。MCP 通信、CLI 事件流、Git、面板和宿主扩展仍由 Deno 与现有 JS 组件负责。插件使用者无需安装 Cargo。离线 CLI 一次接收一个不超过 16 MiB 的 JSON 对象。

```sh
cargo build --locked --release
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
