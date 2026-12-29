//! Descriptive telemetry and an independent, paired experiment. Never infer a
//! benchmark outcome from a worker's self-report or the number of workers used.
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

// Deliberately project only counters and metadata from run.json. Older versions
// can omit engine, model and checks. Never copy prompts, file names or log text.
#[derive(Deserialize)]
struct Run {
    id: String,
    tasks: Vec<Task>,
    integration: Option<Integration>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Integration {
    conflict: Option<Value>,
    verify_result: Option<Check>,
}

#[derive(Deserialize)]
struct Check {
    ok: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    state: String,
    role: Option<String>,
    engine: Option<String>,
    model: Option<String>,
    #[serde(default)]
    depends_on: Vec<String>,
    attempts: Vec<Attempt>,
    verify_result: Option<Check>,
    #[serde(default)]
    out_of_scope: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    started_at: u64,
    ended_at: Option<u64>,
    usage: Option<Usage>,
    engine: Option<String>,
    requested_model: Option<String>,
    model: Option<String>,
}

#[derive(Deserialize)]
struct Usage {
    input: u64,
    output: u64,
}

fn add(total: &mut u64, amount: u64) -> Result<(), String> {
    *total = total.checked_add(amount).ok_or("counter overflow")?;
    Ok(())
}

fn ratio(sum: u64, count: u64) -> Option<f64> {
    if count == 0 {
        None
    } else {
        Some(sum as f64 / count as f64)
    }
}

pub fn metrics(input: Value) -> Result<Value, String> {
    let run: Run = serde_json::from_value(input).map_err(|e| format!("Invalid run: {e}"))?;
    let mut seen = BTreeSet::new();
    let mut states = BTreeMap::<&str, usize>::new();
    let mut rows = Vec::new();
    let (mut verified, mut failed, mut unchecked, mut outside) = (0, 0, 0, 0);
    let (mut attempts, mut retries, mut with_usage, mut tokens) = (0, 0, 0, 0);
    let (mut first, mut last, mut open, mut worker_ms) = (u64::MAX, 0, 0, 0);
    for task in &run.tasks {
        if task.id.trim().is_empty() || !seen.insert(&task.id) {
            return Err("Expected unique, nonempty task IDs".into());
        }
        *states.entry(&task.state).or_default() += 1;
        let check = task.verify_result.as_ref().map(|c| c.ok);
        match (task.state.as_str(), check) {
            ("done", Some(true)) => verified += 1,
            ("done", None) => unchecked += 1,
            (_, Some(false)) => failed += 1,
            _ => {}
        }
        outside += usize::from(!task.out_of_scope.is_empty());
        attempts += task.attempts.len();
        retries += task.attempts.len().saturating_sub(1);
        let mut task_tokens = 0;
        let mut task_ms = 0;
        let mut task_with_usage = 0;
        let mut history = Vec::new();
        for a in &task.attempts {
            let elapsed = if let Some(end) = a.ended_at {
                let dt = end
                    .checked_sub(a.started_at)
                    .ok_or("endedAt before startedAt")?;
                add(&mut task_ms, dt)?;
                first = first.min(a.started_at);
                last = last.max(end);
                Some(dt)
            } else {
                open += 1;
                None
            };
            // Some adapters emit zeroes when providers omit telemetry.
            let reported = if let Some(u) = a.usage.as_ref().filter(|u| u.input > 0 || u.output > 0)
            {
                task_with_usage += 1;
                let count = u
                    .input
                    .checked_add(u.output)
                    .ok_or("token counter overflow")?;
                add(&mut task_tokens, count)?;
                Some(count)
            } else {
                None
            };
            history.push(json!({
                "engine":a.engine,"requestedModel":a.requested_model,"reportedModel":a.model,
                "workerMs":elapsed,"reportedTokens":reported,
            }));
        }
        add(&mut worker_ms, task_ms)?;
        add(&mut tokens, task_tokens)?;
        with_usage += task_with_usage;
        rows.push(json!({
            "id":task.id,"state":task.state,"role":task.role,"dependsOn":task.depends_on,
            "engine":task.engine,"configuredModel":task.model,"history":history,
            "lastReportedModel":task.attempts.last().and_then(|a| a.model.as_ref()),
            "check":check,"outOfScope":task.out_of_scope.len(),
            "attempts":task.attempts.len(),"attemptsWithUsage":task_with_usage,
            "reportedTokens":(task_with_usage>0).then_some(task_tokens),"workerMs":task_ms,
        }));
    }
    let span = last.checked_sub(first);
    let mut warnings = Vec::new();
    if unchecked > 0 {
        warnings.push("Some done tasks lack checks. Verify the combined changes independently.");
    }
    if outside > 0 {
        warnings.push("Inspect out-of-scope changes before integrating.");
    }
    if with_usage < attempts {
        warnings.push("Missing or zero token counters. Reported totals are partial.");
    }
    if open > 0 {
        warnings.push("Timing excludes attempts without an end timestamp.");
    }
    let integration = run.integration.as_ref();
    if integration.is_some_and(|i| i.conflict.is_some()) {
        warnings.push("Integration has a conflict. Resolve and verify again.");
    }
    let check = integration
        .filter(|i| i.conflict.is_none())
        .and_then(|i| i.verify_result.as_ref())
        .map(|c| c.ok);
    Ok(json!({
        "runId":run.id,"taskCount":rows.len(),"states":states,
        "verifiedPassed":verified,"checkFailed":failed,"doneUnchecked":unchecked,
        "tasksOutsideScope":outside,"integrationCheck":check,
        "attempts":attempts,"openAttempts":open,"retries":retries,"attemptsWithUsage":with_usage,
        "reportedTokens":(with_usage>0).then_some(tokens),
        "workerMs":worker_ms,"workerSpanMs":span,
        "meanConcurrency":span.and_then(|ms| ratio(worker_ms, ms)),
        "tasks":rows,"warnings":warnings,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Experiment {
    baseline: Vec<Observation>,
    collaboration: Vec<Observation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Observation {
    case_id: String,
    passed: bool,
    wall_ms: Option<u64>,
    tokens: Option<u64>,
    retries: Option<u64>,
}

fn index(arm: &[Observation]) -> Result<BTreeMap<&str, &Observation>, String> {
    let mut by_id = BTreeMap::new();
    for row in arm {
        let id = row.case_id.as_str();
        if id.is_empty() || id.trim() != id || by_id.insert(id, row).is_some() {
            return Err(
                "Each arm needs unique, nonempty caseId values without outer spaces".into(),
            );
        }
    }
    Ok(by_id)
}

#[derive(Default)]
struct Cost {
    pairs: u64,
    baseline: u64,
    collaboration: u64,
    base_passes: u64,
    team_passes: u64,
}

impl Cost {
    fn record(
        &mut self,
        a: &Observation,
        b: &Observation,
        field: fn(&Observation) -> Option<u64>,
    ) -> Result<(), String> {
        if let (Some(x), Some(y)) = (field(a), field(b)) {
            self.pairs += 1;
            add(&mut self.baseline, x)?;
            add(&mut self.collaboration, y)?;
            self.base_passes += u64::from(a.passed);
            self.team_passes += u64::from(b.passed);
        }
        Ok(())
    }

    fn summary(&self) -> Value {
        json!({
            "pairs":self.pairs,
            "baselineMean":ratio(self.baseline,self.pairs),
            "collaborationMean":ratio(self.collaboration,self.pairs),
            "meanDelta":(self.pairs > 0).then(|| (self.collaboration as i128 - self.baseline as i128) as f64 / self.pairs as f64),
            "baselinePerPass":ratio(self.baseline,self.base_passes),
            "collaborationPerPass":ratio(self.collaboration,self.team_passes)
        })
    }
}

// Binomial CDF via adjacent mass ratios, normalizing at the mode so large n
// cannot overflow n! or lose the center when P(X=0) underflows. 0 < p < 1.
fn binomial_cdf(k: usize, n: usize, p: f64) -> f64 {
    let mode = (((n + 1) as f64 * p).floor() as usize).min(n);
    let mut total = 1.0;
    let mut lower = if mode <= k { 1.0 } else { 0.0 };
    let odds = p / (1.0 - p);
    let mut weight = 1.0;
    for i in (0..mode).rev() {
        weight *= (i + 1) as f64 / (n - i) as f64 / odds;
        if weight == 0.0 {
            break;
        }
        total += weight;
        if i <= k {
            lower += weight;
        }
    }
    weight = 1.0;
    for i in mode + 1..=n {
        weight *= (n + 1 - i) as f64 / i as f64 * odds;
        if weight == 0.0 {
            break;
        }
        total += weight;
        if i <= k {
            lower += weight;
        }
    }
    lower / total
}

// Invert two exact binomial tails for a 97.5% Clopper-Pearson interval.
// Two intervals (wins and losses) give >=95% simultaneous coverage by
// Bonferroni. See https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm
fn upper(k: usize, n: usize) -> f64 {
    if k == n {
        return 1.0;
    }
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..50 {
        let mid = (lo + hi) * 0.5;
        if binomial_cdf(k, n, mid) > 0.0125 {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    hi
}

pub fn compare(input: Value) -> Result<Value, String> {
    let data: Experiment =
        serde_json::from_value(input).map_err(|e| format!("Invalid experiment: {e}"))?;
    let baseline = index(&data.baseline)?;
    let team = index(&data.collaboration)?;
    let n = baseline.len();
    if n == 0 || !baseline.keys().eq(team.keys()) {
        return Err("Both arms must cover exactly the same nonempty set of case IDs".into());
    }
    let (mut wins, mut losses, mut both) = (0_usize, 0_usize, 0_usize);
    let (mut wall, mut tokens, mut retries) = (Cost::default(), Cost::default(), Cost::default());
    for (id, a) in baseline {
        let b = team[id];
        match (a.passed, b.passed) {
            (false, true) => wins += 1,
            (true, false) => losses += 1,
            (true, true) => both += 1,
            _ => {}
        }
        wall.record(a, b, |r| r.wall_ms)?;
        tokens.record(a, b, |r| r.tokens)?;
        retries.record(a, b, |r| r.retries)?;
    }

    // https://www.statsmodels.org/stable/generated/statsmodels.stats.contingency_tables.mcnemar.html
    let discordant = wins + losses;
    let p = if wins.abs_diff(losses) <= 1 {
        1.0
    } else {
        2.0 * binomial_cdf(wins.min(losses), discordant, 0.5)
    };
    let low = (1.0 - upper(n - wins, n)) - upper(losses, n);
    let high = upper(wins, n) - (1.0 - upper(n - losses, n));
    let mut warnings = vec![
        "Use independent cases and identical external checks. Model assignments may reflect case difficulty.",
    ];
    if discordant < 6 {
        warnings.push(
            "Fewer than six discordant pairs. Even unanimous wins cannot reach two-sided p < 0.05.",
        );
    }
    if [wall.pairs, tokens.pairs, retries.pairs]
        .iter()
        .any(|&v| v < n as u64)
    {
        warnings.push(
            "Some costs are missing. Each cost summary uses only that metric's complete pairs.",
        );
    }
    if p == 0.0 {
        warnings.push(
            "Exact p value underflowed double precision. Report it as very small, never zero.",
        );
    }
    Ok(json!({
        "pairs":n,"wins":wins,"losses":losses,"bothPassed":both,"bothFailed":n-both-discordant,
        "baselinePassRate":(both+losses) as f64/n as f64,
        "collaborationPassRate":(both+wins) as f64/n as f64,
        "passRateDelta":(wins as f64-losses as f64)/n as f64,
        "passRateDelta95":[low,high],"exactMcNemarP":(p > 0.0).then_some(p),
        "costs":{"wallMs":wall.summary(),"tokens":tokens.summary(),"retries":retries.summary()},
        "warnings":warnings
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metrics_separate_checks_from_completion_and_keep_retries() {
        let report = metrics(json!({
            "id":"abc","repo":"PRIVATE","integration":{"verifyResult":{"ok":false}},
            "tasks":[
                {"id":"a","state":"done","role":"implement","engine":"x","prompt":"PRIVATE",
                 "attempts":[
                    {"startedAt":10,"endedAt":20,"usage":{"input":10,"output":5,"cacheRead":8}},
                    {"startedAt":20,"endedAt":40,"usage":{"input":20,"output":10}}
                 ],"verifyResult":{"ok":true,"tail":"PRIVATE"}},
                {"id":"b","state":"done","dependsOn":["a"],"attempts":[]},
                {"id":"c","state":"failed","attempts":[{"startedAt":10,"endedAt":25}],
                 "verifyResult":{"ok":false},"outOfScope":["PRIVATE"]},
                {"id":"d","state":"failed","verifyResult":{"ok":true},"attempts":[]}
            ]
        }))
        .unwrap();
        assert!(!report.to_string().contains("PRIVATE"));
        assert_eq!(report["runId"], "abc");
        assert_eq!(report["verifiedPassed"], 1);
        assert_eq!(report["doneUnchecked"], 1);
        assert_eq!(report["checkFailed"], 1);
        assert_eq!(report["integrationCheck"], false);
        assert_eq!(report["states"]["failed"], 2);
        assert_eq!(report["attempts"], 3);
        assert_eq!(report["retries"], 1);
        assert_eq!(report["reportedTokens"], 45);
        assert_eq!(report["attemptsWithUsage"], 2);
        assert_eq!(report["workerMs"], 45);
        assert_eq!(report["workerSpanMs"], 30);
        assert_eq!(report["meanConcurrency"], 1.5);
        assert_eq!(report["tasks"][1]["dependsOn"], json!(["a"]));
        assert_eq!(report["tasks"][2]["outOfScope"], 1);
        assert!(report["tasks"][2]["reportedTokens"].is_null());
    }

    #[test]
    fn open_attempts_and_missing_usage_do_not_imply_zero_cost_or_success() {
        let report = metrics(json!({"id":"test",
          "tasks":[{"id":"a","state":"running","attempts":[{"startedAt":42}]}],
          "integration":{"verifyResult":{"ok":true},"conflict":{"taskId":"b"}}
        }))
        .unwrap();
        assert_eq!(report["openAttempts"], 1);
        assert!(report["integrationCheck"].is_null());
        assert!(report["meanConcurrency"].is_null());
        assert!(report["reportedTokens"].is_null());
        assert!(!report["warnings"].as_array().unwrap().is_empty());
    }

    #[test]
    fn invalid_records_are_rejected_without_panics() {
        for attempt in [
            json!({"startedAt":9,"endedAt":4}),
            json!({"startedAt":9,"usage":{"input":u64::MAX,"output":1}}),
        ] {
            assert!(
                metrics(json!({"id":"r","tasks":[
                    {"id":"a","state":"done","attempts":[attempt]}
                ]}))
                .is_err()
            );
        }
    }

    fn trial(pairs: &[(bool, bool)]) -> Value {
        let arm = |baseline: bool| {
            pairs.iter().enumerate()
            .map(|(i,(a,b))| json!({"caseId":i.to_string(),"passed":if baseline {*a} else {*b}}))
            .collect::<Vec<_>>()
        };
        json!({"baseline":arm(true), "collaboration":arm(false)})
    }

    #[test]
    fn paired_costs_exclude_missing_values_but_include_failures() {
        let report = compare(json!({
            "baseline":[
                {"caseId":"alpha","passed":true,"tokens":100,"wallMs":10},
                {"caseId":"beta","passed":false,"tokens":50,"wallMs":20}
            ],
            "collaboration":[
                {"caseId":"beta","passed":true,"tokens":70},
                {"caseId":"alpha","passed":true,"tokens":80,"wallMs":7}
            ]
        }))
        .unwrap();
        assert_eq!(report["pairs"], 2);
        assert_eq!(report["wins"], 1);
        assert_eq!(report["losses"], 0);
        assert_eq!(report["passRateDelta"], 0.5);
        assert_eq!(report["costs"]["tokens"]["baselinePerPass"], 150.0);
        assert_eq!(report["costs"]["tokens"]["collaborationPerPass"], 75.0);
        assert_eq!(report["costs"]["wallMs"]["pairs"], 1);
        assert_eq!(report["costs"]["wallMs"]["meanDelta"], -3.0);
        assert_eq!(report["costs"]["retries"]["pairs"], 0);
        assert!(report["costs"]["retries"]["meanDelta"].is_null());
    }

    #[test]
    fn unmatched_duplicate_or_unverified_cases_are_errors() {
        let mut source = trial(&[(true, true), (false, false)]);
        for id in ["0", "2", "", " trailing  "] {
            source["collaboration"][1]["caseId"] = json!(id);
            assert!(compare(source.clone()).is_err());
        }
        source["collaboration"][1] = json!({"caseId":"1","passed":null});
        assert!(compare(source).is_err());
        assert!(compare(trial(&[])).is_err());
    }

    #[test]
    fn exact_test_conditions_on_discordant_pairs_and_handles_ties() {
        let mut pairs = vec![(false, true); 9];
        pairs.extend([(true, false), (true, true), (false, false)]);
        let report = compare(trial(&pairs)).unwrap();
        let p = report["exactMcNemarP"].as_f64().unwrap();
        assert!((p - 22.0 / 1024.0).abs() < 1e-12);
        let ties = compare(trial(&[(true, true); 20])).unwrap();
        assert_eq!(ties["exactMcNemarP"], 1.0);
        let bound = 1.0 - 0.0125_f64.powf(1.0 / 20.0);
        assert!((ties["passRateDelta95"][0].as_f64().unwrap() + bound).abs() < 1e-11);
        assert!((ties["passRateDelta95"][1].as_f64().unwrap() - bound).abs() < 1e-11);
    }

    #[test]
    fn large_balanced_groups_do_not_underflow() {
        let pairs: Vec<_> = (0..2000).map(|i| (i % 2 == 0, i % 2 != 0)).collect();
        let report = compare(trial(&pairs)).unwrap();
        assert_eq!(report["exactMcNemarP"], 1.0);
        assert!(report["passRateDelta95"][0].as_f64().unwrap() < 0.0);
        assert!(report["passRateDelta95"][1].as_f64().unwrap() > 0.0);
    }

    #[test]
    fn example_is_reproducible() {
        let input = serde_json::from_str(include_str!("../examples/paired.json")).unwrap();
        let report = compare(input).unwrap();
        assert_eq!(report["wins"], 2);
        assert_eq!(report["losses"], 1);
        assert_eq!(report["exactMcNemarP"], 1.0);
        assert_eq!(report["costs"]["wallMs"]["meanDelta"], -3000.0);
        assert_eq!(report["costs"]["tokens"]["baselinePerPass"], 2000.0);
        assert_eq!(report["costs"]["tokens"]["collaborationPerPass"], 2500.0);
    }

    #[test]
    fn extreme_tail_is_never_reported_as_exact_zero() {
        let report = compare(trial(&[(true, false); 2000])).unwrap();
        assert!(report["exactMcNemarP"].is_null());
        assert!(report["warnings"].to_string().contains("underflow"));
    }

    #[test]
    fn retry_history_keeps_each_engine_and_distinguishes_requested_from_reported() {
        let report = metrics(json!({"id":"r","tasks":[
            {"id":"a","state":"done","engine":"second","model":"requested-2","attempts":[
                {"startedAt":10,"endedAt":12,"usage":{"input":0,"output":0}},
                {"startedAt":13,"endedAt":17,"engine":"first","requestedModel":"requested-1",
                 "model":"resolved-1","usage":{"input":32,"output":1}},
                {"startedAt":18,"endedAt":20,"engine":"second","requestedModel":"requested-2"}
            ]}
        ]}))
        .unwrap();
        assert_eq!(report["attemptsWithUsage"], 1);
        assert_eq!(report["reportedTokens"], 33);
        let history = &report["tasks"][0]["history"];
        assert!(history[0]["engine"].is_null());
        assert!(history[0]["reportedTokens"].is_null());
        assert_eq!(history[1]["engine"], "first");
        assert_eq!(history[1]["requestedModel"], "requested-1");
        assert_eq!(history[1]["reportedModel"], "resolved-1");
        assert_eq!(history[1]["workerMs"], 4);
        assert_eq!(history[2]["engine"], "second");
        assert!(history[2]["reportedModel"].is_null());
        assert!(history[2]["reportedTokens"].is_null());
    }
}
