//! Offline study contracts shared by the CLI, the Wasm host and the workbench.
//! Source references and reproduction commands are data, never shell input.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Paper,
    Code,
    Dataset,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    kind: Kind,
    #[serde(rename = "ref")]
    location: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

fn text(value: &str, field: &str, limit: usize) -> Result<(), String> {
    if value.trim().is_empty() || value.contains('\0') || value.len() > limit {
        return Err(format!(
            "{field} must be nonempty and at most {limit} UTF-8 bytes"
        ));
    }
    Ok(())
}

fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 256
        && path.split('/').all(|part| {
            let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            !part.is_empty()
                && !part.starts_with('.')
                && !part.ends_with(['.', ' '])
                && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !(stem.len() == 4
                    && (stem.starts_with("LPT") || stem.starts_with("COM"))
                    && stem.as_bytes()[3].is_ascii_digit())
                && part
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '))
        })
}

// The catalog never follows these links. Canonical forms keep citation ids
// stable when a DOI arrives from both a seed and a provider.
fn reference(location: &str, kind: Kind) -> Result<String, String> {
    let value = location.trim();
    if let Some(path) = value.strip_prefix("repo:") {
        return valid_path(path)
            .then(|| value.to_owned())
            .ok_or("Invalid repo: source path".into());
    }
    if value.len() > 1024
        || value.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, '\\' | '<' | '>' | '"' | '\x60' | '?' | '#')
        })
    {
        return Err(
            "Use a short stable source reference without query, fragment or credentials".into(),
        );
    }
    let lower = value.to_ascii_lowercase();
    if let Some(doi) = lower
        .strip_prefix("doi:")
        .or_else(|| lower.strip_prefix("https://doi.org/"))
        .or_else(|| lower.starts_with("10.").then_some(lower.as_str()))
    {
        let (prefix, suffix) = doi.split_once('/').ok_or("Invalid DOI")?;
        let digits = prefix.strip_prefix("10.").ok_or("Invalid DOI prefix")?;
        if !(4..=9).contains(&digits.len())
            || !digits.bytes().all(|c| c.is_ascii_digit())
            || suffix.is_empty()
        {
            return Err("Invalid DOI".into());
        }
        return Ok(format!("https://doi.org/{doi}"));
    }
    let rest = value
        .strip_prefix("https://")
        .ok_or("Sources need a DOI, https:// URL or repo:path")?;
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    if !host.contains('.')
        || host.split('.').any(|label| {
            label.is_empty()
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return Err("Use a public HTTPS hostname without credentials or port".into());
    }
    let host = host.to_ascii_lowercase();
    if host == "github.com" && kind == Kind::Code {
        let path = path.trim_end_matches('/').to_ascii_lowercase();
        let path = path.strip_suffix(".git").unwrap_or(&path);
        if path.split('/').count() != 2
            || path.split('/').any(|s| {
                s.is_empty()
                    || s == "."
                    || s == ".."
                    || !s
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
            })
        {
            return Err("GitHub code sources need an owner/repository URL".into());
        }
        return Ok(format!("https://github.com/{path}"));
    }
    Ok(format!("https://{host}/{path}"))
}

fn normalize(input: Vec<Source>) -> Result<Vec<Source>, String> {
    if input.len() > 48 {
        return Err("At most 48 source candidates".into());
    }
    let mut seen = BTreeSet::new();
    let mut sources = Vec::new();
    for mut item in input {
        item.location = reference(&item.location, item.kind)?;
        if let Some(title) = &item.title {
            text(title, "source title", 512)?;
        }
        if let Some(note) = &item.note {
            text(note, "source note", 2048)?;
        }
        if seen.insert(item.location.clone()) {
            sources.push(item);
        }
    }
    Ok(sources)
}

pub fn sources(input: Value) -> Result<Value, String> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Catalog {
        sources: Vec<Source>,
    }
    let catalog: Catalog = serde_json::from_value(input).map_err(|e| e.to_string())?;
    Ok(json!(normalize(catalog.sources)?))
}

fn one() -> usize {
    1
}
fn default_dir() -> String {
    "research".to_owned()
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Study {
    pub sources: Vec<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    table: Option<RegisteredTable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hypothesis: Option<String>,
    #[serde(default = "one")]
    pub rounds: usize,
    #[serde(default = "default_dir")]
    pub output_dir: String,
}

impl Study {
    pub fn local_sources(&self) -> impl Iterator<Item = &str> {
        self.sources
            .iter()
            .filter_map(|s| s.location.strip_prefix("repo:"))
    }
    pub fn validate(&mut self) -> Result<(), String> {
        self.sources = normalize(std::mem::take(&mut self.sources))?;
        if let Some(t) = &self.table {
            text(&t.metric, "registered metric", 512)?;
            text(&t.unit, "registered unit", 192)?;
            let valid = self.sources.iter().enumerate().any(|(i, s)| {
                t.source == format!("S{}", i + 1)
                    && s.kind == Kind::Dataset
                    && s.location.starts_with("repo:")
            });
            if !valid || self.rounds == 0 {
                return Err(
                    "Table comparisons need a local dataset source and at least one round".into(),
                );
            }
        }
        if self.sources.len() > 24
            || self.rounds > 3
            || (self.rounds > 0 && self.sources.is_empty())
        {
            return Err(
                "Use 0..=3 rounds and at most 24 sources. Experiments need at least one source."
                    .into(),
            );
        }
        if !valid_path(&self.output_dir)
            || self.output_dir.len() > 96
            || self.output_dir.contains(' ')
            || !self.output_dir.is_ascii()
        {
            return Err("Use a short project-relative outputDir, e.g. studies/fit".into());
        }
        let dir = self.output_dir.to_ascii_lowercase();
        if self.rounds > 0
            && self.local_sources().any(|p| {
                let p = p.to_ascii_lowercase();
                p == dir || p.starts_with(&format!("{dir}/")) || dir.starts_with(&format!("{p}/"))
            })
        {
            return Err("Keep input sources outside the output directory".into());
        }
        if let Some(h) = &self.hypothesis {
            text(h, "hypothesis", 2048)?;
        }
        if json!(self.sources).to_string().len() > 24576 {
            return Err(
                "Source catalog exceeds 24 KiB. Shorten notes or select fewer sources.".into(),
            );
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Minimize,
    Maximize,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RegisteredTable {
    source: String,
    metric: String,
    unit: String,
    direction: Direction,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Protocol {
    hypothesis: String,
    baseline: String,
    method: String,
    metric: String,
    unit: String,
    direction: Direction,
    cases: Vec<String>,
    sources: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Observation {
    case_id: String,
    baseline: f64,
    candidate: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Round {
    method: String,
    command: String,
    environment: String,
    unit: String,
    observations: Vec<Observation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    study: Study,
    protocol: Protocol,
    rounds: Vec<Round>,
    manuscript: Option<String>,
}

fn citation(id: &str, prefix: char, limit: usize) -> bool {
    id.strip_prefix(prefix)
        .and_then(|s| s.parse::<usize>().ok())
        .is_some_and(|i| (1..=limit).contains(&i) && id == format!("{prefix}{i}"))
}

impl Protocol {
    fn validate(&self, study: &Study) -> Result<(), String> {
        if let Some(t) = &study.table
            && (self.metric != t.metric
                || self.unit != t.unit
                || self.direction != t.direction
                || !self.sources.contains(&t.source))
        {
            return Err(
                "Keep the metric, unit, direction and source of the registered table".into(),
            );
        }
        for (field, item) in [
            ("hypothesis", &self.hypothesis),
            ("method", &self.method),
            ("baseline", &self.baseline),
            ("metric", &self.metric),
            ("unit", &self.unit),
        ] {
            text(item, field, 2048)?;
        }
        if study
            .hypothesis
            .as_ref()
            .is_some_and(|h| h != &self.hypothesis)
        {
            return Err("Protocol differs from the supplied hypothesis".into());
        }
        if self.sources.is_empty()
            || self
                .sources
                .iter()
                .any(|id| !citation(id, 'S', study.sources.len()))
            || self.sources.iter().collect::<BTreeSet<_>>().len() != self.sources.len()
        {
            return Err("Protocol requires distinct catalog ids such as S1".into());
        }
        if !(1..=1000).contains(&self.cases.len())
            || self.cases.iter().collect::<BTreeSet<_>>().len() != self.cases.len()
        {
            return Err("Register 1..=1000 distinct case ids before the experiment".into());
        }
        for id in &self.cases {
            text(id, "case id", 128)?;
            if id.trim() != id || id.chars().any(char::is_control) {
                return Err("Invalid case id".into());
            }
        }
        Ok(())
    }
}

fn is_citation_token(token: &str) -> bool {
    let mut bytes = token.bytes();
    matches!(bytes.next(), Some(b'S' | b'R'))
        && token.len() >= 2
        && bytes.all(|b| b.is_ascii_digit())
}

/// The id a part starts with. A source may be followed by a locator, a round has to stand alone.
fn leading_citation(part: &str) -> Option<&str> {
    if is_citation_token(part) {
        return Some(part);
    }
    let digits = part.strip_prefix('S')?;
    let rest = digits.trim_start_matches(|c: char| c.is_ascii_digit());
    let id = &part[..part.len() - rest.len()];
    let locator = !rest.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !rest.trim_start().starts_with(['=', '<', '>', '±']);
    (is_citation_token(id) && locator).then_some(id)
}

fn check_paper(paper: &str, study: &Study, protocol: &Protocol) -> Result<(), String> {
    text(paper, "manuscript", 262144)?;
    let mut cited = BTreeSet::new();
    for part in paper.split('[').skip(1) {
        if let Some((inside, _)) = part.split_once(']') {
            // A group may carry locators: [S1, p. 3] or [S1 p. 3]. R also means statistics, as in
            // [R2 = 0.95] or [R2, 95% CI 0.8-0.9], so R ids count strictly only on their own.
            let parts: Vec<&str> = inside
                .split([',', ';', '，', '；', '、'])
                .map(str::trim)
                .collect();
            let only_ids = parts.iter().all(|p| is_citation_token(p));
            for id in parts.iter().filter_map(|p| leading_citation(p)) {
                if id.starts_with('R') && !only_ids && !citation(id, 'R', study.rounds) {
                    continue;
                }
                if !citation(id, 'S', study.sources.len()) && !citation(id, 'R', study.rounds) {
                    return Err(format!(
                        "Unknown source or round citation [{}]",
                        id.chars().take(32).collect::<String>()
                    ));
                }
                cited.insert(id);
            }
        }
    }
    for id in protocol
        .sources
        .iter()
        .cloned()
        .chain((1..=study.rounds).map(|i| format!("R{i}")))
    {
        if !cited.contains(id.as_str()) {
            return Err(format!("Manuscript is missing [{id}]"));
        }
    }
    Ok(())
}

// Neumaier compensation retains small residuals during cancellation. If the
// sum itself overflows, normalize before summing to keep a finite mean.
fn mean(values: &[f64]) -> f64 {
    let sum = |scale: f64| {
        let mut total = 0.0_f64;
        let mut error = 0.0;
        for value in values {
            let value = value / scale;
            let next = total + value;
            error += if total.abs() >= value.abs() {
                (total - next) + value
            } else {
                (value - next) + total
            };
            total = next;
        }
        (total + error) / values.len() as f64 * scale
    };
    let result = sum(1.0);
    if result.is_finite() {
        result
    } else {
        sum(values.iter().map(|v| v.abs()).fold(0.0, f64::max))
    }
}

// Avoid dependence on the order in which workers emit their measurements.
// Positive improvement always favors the candidate, even for loss metrics.
fn summarize(
    protocol: &Protocol,
    round: &Round,
    baseline: &mut BTreeMap<String, f64>,
    number: usize,
) -> Result<Value, String> {
    text(&round.command, "reproduction command", 4096)?;
    text(&round.environment, "environment", 2048)?;
    text(&round.method, "round method", 2048)?;
    if round.unit != protocol.unit {
        return Err(format!("Round {number} unit differs from protocol"));
    }
    let rows: BTreeMap<_, _> = round
        .observations
        .iter()
        .map(|row| (&row.case_id, row))
        .collect();
    if rows.len() != protocol.cases.len() || rows.len() != round.observations.len() {
        return Err(format!(
            "Round {number} requires one observation per registered case"
        ));
    }
    let mut wins = 0;
    let mut losses = 0;
    let mut deltas = Vec::new();
    let (mut base, mut candidate) = (Vec::new(), Vec::new());
    for id in &protocol.cases {
        let row = rows
            .get(id)
            .ok_or_else(|| format!("Missing case {id} in round {number}"))?;
        if *baseline.entry(id.clone()).or_insert(row.baseline) != row.baseline {
            return Err(format!("Baseline changed for {id} in round {number}"));
        }
        base.push(row.baseline);
        candidate.push(row.candidate);
        let delta = match protocol.direction {
            Direction::Maximize => row.candidate - row.baseline,
            Direction::Minimize => row.baseline - row.candidate,
        };
        if delta > 0.0 {
            wins += 1;
        } else if delta < 0.0 {
            losses += 1;
        }
        deltas.push(delta);
    }
    let n = rows.len() as f64;
    let (base, candidate, improvement) = (mean(&base), mean(&candidate), mean(&deltas));
    let sd = (n > 1.0).then(|| {
        let scale = deltas.iter().map(|x| x.abs()).fold(0.0, f64::max);
        if scale == 0.0 {
            return 0.0;
        }
        let squares = deltas
            .iter()
            .map(|x| {
                let gap = x - improvement;
                let scaled = if gap.is_finite() {
                    gap / scale
                } else {
                    x / scale - improvement / scale
                };
                scaled.powi(2)
            })
            .sum::<f64>();
        (squares / (n - 1.0)).sqrt() * scale
    });
    if ![base, candidate, improvement, sd.unwrap_or(0.0)]
        .iter()
        .all(|x| x.is_finite())
    {
        return Err("Non-finite measurement or aggregate".into());
    }
    deltas.sort_by(f64::total_cmp);
    Ok(
        json!({"round":number,"method":round.method,"pairs":rows.len(),
              "baselineMean":base,"candidateMean":candidate,"improvement":improvement,
              "wins":wins,"losses":losses,"ties":rows.len()-wins-losses,
              "minImprovement":deltas.first(),"maxImprovement":deltas.last(),"pairedSD":sd}),
    )
}

pub fn assess(input: Value) -> Result<Value, String> {
    let mut e: Evidence =
        serde_json::from_value(input).map_err(|err| format!("Invalid evidence: {err}"))?;
    e.study.validate()?;
    if e.study.rounds == 0 || e.rounds.len() > e.study.rounds {
        return Err("Experiment count does not match the study".into());
    }
    e.protocol.validate(&e.study)?;
    let mut baseline = BTreeMap::new();
    let mut summaries = Vec::new();
    for (i, r) in e.rounds.iter().enumerate() {
        summaries.push(summarize(&e.protocol, r, &mut baseline, i + 1)?);
    }
    let complete = e.rounds.len() == e.study.rounds;
    if let Some(paper) = &e.manuscript {
        if !complete {
            return Err("Incomplete evidence for the manuscript".into());
        }
        check_paper(paper, &e.study, &e.protocol)?;
    }
    Ok(
        json!({"rounds":summaries,"complete":complete,"metric":e.protocol.metric,
        "unit":e.protocol.unit,"direction":e.protocol.direction,"manuscriptChecked":e.manuscript.is_some()}),
    )
}
