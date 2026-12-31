use serde_json::{Value, json};
use worker_orchestrator::execute;

fn plan(tasks: Value) -> Value {
    execute(
        "plan",
        json!({"maxParallel":2, "timeline":true, "tasks":tasks}),
    )
    .unwrap()
}

fn ids(rows: &Value) -> Vec<&str> {
    rows.as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect()
}

fn done(id: &str, parents: &[&str]) -> Value {
    let pins: Vec<_> = parents
        .iter()
        .map(|p| json!({"id":p,"headSha":format!("private-{p}"),"attempt":1}))
        .collect();
    json!({"id":id,"state":"done","attempt":1,"headSha":format!("private-{id}"),"dependsOn":parents,"pins":pins})
}

#[test]
fn same_commit_retry_invalidates_completed_descendants_before_dispatch() {
    let mut base = done("base", &[]);
    base["attempt"] = json!(2);
    let result = plan(json!([
        {"id":"leaf","dependsOn":["new"],"weight":100},
        {"id":"new","dependsOn":["review","free"],"weight":90},
        done("review", &["code"]), done("code", &["base"]), base, {"id":"free"}
    ]));
    assert_eq!(ids(&result["blocked"]), ["new", "leaf"]);
    assert_eq!(ids(&result["stale"]), ["code", "review"]);
    assert!(
        result["blocked"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("stale")
    );
    assert_eq!(result["start"], json!(["free"]));
    assert_eq!(result["remainingPath"], json!(["free"]));
    assert_eq!(result["remainingWeight"], 1);
    assert_eq!(ids(&result["timeline"]["tasks"]), ["free"]);
    assert!(!result.to_string().contains("private-"));
}

#[test]
fn matching_pins_cannot_reuse_a_failed_or_restarting_parent() {
    for state in [
        "failed",
        "cancelled",
        "timeout",
        "blocked",
        "interrupted",
        "queued",
        "preparing",
        "running",
        "finishing",
    ] {
        let mut parent = done("base", &[]);
        parent["state"] = json!(state);
        let result =
            plan(json!([parent, done("code", &["base"]), {"id":"next","dependsOn":["code"]}]));
        assert_eq!(ids(&result["blocked"]), ["next"], "{state}");
        assert_eq!(ids(&result["stale"]), ["code"], "{state}");
    }
}

#[test]
fn explicit_pins_must_cover_the_exact_current_inputs_in_any_order() {
    let run = |pins: Value| {
        let mut code = done("code", &["a", "b"]);
        code["pins"] = pins;
        plan(json!([done("a", &[]), done("b", &[]), code, {"id":"next","dependsOn":["code"]}]))
    };
    let a = json!({"id":"a","headSha":"private-a","attempt":1});
    let b = json!({"id":"b","headSha":"private-b","attempt":1});
    assert_eq!(run(json!([b, a]))["start"], json!(["next"]));
    for pins in [
        Value::Null,
        json!([]),
        json!("private-malformed"),
        json!([a]),
        json!([a, null]),
        json!([a, a]),
        json!([a, b, b]),
        json!([a, {"id":"b","headSha":"private-old","attempt":1}]),
        json!([a, {"id":"b","headSha":"private-b"}]),
        json!([a, {"id":"private-other","headSha":"private-b","attempt":1}]),
    ] {
        let result = run(pins);
        assert_eq!(ids(&result["blocked"]), ["next"]);
        assert_eq!(ids(&result["stale"]), ["code"]);
        assert!(!result.to_string().contains("private-"));
    }
}

#[test]
fn incomplete_or_mixed_identities_do_not_certify_a_completed_result() {
    for fields in [
        json!({"revision":0}),
        json!({"inputRevisions":[]}),
        json!({"attempt":1}),
        json!({"headSha":"private-a"}),
        json!({"attempt":1,"headSha":""}),
        json!({"attempt":1,"headSha":"private-a","revision":10}),
    ] {
        let mut task = fields;
        task["id"] = json!("a");
        task["state"] = json!("done");
        let p = plan(json!([task, {"id":"next","dependsOn":["a"]}, {"id":"free"}]));
        assert_eq!(ids(&p["stale"]), ["a"]);
        assert_eq!(ids(&p["blocked"]), ["next"]);
        assert_eq!(p["start"], json!(["free"]));
    }
}

#[test]
fn legacy_topology_and_new_attempts_do_not_reuse_old_pins() {
    let plain = plan(json!([
        {"id":"a","state":"done"}, {"id":"b","state":"done","dependsOn":["a"]},
        {"id":"next","dependsOn":["b"]}
    ]));
    assert_eq!(plain["stale"], json!([]));
    assert_eq!(plain["start"], json!(["next"]));
    for state in ["queued", "preparing", "running", "finishing"] {
        let mut retry = done("retry", &["base"]);
        retry["pins"][0]["attempt"] = json!(42);
        retry["state"] = json!(state);
        let p = plan(json!([done("base",&[]), retry, {"id":"next","dependsOn":["retry"]}]));
        assert_eq!(p["stale"], json!([]));
        assert_eq!(ids(&p["timeline"]["tasks"]), ["retry", "next"]);
    }
}

#[test]
fn compact_host_revisions_detect_missing_or_ambiguous_versions() {
    let run = |inputs: Value| {
        plan(json!([
            {"id":"a","state":"done","revision":12},
            {"id":"b","state":"done","revision":21},
            {"id":"c","state":"done","dependsOn":["b","a"],"revision":31,"inputRevisions":inputs},
            {"id":"d","state":"done","dependsOn":["c"],"revision":41,"inputRevisions":[31]},
            {"id":"next","dependsOn":["d"]}
        ]))
    };
    assert_eq!(run(json!([21, 12]))["start"], json!(["next"]));
    for inputs in [
        Value::Null,
        json!([21]),
        json!([21, 12, 12]),
        json!([12, 21]),
        json!([0, 12]),
        json!([21, 11]),
    ] {
        let p = run(inputs);
        assert_eq!(ids(&p["blocked"]), ["next"]);
        assert_eq!(ids(&p["stale"]), ["c", "d"]);
    }
}

#[test]
fn stale_revisions_propagate_through_a_reverse_chain_at_the_task_limit() {
    let mut tasks = vec![json!({"id":"end","dependsOn":["1022"]})];
    tasks.extend((1..=1022).rev().map(|i| {
        json!({"id":i.to_string(),"state":"done","revision":i+1,
            "dependsOn":[(i-1).to_string()],"inputRevisions":[i]})
    }));
    tasks.push(json!({"id":"0","state":"done","revision":9999}));
    let p = plan(Value::Array(tasks));
    assert_eq!(ids(&p["stale"]).len(), 1022);
    assert_eq!(ids(&p["blocked"]), ["end"]);
    assert_eq!(p["remainingWeight"], 0);
    assert_eq!(p["timeline"]["tasks"], json!([]));
}
