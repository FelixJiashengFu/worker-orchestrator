use serde_json::{Value, json};
use worker_orchestrator::execute;

fn pin(id: &str) -> Value {
    json!({"id":id, "headSha":format!("head-{id}"), "attempt":1})
}

fn done(id: &str, role: &str, deps: &[&str]) -> Value {
    let mut task = pin(id);
    task["role"] = json!(role);
    task["state"] = json!("done");
    task["dependsOn"] = json!(deps);
    task["pins"] = Value::Array(deps.iter().map(|dep| pin(dep)).collect());
    match role {
        "implement" => task["changed"] = json!(1),
        "review" => task["verdict"] = json!("PASS"),
        _ => {}
    }
    task
}

fn gate(mut evidence: Vec<Value>) -> Result<Value, String> {
    evidence.push(done("code", "implement", &[]));
    execute(
        "gate",
        json!({"targets":["code"], "requireReview":true, "tasks":evidence}),
    )
}

#[test]
fn a_cycle_in_a_required_reviewers_inputs_cannot_approve_the_target() {
    let err = gate(vec![
        done("review", "review", &["code", "left"]),
        done("left", "research", &["right"]),
        done("right", "research", &["left"]),
    ])
    .unwrap_err();
    assert!(err.to_lowercase().contains("cycle"), "{err}");
}

#[test]
fn a_matching_pin_cannot_mask_a_stale_pin_for_the_same_parent() {
    let mut review = done("review", "review", &["code"]);
    let mut stale = pin("code");
    stale["attempt"] = json!(2);
    review["pins"].as_array_mut().unwrap().push(stale);
    assert!(gate(vec![review]).is_err());
}

#[test]
fn a_pin_for_an_undeclared_dependency_is_rejected_even_if_current() {
    let mut review = done("review", "review", &["code"]);
    review["pins"].as_array_mut().unwrap().push(pin("other"));
    assert!(gate(vec![review, done("other", "research", &[])]).is_err());
}

#[test]
fn duplicate_dependencies_cannot_reuse_one_pin_or_supply_it_twice() {
    let mut review = done("review", "review", &["code", "code"]);
    assert!(gate(vec![review.clone()]).is_err());
    review["pins"].as_array_mut().unwrap().pop();
    assert!(gate(vec![review]).is_err());
}

#[test]
fn shared_review_ancestry_is_valid_and_unrelated_failures_stay_out_of_scope() {
    let result = gate(vec![
        done("review", "review", &["code", "left", "right"]),
        done("left", "research", &["shared"]),
        done("right", "research", &["shared"]),
        done("shared", "research", &[]),
        json!({"id":"unrelated","state":"failed","changed":1}),
    ])
    .unwrap();
    assert_eq!(result["order"], json!(["code"]));
}

#[test]
fn explicit_targets_follow_dependency_order_regardless_of_pin_order() {
    let mut merge = done("merge", "implement", &["right", "left"]);
    merge["pins"].as_array_mut().unwrap().reverse();
    let input = json!({
        "targets":["merge", "right", "other"],
        "tasks":[
            merge,
            done("left", "implement", &["base"]),
            done("right", "implement", &["base"]),
            done("base", "implement", &[]),
            done("other", "implement", &[]),
            done("unused", "research", &["unused"]),
        ]
    });
    assert_eq!(
        execute("gate", input).unwrap()["order"],
        json!(["base", "right", "left", "merge", "other"])
    );
}

#[test]
fn a_review_cannot_pull_in_an_unselected_transitive_change() {
    let err = gate(vec![
        done("review", "review", &["code", "context"]),
        done("context", "research", &["other"]),
        done("other", "implement", &[]),
    ])
    .unwrap_err();
    assert!(
        err.contains("Joint review") && err.contains("other"),
        "{err}"
    );
}
