use serde_json::{Value, json};
use worker_orchestrator::execute;

fn evidence() -> Value {
    json!({
        "targets":["merge"], "requireReview":true,
        "taskTable":[
            {"id":"x","state":"done","headSha":"left","attempt":2},
            {"id":"y","state":"done","headSha":"right","attempt":1},
            {"id":"merge","state":"done","headSha":"both","attempt":3,"changed":1},
            {"id":"check","state":"done","role":"review","headSha":"both","attempt":1,"verdict":"PASS"}
        ],
        "compact":{
            "shas":["both","left","right"],
            "dependsOn":[[],[],[1,0],[2]],
            "pins":[[],[],[[0,1,2],[1,2,1]],[[2,0,3]]]
        }
    })
}

#[test]
fn compact_order_uses_the_declared_dependencies_and_checks_side_reviews() {
    let mut req = evidence();
    let out = execute("gate", req.clone()).unwrap();
    assert_eq!(out["order"], json!(["y", "x", "merge"]));
    req["taskTable"][3]["verdict"] = json!("REVISE");
    assert!(execute("gate", req).unwrap_err().contains("no valid PASS"));
}

#[test]
fn compact_pins_preserve_parent_identity_commit_and_attempt() {
    for replacement in [
        json!([1, 1, 2]), // duplicate y instead of x
        json!([0, 2, 2]), // another valid index, wrong commit
        json!([0, 1, 1]), // same commit from an older attempt
    ] {
        let mut req = evidence();
        req["compact"]["pins"][2][0] = replacement;
        assert!(execute("gate", req).is_err());
    }
    let mut req = evidence();
    req["taskTable"][2]["attempt"] = json!(4);
    assert_eq!(
        execute("gate", req).unwrap_err(),
        "Task check has stale input from merge; refresh it before integration"
    );
}

#[test]
fn malformed_or_mixed_tables_never_fall_back_to_raw_evidence() {
    for (path, value) in [
        ("/compact", Value::Null),
        ("/compact/dependsOn", json!([[], [], [1, 0]])),
        ("/compact/pins", json!([])),
        ("/compact/dependsOn/2/0", json!(4)),
        ("/compact/pins/2/0", json!([4, 1, 2])),
        ("/compact/pins/2/0", json!([0, 3, 2])),
        ("/compact/pins/2/0", json!([0, -1, 2])),
        ("/compact/pins/2/0", json!([0, 1])),
        ("/compact/pins/2/0", json!([0, 1, 2, 3])),
    ] {
        let mut req = evidence();
        *req.pointer_mut(path).unwrap() = value;
        req["requireReview"] = json!(false);
        assert!(execute("gate", req).is_err(), "{path}");
    }
    for field in ["pins", "dependsOn"] {
        let mut req = evidence();
        req["taskTable"][0][field] = json!([]);
        assert!(execute("gate", req).is_err());
    }
}

#[test]
fn compact_requires_both_parts_and_cannot_be_mistaken_for_raw_tasks() {
    let mut req = evidence();
    req["requireReview"] = json!(false);
    let mut no_rows = req.clone();
    no_rows.as_object_mut().unwrap().remove("compact");
    assert!(execute("gate", no_rows).is_err());
    req["tasks"] = req["taskTable"].take();
    req.as_object_mut().unwrap().remove("taskTable");
    assert!(execute("gate", req).is_err());
}
