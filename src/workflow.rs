//! Pure decisions shared by the native CLI and the packaged Wasm. Never
//! inspect prompts, run a shell or turn model text into executable policy.
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Adaptive,
    Advisory,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Signals {
    risks: Vec<String>,
    observed_files: Vec<String>,
    prior_failures: u32,
    repeat_failures: u32,
}

#[derive(Default)]
pub struct Assessment {
    pub reasons: BTreeSet<String>,
    pub writers: usize,
    pub scoped: usize,
    docs_only: usize,
}

fn sensitive_path(file: &str) -> Option<&'static str> {
    let name = file.rsplit('/').next()?;
    if file.starts_with(".github/workflows/") || file.starts_with("deploy/") || name == "dockerfile"
    {
        return Some("release");
    }
    if matches!(
        name,
        "cargo.toml"
            | "cargo.lock"
            | "package.json"
            | "package-lock.json"
            | "deno.lock"
            | "go.mod"
            | "go.sum"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "requirements.txt"
            | "pyproject.toml"
            | "uv.lock"
            | "poetry.lock"
            | "gemfile.lock"
            | "pom.xml"
            | "build.gradle"
    ) {
        return Some("dependencies");
    }
    if name == ".env"
        || name.starts_with(".env.")
        || name.ends_with(".pem")
        || name.ends_with(".key")
    {
        return Some("security");
    }
    if name.ends_with(".proto") || name.ends_with(".graphql") {
        return Some("contract");
    }
    if name.ends_with(".sql") {
        return Some("data");
    }
    if file.starts_with('*') || file.starts_with('?') {
        return Some("broadScope");
    }
    // Match path components and words. An author.ts file is unrelated to auth.
    for word in file.split(['/', '.', '-', '_']) {
        match word {
            "auth" | "oauth" | "security" | "authentication" | "authorization" | "permission"
            | "permissions" | "secret" | "secrets" | "credentials" | "password" | "acl"
            | "rbac" => return Some("security"),
            "payment" | "payments" | "billing" | "checkout" => return Some("payments"),
            "migration" | "migrations" | "database" | "schema" => return Some("data"),
            "contract" | "contracts" | "openapi" | "swagger" => return Some("contract"),
            _ => {}
        }
    }
    None
}

impl Assessment {
    pub fn inspect(
        &mut self,
        signals: &Signals,
        files: &[String],
        writer: bool,
    ) -> Result<(), String> {
        for tag in &signals.risks {
            if !matches!(
                tag.as_str(),
                "security"
                    | "payments"
                    | "release"
                    | "data"
                    | "contract"
                    | "dependencies"
                    | "shared"
                    | "unknownCause"
            ) {
                return Err("Unknown risk tag".into());
            }
            if writer {
                self.reasons.insert(tag.clone());
            }
        }
        if !writer {
            return Ok(());
        }
        self.writers += 1;
        if !files.is_empty() {
            self.scoped += 1;
        }
        let mut docs = !files.is_empty();
        for p in files.iter().chain(&signals.observed_files) {
            let path = p.replace('\\', "/").to_lowercase();
            let path = path.trim_start_matches("./");
            if let Some(tag) = sensitive_path(path) {
                self.reasons.insert(tag.to_owned());
            }
            docs &= path.ends_with(".md") || path.ends_with(".rst") || path.ends_with(".txt");
        }
        if docs {
            self.docs_only += 1;
        }
        if signals.repeat_failures >= 2 {
            self.reasons.insert("repeatedFailure".into());
        }
        if signals.prior_failures >= 2 {
            self.reasons.insert("projectHistory".into());
        }
        Ok(())
    }
    pub fn report(&self, mode: Mode) -> Value {
        let high = !self.reasons.is_empty();
        let level = if high {
            "high"
        } else if self.docs_only == self.writers {
            "low"
        } else {
            "normal"
        };
        let active = mode == Mode::Adaptive && high;
        json!({
            "level":level,"reasons":self.reasons,"writers":self.writers,
            "unscopedWriters":self.writers-self.scoped,
            "strictScope":active,"requireAcceptance":active,
            "recommendation": if high {"Check file ownership. Audit the integration commit, run CI and exercise the real application before landing."}
                else if self.writers==0 {"Report-only. Preserve evidence and identify unresolved questions."}
                else if level=="low" {"Keep checks targeted."} else {"Verify the integrated result and inspect its diff."}
        })
    }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Record {
    kind: String,
    fingerprint: Option<String>,
    worker_ms: u64,
    queue_ms: u64,
    verify_ms: u64,
    setup_ms: u64,
    verified: bool,
}

#[derive(Deserialize)]
struct History {
    id: String,
    records: Vec<Record>,
}

fn add(dst: &mut u64, value: u64) -> Result<(), String> {
    *dst = dst
        .checked_add(value)
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or("Invalid timing total")?;
    Ok(())
}

pub fn retrospect(input: Value) -> Result<Value, String> {
    #[derive(Deserialize)]
    struct Request {
        tasks: Vec<History>,
    }
    let request: Request = serde_json::from_value(input).map_err(|e| e.to_string())?;
    if request.tasks.len() > 1024 {
        return Err("Too many tasks".into());
    }
    let (mut attempted, mut retried, mut recovered, mut tries) = (0usize, 0usize, 0usize, 0usize);
    let (mut worker, mut queue, mut checks, mut setup) = (0, 0, 0, 0);
    let mut counts = BTreeMap::<String, usize>::new();
    let mut repeated = vec![];
    let mut slowest = None;
    let mut max_ms = 0;
    for task in request.tasks {
        let Some(last) = task.records.last() else {
            continue;
        };
        attempted += 1;
        tries += task.records.len();
        retried += usize::from(task.records.len() > 1);
        let mut task_ms = 0;
        let mut failed = false;
        for r in &task.records {
            add(&mut task_ms, r.worker_ms)?;
            add(&mut queue, r.queue_ms)?;
            add(&mut checks, r.verify_ms)?;
            add(&mut setup, r.setup_ms)?;
            if !matches!(r.kind.as_str(), "pass" | "cancelled") {
                *counts.entry(r.kind.clone()).or_default() += 1;
                failed = true;
            }
        }
        add(&mut worker, task_ms)?;
        if failed && last.kind == "pass" && last.verified {
            recovered += 1;
        }
        if task_ms > max_ms {
            slowest = Some(json!({"taskId":task.id,"workerMs":task_ms}));
            max_ms = task_ms;
        }
        if !matches!(last.kind.as_str(), "pass" | "cancelled")
            && last.fingerprint.as_deref().is_some_and(|s| !s.is_empty())
        {
            let consecutive = task
                .records
                .iter()
                .rev()
                .take_while(|r| r.kind == last.kind && r.fingerprint == last.fingerprint)
                .count();
            if consecutive >= 2 {
                repeated.push(json!({"id":task.id,"kind":last.kind,"consecutive":consecutive}));
            }
        }
    }
    Ok(json!({
        "attemptedTasks":attempted,"tasksRetried":retried,"attempts":tries,"recovered":recovered,
        "retryRate":(attempted>0).then(||retried as f64/attempted as f64),
        "failureCounts":counts,"repeated":repeated,"slowest":slowest,
        "workerMs":worker,"queueMs":queue,"verifyMs":checks,"setupMs":setup
    }))
}

pub fn release(input: Value) -> Result<Value, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Checks {
        head: String,
        snapshot: String,
        review_revision: String,
        ci: bool,
        smoke: bool,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Review {
        head: String,
        snapshot: String,
        review_revision: String,
        audit: String,
        audit_head: Option<String>,
        checks: Option<Checks>,
    }
    let r: Review = serde_json::from_value(input).map_err(|e| e.to_string())?;
    if r.head.is_empty() || r.snapshot.is_empty() || r.review_revision.is_empty() {
        return Err("Missing evidence identity".into());
    }
    let mut missing = vec![];
    if r.audit != "pass" || r.audit_head.as_ref() != Some(&r.head) {
        missing.push("audit");
    }
    let current = r.checks.as_ref().filter(|c| {
        c.head == r.head && c.snapshot == r.snapshot && c.review_revision == r.review_revision
    });
    if !current.is_some_and(|c| c.ci) {
        missing.push("ci");
    }
    if !current.is_some_and(|c| c.smoke) {
        missing.push("smoke");
    }
    Ok(
        json!({"ready":missing.is_empty(),"missing":missing,"stale":r.checks.is_some() && current.is_none()}),
    )
}
