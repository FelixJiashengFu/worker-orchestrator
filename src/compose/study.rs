//! Compile an editable study. Reuse these stage definitions when checking a
//! submitted batch so editing prompts cannot accidentally drop a review edge.
use super::Recipe;
use crate::research::Study;
use serde_json::{Value, json};

enum Seat {
    Worker(usize),
    Lead,
    Reviewer(usize),
}

struct Stage {
    id: String,
    title: String,
    seat: Seat,
    role: &'static str,
    parents: Vec<String>,
    files: Vec<String>,
    instruction: String,
}

const ANGLES: [&str; 8] = [
    "Map primary papers to specific claims, assumptions and gaps. Separate metadata from full-text evidence.",
    "Inspect available code and datasets. Identify usable baselines, licenses, inputs, units and likely leakage.",
    "Assess reproducibility, environment requirements, missing data and sampling bias.",
    "Find contrary evidence and plausible null results.",
    "Check mathematical assumptions, units and evaluation metrics.",
    "Assess costs and a minimal reproducible experiment.",
    "Find boundary cases and failure modes.",
    "Assess which claims would generalize beyond this dataset.",
];

fn stages(
    study: &Study,
    workers: usize,
    reviewers: usize,
    files: &[String],
) -> Result<Vec<Stage>, String> {
    let dir = &study.output_dir;
    if !(2..=8).contains(&workers) || reviewers > 4 || (study.rounds > 0) == (reviewers == 0) {
        return Err("Research needs 2..=8 surveyors, plus 1..=4 reviewers for experiments or none for a proposal".into());
    }
    if files.len() > 64
        || files.iter().any(|f| {
            let p = f.replace('\\', "/").to_ascii_lowercase();
            let p = p.trim_start_matches("./").trim_end_matches('/');
            let prefix = p
                .split(['*', '?'])
                .next()
                .unwrap_or("")
                .trim_end_matches('/');
            let overlaps = |path: &str| {
                let path = path.to_ascii_lowercase();
                p == path
                    || p.starts_with(&format!("{path}/"))
                    || path.starts_with(&format!("{prefix}/"))
                    || (p.contains(['*', '?'])
                        && path.starts_with(p.split(['*', '?']).next().unwrap_or("")))
            };
            prefix.is_empty()
                || p.split('/').any(|c| matches!(c, "." | ".." | ".git" | ""))
                || overlaps(dir)
                || study.local_sources().any(overlaps)
        })
    {
        return Err(
            "Keep experiment files outside input sources and the study output directory".into(),
        );
    }
    let mut stages = Vec::new();
    let mut surveys = Vec::new();
    for (i, angle) in ANGLES.iter().take(workers).enumerate() {
        let id = format!("survey-{}", i + 1);
        surveys.push(id.clone());
        let instruction = format!(
            "{angle} Use available sources only. Cite [S#] with precise locators. Preserve disagreements. State which records could not be inspected."
        );
        stages.push(Stage {
            id,
            title: format!("Evidence survey {}", i + 1),
            seat: Seat::Worker(i),
            role: "research",
            parents: vec![],
            files: vec![],
            instruction,
        });
    }
    let mut parents = surveys.clone();
    if study.hypothesis.is_none() {
        let instruction = "Derive alternative explanations from the survey. Choose a testable hypothesis, a disconfirming outcome and a feasible comparison. Cite the supporting and opposing sources. Do not claim novelty from a limited search.".into();
        stages.push(Stage {
            id: "hypothesis".into(),
            title: "Falsifiable hypothesis".into(),
            seat: Seat::Lead,
            role: "research",
            parents: surveys.clone(),
            files: vec![],
            instruction,
        });
        parents.push("hypothesis".into());
    }
    if study.rounds == 0 {
        let instruction = "Return a stand-alone research proposal in the user's language. Give the question, evidence with [S#] citations, hypothesis, controls, baseline, data, paired cases, units, failure criteria, resources and limitations. Distinguish predictions from observations. No experiments or edits.".into();
        stages.push(Stage {
            id: "proposal".into(),
            title: "Study proposal".into(),
            seat: Seat::Lead,
            role: "research",
            parents,
            files: vec![],
            instruction,
        });
        return Ok(stages);
    }
    let instruction = format!(
        r#"Write only {dir}/protocol.json before observing outcomes. Use exactly these JSON keys: {{"hypothesis":"...","baseline":"...","method":"...","metric":"...","unit":"...","direction":"minimize","cases":["case-id"],"sources":["S1"]}}. Direction is minimize or maximize. Register 1–1000 unique case IDs and real supporting source IDs. Preserve the supplied hypothesis verbatim if present. Describe controls, data split, seed and falsification criteria in method. Do not invent missing inputs."#
    );
    stages.push(Stage {
        id: "protocol".into(),
        title: "Register protocol".into(),
        seat: Seat::Lead,
        role: "synthesize",
        parents,
        files: vec![format!("{dir}/protocol.json")],
        instruction,
    });
    for round in 1..=study.rounds {
        let folder = format!("{dir}/round-{round}");
        let trial = format!("experiment-{round}");
        let mut scope = vec![format!("{folder}/**")];
        scope.extend_from_slice(files);
        let parents = if round == 1 {
            vec!["protocol".into()]
        } else {
            vec![format!("check-{}", round - 1)]
        };
        let instruction = format!(
            r#"Run round {round} using {dir}/protocol.json and available inputs. Implement the method and baseline, save a nonempty reproduction script (such as run.py or run.ts) inside {folder}/, raw output in {folder}/raw.txt and {folder}/results.json. Use exactly {{"method":"...","environment":"...","command":"...","unit":"...","observations":[{{"caseId":"...","baseline":1.0,"candidate":2.0}}]}}. These numbers are examples only. Include all registered cases once, with measured finite numbers. For later rounds address the prior review, document a controlled change, and keep baseline values fixed. Preserve earlier files and negative results. If blocked, report the blocker without fabricating artifacts."#
        );
        stages.push(Stage {
            id: trial.clone(),
            title: format!("Experiment {round}"),
            seat: Seat::Lead,
            role: "implement",
            parents,
            files: scope,
            instruction,
        });
        let parents = if round == 1 {
            vec!["protocol".into(), trial]
        } else {
            vec![trial]
        };
        let instruction = format!(
            "Independently check {folder} against the protocol and original inputs. Verify the script, environment, raw evidence, paired values and baseline. Check for leakage, substitutions and cherry-picking. Recompute with safe read-only checks. A null or negative finding is valid. Reject missing or unverifiable evidence. Suggest one discriminating follow-up."
        );
        stages.push(Stage {
            id: format!("check-{round}"),
            title: format!("Reproduction check {round}"),
            seat: Seat::Reviewer((round - 1) % reviewers),
            role: "review",
            parents,
            files: vec![],
            instruction,
        });
    }
    let instruction = "Analyze all recorded rounds against the registered hypothesis. Check the sign of improvement, spread, ties and outliers. Identify confounds, explain reversals and preserve null results. Do not count repeated cases as independent replications. Cite [R#] for each observation.".into();
    stages.push(Stage {
        id: "analysis".into(),
        title: "Compare all rounds".into(),
        seat: Seat::Worker(1),
        role: "research",
        parents: vec![format!("check-{}", study.rounds)],
        files: vec![],
        instruction,
    });
    let mut parents = vec!["analysis".into()];
    parents.extend(surveys);
    let instruction = format!(
        "Write a self-contained manuscript in {dir}/manuscript.md in the user's language. Include title, abstract, context, related work, protocol, methods, results, limitations, conclusion, references and reproduction steps. Use [S1] etc. for every protocol source and [R1] etc. for every experimental round. Report the actual values with units. Separate predictions and observations. Do not invent citations, authors, significance or causal claims."
    );
    stages.push(Stage {
        id: "manuscript".into(),
        title: "Draft manuscript".into(),
        seat: Seat::Lead,
        role: "synthesize",
        parents,
        files: vec![format!("{dir}/manuscript.md")],
        instruction,
    });
    for i in 0..reviewers {
        let instruction = "Review the manuscript against the protocol, catalog, code and each raw result. Check source support, originality claims, theory, experimental coverage, arithmetic, interpretation, missing negative findings, reproducibility and writing. Cite concrete discrepancies or supporting checks.".into();
        stages.push(Stage {
            id: format!("peer-{}", i + 1),
            title: format!("Peer review {}", i + 1),
            seat: Seat::Reviewer(i),
            role: "review",
            parents: vec!["manuscript".into()],
            files: vec![],
            instruction,
        });
    }
    Ok(stages)
}

pub(super) fn compile(r: &Recipe, study: &Study) -> Result<Value, String> {
    if study.rounds == 0
        && (!r.files.is_empty()
            || r.verify.is_some()
            || !r.risks.is_empty()
            || r.require_acceptance == Some(true))
    {
        return Err("A proposal is report-only. Omit files, risks, verify and acceptance".into());
    }
    let mut tasks = Vec::new();
    for s in stages(study, r.workers.len(), r.reviewers.len(), &r.files)? {
        let member = match s.seat {
            Seat::Lead => &r.lead,
            Seat::Worker(i) => &r.workers[i],
            Seat::Reviewer(i) => &r.reviewers[i],
        };
        let mut task = r.task(
            member,
            &s.id,
            s.role,
            &s.instruction,
            "Address the assigned stage and evidence gaps.",
        );
        task["title"] = json!(s.title);
        if !s.parents.is_empty() {
            task["dependsOn"] = json!(s.parents);
        }
        if !s.files.is_empty() {
            task["files"] = json!(s.files);
        }
        if s.role == "implement" {
            task.as_object_mut().unwrap().remove("verify");
            if !r.risks.is_empty() {
                task["risks"] = json!(r.risks);
            }
        } else {
            task["verify"] = json!("");
        }
        tasks.push(task);
    }
    let mut out = json!({"tasks":tasks,"study":study,"sandbox":"on","strictScope":true,
        "requireReview":study.rounds>0,"maxParallel":r.workers.len().max(r.reviewers.len())});
    if let Some(v) = &r.verify {
        out["verify"] = json!(v);
    }
    if let Some(v) = &r.workflow {
        out["workflow"] = json!(v);
    }
    if let Some(v) = r.max_tokens {
        out["maxTokens"] = json!(v);
    }
    if let Some(v) = r.require_acceptance {
        out["requireAcceptance"] = json!(v);
    }
    crate::plan::plan(out.clone())?;
    Ok(out)
}

pub(crate) fn inspect_study(input: &Value) -> Result<Option<Value>, String> {
    let Some(value) = input.get("study") else {
        return Ok(None);
    };
    let mut study: Study = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
    study.validate()?;
    if json!(study) != *value {
        return Err("Use the normalized study returned by compose".into());
    }
    let tasks = input["tasks"].as_array().ok_or("Missing study tasks")?;
    let count = |prefix: &str| {
        tasks
            .iter()
            .filter(|t| t["id"].as_str().is_some_and(|id| id.starts_with(prefix)))
            .count()
    };
    let workers = count("survey-");
    let reviewers = count("peer-");
    let mut files = Vec::new();
    if let Some(task) = tasks.iter().find(|t| t["id"] == "experiment-1") {
        files = serde_json::from_value::<Vec<String>>(task["files"].clone())
            .map_err(|e| e.to_string())?;
        if !files.is_empty() {
            files.remove(0);
        }
    }
    let expected = stages(&study, workers, reviewers, &files)?;
    if tasks.len() != expected.len()
        || input["strictScope"] != true
        || input["requireReview"] != (study.rounds > 0)
    {
        return Err("Keep the composed study tasks, strictScope and review policy".into());
    }
    for s in expected {
        let task = tasks
            .iter()
            .find(|t| t["id"] == s.id)
            .ok_or_else(|| format!("Missing study task {}", s.id))?;
        let empty = json!([]);
        if task["role"] != s.role
            || task.get("dependsOn").unwrap_or(&empty) != &json!(s.parents)
            || task.get("files").unwrap_or(&empty) != &json!(s.files)
        {
            return Err(format!(
                "Keep the study role, dependencies and scope of {}",
                s.id
            ));
        }
    }
    Ok(Some(
        json!({"rounds":study.rounds,"sourceCount":study.sources.len(),"outputDir":study.output_dir,
        "hypothesisProvided":study.hypothesis.is_some(),"reviewers":reviewers}),
    ))
}
