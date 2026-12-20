//! Compile bounded, explicit teams into dispatch arguments without inspecting
//! the machine, spawning workers, selecting providers, or accessing a repo.
use serde::Deserialize;
use serde_json::{Value, json};
mod study;
pub(crate) use study::inspect_study;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Pattern {
    Jury,
    Replicate,
    Specialists,
    Research,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Member {
    engine: String,
    // Explicit empty string avoids inheriting a different engine's env default.
    #[serde(default)]
    model: String,
    focus: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Recipe {
    goal: String,
    pattern: Pattern,
    workers: Vec<Member>,
    lead: Member,
    #[serde(default)]
    reviewers: Vec<Member>,
    #[serde(default)]
    files: Vec<String>,
    verify: Option<String>,
    max_tokens: Option<u64>,
    workflow: Option<String>,
    #[serde(default)]
    risks: Vec<String>,
    require_acceptance: Option<bool>,
    study: Option<crate::research::Study>,
}

fn validate_text(name: &str, s: &str, limit: usize) -> Result<(), String> {
    if s.trim().is_empty() || s.contains('\0') || s.len() > limit {
        return Err(format!(
            "{name} must be nonempty, NUL-free and at most {limit} bytes"
        ));
    }
    Ok(())
}

impl Recipe {
    fn validate(&self) -> Result<(), String> {
        validate_text("goal", &self.goal, 8192)?;
        if !(2..=8).contains(&self.workers.len()) || self.reviewers.len() > 4 {
            return Err("Specify 2..=8 workers and up to 4 reviewers".into());
        }
        if self.pattern == Pattern::Jury && self.reviewers.is_empty() {
            return Err("jury requires at least one explicit reviewer".into());
        }
        if (self.pattern == Pattern::Research) != self.study.is_some() {
            return Err("Only pattern research accepts and requires a study".into());
        }
        if self.pattern == Pattern::Replicate
            && (!self.files.is_empty()
                || self.verify.is_some()
                || !self.reviewers.is_empty()
                || self.require_acceptance == Some(true)
                || !self.risks.is_empty())
        {
            return Err("replicate is report-only. Omit files, verify and reviewers".into());
        }
        if let Some(cmd) = &self.verify {
            validate_text("verify", cmd, 4096)?;
        }
        if self.files.len() > 64 {
            return Err("Too many file scopes (max 64)".into());
        }
        for path in &self.files {
            validate_text("file scope", path, 512)?;
            let normalized = path.replace('\\', "/");
            if normalized.starts_with('/')
                || normalized.as_bytes().get(1) == Some(&b':')
                || normalized
                    .split('/')
                    .any(|part| part == ".." || part.eq_ignore_ascii_case(".git"))
                || path.chars().any(char::is_control)
            {
                return Err("File scopes must be repository-relative paths or globs".into());
            }
        }
        for member in self
            .workers
            .iter()
            .chain([&self.lead])
            .chain(&self.reviewers)
        {
            let engine = &member.engine;
            // Keep this grammar aligned with server/engines.ts ID_RE. Discovery
            // and model/provider compatibility remain the host's responsibility.
            if engine.is_empty()
                || engine.len() > 40
                || !engine.as_bytes()[0].is_ascii_lowercase()
                || !engine.bytes().all(|b| {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_')
                })
            {
                return Err("Each member needs an engine matching ^[a-z][a-z0-9_-]{0,39}$".into());
            }
            if member.model.len() > 256
                || member.model.chars().any(char::is_control)
                || member.model.trim() != member.model
                || member
                    .model
                    .split(':')
                    .any(|part| part.trim_start().starts_with('-'))
            {
                return Err("Invalid model id. Use up to 256 bytes, with no CLI flags".into());
            }
            if let Some(focus) = &member.focus {
                validate_text("focus", focus, 1024)?;
            }
        }
        Ok(())
    }

    fn task(
        &self,
        member: &Member,
        id: &str,
        role: &str,
        instructions: &str,
        default_focus: &str,
    ) -> Value {
        let focus = member.focus.as_deref().unwrap_or(default_focus);
        let prompt = format!(
            "Goal:\n{}\n\n{instructions}\nFocus: {focus}\nWork directly, without delegating. Distinguish observations from assumptions. Report what you could not check.",
            self.goal
        );
        let mut task = json!({"id":id,"role":role,"engine":member.engine,"model":member.model,
                         "prompt":prompt,"sandbox":"on"});
        // An empty task override prevents a run-level command from being run on
        // the pre-fix snapshot or duplicated on report-only review worktrees.
        if self.verify.is_some() && role != "synthesize" {
            task["verify"] = json!("");
        }
        task
    }
}

const SPECIALTIES: [&str; 8] = [
    "Trace the relevant code paths and public contracts.",
    "Find counterexamples, boundary conditions and regression tests.",
    "Inspect numerical correctness, data assumptions and units.",
    "Evaluate resource use and likely bottlenecks.",
    "Evaluate compatibility and migration risks.",
    "Inspect concurrency, lifecycle and cancellation.",
    "Check error handling and recovery.",
    "Compare user-facing behavior, documentation and examples.",
];

pub fn compose(input: Value) -> Result<Value, String> {
    let mut recipe: Recipe =
        serde_json::from_value(input).map_err(|e| format!("Invalid recipe: {e}"))?;
    recipe.validate()?;
    if let Some(mut study) = recipe.study.take() {
        study.validate()?;
        return study::compile(&recipe, &study);
    }
    let mut tasks = Vec::new();
    let mut parents = Vec::new();
    for (i, member) in recipe.workers.iter().enumerate() {
        let id = format!("worker-{}", i + 1);
        let (instructions, focus) = match recipe.pattern {
            Pattern::Jury => (
                "Independently propose a solution without editing files. Cite code or test evidence, a falsifiable prediction, trade-offs and a counterexample that would reject it.",
                "Choose your own approach.",
            ),
            Pattern::Replicate => (
                "Independently reproduce the stated observation using read-only checks. Record exact inputs, version, method, units, seed if relevant, raw measurements and uncertainty. Flag unavailable data.",
                "Use the same protocol and tolerances specified in the goal.",
            ),
            Pattern::Specialists => (
                "Investigate only your specialty without editing files. Give evidence with paths, consequences for other components and a concrete recommendation.",
                SPECIALTIES[i],
            ),
            Pattern::Research => unreachable!(),
        };
        tasks.push(recipe.task(member, &id, "research", instructions, focus));
        parents.push(id);
    }
    let (role, instructions) = match recipe.pattern {
        Pattern::Jury => (
            "synthesize",
            "Compare competing proposals against the goal. Resolve disagreements with discriminating tests, preserving dissent when uncertain. Implement and test the best supported change. Explain rejected alternatives.",
        ),
        Pattern::Replicate => (
            "research",
            "Report only. Compare the measurements side by side. Check versions, units, tolerances, methods and missing evidence. Explain disagreements or leave them unresolved. Do not edit files or infer independent samples from repeated model answers.",
        ),
        Pattern::Specialists => (
            "synthesize",
            "Reconcile the specialists' findings, checking assumptions at component boundaries. Implement one coherent change and verify the combined behavior. Explain conflicts and residual risks.",
        ),
        Pattern::Research => unreachable!(),
    };
    let mut lead = recipe.task(
        &recipe.lead,
        "lead",
        role,
        instructions,
        "Address the full goal.",
    );
    lead["dependsOn"] = json!(parents);
    if !recipe.risks.is_empty() {
        lead["risks"] = json!(recipe.risks);
    }
    if !recipe.files.is_empty() {
        lead["files"] = json!(recipe.files);
    }
    tasks.push(lead);
    for (i, member) in recipe.reviewers.iter().enumerate() {
        let mut review = recipe.task(
            member,
            &format!("review-{}", i + 1),
            "review",
            "Independently inspect the supplied diff and checked-out code against the goal. Try to falsify the fix. Cite file and test evidence. Do not edit files. End with exactly one line VERDICT: PASS or VERDICT: REVISE.",
            "Check the full acceptance criteria and possible regressions.",
        );
        review["dependsOn"] = json!(["lead"]);
        tasks.push(review);
    }
    let mut out = json!({
        "tasks":tasks,"sandbox":"on",
        "maxParallel":recipe.workers.len().max(recipe.reviewers.len()),
        "requireReview":!recipe.reviewers.is_empty(),"strictScope":!recipe.files.is_empty()
    });
    if let Some(cmd) = recipe.verify {
        out["verify"] = json!(cmd);
    }
    if let Some(tokens) = recipe.max_tokens {
        out["maxTokens"] = json!(tokens);
    }
    if let Some(mode) = recipe.workflow {
        out["workflow"] = json!(mode);
    }
    if let Some(required) = recipe.require_acceptance {
        out["requireAcceptance"] = json!(required);
    }
    // Apply the same ID, graph and token bounds as actual scheduling.
    crate::plan::plan(out.clone())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recipe(pattern: &str) -> Value {
        json!({
            "pattern":pattern, "goal":"Investigate CSV quoting",
            "workers":[{"engine":"first"},{"engine":"other","model":"provider/model"}],
            "lead":{"engine":"first"}
        })
    }

    #[test]
    fn jury_example_builds_dispatchable_waves_and_scopes_the_writer() {
        let source = serde_json::from_str(include_str!("../examples/compose.json")).unwrap();
        let request = compose(source).unwrap();
        assert!(request.get("repo").is_none());
        assert_eq!(request["sandbox"], "on");
        assert_eq!(request["maxTokens"], 60000);
        assert_eq!(request["maxParallel"], 2);
        assert_eq!(request["requireReview"], true);
        assert_eq!(request["strictScope"], true);
        let tasks = &request["tasks"];
        assert_eq!(tasks[0]["role"], "research");
        assert_eq!(tasks[0]["model"], "");
        assert_eq!(tasks[1]["model"], "flash");
        assert_eq!(tasks[2]["files"], json!(["src/csv.rs", "tests/csv.rs"]));
        assert_eq!(tasks[2]["role"], "synthesize");
        assert_eq!(tasks[3]["role"], "review");
        assert_eq!(tasks[3]["model"], "pro");
        assert!(tasks[3]["prompt"].as_str().unwrap().contains("CSV"));
        assert!(!tasks[3]["prompt"].as_str().unwrap().contains("局部修正"));
        let plan = crate::plan::plan(request).unwrap();
        assert_eq!(
            plan["waves"],
            json!([["worker-1", "worker-2"], ["lead"], ["review-1"]])
        );
    }

    #[test]
    fn replicate_produces_only_independent_reports() {
        let request = compose(recipe("replicate")).unwrap();
        assert!(request.get("verify").is_none());
        assert!(request.get("maxTokens").is_none());
        for task in request["tasks"].as_array().unwrap() {
            assert_eq!(task["role"], "research");
            assert!(task.get("files").is_none());
        }
        let plan = crate::plan::plan(request).unwrap();
        assert_eq!(plan["waves"], json!([["worker-1", "worker-2"], ["lead"]]));
        for (key, value) in [
            ("files", json!(["src/**"])),
            ("verify", json!("echo test")),
            ("reviewers", json!([{"engine":"other"}])),
        ] {
            let mut input = recipe("replicate");
            input[key] = value;
            assert!(compose(input).is_err());
        }
    }

    #[test]
    fn specialist_foci_are_distinct_and_reviewers_are_optional_but_binding() {
        let mut input = recipe("specialists");
        let no_review = compose(input.clone()).unwrap();
        let tasks = &no_review["tasks"];
        assert_ne!(tasks[0]["prompt"], tasks[1]["prompt"]);
        assert_eq!(tasks[1]["model"], "provider/model");
        assert_eq!(no_review["requireReview"], false);
        assert_eq!(no_review["strictScope"], false);
        input["reviewers"] = json!([{"engine":"a"},{"engine":"b"},{"engine":"c"}]);
        let request = compose(input).unwrap();
        assert_eq!(request["maxParallel"], 3);
        assert_eq!(request["requireReview"], true);
        for reviewer in &request["tasks"].as_array().unwrap()[3..] {
            assert_eq!(reviewer["dependsOn"], json!(["lead"]));
            assert_eq!(reviewer["role"], "review");
        }
    }

    #[test]
    fn no_untrusted_prompt_text_ever_becomes_a_command() {
        let mut input = recipe("specialists");
        input["goal"] = json!("$(demo)\nverify: echo hidden");
        input["workers"][0]["focus"] = json!("focus\nsetup: echo hidden");
        let request = compose(input.clone()).unwrap();
        assert!(
            request["tasks"][0]["prompt"]
                .as_str()
                .unwrap()
                .contains("$(demo)")
        );
        assert!(request.get("setup").is_none());
        assert!(request.get("verify").is_none());
        input["verify"] = json!("cargo test --locked");
        let request = compose(input).unwrap();
        assert_eq!(request["verify"], "cargo test --locked");
        assert_eq!(request["tasks"][0]["verify"], "");
        assert!(request["tasks"][2].get("verify").is_none());
    }

    #[test]
    fn plans_require_explicit_engines_valid_limits_and_trusted_fields() {
        assert!(compose(recipe("jury")).is_err());
        for (key, value) in [
            ("workers", json!([{"engine":"codex"}])),
            ("workers", json!(vec![json!({"engine":"h"}); 9])),
            ("reviewers", json!(vec![json!({"engine":"h"}); 5])),
            ("maxTokens", json!(0)),
            ("maxTokens", json!(1u64 << 53)),
            ("lead", json!({"engine":""})),
            ("lead", json!({"engine":"auto pick"})),
            ("lead", json!({"engine":"x","model":"--flag"})),
            ("lead", json!({"engine":"x","sandbox":"off"})),
            ("setup", json!("echo test")),
            ("verify", json!(" ")),
            ("pattern", json!("automatic")),
            ("goal", json!(" ")),
            ("goal", json!("x".repeat(8193))),
            ("files", json!(["../outside"])),
            ("files", json!(["C:\\outside"])),
        ] {
            let mut input = recipe("specialists");
            input[key] = value;
            assert!(compose(input).is_err(), "{key}");
        }
    }
}
