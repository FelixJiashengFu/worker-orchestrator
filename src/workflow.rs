//! Pure decisions shared by the native CLI and the packaged Wasm. Never
//! inspect prompts, run a shell or turn model text into executable policy.
use serde::{Deserialize, Serialize};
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
    observed: FileSummary,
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

fn identifier_words(file: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let chars: Vec<char> = file.chars().collect();
    for (idx, &ch) in chars.iter().enumerate() {
        if !ch.is_alphanumeric() {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
            continue;
        }
        let prev = idx.checked_sub(1).map(|i| chars[i]);
        let next = chars.get(idx + 1).copied();
        let camel_boundary = !current.is_empty()
            && ch.is_ascii_uppercase()
            && (prev.is_some_and(|p| p.is_ascii_lowercase() || p.is_ascii_digit())
                || (prev.is_some_and(|p| p.is_ascii_uppercase())
                    && next.is_some_and(|n| n.is_ascii_lowercase())));
        if camel_boundary {
            words.push(std::mem::take(&mut current));
        }
        current.push(ch.to_ascii_lowercase());
    }
    if !current.is_empty() {
        words.push(current);
    }
    // Names such as OpenAPI only match whole, and a version suffix (oauth2) is not part of the word.
    words.extend(
        file.split(|c: char| !c.is_alphanumeric())
            .map(str::to_lowercase),
    );
    for word in &mut words {
        let stem = word.trim_end_matches(|c: char| c.is_ascii_digit()).len();
        word.truncate(stem);
    }
    words
}

pub(crate) fn normalized_path(path: &str) -> String {
    if !path.contains('\\')
        && !path.contains("//")
        && !path.starts_with("./")
        && !path.contains("/./")
        && !path.ends_with("/.")
        && !path.ends_with('/')
        && path != "."
    {
        return path.to_owned();
    }
    path.split(['/', '\\'])
        .filter(|part| !part.is_empty() && *part != ".")
        .collect::<Vec<_>>()
        .join("/")
}

fn sensitive_path(raw_file: &str, file: &str) -> Option<&'static str> {
    let name = file.rsplit('/').next()?;
    if matches!(file, ".github/workflows" | "deploy")
        || file.starts_with(".github/workflows/")
        || file == ".gitlab-ci.yml"
        || file.starts_with("deploy/")
        || file.contains("/deploy/")
        || name == "dockerfile"
        || name.starts_with("dockerfile.")
        || name.starts_with("docker-compose.")
        || matches!(name, "compose.yml" | "compose.yaml")
        || name.ends_with(".tf")
        || name.ends_with(".tfvars")
        || name.starts_with("terraform.tfstate")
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
            | "bun.lock"
            | "bun.lockb"
            | "composer.json"
            | "composer.lock"
            | "flake.nix"
            | "flake.lock"
            | "mix.lock"
            | "pubspec.lock"
            | "pipfile.lock"
            | "requirements.txt"
            | "pyproject.toml"
            | "uv.lock"
            | "poetry.lock"
            | "gemfile"
            | "gemfile.lock"
            | "pipfile"
            | "pom.xml"
            | "build.gradle"
            | "build.gradle.kts"
    ) || (name.starts_with("requirements") && name.ends_with(".txt"))
    {
        return Some("dependencies");
    }
    if name == ".env"
        || name.starts_with(".env.")
        || matches!(name, ".npmrc" | ".pypirc" | "id_rsa" | "id_ed25519")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name.ends_with(".p12")
        || name.ends_with(".pfx")
        || name.ends_with(".jks")
    {
        return Some("security");
    }
    if name.ends_with(".proto") || name.ends_with(".graphql") {
        return Some("contract");
    }
    if name.ends_with(".sql") {
        return Some("data");
    }
    if matches!(file, "" | ".") || file.starts_with('*') || file.starts_with('?') {
        return Some("broadScope");
    }
    // Writing about authentication is not changing it.
    if name.ends_with(".md") || name.ends_with(".rst") {
        return None;
    }
    // Match path components and camelCase/delimited words. author.ts is unrelated to auth.
    for word in identifier_words(raw_file) {
        match word.as_str() {
            "auth" | "authz" | "oauth" | "oidc" | "saml" | "jwt" | "security"
            | "authentication" | "authorization" | "permission" | "permissions" | "secret"
            | "secrets" | "credentials" | "password" | "acl" | "rbac" => return Some("security"),
            "payment" | "payments" | "billing" | "checkout" => return Some("payments"),
            "migration" | "migrations" | "database" | "schema" => return Some("data"),
            "contract" | "contracts" | "openapi" | "swagger" => return Some("contract"),
            _ => {}
        }
    }
    None
}

// Union of reasons and logical OR of nonDocs give the same result for
// any partition of a change list. Neither operation can remove a risk.
#[derive(Default, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileSummary {
    reasons: BTreeSet<String>,
    non_docs: bool,
}

impl FileSummary {
    fn inspect(&mut self, path: &str) {
        let raw = normalized_path(path);
        let lower = raw.to_lowercase();
        if let Some(tag) = sensitive_path(&raw, &lower) {
            self.reasons.insert(tag.to_owned());
        }
        self.non_docs |=
            !(lower.ends_with(".md") || lower.ends_with(".rst") || lower.ends_with(".txt"));
    }
}

pub(crate) fn classify(input: Value) -> Result<Value, String> {
    let files = input["files"].as_array().ok_or("Expected files array")?;
    let mut summary = FileSummary::default();
    for file in files {
        summary.inspect(file.as_str().ok_or("Expected a file path")?);
    }
    Ok(json!(summary))
}

fn file_risk(tag: &str) -> bool {
    matches!(
        tag,
        "security" | "payments" | "release" | "data" | "contract" | "dependencies"
    )
}

impl Assessment {
    pub fn inspect(
        &mut self,
        signals: &Signals,
        files: &[String],
        writer: bool,
    ) -> Result<(), String> {
        if signals
            .observed
            .reasons
            .iter()
            .any(|tag| !file_risk(tag) && tag != "broadScope")
        {
            return Err("Unknown observed file risk".into());
        }
        for tag in &signals.risks {
            if !file_risk(tag) && !matches!(tag.as_str(), "shared" | "unknownCause") {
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
        let mut summary = signals.observed.clone();
        for p in files.iter().chain(&signals.observed_files) {
            summary.inspect(p);
        }
        self.reasons.extend(summary.reasons);
        if !files.is_empty() && !summary.non_docs {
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
        "retryRate":if attempted > 0 { Some(retried as f64 / attempted as f64) } else { None },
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
