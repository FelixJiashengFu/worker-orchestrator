//! Pure scheduling over a snapshot. The host must mark all selected workers
//! preparing before computing another plan for the same run.
use crate::workflow::{Assessment, Mode, Signals, normalized_path};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

mod dispatch;
mod snapshots;

const MAX_TASKS: usize = 1024;
const JS_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Default, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Scheduling {
    #[default]
    Critical,
    Balanced,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    #[serde(default)]
    workflow: Mode,
    #[serde(default)]
    timeline: bool,
    #[serde(default)]
    scheduling: Scheduling,
    tasks: Vec<Task>,
    max_parallel: usize,
    #[serde(default)]
    engine_limits: HashMap<String, usize>,
    max_tokens: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    #[serde(flatten)]
    signals: Signals,
    id: String,
    role: Option<String>,
    #[serde(default)]
    state: State,
    #[serde(default)]
    engine: String,
    #[serde(default)]
    depends_on: Vec<String>,
    attempt: Option<u32>,
    head_sha: Option<String>,
    #[serde(default)]
    pins: Value,
    revision: Option<u32>,
    input_revisions: Option<Vec<u32>>,
    #[serde(default)]
    priority: u8,
    #[serde(default = "unit_weight")]
    weight: u32,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    tokens: u64,
}

fn unit_weight() -> u32 {
    1
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum State {
    #[default]
    Queued,
    Preparing,
    Running,
    Finishing,
    Done,
    Failed,
    Timeout,
    Interrupted,
    Cancelled,
    Blocked,
}

fn valid_id(id: &str) -> bool {
    (1..=40).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

impl Request {
    fn simulate(&self) -> bool {
        self.timeline || self.scheduling == Scheduling::Balanced
    }

    fn validate(&self) -> Result<u64, String> {
        if !(1..=MAX_TASKS).contains(&self.tasks.len()) {
            return Err(format!("tasks must contain 1..={MAX_TASKS} entries"));
        }
        if !(1..=MAX_TASKS).contains(&self.max_parallel) {
            return Err(format!("maxParallel must be 1..={MAX_TASKS}"));
        }
        for (engine, limit) in &self.engine_limits {
            if !valid_id(engine) || !(1..=MAX_TASKS).contains(limit) {
                return Err(format!(
                    "engineLimits requires valid engine ids and limits in 1..={MAX_TASKS}"
                ));
            }
        }
        if self
            .max_tokens
            .is_some_and(|n| !(1..=JS_SAFE_INTEGER).contains(&n))
        {
            return Err("maxTokens must be a positive safe integer".into());
        }
        let mut ids = HashSet::new();
        let mut used = 0;
        for task in &self.tasks {
            if !valid_id(&task.id) {
                return Err(format!("Bad task id {}", task.id));
            }
            if task.id.eq_ignore_ascii_case("integration") {
                return Err(
                    "The task id integration is reserved for the integration branch".into(),
                );
            }
            match task.role.as_deref() {
                Some("review") if task.depends_on.is_empty() => {
                    return Err(format!(
                        "Review task {} requires at least one direct dependency in dependsOn",
                        task.id
                    ));
                }
                None | Some("implement" | "research" | "review" | "synthesize") => {}
                Some(other) => return Err(format!("Unknown role {other} for {}", task.id)),
            }
            if !ids.insert(task.id.to_ascii_lowercase()) {
                return Err(format!("Duplicate task id {} (case insensitive)", task.id));
            }
            if task.priority > 100 {
                return Err(format!("{} priority must be in 0..=100", task.id));
            }
            if !(1..=1_000_000).contains(&task.weight) {
                return Err(format!("{} weight must be in 1..=1000000", task.id));
            }
            if task.tokens > JS_SAFE_INTEGER - used {
                return Err("Total tokens exceeds the safe integer range".into());
            }
            used += task.tokens;
        }
        Ok(used)
    }
}

struct Graph {
    parents: Vec<Vec<usize>>,
    children: Vec<Vec<usize>>,
    waves: Vec<Vec<usize>>,
}

struct Ranks {
    cost: Vec<u32>,
    path: Vec<usize>,
}

impl Graph {
    fn build(tasks: &[Task]) -> Result<Self, String> {
        let n = tasks.len();
        let by_id: HashMap<_, _> = tasks.iter().enumerate().map(|(i, t)| (&t.id, i)).collect();
        let mut children = vec![vec![]; n];
        let mut parents = vec![vec![]; n];
        for (i, t) in tasks.iter().enumerate() {
            let mut seen = HashSet::new();
            for dep in &t.depends_on {
                if !seen.insert(dep) {
                    return Err(format!("Duplicate dependency {dep} in {}", t.id));
                }
                let &p = by_id
                    .get(dep)
                    .ok_or_else(|| format!("{} depends on unknown task {dep}", t.id))?;
                parents[i].push(p);
                children[p].push(i);
            }
        }

        // Kahn's algorithm in layers. These describe the full dependency
        // graph; a slow sibling never delays a worker with satisfied inputs.
        let mut remaining: Vec<_> = parents.iter().map(Vec::len).collect();
        let mut frontier: Vec<_> = (0..n).filter(|&i| remaining[i] == 0).collect();
        let mut waves = vec![];
        while !frontier.is_empty() {
            let mut next = vec![];
            for &i in &frontier {
                for &child in &children[i] {
                    remaining[child] -= 1;
                    if remaining[child] == 0 {
                        next.push(child);
                    }
                }
            }
            waves.push(frontier);
            next.sort_unstable();
            frontier = next;
        }
        // Follow unscheduled prerequisites to recover a concrete loop.
        // The leftover vertices may also contain innocent downstream tasks.
        if let Some(mut current) = remaining.iter().position(|&r| r != 0) {
            let mut position = vec![None; n];
            let mut path = vec![];
            loop {
                if let Some(start) = position[current] {
                    path.push(tasks[current].id.as_str());
                    return Err(format!("Dependency cycle: {}", path[start..].join(" -> ")));
                }
                position[current] = Some(path.len());
                path.push(tasks[current].id.as_str());
                current = *parents[current]
                    .iter()
                    .find(|&&p| remaining[p] != 0)
                    .ok_or("Invalid dependency graph")?;
            }
        }

        Ok(Self {
            parents,
            children,
            waves,
        })
    }

    // A zero weight cuts the path at completed or unreachable work. The
    // longest possible sum is 1024 * 1_000_000, exact in Rust and JS.
    fn ranks(&self, mut cost: Vec<u32>, follows: impl Fn(usize) -> bool) -> Ranks {
        let n = cost.len();
        let mut successor = vec![None; n];
        for &i in self.waves.iter().flatten().rev() {
            if cost[i] == 0 {
                continue;
            }
            // Children are in input order. Keep the first on equal cost.
            let mut tail = 0;
            for &child in &self.children[i] {
                if cost[child] > tail && follows(child) {
                    tail = cost[child];
                    successor[i] = Some(child);
                }
            }
            cost[i] += tail;
        }
        let first = (0..n)
            .filter(|&i| cost[i] != 0)
            .min_by_key(|&i| Reverse(cost[i]));
        let path = std::iter::successors(first, |&i| successor[i]).collect();
        Ranks { cost, path }
    }
}

// Use literal prefixes up to the first wildcard, conservatively folding
// case for worktrees on case-insensitive volumes. At most 1024 tasks means
// even a fully overlapping plan needs just 128 KiB for its conflict index.
#[derive(Clone, Copy, Default)]
struct Writers([u64; MAX_TASKS.div_ceil(64)]);

impl Writers {
    fn insert(&mut self, i: usize) {
        self.0[i / 64] |= 1 << (i % 64);
    }

    fn contains(&self, i: usize) -> bool {
        self.0[i / 64] & (1 << (i % 64)) != 0
    }

    fn include(&mut self, other: &Self) {
        for (bits, more) in self.0.iter_mut().zip(&other.0) {
            *bits |= more;
        }
    }
}

struct Overlaps {
    // Each entry points from a narrower scope to all scopes that cover it.
    covered_by: Vec<Writers>,
    warnings: Vec<String>,
}

impl Overlaps {
    fn conflicts(&self, i: usize, j: usize) -> bool {
        self.covered_by[i].contains(j) || self.covered_by[j].contains(i)
    }
}

fn writer(t: &Task) -> bool {
    !matches!(t.role.as_deref(), Some("research" | "review"))
}
fn normalize_prefix(file: &str) -> (String, bool) {
    let normalized = normalized_path(file).to_lowercase();
    let wildcard = normalized.find(['*', '?']);
    let prefix = normalized[..wildcard.unwrap_or(normalized.len())].to_owned();
    // "." and "./" name the whole repository.
    let whole = normalized.is_empty();
    (prefix, whole || wildcard.is_some())
}
fn overlaps(tasks: &[Task]) -> Overlaps {
    let mut entries = Vec::new();
    for (i, t) in tasks.iter().enumerate() {
        if !writer(t) {
            continue;
        }
        for file in &t.files {
            let (prefix, is_wild) = normalize_prefix(file);
            entries.push((prefix, is_wild, i));
        }
    }
    entries.sort_unstable();
    entries.dedup();
    // Sorted prefixes form a tree. Keep just the open ancestor path. A glob
    // covers every descendant, a literal covers only the next '/' subtree.
    struct Scope<'a> {
        prefix: &'a str,
        anywhere: Writers,
        directory: Writers,
    }
    let mut stack: Vec<Scope> = Vec::new();
    let mut covered_by = vec![Writers::default(); tasks.len()];
    for group in entries.chunk_by(|a, b| a.0 == b.0) {
        let prefix = group[0].0.as_str();
        while stack.last().is_some_and(|s| !prefix.starts_with(s.prefix)) {
            stack.pop();
        }
        let mut anywhere = Writers::default();
        let mut directory = Writers::default();
        if let Some(parent) = stack.last() {
            anywhere = parent.anywhere;
            if prefix[parent.prefix.len()..].starts_with('/') {
                anywhere.include(&parent.directory);
            }
        }
        for &(_, wildcard, i) in group {
            if wildcard {
                anywhere.insert(i);
            } else {
                directory.insert(i);
            }
        }
        let mut all = anywhere;
        all.include(&directory);
        for &(_, _, i) in group {
            covered_by[i].include(&all);
        }
        stack.push(Scope {
            prefix,
            anywhere,
            directory,
        });
    }

    // Only diagnostics are truncated. Never fabricate scheduling conflicts
    // because another directory has many owners.
    let mut warnings = Vec::new();
    'rows: for (i, row) in covered_by.iter().enumerate() {
        for (word, &bits) in row.0.iter().enumerate() {
            let mut bits = bits;
            while bits != 0 {
                let j = word * 64 + bits.trailing_zeros() as usize;
                bits &= bits - 1;
                if i == j || (i > j && covered_by[j].contains(i)) {
                    continue;
                }
                if warnings.len() == 32 {
                    warnings.push("Additional file overlaps omitted.".into());
                    break 'rows;
                }
                warnings.push(format!(
                    "Possible file overlap: {} and {}. Check ownership or order the edits.",
                    tasks[i].id, tasks[j].id
                ));
            }
        }
    }
    Overlaps {
        covered_by,
        warnings,
    }
}

pub fn plan(input: Value) -> Result<Value, String> {
    if !input.is_object()
        || input["tasks"]
            .as_array()
            .is_some_and(|tasks| tasks.iter().any(|t| !t.is_object()))
    {
        return Err("A plan must be an object containing task objects".into());
    }
    let study = crate::compose::inspect_study(&input)?;
    let request: Request =
        serde_json::from_value(input).map_err(|e| format!("Invalid plan: {e}"))?;
    let used = request.validate()?;
    let tasks = &request.tasks;
    let graph = Graph::build(tasks)?;
    let overlaps = overlaps(tasks);
    let mut assessment = Assessment::default();
    for t in tasks {
        assessment.inspect(&t.signals, &t.files, writer(t))?;
    }
    if !overlaps.warnings.is_empty() {
        assessment.reasons.insert("shared".into());
    }
    let exhausted = request.max_tokens.is_some_and(|limit| used >= limit);

    let mut failed = vec![false; tasks.len()];
    let mut pending = vec![0; tasks.len()];
    let mut weights = vec![0; tasks.len()];
    let mut blocked = vec![];
    let mut stale = vec![];
    let mut waiting = vec![];
    let mut ranked = vec![];
    // Visit prerequisites first, so even a multi-hop dependency failure
    // reaches all queued descendants without running another worker.
    for &i in graph.waves.iter().flatten() {
        let t = &tasks[i];
        match t.state {
            State::Preparing | State::Running | State::Finishing => {
                weights[i] = t.weight;
            }
            State::Done => {
                // A stale result is still a completed attempt. Only its
                // consumers are blocked until the result is refreshed.
                if let Some(reason) = t.stale_reason(&graph.parents[i], tasks, &failed) {
                    failed[i] = true;
                    stale.push(json!({"id":t.id, "reason":reason}));
                }
            }
            State::Queued => {
                let deps = &graph.parents[i];
                let reason = if exhausted {
                    Some(format!("maxTokens reached ({used} tokens reported)"))
                } else {
                    deps.iter().find(|&&d| failed[d]).map(|&d| {
                        let parent = &tasks[d];
                        if parent.state == State::Done {
                            format!(
                                "Dependency {} is stale. Refresh it before retrying.",
                                parent.id
                            )
                        } else {
                            format!("Dependency {} failed or was blocked", parent.id)
                        }
                    })
                };
                if let Some(reason) = reason {
                    failed[i] = true;
                    blocked.push(json!({"id":t.id,"reason":reason}));
                } else {
                    weights[i] = t.weight;
                    let mut unfinished = deps.iter().filter(|&&d| tasks[d].state != State::Done);
                    if let Some(&d) = unfinished.next() {
                        waiting.push(
                            json!({"id":t.id,"reason":format!("Waiting for {}",tasks[d].id)}),
                        );
                        if !request.simulate() {
                            continue;
                        }
                        pending[i] = 1 + unfinished.count();
                    }
                    ranked.push(i);
                }
            }
            _ => failed[i] = true,
        }
    }

    // Preserve the historical full-graph, unit-cost criticalPath. Only
    // feasible remaining work influences this snapshot's dispatch order.
    let full = tasks
        .iter()
        .any(|t| t.weight != 1 || t.state != State::Queued)
        .then(|| graph.ranks(vec![1; tasks.len()], |_| true));
    // Active intervals start at zero, even on a recovered snapshot where
    // their parents are also active. Count only edges into pending work.
    let live = graph.ranks(weights, |i| tasks[i].state == State::Queued);
    let critical = full.as_ref().unwrap_or(&live);
    let selected = dispatch::allocate(&request, &graph, &overlaps, ranked, &live.cost, pending);
    waiting.extend(selected.waiting);
    let ids = |indices: &[usize]| indices.iter().map(|&i| &tasks[i].id).collect::<Vec<_>>();
    let waves: Vec<_> = graph.waves.iter().map(|wave| ids(wave)).collect();
    let mut result = json!({
        "waves":waves, "criticalPath":ids(&critical.path),
        "remainingPath":ids(&live.path), "remainingWeight":live.path.first().map_or(0, |&i|live.cost[i]),
        "start":selected.start, "blocked":blocked, "waiting":waiting, "stale":stale,
        "warnings":overlaps.warnings, "usedTokens":used,"risk":assessment.report(request.workflow)
    });
    if let Some(optimization) = selected.optimization {
        result["optimization"] = optimization;
    }
    if let Some(timeline) = selected.timeline {
        result["timeline"] = timeline;
    }
    if let Some(study) = study {
        result["study"] = study;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(tasks: Value) -> Result<Value, String> {
        plan(json!({"tasks": tasks, "maxParallel": 2}))
    }

    #[test]
    fn schedules_fanout_fanin_without_a_wave_barrier() {
        let output = schedule(json!([
            {"id":"summary","dependsOn":["code","review"]},
            {"id":"independent","state":"running"},
            {"id":"code","dependsOn":["spec"],"state":"done"},
            {"id":"review","dependsOn":["spec"]},
            {"id":"spec","state":"done"}
        ]))
        .unwrap();
        assert_eq!(
            output["waves"],
            json!([["independent", "spec"], ["code", "review"], ["summary"]])
        );
        assert_eq!(output["criticalPath"], json!(["spec", "code", "summary"]));
        assert_eq!(output["start"], json!(["review"]));
        assert_eq!(output["waiting"][0]["id"], "summary");
    }

    #[test]
    fn explicit_priority_then_longest_chain_then_input_order() {
        let output = plan(json!({"maxParallel":4,"tasks":[
            {"id":"z"},{"id":"a"},{"id":"root"},{"id":"leaf","dependsOn":["root"]},
            {"id":"urgent","priority":100}
        ]}))
        .unwrap();
        assert_eq!(output["start"], json!(["urgent", "root", "z", "a"]));
    }

    #[test]
    fn accounts_for_busy_workers_and_new_starts_on_each_engine() {
        let output = plan(
            json!({"maxParallel":5,"engineLimits":{"muse":1,"dsh":2},"tasks":[
                {"id":"one","state":"preparing","engine":"muse"},
                {"id":"two","state":"finishing","engine":"dsh"},
                {"id":"three","state":"running","engine":"claude"},
                {"id":"four","engine":"muse"},
                {"id":"five","engine":"dsh"},
                {"id":"six","engine":"dsh"},
                {"id":"seven","engine":"codex"},
                {"id":"eight","engine":"custom"}
            ]}),
        )
        .unwrap();
        assert_eq!(output["start"], json!(["five", "seven"]));
        assert_eq!(output["waiting"].as_array().unwrap().len(), 3);
        assert_eq!(output["blocked"], json!([]));
    }

    #[test]
    fn failure_propagates_through_fanin_even_with_other_active_parents() {
        for state in ["failed", "timeout", "cancelled", "interrupted", "blocked"] {
            let output = schedule(json!([
                {"id":"last","dependsOn":["mid"]},{"id":"free"},
                {"id":"mid","dependsOn":["pending","first"]},
                {"id":"pending","state":"running"},{"id":"first","state":state}
            ]))
            .unwrap();
            assert_eq!(output["start"], json!(["free"]));
            assert_eq!(output["blocked"][0]["id"], "mid");
            assert_eq!(output["blocked"][1]["id"], "last");
            assert_eq!(output["waiting"], json!([]));
        }
    }

    #[test]
    fn token_limit_includes_prior_attempts_and_active_workers() {
        for (limit, expected) in [(10, json!(["ready"])), (9, json!([])), (8, json!([]))] {
            let output = plan(json!({"maxParallel":2,"maxTokens":limit,"tasks":[
                {"id":"done","state":"done","tokens":4},
                {"id":"active","state":"running","tokens":3},
                {"id":"ready","tokens":2}
            ]}))
            .unwrap();
            assert_eq!(output["usedTokens"], 9);
            assert_eq!(output["start"], expected);
            if limit <= 9 {
                assert_eq!(output["blocked"][0]["id"], "ready");
                assert!(
                    output["blocked"][0]["reason"]
                        .as_str()
                        .unwrap()
                        .contains("maxTokens")
                );
            }
        }
    }

    #[test]
    fn rejects_invalid_tasks_and_graphs() {
        for (tasks, reason) in [
            (json!([]), "tasks"),
            (json!([{}]), "id"),
            (json!([{"id":"../x"}]), "id"),
            (json!([{"id":"x"},{"id":"X"}]), "Duplicate"),
            (json!([{"id":"x"},{"id":"x"}]), "Duplicate"),
            (json!([{"id":"x","dependsOn":["unknown"]}]), "unknown"),
            (json!([{"id":"x","dependsOn":["x"]}]), "cycle"),
            (
                json!([{"id":"x"},{"id":"y","dependsOn":["x","x"]}]),
                "Duplicate",
            ),
            (
                json!([{"id":"a","dependsOn":["b"]},{"id":"b","dependsOn":["c"]},{"id":"c","dependsOn":["a"]}]),
                "cycle",
            ),
            (json!([{"id":"x","state":"typo"}]), "typo"),
            (json!([{"id":"x","priority":101}]), "priority"),
            (
                json!([{"id":"x","tokens":9007199254740991u64},{"id":"y","tokens":1}]),
                "tokens",
            ),
        ] {
            let message = schedule(tasks).unwrap_err();
            assert!(message.contains(reason), "{message}");
        }
    }

    #[test]
    fn cycle_diagnostic_names_only_the_loop() {
        let error = schedule(json!([
            {"id":"tail","dependsOn":["first"]},
            {"id":"first","dependsOn":["second"]},
            {"id":"second","dependsOn":["first"]}
        ]))
        .unwrap_err();
        assert!(error.contains("first -> second -> first"));
        assert!(!error.contains("tail"));
    }

    #[test]
    fn long_reverse_chain_uses_iterative_traversal() {
        let chain: Vec<_> = (0..MAX_TASKS)
            .rev()
            .map(|i| {
                let deps: Vec<_> = i
                    .checked_sub(1)
                    .map(|p| p.to_string())
                    .into_iter()
                    .collect();
                json!({"id":i.to_string(),"dependsOn":deps})
            })
            .collect();
        let output = schedule(Value::Array(chain)).unwrap();
        assert_eq!(output["criticalPath"].as_array().unwrap().len(), MAX_TASKS);
        assert_eq!(output["start"], json!(["0"]));
    }

    #[test]
    fn reserves_integration_and_validates_review_dependencies() {
        for (task, reason) in [
            (json!({"id":"Integration"}), "reserved"),
            (json!({"id":"ok","role":"typo"}), "role"),
            (json!({"id":"r","role":"review"}), "dependsOn"),
        ] {
            let message = schedule(json!([task])).unwrap_err();
            assert!(message.contains(reason), "{message}");
        }
        let plan = schedule(json!([
            {"id":"study","role":"research"},
            {"id":"code","role":"implement","dependsOn":["study"]},
            {"id":"review","role":"review","dependsOn":["code"]},
            {"id":"combine","role":"synthesize","dependsOn":["review"]}
        ]))
        .unwrap();
        assert_eq!(plan["start"], json!(["study"]));
    }

    #[test]
    fn malformed_json_values_return_errors() {
        for input in [
            Value::Null,
            json!([]),
            json!(true),
            json!({}),
            json!({"tasks":[null],"maxParallel":1}),
            json!({"tasks":[{"id":""}],"maxParallel":1}),
        ] {
            assert!(plan(input).is_err());
        }
    }

    #[test]
    fn rejects_unbounded_and_non_integral_limits() {
        for mut input in [
            json!({"maxParallel":0}),
            json!({"maxParallel":1025}),
            json!({"maxParallel":1.25}),
            json!({"maxParallel":1,"maxTokens":0}),
            json!({"maxParallel":1,"maxTokens":-5}),
            json!({"maxParallel":1,"engineLimits":{"muse":0}}),
            json!({"maxParallel":1,"engineLimits":{"muse":1025}}),
        ] {
            input["tasks"] = json!([{"id":"a"}]);
            assert!(plan(input).is_err());
        }
    }

    #[test]
    fn overlap_is_advisory_and_respects_folder_boundaries() {
        let output = plan(json!({"workflow":"advisory","maxParallel":2,"tasks":[
            {"id":"api","files":["./src/API/**","lib"]},
            {"id":"tests","files":["src\\api\\tests.ts"]},
            {"id":"lib2","files":["lib2/a.js","src/api2/**"]}
        ]}))
        .unwrap();
        assert_eq!(output["warnings"].as_array().unwrap().len(), 1);
        assert_eq!(output["start"], json!(["api", "tests"]));
    }

    #[test]
    fn overlap_normalizes_repeated_slashes_and_dot_segments() {
        let output = plan(json!({"workflow":"adaptive","maxParallel":2,"tasks":[
            {"id":"a","files":["src//./api/handler.ts"]},
            {"id":"b","files":["src/api/**"]}
        ]}))
        .unwrap();
        assert_eq!(output["start"], json!(["a"]));
        assert_eq!(output["waiting"][0]["id"], "b");
        assert_eq!(output["warnings"].as_array().unwrap().len(), 1);
    }
}
