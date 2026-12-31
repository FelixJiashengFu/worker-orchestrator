use serde_json::{Value, json};
use worker_orchestrator::execute;

// Drive a virtual worker pool exclusively from ordinary plan responses. In
// particular, the forecast never tells the replay when to advance the clock.
fn replay(mut snapshot: Value) {
    let mut now = 0;
    let mut peak = 0;
    let mut intervals = vec![];
    let mut ends = vec![None; snapshot["tasks"].as_array().unwrap().len()];
    let mut forecast = Value::Null;
    let duration = |task: &Value| task["weight"].as_u64().unwrap_or(1);
    loop {
        let step = execute("plan", snapshot.clone()).unwrap();
        let mut request = snapshot.clone();
        request["timeline"] = json!(true);
        let mut preview = execute("plan", request).unwrap();
        let timeline = preview.as_object_mut().unwrap().remove("timeline").unwrap();
        assert_eq!(
            preview, step,
            "decisions including waiting and blocked at {now}"
        );
        let tasks = snapshot["tasks"].as_array_mut().unwrap();
        if now == 0 {
            forecast = timeline;
            for (i, task) in tasks.iter().enumerate() {
                if matches!(
                    task["state"].as_str(),
                    Some("running" | "preparing" | "finishing")
                ) {
                    let end = duration(task);
                    ends[i] = Some(end);
                    intervals.push(json!({"id":task["id"], "start":0, "end":end, "active":true}));
                }
            }
        }
        for blocked in step["blocked"].as_array().unwrap() {
            let task = tasks.iter_mut().find(|t| t["id"] == blocked["id"]).unwrap();
            task["state"] = json!("blocked");
        }
        for id in step["start"].as_array().unwrap() {
            let i = tasks.iter().position(|t| t["id"] == *id).unwrap();
            let task = &mut tasks[i];
            assert!(matches!(task["state"].as_str(), None | Some("queued")));
            task["state"] = json!("running");
            let end = now + duration(task);
            ends[i] = Some(end);
            intervals.push(json!({"id":id, "start":now, "end":end}));
        }
        peak = peak.max(ends.iter().flatten().count());
        let Some(next) = ends.iter().flatten().min().copied() else {
            assert_eq!(step["waiting"], json!([]));
            assert!(
                tasks
                    .iter()
                    .all(|t| matches!(t["state"].as_str(), Some("done" | "blocked" | "failed")))
            );
            break;
        };
        now = next;
        for (i, end) in ends.iter_mut().enumerate() {
            if *end == Some(now) {
                tasks[i]["state"] = json!("done");
                *end = None;
            }
        }
    }
    assert_eq!(
        forecast,
        json!({"tasks":intervals, "makespan":now, "peakParallel":peak})
    );
}

#[test]
fn projected_intervals_match_replanning_at_every_completion() {
    let tasks = json!([
        {"id":"join","dependsOn":["api","docs","scan"],"role":"review","engine":"a"},
        {"id":"long","state":"running","engine":"a","files":["src/**"],"weight":6,"tokens":10},
        {"id":"fast","state":"preparing","engine":"b","weight":2},
        {"id":"tie","state":"finishing","engine":"c","weight":2},
        {"id":"api","files":["SRC/api.rs"],"engine":"b","priority":10,"weight":3},
        {"id":"docs","dependsOn":["fast","tie","ready"],"engine":"c","weight":4},
        {"id":"scan","role":"research","files":["."],"engine":"a","weight":2},
        {"id":"next","dependsOn":["fast"],"engine":"b","files":["docs/**"],"weight":3},
        {"id":"again","engine":"c","files":["docs/readme.md"],"weight":2},
        {"id":"ready","state":"done"},
        {"id":"lost","state":"failed"},
        {"id":"dead","dependsOn":["lost","fast"]},
        {"id":"tail","dependsOn":["dead","join"],"weight":100}
    ]);
    for workflow in ["adaptive", "advisory"] {
        for slots in [2, 4, 7] {
            replay(
                json!({"tasks":tasks,"workflow":workflow,"maxParallel":slots,
                "engineLimits":{"a":1,"b":1,"c":2}}),
            );
        }
    }
    replay(json!({"tasks":tasks,"maxParallel":4,"maxTokens":10}));
}
