# Research workbench

[Home](../README.en.md) · [中文](research.md) · [Mathematics details](mathematics.md)

Run `deno task studio --open` in the plugin root (`deno task studio:window` for a standalone window), or call `research` with `{"action":"studio"}`. Add `"open":"window"` or `"open":"browser"` to open it right away. Keep the returned loopback URL private. Its fragment enables project controls. Keep the owning process running. The regular panel also links to a preview and analysis view.

## Study design

Open **研究设计**. Enter a question and optionally a fixed hypothesis. **添加引用** accepts a DOI or an HTTPS link. **检索资料** sends the public query to the selected catalogs only when requested. **导入本地资料** accepts up to 12 UTF-8 files totaling 1 MB. **创建本机研究** creates a new local Git project and records the inputs. Starting workers is a separate confirmation. The private launch ticket expires in 15 minutes and is single-use.

For an offline tool preview, pass [the sample recipe](../examples/research.json) to `compose`, then pass its entire result to `plan`. No model, registry, account or repository is needed to preview. A minimal question-only proposal looks like this.

```json
{
  "pattern": "research",
  "goal": "Design a test for calibration bias at low concentrations.",
  "workers": [{"engine":"codex"},{"engine":"muse"}],
  "lead": {"engine":"codex"},
  "study": {"sources":[],"rounds":0}
}
```

For a manuscript, supply at least one source, 1–3 rounds and one or more reviewers. Omit `hypothesis` for discovery. Use `sources` to normalize and deduplicate records. A source has `kind` (paper, code or dataset), `ref`, and optional `title` and `note`. Each study accepts up to 24 sources and 24 KiB of serialized metadata. Supplied records take priority. Optional public discovery requires `providers` (crossref, datacite or github), a public `query` and `allowNetwork: true`. Inspect warnings, abstracts and licenses. Search results are untrusted metadata.

For a new project, call `research` action `create` with `goal` and optional `sources` and `inputs`. Each input has a filename `name`, `text` and optional `kind`. Use the returned sources in the recipe, then add `repo` and `base` set to the returned head to the composed batch. For an existing Git repository, use `repo:relative/path` records, a fresh `outputDir` and a deliberate base. The default snapshot includes uncommitted edits. Keep `study`, the review edges, file scopes and requested sandboxes intact.

Call `dispatch` only with authorized local engines and permitted data. Worktrees isolate changes. Actual permissions depend on the engine. Providers can receive project contents, including notes. Reported token budgets may be exceeded. No study permits shared links, cloud tasks or setup commands. Only supply a trusted explicit `verify` command if necessary. The host never executes reproduction instructions from result files.

## Paired analysis

Open **数据分析**. Import CSV or paste tab-separated rows. Use `caseId,baseline,method A,method B` as a header, with one to three candidate columns and 1–1000 distinct cases. Choose the unit and direction. Positive improvement favors the candidate. The sample SD is calculated on paired differences, with no SD for one pair. This is a descriptive comparison.

Search case IDs, filter by outcome, or sort by largest improvement or decline. The plot and details share a 12-pair page. The axis covers the whole selected method, so changing pages keeps values comparable. Summaries always include every case. Evidence downloads and study inputs preserve the original row order.

Run `deno task study:demo` to check the [six synthetic pairs](../examples/paired.json). The baseline averages 15000 ms and collaboration averages 12000 ms. Five cases improve and one regresses. Use `research` action `assess` with [this evidence object](../examples/research-evidence.json) as `evidence` to repeat the arithmetic. Partial evidence yields `complete: false`. The standalone computation does not verify experiments or the contents of a repository.

**用于研究设计** binds the table to a new study. An equivalent `study.table` object has `source` (e.g. `S1` for a local dataset), `metric`, `unit` and `direction` (minimize or maximize). Each candidate column corresponds to one round. The host reopens the input from the base Git commit and checks every registered value by case ID. **数学复算** transfers a small table into an editable math question.

## Mathematics

Open **数学研究** for the built-in mathematical subfeature. Node 22.19+ on 22.x or 24+ is required. Member work uses a configured local Codex CLI. `math` action `doctor` checks availability. `create` accepts a `problem` and `preset`. The six modes cover prioritized problems (v2), proofs and lemmas (v3), resident discussion (v4), institute work (v5), selectable research packs (vmu), and a restricted member seat (vmu-member).

Use `list` and `open` with a project `id` to restore a saved project. Each new session starts with zero member turns. `catalog` discovers the exact seat-specific tools. With authorization, use `budget` with `turns` and `confirm: true`, then `start`. Additional turns may immediately fund queued work. Use `step` for VMU, `events` for progress, and `result` for a pending job. Do not repeat the original operation. Use `pause` and `close` to finish a session. External computation defaults to off. Only the host environment can enable `DS_WORKERS_MATH_EXEC=sandbox`.

Use **成果文件** to view individual text artifacts. **加入研究资料** attaches a report or a selected proof to the study form. Through MCP use `files`, `read` and `attach` with an optional file name. A vote, a numerical check, a successful formal check and a proof of the intended statement are distinct kinds of evidence. See [the pinned source record](../server/math-engine/manifest.json) and [license](../server/math-engine/LICENSE.txt).

## Runs and manuscripts

**运行与稿件** shows progress, reviews, measurements and stale inputs. Use `wait` or `result` for worker details and `research` action `status` with `runId` for the study. Correct failed stages with `retry`. Refresh stale descendants in dependency order using `refreshInputs: true`. After fixing the cause, an authorized `resume` with `confirm: true` queues only untouched blocked or interrupted stages.

The study directory holds `protocol.json`, `round-N/results.json`, a nonempty `round-N/raw.txt`, reproduction files and `manuscript.md`. The paper must cite each protocol source and every round, for example `[S1]` and `[R1]`. Identifiers are checked mechanically. Reviewers still need to check the actual claims. Use `research` action `report` only after all reviews pass. Export Markdown, JSON or, for an isolated local study, a ZIP of the reviewed snapshot. Keep private inputs private and review the code before running it. For changes to a repository, integrate all study writers together and complete any required [acceptance checks](workflow.en.md) before previewing a landing.
