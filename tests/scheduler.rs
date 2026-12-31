use serde_json::{Value, json};
use worker_orchestrator::execute;

fn plan(input: Value) -> Value {
    execute("plan", input).unwrap()
}

#[test]
fn a_dead_branch_cannot_outrank_a_viable_chain() {
    for state in ["failed", "cancelled", "timeout", "interrupted", "blocked"] {
        let result = plan(json!({"maxParallel":1, "tasks":[
            {"id":"old"}, {"id":"bad","state":state},
            {"id":"join","dependsOn":["old","bad"]},
            {"id":"report","dependsOn":["join"]},
            {"id":"useful"}, {"id":"check","dependsOn":["useful"]}
        ]}));
        assert_eq!(result["start"], json!(["useful"]), "{state}");
        assert_eq!(result["criticalPath"], json!(["old", "join", "report"]));
        assert_eq!(result["remainingPath"], json!(["useful", "check"]));
        assert_eq!(result["remainingWeight"], 2);
        assert_eq!(result["blocked"].as_array().unwrap().len(), 2);
        assert!(result.get("timeline").is_none());
    }
}

#[test]
fn weights_break_priority_ties_without_changing_the_structural_path() {
    let output = plan(json!({"maxParallel":4,"tasks":[
        {"id":"a"}, {"id":"b","dependsOn":["a"]}, {"id":"c","dependsOn":["b"]},
        {"id":"heavy","weight":4},
        {"id":"root","weight":2},{"id":"child","weight":3,"dependsOn":["root"]},
        {"id":"urgent","priority":1}
    ]}));
    assert_eq!(output["start"], json!(["urgent", "root", "heavy", "a"]));
    assert_eq!(output["criticalPath"], json!(["a", "b", "c"]));
    assert_eq!(output["remainingPath"], json!(["root", "child"]));
    assert_eq!(output["remainingWeight"], 5);
}

#[test]
fn invalid_weights_and_non_boolean_timeline_are_rejected() {
    for weight in [
        json!(0),
        json!(-2),
        json!(1.25),
        json!(1_000_001),
        json!(null),
        json!("3"),
    ] {
        assert!(
            execute(
                "plan",
                json!({"maxParallel":1,"tasks":[{"id":"bad","weight":weight}]})
            )
            .is_err(),
            "{weight}"
        );
    }
    assert!(
        execute(
            "plan",
            json!({"maxParallel":1,"timeline":1,"tasks":[{"id":"a"}]})
        )
        .is_err()
    );
}

#[test]
fn timeline_respects_engines_overlap_fan_in_and_early_release() {
    let mut request = json!({"maxParallel":3,"timeline":true,"engineLimits":{"a":1},"tasks":[
        {"id":"edit","engine":"a","weight":3,"files":["src/**"]},
        {"id":"audit","role":"review","weight":2,"dependsOn":["edit"]},
        {"id":"other","engine":"a","weight":1,"priority":0},
        {"id":"conflict","files":["src/x.rs"],"weight":2},
        {"id":"slow","weight":6},
        {"id":"finish","dependsOn":["audit","slow","conflict","other"]}
    ]});
    let output = plan(request.clone());
    assert_eq!(output["start"], json!(["slow", "edit"]));
    assert_eq!(output["remainingPath"], json!(["slow", "finish"]));
    assert_eq!(
        output["timeline"],
        json!({"makespan":7,"peakParallel":3,"tasks":[
            {"id":"slow","start":0,"end":6},
            {"id":"edit","start":0,"end":3},
            {"id":"audit","start":3,"end":5},
            {"id":"conflict","start":3,"end":5},
            {"id":"other","start":5,"end":6},
            {"id":"finish","start":6,"end":7}
        ]})
    );
    request["workflow"] = json!("advisory");
    let advisory = plan(request);
    assert_eq!(advisory["start"], json!(["slow", "edit", "conflict"]));
    assert_eq!(advisory["timeline"]["tasks"][3]["start"], 3);
}

#[test]
fn active_work_is_reserved_and_completed_or_blocked_tasks_have_no_duration() {
    let mut request = json!({"maxParallel":1,"timeline":true,"tasks":[
        {"id":"already","state":"done","weight":80},
        {"id":"a","state":"preparing","weight":2,"dependsOn":["already"]},
        {"id":"b","state":"finishing","weight":3},
        {"id":"c","dependsOn":["a"],"weight":2},
        {"id":"d","state":"failed"},{"id":"dead","dependsOn":["d"],"weight":90}
    ]});
    let output = plan(request.clone());
    assert_eq!(output["remainingPath"], json!(["a", "c"]));
    assert_eq!(output["remainingWeight"], 4);
    assert_eq!(output["start"], json!([]));
    assert_eq!(output["timeline"]["peakParallel"], 2);
    assert_eq!(output["timeline"]["tasks"].as_array().unwrap().len(), 3);
    assert_eq!(output["timeline"]["tasks"][0]["active"], true);
    assert_eq!(
        output["timeline"]["tasks"][2],
        json!({"id":"c","start":3,"end":5})
    );
    request["tasks"][0]["tokens"] = json!(1);
    request["maxTokens"] = json!(1);
    let exhausted = plan(request);
    assert_eq!(exhausted["remainingPath"], json!(["b"]));
    assert_eq!(exhausted["timeline"]["makespan"], 3);
    let empty =
        plan(json!({"maxParallel":1,"timeline":true,"tasks":[{"id":"one","state":"done"}]}));
    assert_eq!(empty["remainingPath"], json!([]));
    assert_eq!(empty["remainingWeight"], 0);
    assert_eq!(
        empty["timeline"],
        json!({"makespan":0,"peakParallel":0,"tasks":[]})
    );
}

#[test]
fn maximum_depth_and_weight_stay_exact() {
    let tasks: Vec<_> = (0..1024usize)
        .rev()
        .map(|i| {
            let deps: Vec<_> = i
                .checked_sub(1)
                .into_iter()
                .map(|p| p.to_string())
                .collect();
            json!({"id":i.to_string(),"dependsOn":deps,"weight":1_000_000})
        })
        .collect();
    let result = plan(json!({"maxParallel":12,"timeline":true,"tasks":tasks}));
    assert_eq!(result["remainingWeight"], 1_024_000_000);
    assert_eq!(result["timeline"]["makespan"], 1_024_000_000);
    assert_eq!(result["timeline"]["peakParallel"], 1);
    assert_eq!(result["timeline"]["tasks"][1023]["id"], "1023");
}
