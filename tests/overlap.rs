use serde_json::json;
use std::cmp::Reverse;
use worker_orchestrator::execute;

#[test]
fn a_dense_cluster_cannot_serialize_unrelated_writers() {
    // 92 writers share 4,186 pairs. Exhausting a diagnostic budget must
    // neither invent conflicts outside this cluster nor miss late conflicts.
    let mut tasks: Vec<_> = (0..92)
        .map(|i| json!({"id":format!("api{i}"),"files":["src/api/**"]}))
        .collect();
    tasks[0]["state"] = json!("finishing");
    tasks.extend([
        json!({"id":"docs","files":["docs/**"]}),
        json!({"id":"sibling","files":["src/api2"]}),
        json!({"id":"late","files":["other","SRC\\api2\\index.ts"]}),
        json!({"id":"reader","role":"research","files":["."]}),
    ]);
    let p = execute("plan", json!({"tasks":tasks,"maxParallel":6})).unwrap();
    assert_eq!(p["start"], json!(["docs", "sibling", "reader"]));
    assert_eq!(p["waiting"].as_array().unwrap().len(), 92);
    assert_eq!(
        p["waiting"].as_array().unwrap().last().unwrap(),
        &json!({"id":"late","reason":"Shared files with sibling"})
    );
    assert!((1..=33).contains(&p["warnings"].as_array().unwrap().len()));
    assert!(
        p["risk"]["reasons"]
            .as_array()
            .unwrap()
            .contains(&json!("shared"))
    );
}

// Supply the normalized prefixes explicitly so the oracle doesn't reuse
// the planner's normalization, sorting, or overlap index.
type Scope = (&'static str, &'static str, bool);

fn intersects(a: Scope, b: Scope) -> bool {
    let covers = |(_, base, wildcard): Scope, (_, path, _): Scope| {
        path == base
            || path.starts_with(&format!("{base}/"))
            || (wildcard && path.starts_with(base))
    };
    covers(a, b) || covers(b, a)
}

#[test]
fn mixed_scopes_match_pairwise_selection_in_priority_order() {
    let scopes = [
        ("./src//API/.", "src/api", false),
        ("src/api/**", "src/api/", true),
        ("SRC\\Api\\a.ts", "src/api/a.ts", false),
        ("src/api2", "src/api2", false),
        ("src/api?/*.ts", "src/api", true),
        ("src/ap", "src/ap", false),
        ("src/api-client/**", "src/api-client/", true),
        ("ui/Ä.ts", "ui/ä.ts", false),
        ("UI/ä.ts", "ui/ä.ts", false),
        ("UI/ä.tsx", "ui/ä.tsx", false),
        ("ui/*.tsx", "ui/", true),
        ("lib", "lib", false),
        ("lib-old", "lib-old", false),
        ("lib/**", "lib/", true),
        (".", "", true),
    ];
    // Rotate the active writer. Priorities intentionally tie and the
    // overlapping completed and read-only tasks must reserve no paths.
    for (i, active) in scopes.iter().enumerate() {
        let state = ["preparing", "running", "finishing"][i % 3];
        let mut tasks = vec![
            json!({"id":"busy","state":state,"files":[active.0]}),
            json!({"id":"past","state":"done","files":["."]}),
            json!({"id":"reader","state":"running","role":"research","files":["."]}),
        ];
        let priority = |j: usize| (j * 7 + i) % 5;
        for (j, scope) in scopes.iter().enumerate() {
            tasks.push(json!({"id":format!("t{j}"),"files":[scope.0],"priority":priority(j)}));
        }
        let mut order: Vec<_> = (0..scopes.len()).collect();
        order.sort_by_key(|&j| Reverse(priority(j)));
        for mode in ["adaptive", "advisory"] {
            let mut occupied = vec![*active];
            let mut expected = Vec::new();
            for &j in &order {
                if mode == "advisory" || !occupied.iter().any(|&s| intersects(scopes[j], s)) {
                    occupied.push(scopes[j]);
                    expected.push(format!("t{j}"));
                }
            }
            let input = json!({"tasks":tasks,"maxParallel":32,"workflow":mode});
            let out = execute("plan", input).unwrap();
            assert_eq!(out["start"], json!(expected), "{mode}, active {active:?}");
        }
    }
}
