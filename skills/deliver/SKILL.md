---
name: deliver
description: Deliver a large, splittable coding task faster by running several multi-engine coding agents (DeepSeek, Muse, Codex, Gemini, OpenCode, ZCode, Kimi, MiniMax or custom engines) in parallel, each in its own git worktree, then reviewing, integrating and landing their work with the DeepSeek Harness tools (dispatch, wait, result, retry, integrate, land, cleanup). Use when the user asks to parallelize, fan out, split work across agents or workers, use the DeepSeek harness, DeepSeek workers or Muse workers, or says 并行, 拆分任务, 多 agent, 子 agent, 加速交付, 用 DeepSeek 干活, 用 Muse 干活; also when a task in a git repo clearly breaks into three or more independent parts that each take more than a few minutes.
---

# Parallel delivery — 调度与工人

You are the orchestrator. Workers are headless coding agents, each in its own worktree on branch `dsh/<run>/<task>`. Any host can orchestrate — DeepSeek Harness (DSH), Claude Code, Codex, Antigravity and OpenCode (the repo-root `opencode.json` registers this same MCP server) — and any of them can also be a worker. Engines are chosen **per task** (see the table below); there is no longer one fixed engine per run. Workers cannot ask you questions, their output is unverified, and their code and prompts go to that engine's provider (DeepSeek, Meta for muse, OpenAI for codex, Google for gemini, and so on). You own the split, the review and the final result.

Tool names below are written bare (`dispatch`, `wait`, ...). Hosts namespace them differently (for example `mcp__harness__dispatch` in Claude Code and DSH, and a plugin-prefixed name in Antigravity); call whichever harness tools your tool list actually shows.

## Engines

Call the `engines` tool before dispatching to see what this machine actually has (binary found or not, and where) and each engine's spec. Do not dispatch to an engine whose binary or key is missing — pick another engine, or tell the user what to install or set. The built-ins, per `server/engines.ts` (the source of truth — do not guess flags beyond it):

| Engine | Binary / env override | Auth / key | Model forms | Effort |
|---|---|---|---|---|
| `dsh` | `dsh` (`DS_WORKERS_DSH`) | `DEEPSEEK_API_KEY` | `flash` (default), `pro`, or any `deepseek-*`; `deepseek:`/`dsh:` qualifier | `none`…`ultra`, mapped to the nearest tier (e.g. `none→off`, `ultra→max`) |
| `claude` | `claude` (`DS_WORKERS_CLAUDE`), pointed at DeepSeek's Anthropic-compatible API | `DEEPSEEK_API_KEY` | `flash`, `pro`, or any `deepseek-*`; `claude:` qualifier | mapped (`none`/`minimal→low`, `ultra→max`) |
| `muse` | `muse` (`DS_WORKERS_MUSE`), `muse exec` on the machine's Muse sign-in | Muse sign-in (no DeepSeek key) | `spark`, `ember` (default), `wonder`, or any `muse-*`; `muse:` qualifier | tiers pass through |
| `codex` | `codex` (`DS_WORKERS_CODEX`), launched `codex exec --json` | Codex CLI's own sign-in/config | pass-through via `-m` (e.g. `gpt-5-codex`); empty = your Codex config default; `codex:`/`openai:` qualifier | `-c model_reasoning_effort=<value>` (tiers mapped; unmapped tiers fall back per the spec's map) |
| `gemini` | `gemini` (`DS_WORKERS_GEMINI`), headless `-p … --output-format stream-json` | Gemini CLI's own sign-in/config | pass-through via `-m`; empty = CLI default; `gemini:`/`google:` qualifier | none — there is no effort flag; the tier is ignored |
| `opencode` | `opencode` (`DS_WORKERS_OPENCODE`), launched `opencode run` | OpenCode's own provider config | **provider/model required** via `-m` (e.g. `anthropic/claude-sonnet-4-5`, `moonshot/kimi-k2`, `minimax/minimax-m2`) | none in the spec |
| `zcode` | `zcode` (`DS_WORKERS_ZCODE`), `zcode -p <prompt> --cwd <worktree> --mode edit` | ZCode's own configured account | no model flag is passed — ZCode uses its configured GLM model | none — no model/effort flag |
| `kimi` | `kimi` (`DS_WORKERS_KIMI`), `kimi -p <prompt>` (best-effort: flags vary by version) | Kimi Code CLI's own sign-in/config | pass-through when given (e.g. `kimi-k2`); `kimi:`/`moonshot:` qualifier | none in the spec |
| `minimax` | the `claude` binary (`DS_WORKERS_MINIMAX_BIN`, falling back to `DS_WORKERS_CLAUDE`) against `https://api.minimax.io/anthropic` | `MINIMAX_API_KEY` (or `DS_WORKERS_MINIMAX_KEY`); override the endpoint with `DS_WORKERS_MINIMAX_BASE_URL` | aliases `m2`, `m2.1`, `m2.5`, or pass-through; default `MiniMax-M2.5` | — (no separate effort flag in the spec) |
| custom | per your spec's `bin` / `binEnv` | per your spec (`keyEnvs` for claude-api kinds) | per your spec (`modelFlag`, `defaultModel`, `modelAliases`) | per your spec (`effortFlag` or `effortConfigKey`, with `effortMap`) |

Notes: the `mmx` CLI is a multimodal tool, **not** a coding agent, so it cannot take coding tasks — `minimax` workers run through the Claude Code binary instead. A model qualifier naming a different engine (e.g. a `deepseek:` model on the `codex` engine) is rejected rather than silently dropped; drop the qualifier or dispatch with the engine it targets, except that a `provider/model` id keeps its colon whole (e.g. OpenCode).

## 1. Decide whether to fan out

Fan out when the work splits into 3 or more parts that touch different files and each part takes a single agent more than a few minutes: modules behind agreed interfaces, many similar files (pages, endpoints, migrations, test suites, translations), independent bug fixes.

Do it yourself instead when the change is small, when each step depends on the previous one, when the parts all edit the same few files, or when the repo holds anything the user would not want sent to an engine's provider. Ask the user first if you are unsure about the last point.

The repo must be a git repository with at least one commit.

## 2. Prepare the split (this is where the speed comes from)

1. Read enough of the code to know where each part goes.
2. Write the shared contracts yourself before dispatching: types, interfaces, function signatures, file layout, stubs, shared fixtures, and the tests that define "done" when you can. You do not need to commit. The default base snapshots the working tree, uncommitted edits included.
3. Cut tasks so that **no two tasks edit the same file**. Shared files (an index, a router, a changelog) stay with you. Wire them up after landing, or give them to one task.
4. Aim for 3 to 8 tasks of similar size. A worker takes about 10 to 20 s to start, so tiny tasks waste the overhead. Keep the hardest, most coupled piece for yourself.
5. Write each prompt as if for a capable contractor who has never seen the project:
   - the goal and why,
   - the exact files and the interfaces to honour (paste signatures),
   - acceptance criteria and edge cases,
   - how to verify (the `verify` command),
   - what not to touch.

## 3. Dispatch

Call `dispatch` with:
- `repo`: absolute path,
- `tasks`: `[{id, title, prompt, files, verify}]` — each task may also carry its own `engine`, `model` and `effort` (see "Per-task engines" below),
- `context`: conventions every worker needs (language and style rules, commands, how to run tests),
- `verify`: the default check, also used for the combined result,
- `link: ["node_modules"]` (or `.venv` and so on) so git-ignored dependency folders are shared read-only instead of reinstalled. Use `setup: "npm ci"` only when workers must change dependencies.
- Pick the model tier per task — the user can also preset defaults (`DS_WORKERS_MODEL` / `DS_WORKERS_EFFORT`, or the DSH plugin's default model/effort settings), which per-task values override. DeepSeek engines: `flash` (default, fast/cheap) or `pro` (about 3–4x the price) for genuinely hard tasks, or any `deepseek-*` id. Muse engine: `spark`, `ember` (default) or `wonder`, or any `muse-*` id (`muse exec --list-models` shows the catalog). Provider-qualified forms (`deepseek:pro`, `muse:wonder`) work too; a model from another engine is rejected. `effort` defaults to max (tiers `none`…`ultra`, mapped to the nearest engine equivalent where the engine takes one — gemini, zcode, kimi, opencode and minimax take no effort flag in their specs, so the tier simply does not reach them); use `low` for mechanical edits.

### Per-task engines and mixed runs

- `tasks[].engine` sets that task's engine. The run-level `engine` (or `DS_WORKERS_ENGINE`, or the plugin default) is **only the default**: a task without `engine` inherits it, a task with one overrides it. Mixing engines in one run is supported — e.g. the hard core on `pro`, mechanical edits on a cheap `codex` model.
- A second wave (`dispatch` with the same `runId`, `base: "integration"`) may add tasks on **other** engines; there is no longer a fixed engine per run.
- Before dispatching anything, call the `engines` tool to see what this machine has (binary present? path? key env set?). Dispatching to a missing binary fails that task; choosing among present engines is your job.

### Custom engines

Register more engines without code via `DS_WORKERS_CUSTOM_ENGINES`: a JSON array of engine specs inline, or a path to a `.json` file holding an array (or one spec). A generic CLI spec looks like:

```json
[{
  "id": "mycli",
  "label": "My CLI",
  "kind": "generic",
  "eventFormat": "plain",
  "promptDelivery": "prompt-arg",
  "promptFlag": "-p",
  "bin": "mycli",
  "binEnv": "DS_WORKERS_MYCLI",
  "cwdFlag": "--cwd",
  "modelFlag": "-m",
  "jsonFlag": "--json",
  "notes": "What this CLI is and any quirks."
}]
```

For a provider with an Anthropic-compatible endpoint, use the `claude-api` shape instead: `kind: "claude-api"`, `eventFormat: "claude"`, `promptDelivery: "stdin"`, `bin` usually `"claude"`, plus `defaultBaseUrl` (and optionally `baseUrlEnv` to override it), `keyEnvs` / `keyLabel` for the provider key, and `defaultModel` / `modelAliases` — the same fields the built-in `minimax` engine uses.

Id rules: `^[a-z][a-z0-9_-]{0,39}$` (lowercase letter first, then lowercase letters, digits, `-` or `_`; max 40 chars), unique within your list, and it must **not collide with a built-in** (`dsh`, `claude`, `muse`, `codex`, `gemini`, `opencode`, `zcode`, `kimi`, `minimax`). `kind` must be `"generic"` or `"claude-api"`, `promptDelivery` one of `stdin` / `arg` / `prompt-arg` / `prompt-file` (`prompt-arg` needs a `promptFlag`), and `label` and `bin` are required. An invalid entry is rejected with an error naming the entry, before any worker starts. Only flags you are confident about should be set — unknown capabilities are omitted rather than guessed, because a wrong flag kills a headless worker.

### Nested dispatch

Workers on the `claude`, `claude-api` (including `minimax` and custom claude-api engines) and `codex` engines may receive the harness tools themselves and dispatch their own sub-workers — orchestration is symmetric: any host can orchestrate, and any of them can also be a worker. The nesting depth is guarded by environment: `DS_WORKERS_DEPTH` carries the current depth, `DS_WORKERS_MAX_DEPTH` bounds it (default 3), and `DS_WORKERS_NESTED=off` opts out entirely (no harness tools are injected into workers). Advise workers accordingly, and hold yourself to the same rule: **dispatch sub-workers only when a sub-part itself splits 3 or more ways** — the same test as §1. Nesting multiplies cost and latency fast.

### Confinement

Workers may write only inside their worktree.
- **dsh engine**: DSH's workspace-write sandbox enforces this for every file tool and shell command. Writes elsewhere fail, and so do tool caches outside the worktree. If a build needs them, share them with `link` or point the cache into the worktree through `context` instructions.
- **claude engine**: workers can run the allowed shell commands: git read commands, common build and test tools, and file helpers. Anything else is denied without a prompt. Add rules with `allowedTools`, for example `["Bash(docker compose *)"]`.
- **muse engine**: `muse exec` headless with its sandbox on, approvals disabled, and tools gated to the worktree (`--disable-approval`); web tools and delegation are disabled, and some sandbox-blocked checks (paths/network) may need the same workarounds as the dsh engine. Muse workers need no DeepSeek key — they use the machine's Muse sign-in — but their prompts and code go to Meta, not DeepSeek.
- **Generic engines** (`codex`, `gemini`, `opencode`, `zcode`, `kimi`): launched headless from their spec in `server/engines.ts`, with the prompt delivered per `promptDelivery` (arg, `-p`, stdin or file). Their own sandbox/approval flags come from the spec's `sandboxOnArgs` / `sandboxOffArgs` (e.g. codex `-s workspace-write` vs `-s danger-full-access`, gemini `--approval-mode auto_edit` vs `yolo`, zcode `--mode edit`). Do not assume a confinement mechanism the spec does not state — check `Outside the task's scope` in every result (§5).
- **claude-api engines** (`minimax`, custom): the Claude Code binary against the provider's endpoint with the provider key in its env; confinement follows the claude binary's gating as wired by the harness.

Use `permissionMode: "bypassPermissions"` (no confinement) only when the user explicitly agrees.

The engine sandbox is adjustable separately from approvals: `sandbox: "on" | "off"` at run level or per task (or `DS_WORKERS_SANDBOX=off` globally, or the 沙箱 column in the worker panel for the next launch/retry). Default follows the permission mode. `"off"` maps to muse `--disable-sandbox` (approvals stay off, work stays gated to the worktree), dsh `danger-full-access`, claude `bypassPermissions`, and for generic engines to their spec's `sandboxOffArgs` (codex `-s danger-full-access`, gemini `--approval-mode yolo`). Reach for it when a worker demonstrably cannot do its job inside the sandbox — on Windows the Muse shell sandbox can fail to start, leaving muse workers unable to run any shell command; dispatch or `retry` with `sandbox: "off"` fixes that without giving up approval gating. Like `bypassPermissions`, only with the user's agreement.

## 4. While the workers run, keep working

Don't sit idle. Do your own part in files no worker owns: the integration glue, docs, the shared files you kept. Then call `wait` with `mode: "any"`, so you can review each task as it finishes while the others keep going. `wait` blocks for up to `timeoutSec` (default 240 s). Calling it again is fine; it is not polling.

## 5. Review every result

Call `result` for the finished tasks and check:
- the worker's report (assumptions, anything left undone),
- the check result: a failed `verify` marks the task failed,
- `Outside the task's scope` files: possible collisions with other tasks (and, for engines whose confinement the spec does not state, possible escapes from the worktree),
- the diff itself. Read it like a code review. Don't trust "all tests pass" claims you haven't seen, whatever the engine.

If something is wrong, call `retry` with concrete feedback ("`median` mutates its input; sort a copy", not "fix bugs"). Retry resumes the same worker conversation in the same worktree, so it is cheap, and a failed check's output is attached automatically. Use a stronger tier on a retry the default could not solve (`model: "pro"` for DeepSeek engines, `model: "wonder"` for muse, a higher `effort` tier where the engine takes one, or a stronger pass-through model id for the generic engines). If a task is hopeless, cancel it and do that part yourself.

## 6. Integrate, then land

1. Call `integrate` (default: every done task not yet merged). It merges the task branches in its own integration worktree and runs `verify` on the combined result.
   - On a CONFLICT, edit the listed files in the integration worktree path it gives you (remove the markers), then call `integrate` again with `continue: true`. Or use `abort: true`, then `dispatch` the task again under a new id with `runId` and `base: "integration"`, so it starts from the merged code.
   - If the combined check fails, fix it in the integration worktree and call `integrate` with `taskIds: []` to re-run the check, or retry the task at fault.
2. Call `land`. It applies the integration result to the user's working tree as **uncommitted** changes. Files you edited meanwhile are three-way merged, and any conflicts are listed. Use `dryRun: true` first if you changed a lot since dispatch.
3. Run the project's tests in the real working tree yourself, then show the user what changed. Commit only if the user wants it.
4. Call `cleanup` to remove the worktrees and `dsh/*` branches. Logs stay in `~/.deepseek-harness/runs/<run>`.

A second wave that builds on the first: call `dispatch` with `runId` and `base: "integration"`, then integrate and land again. Land only applies what is new since the last land. The second wave may use other engines than the first (see "Per-task engines").

## 7. Report honestly

Tell the user:
- which tasks ran, and on which engines/models,
- the wall time against total worker time (the `wait` table shows the ratio),
- what you fixed or redid yourself,
- what is landed but uncommitted,
- anything not verified.

If some tasks failed and you did them yourself, say so.
