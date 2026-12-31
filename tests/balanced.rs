use serde_json::{Value, json};
use worker_orchestrator::execute;

fn plan(input: Value) -> Value {
    execute("plan", input).unwrap()
}

#[test]
fn chooses_shorter_resource_schedule_even_without_rendering_timeline() {
    let mut req: Value =
        serde_json::from_str(include_str!("../examples/weighted-plan.json")).unwrap();
    let baseline = plan(req.clone());
    assert_eq!(baseline["timeline"]["makespan"], 11);
    assert!(baseline.get("optimization").is_none());
    req["scheduling"] = json!("critical");
    assert_eq!(plan(req.clone()), baseline);
    req["scheduling"] = json!("balanced");
    let mut output = plan(req.clone());
    assert_eq!(output["start"], json!(["spec", "docs"]));
    assert_eq!(output["criticalPath"], baseline["criticalPath"]);
    assert_eq!(output["remainingPath"], baseline["remainingPath"]);
    assert_eq!(
        output["optimization"],
        json!({
            "baselineMakespan":11,"makespan":9,"lowerBound":9,"strategy":"downstream"
        })
    );
    assert_eq!(output["timeline"]["makespan"], 9);
    assert!(
        output["waiting"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == "bench" && row["reason"].as_str().unwrap().contains("Engine"))
    );
    req["timeline"] = json!(false);
    output.as_object_mut().unwrap().remove("timeline");
    assert_eq!(plan(req.clone()), output);
    req["tasks"][1]["priority"] = json!(1);
    let protected = plan(req);
    assert_eq!(protected["start"], baseline["start"]);
    assert_eq!(protected["optimization"]["strategy"], "critical");
    assert_eq!(protected["optimization"]["makespan"], 11);
}

#[test]
fn chooses_non_overlapping_work_when_a_broad_writer_would_stall_other_workers() {
    let input = json!({"maxParallel":2,"scheduling":"balanced","timeline":true,"tasks":[
        {"id":"both","files":["src/**"],"weight":4},
        {"id":"x","files":["src/x.rs"],"weight":3},
        {"id":"y","files":["src/y.rs"],"weight":3},
        {"id":"test","role":"research","dependsOn":["x","y"],"weight":1}
    ]});
    let output = plan(input);
    assert_eq!(output["start"], json!(["x", "y"]));
    assert_eq!(output["optimization"]["baselineMakespan"], 8);
    assert_eq!(output["optimization"]["makespan"], 7);
    assert_eq!(output["timeline"]["tasks"][2]["start"], 3);
    assert_eq!(output["risk"]["requireAcceptance"], true);
}

#[test]
fn bound_counts_only_live_work_and_does_not_overstate_overcommitted_slots() {
    let mut input = json!({"maxParallel":1,"engineLimits":{"a":1},"scheduling":"balanced","timeline":true,"tasks":[
        {"id":"past","state":"done","weight":200},
        {"id":"a","engine":"a","state":"running","weight":4},
        {"id":"b","engine":"a","state":"preparing","weight":4},
        {"id":"c","engine":"a","state":"finishing","weight":4},
        {"id":"bad","state":"failed"},
        {"id":"skip","dependsOn":["bad"],"weight":1000},
        {"id":"future","dependsOn":["b"],"weight":2}
    ]});
    let p = plan(input.clone());
    assert_eq!(p["optimization"]["lowerBound"], 6);
    assert_eq!(p["optimization"]["makespan"], 6);
    assert_eq!(p["timeline"]["peakParallel"], 3);
    input["tasks"] = json!([{"id":"done","state":"done"}]);
    let empty = plan(input.clone());
    assert_eq!(
        empty["optimization"],
        json!({"lowerBound":0,"makespan":0,"baselineMakespan":0,"strategy":"critical"})
    );
    input["scheduling"] = json!("unknown");
    assert!(execute("plan", input).is_err());
}

#[test]
fn active_work_does_not_wait_again_for_its_parents() {
    for state in ["queued", "preparing", "running", "finishing"] {
        let result = plan(
            json!({"scheduling":"balanced","timeline":true,"maxParallel":2,"tasks":[
                {"id":"parent","state":state,"weight":4},
                {"id":"child","dependsOn":["parent"],"state":"running","weight":4},
                {"id":"finish","dependsOn":["child"]}
            ]}),
        );
        assert_eq!(result["criticalPath"], json!(["parent", "child", "finish"]));
        assert_eq!(result["remainingPath"], json!(["child", "finish"]));
        assert_eq!(result["optimization"]["lowerBound"], 5);
        assert_eq!(result["timeline"]["makespan"], 5);
    }
}

#[test]
fn balanced_is_deterministic_and_never_projects_a_regression() {
    for seed in 1..=40_usize {
        let tasks: Vec<_> = (0..19_usize)
            .map(|i| {
                let deps: Vec<_> = (0..i)
                    .filter(|&j| (i * 17 + j * 13 + seed * 7) % 11 == 0)
                    .map(|j| j.to_string())
                    .collect();
                json!({"id":i.to_string(),"dependsOn":deps,"priority": (i+seed)%3,
                "engine":if i%3==0 {"x"} else {"y"},"files":[format!("f{}",(i*seed)%7)],
                "weight":(i*i+3*seed)%9+1})
            })
            .collect();
        let mut req = json!({"maxParallel":2+seed%4,"timeline":true,"engineLimits":{"x":1,"y":2},"tasks":tasks});
        let base = plan(req.clone());
        req["scheduling"] = json!("balanced");
        let result = plan(req.clone());
        assert_eq!(result, plan(req));
        let opt = &result["optimization"];
        assert_eq!(opt["baselineMakespan"], base["timeline"]["makespan"]);
        assert_eq!(opt["makespan"], result["timeline"]["makespan"]);
        assert!(opt["makespan"].as_u64().unwrap() <= opt["baselineMakespan"].as_u64().unwrap());
        assert!(opt["lowerBound"].as_u64().unwrap() <= opt["makespan"].as_u64().unwrap());
        assert_eq!(result["timeline"]["tasks"].as_array().unwrap().len(), 19);
        if opt["makespan"] == opt["baselineMakespan"] {
            assert_eq!(result["timeline"], base["timeline"]);
        }
    }
}
