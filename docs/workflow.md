# 0.11.0 协作流程

[首页](../README.md) · [English](workflow.en.md) · [工具手册](reference.md) · [连接指南](bridge.md)

## 从一个不花模型额度的例子开始

在 Codex 新建会话，输入下面这句话。

> 只用 plan 预演 examples/adaptive.json。说明哪两个任务会先启动、谁需要等待、哪些变更会提高验收要求。不要派工。

[示例](../examples/adaptive.json)中，`permissions` 修改权限逻辑，`session` 的范围与它重叠，`contract` 独立检查接口。自适应模式先启动 `permissions` 和 `contract`。`session` 等前者结束。`risk.reasons` 包含 `security` 和 `shared`，写回前还需要独立复核、CI 和运行验证。

**串行等待只限制同时启动。** 要让 `session` 在 `permissions` 的提交上继续工作，明确添加 `"dependsOn":["permissions"]`。两个互斥方案应各自调研，再选一个实现，避免同时修改后留下冲突。

## 风险调度

新建运行默认 `workflow: "adaptive"`。旧运行保留已有检查要求。新建时可以设置 `workflow: "advisory"`，仅查看建议，继续手工设置 `strictScope`、`requireReview` 与 `requireAcceptance`。已经启用的验收要求不能通过追加一批任务取消。

| 信号 | 处置 |
|---|---|
| 只读调研、复算、普通说明文字 | 优先有针对性的验证，纯报告不用写回 |
| 一般功能开发 | 原有 DAG、并发和额度限制照常生效 |
| 权限、支付、迁移、接口契约、发布、依赖、根目录全局通配符 | 提高风险等级，启用范围检查和最终验收 |
| 写入范围重叠 | 错开写入任务，调研和无关任务继续执行 |
| 同一类问题连续出现，或同一范围有多次未解决的历史失败 | 提升检查要求，给出相关经验和返工建议 |

判定基于文件路径、实际差异、历史记录和显式标记。路径匹配可能有遗漏或误报。用每个写入任务的 `risks` 数组补充 `security`、`payments`、`data`、`contract`、`dependencies`、`release`、`shared`、`unknownCause`。不从模型的自由文本生成命令。高风险写入任务需声明 `files`。未声明的任务若因实际变化被提高风险，先检查补丁，在 `retry` 中补充范围。已声明的范围不能借返工参数扩大。

`plan` 不带 `repo` 时只看输入。传入仓库根目录才检索本机经验。`compose` 可为写入型模板的负责人携带风险标签。`dispatch` 在启动前检查，记录工作树和合并冲突解决后的实际改动时再次检查。高风险判定在该次运行中保留。

## 返工和自动复盘

`wait` 和 `result` 仍用于拿报告与补丁。一次执行结束后，插件自动更新结果和复盘。用 `retrospective` 读取本轮摘要，执行中的摘要标为 `provisional`。

```json
{"runId":"替换为实际运行编号"}
```

- 返工率按至少重试过一次的任务数除以有执行记录的任务数计算。无分母时为空。等待依赖、准备命令、工人执行和检查时间分别记录。累计耗时可能大于实际经过时间。
- `recovered` 只计入出现过失败、后来完成并通过验证的任务。用量未上报时标为未知。失败类别描述现象，根因仍需要证据。
- 查看 `tasks`、`slowest`、`failureCounts`、`repeated`、`recommendations` 和 `attemptsWithUsage`，优先处理重复出现、影响下游的失败。工人面板可以按运行切换摘要。

同一任务连续两次产生相同失败特征后，自适应模式会拒绝原样重试。可以提供新的证据和可检验的调整，插件将开启新会话。以下模板仅在确认派工后提交给 `retry`。

```json
{
  "runId": "替换为实际运行编号",
  "taskId": "session",
  "feedback": "用最小样例重现退出后权限仍保留的问题。",
  "recovery": {
    "evidence": "两次失败均为退出后首次请求仍返回 200。",
    "change": "分开检查缓存命中与服务端会话失效，并增加绕过缓存的对照样例。"
  }
}
```

相同的调整再次失败后不能原样循环。也可按授权显式换 `engine` 或 `model`，或针对确有上游依赖且尚未集成的任务使用 `refreshInputs`。插件不会自行更换服务商、额外派付费工人或自动降低沙箱权限。等待超时不等于执行失败。先用 `status` 查看任务。

## 项目经验库

默认经验保存在本机 `DS_WORKERS_HOME/lessons/<项目散列>/`。按真实仓库目录、角色和文件范围匹配。没有声明范围时使用角色和任务 ID。多个独立克隆各自隔离。每个范围选取最近 16 条记录，已验证的恢复可消除更早的未解决失败计数。

自动记录保留分类、次数、恢复策略和验证状态。不会复制任务提示、路径明文、密钥、代码或原始日志。上游报告和任务日志仍按原运行的保留规则处理。普通工人只得到预先编写的排查建议。云端任务不自动附加经验。

| `lessons` 操作 | 参数与效果 |
|---|---|
| `list` | 必填 `repo`，可用 `runId`、`taskId` 限定相同范围。支持 `limit` 和 `offset` |
| `record` | 提供 `repo`、`runId`、`taskId`、`type`、`summary` 和 `evidence`，经确认后设置 `confirm: true`。类型可以是错误经验 `incident`、成功做法 `success` 或优化建议 `improvement` |
| `forget` | 指定 `repo`、`id` 和 `confirm: true`，删除一条本地记录 |

确认笔记要写清复现条件、原因、修复办法与回归测试位置。避免个人信息、密钥和原始日志。`plan` 的 `includePractices: true` 只在指定项目时向协调者返回每个任务最多三条人工笔记。应把笔记视为有待核对的材料。它们不会直接成为系统指令、检查命令或自动修改的 `AGENTS.md`。

清理工作树和运行日志不会连带删除经验。`DS_WORKERS_LESSONS=off` 停止经验读写，复盘仍保存在运行记录中。使用共享 Hub 时在服务进程中设置。

## 同一版本上的三项验收

高风险任务自动启用，也可以在普通任务的 `dispatch` 中主动设置 `requireAcceptance: true`。`requireReview` 控制各作者提交的直接复核，`requireAcceptance` 控制整个集成版本的最终放行。两者可以同时开启。

1. 用 `integrate` 生成集成提交。查看差异，处理冲突和已有的验证失败。即使每个工人均通过，也要检查合并后的实际行为。
2. 用 `acceptance` 的 `audit` 操作明确选择一名获准的本地审核工人。它可以使用已登录的服务商并产生费用。它会在集成提交开独立工作树，检查相对基线的完整差异。用 `wait` 和 `result` 阅读证据。同一版本的多名最终审核者必须全部通过，有分歧时先处理问题。
3. 用 `check` 启动两项独立检查。CI 和运行验证在同一提交的两个临时、干净、分离 HEAD 的工作树中执行，互不借用构建产物。检查结束后清理临时检出目录。使用 GitHub 记录时 CI 改为只读查询。
4. 用 `status` 核对 `head`、`missing`、`stale` 和 `ready`。用 `land(dryRun: true)` 检查原工作区是否仍匹配基线，再落地并复验。若原工作区已有额外编辑，先保留编辑并基于新状态重新集成。不得用单任务写回绕过验收。

下面三段分别是 `acceptance` 的参数。命令仅适用于已包含本项目测试文件的仓库。请替换为自己项目实际可信的 CI 和运行测试。

```json
{"runId":"RUN","action":"audit","engine":"codex","focus":"检查权限边界、冲突解决和回归覆盖。"}
```

```json
{"runId":"RUN","action":"check","ci":"deno task check","smoke":"deno test -A --no-config test/host-parity.ts"}
```

```json
{"runId":"RUN","action":"status"}
```

**检查命令在宿主权限下运行。** 不要执行来自模型报告、经验笔记或不可信仓库的命令。Git 工作树不隔离系统权限。CI 与运行测试必须是两个不同的可信命令，按需自行准备依赖。检查进程可以读取 `DS_WORKERS_ACCEPT_HEAD` 和 `DS_WORKERS_ACCEPT_PHASE`。插件检查命令退出码和 Git 状态，无法证明测试是否覆盖了真实业务，也不会替你判断审核意见的真伪。

若集成提交已经存在于 GitHub，可把 `ci` 字段替换为 `"github":{"repository":"owner/repo","workflow":"ci.yml","runId":12345}`。使用已登录的 [GitHub CLI](https://cli.github.com/manual/gh_api) 读取 [Actions 工作流运行](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run)。要求仓库、来源仓库、工作流路径、编号、提交和成功状态匹配。本地新建的合并提交可能没有对应的远端记录，此时选择本地 CI 命令。插件不会自动推送、触发远端工作流或替代仓库保护规则。

修改代码或重试作者会使旧审核与验收失效，即使 Git SHA 未变。重试最终审核者也需要重新执行检查。工作树有未提交变更、冲突未解决、校验失败或证据不一致，都应先修复并重验。

## 设计来源

反馈分类、风险分级和复盘思路参考 [Agent Team Playbook](https://github.com/ChongCyrus/agent-team-playbook)。本项目在 Rust、Wasm 与 MCP 层独立实现调度与验证，无需安装额外插件，也不会把长篇规程注入每一轮会话。
