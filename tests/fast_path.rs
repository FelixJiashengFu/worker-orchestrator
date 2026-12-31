use serde_json::json;
use worker_orchestrator::execute;

#[test]
fn irrelevant_writers_cannot_change_the_independent_schedule() {
    let tasks = json!([
        {"id":"a","weight":3,"files":["src/a"]},
        {"id":"lib","weight":6,"files":["lib"]},
        {"id":"docs","weight":3,"files":["docs"]},
        {"id":"b","weight":3,"files":["src/b"]},
        {"id":"manual","weight":4,"files":["docs"]},
        {"id":"fix","weight":2,"files":["src/b"]}
    ]);
    let input = json!({"tasks":tasks,"maxParallel":2,"timeline":true,"scheduling":"balanced"});
    let original = execute("plan", input.clone()).unwrap();
    assert_eq!(original["optimization"]["makespan"], 11);
    for state in ["done", "failed", "blocked", "queued"] {
        let mut changed = input.clone();
        let list = changed["tasks"].as_array_mut().unwrap();
        list.push(json!({"id":"lost","state":"failed"}));
        list.push(json!({"id":"old","state":state,"files":["src/a"],"dependsOn":["lost"]}));
        let actual = execute("plan", changed).unwrap();
        assert_eq!(actual["timeline"], original["timeline"], "{state}");
        assert_eq!(actual["optimization"], original["optimization"]);
    }
}

#[test]
fn historical_overlap_cannot_create_new_contention_between_readers_and_writers() {
    let mut request = json!({"maxParallel":2,"scheduling":"balanced","engineLimits":{"a":1},"tasks":[
        {"id":"x","files":["x"],"engine":"a","weight":4},
        {"id":"read","role":"research","engine":"a"},
        {"id":"scan","role":"research","engine":"b","weight":6},
        {"id":"y","files":["y"],"engine":"b","weight":6}
    ]});
    let before = execute("plan", request.clone()).unwrap();
    request["tasks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"old","files":["x"],"state":"done"}));
    let after = execute("plan", request).unwrap();
    assert_eq!(after["optimization"], before["optimization"]);
}

#[test]
fn the_live_pump_matches_a_preview_including_wait_order_and_reasons() {
    let tasks = json!([
        {"id":"busy","state":"preparing","engine":"a","files":["src/**"]},
        {"id":"other","state":"finishing","engine":"a","files":["doc/**"]},
        {"id":"both","priority":9,"engine":"a","files":["src/a","doc/b"]},
        {"id":"limited","engine":"a","weight":20},
        {"id":"write","engine":"b","files":["lib"],"weight":3},
        {"id":"review","dependsOn":["write"],"role":"review"},
        {"id":"later","engine":"b","files":["lib/x"]},
        {"id":"read","role":"research","files":["."]}
    ]);
    for workflow in ["adaptive", "advisory"] {
        for cap in [1, 2, 3, 5, 8] {
            for engines in [json!({}), json!({"a":1,"b":1})] {
                let mut request = json!({"tasks":tasks,"workflow":workflow,"maxParallel":cap,"engineLimits":engines});
                let live = execute("plan", request.clone()).unwrap();
                request["timeline"] = json!(true);
                let mut preview = execute("plan", request).unwrap();
                preview.as_object_mut().unwrap().remove("timeline");
                assert_eq!(live, preview);
            }
        }
    }
}
