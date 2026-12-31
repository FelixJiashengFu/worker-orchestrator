use serde_json::{Value, json};
use worker_orchestrator::execute;

#[test]
fn recipes_keep_workflow_and_typed_risk_intent() {
    let mut data = json!({"goal":"Audit a contract change","pattern":"specialists","workers":[{"engine":"muse"},{"engine":"codex"}],
        "lead":{"engine":"muse"},"files":["server/types.ts"],"risks":["contract"],"requireAcceptance":true,"workflow":"adaptive"});
    let out = execute("compose", data.clone()).unwrap();
    assert_eq!(out["tasks"][2]["risks"], json!(["contract"]));
    assert_eq!(out["workflow"], "adaptive");
    assert_eq!(out["requireAcceptance"], true);
    assert!(out["tasks"][0].get("risks").is_none());
    data["risks"] = json!(["typo"]);
    assert!(execute("compose", data).is_err());
}

fn plan(tasks: Value) -> Value {
    execute("plan", json!({"maxParallel":3,"tasks":tasks})).unwrap()
}

#[test]
fn compact_observations_preserve_every_risk_and_the_document_boundary() {
    for paths in [
        json!([]),
        json!(["readme.md", "guide.txt", "FAQ.rst"]),
        json!(["readme.md", "src/widget.rs"]),
        json!([
            "src/auth.ts",
            "package.json",
            "deploy/server",
            "data.sql",
            "openapi.yml",
            "src/billing.ts",
            "src/auth.ts",
            "?broad"
        ]),
    ] {
        let summary = execute("classify", json!({"files":paths})).unwrap();
        let direct = plan(json!([{"id":"a","files":["guide.md"],"observedFiles":paths}]));
        let compact = plan(json!([{"id":"a","files":["guide.md"],"observed":summary}]));
        assert_eq!(direct, compact, "{paths}");
    }
    let code = execute("classify", json!({"files":["src/widget.rs"]})).unwrap();
    assert_eq!(code, json!({"reasons":[], "nonDocs":true}));
    let mixed = plan(json!([{"id":"edit","files":["guide.md"], "observed":code,
                            "observedFiles":["deploy/job.yml"]}]));
    assert_eq!(mixed["risk"]["reasons"], json!(["release"]));
    assert!(
        execute(
            "plan",
            json!({"maxParallel":1,"tasks":[{"id":"edit",
        "observed":{"reasons":["invalid"],"nonDocs":false}}]})
        )
        .is_err()
    );
}

#[test]
fn classify_only_writers_from_declared_and_observed_paths() {
    let doc = plan(
        json!([{"id":"help","files":["docs/guide.md"]},{"id":"inspect","role":"research","files":["auth.ts"]}]),
    );
    assert_eq!(doc["risk"]["level"], "low");
    assert_eq!(doc["risk"]["requireAcceptance"], false);
    for (file, kind) in [
        ("src/security/token.ts", "security"),
        ("src\\AUTH.rs", "security"),
        ("src/authService.ts", "security"),
        ("src/jwtVerifier.ts", "security"),
        ("db/migrations/002.sql", "data"),
        (".github/workflows/release.yml", "release"),
        ("Dockerfile.prod", "release"),
        ("infra/main.tf", "release"),
        ("services/deploy/app.yml", "release"),
        ("Cargo.lock", "dependencies"),
        ("bun.lock", "dependencies"),
        ("requirements-dev.txt", "dependencies"),
        ("openapi.json", "contract"),
        ("billing/payments.ts", "payments"),
        ("src/usePayments.ts", "payments"),
    ] {
        let p = plan(json!([{"id":"change","files":[file]}]));
        assert_eq!(p["risk"]["requireAcceptance"], true, "{file}");
        assert!(
            p["risk"]["reasons"]
                .as_array()
                .unwrap()
                .contains(&json!(kind))
        );
    }
    let actual = plan(json!([{"id":"t","files":["docs/**"],"observedFiles":["src/auth.ts"]}]));
    assert_eq!(actual["risk"]["level"], "high");
    assert_ne!(
        plan(json!([{"id":"regular","files":["src/author.ts"]}]))["risk"]["level"],
        "high"
    );
    assert_ne!(
        plan(json!([{"id":"author-bio","files":["src/authorProfile.ts"]}]))["risk"]["level"],
        "high"
    );
}

#[test]
fn sensitive_names_match_in_every_spelling_but_documents_do_not() {
    for (file, kind) in [
        ("src/oauth2/client.ts", "security"),
        ("src/OAuth2Client.ts", "security"),
        ("app/(auth)/login/page.tsx", "security"),
        ("src/@auth/core.ts", "security"),
        ("api/OpenAPI.yaml", "contract"),
        ("Gemfile", "dependencies"),
        ("Pipfile", "dependencies"),
        (".github//./workflows/ci.yml", "release"),
        ("././deploy//./worker.js", "release"),
        ("app/build.gradle.kts", "dependencies"),
        (".", "broadScope"),
        ("./", "broadScope"),
    ] {
        let p = plan(json!([{"id":"t","files":[file]}]));
        assert_eq!(p["risk"]["reasons"], json!([kind]), "{file}");
    }
    for file in ["SECURITY.md", "docs/authentication.md", "docs/database.rst"] {
        let p = plan(json!([{"id":"t","files":[file]}]));
        assert_eq!(p["risk"]["level"], "low", "{file}");
    }
}

#[test]
fn a_dot_covers_the_whole_repository() {
    let p = plan(json!([{"id":"all","files":["."]},{"id":"one","files":["src/a.ts"]}]));
    assert_eq!(p["start"], json!(["all"]));
    assert_eq!(p["waiting"][0]["id"], "one");
}

#[test]
fn concurrent_overlapping_writers_wait_but_other_work_runs() {
    let tasks = json!([{"id":"first","files":["web/**"],"priority":4},{"id":"second","files":["WEB/ui.ts"]},
                     {"id":"third","files":["api.rs"]},{"id":"study","role":"research","files":["web/**"]}]);
    let p = plan(tasks.clone());
    assert_eq!(p["start"], json!(["first", "third", "study"]));
    assert_eq!(p["waiting"][0]["id"], "second");
    assert_eq!(p["risk"]["requireAcceptance"], true);
    let mut busy = tasks.clone();
    busy[0]["state"] = json!("finishing");
    assert_eq!(plan(busy.clone())["start"], json!(["third", "study"]));
    busy[0]["state"] = json!("done");
    assert_eq!(plan(busy)["start"], json!(["second", "third", "study"]));
    let p = execute(
        "plan",
        json!({"tasks":tasks,"maxParallel":3,"workflow":"advisory"}),
    )
    .unwrap();
    assert_eq!(p["start"], json!(["first", "second", "third"]));
    assert_eq!(p["risk"]["level"], "high");
    assert_eq!(p["risk"]["requireAcceptance"], false);
}

#[test]
fn explicit_risk_and_history_have_explainable_effects() {
    for task in [
        json!({"id":"patch","risks":["contract"]}),
        json!({"id":"patch","repeatFailures":2}),
        json!({"id":"patch","priorFailures":2}),
        json!({"id":"patch","files":["**/*"]}),
    ] {
        let p = plan(json!([task]));
        assert_eq!(p["risk"]["level"], "high");
        assert_eq!(p["risk"]["strictScope"], true);
    }
    assert!(
        execute(
            "plan",
            json!({"maxParallel":1,"tasks":[{"id":"t","risks":["typo"]}]})
        )
        .is_err()
    );
    assert!(
        execute(
            "plan",
            json!({"maxParallel":1,"tasks":[{"id":"t"}],"workflow":"typo"})
        )
        .is_err()
    );
    let read = plan(json!([{"id":"t","role":"research","repeatFailures":3}]));
    assert_eq!(read["risk"]["requireAcceptance"], false);
}

#[test]
fn postmortem_separates_waiting_verification_and_recurrence() {
    let report=execute("retrospect",json!({"tasks":[
      {"id":"one","records":[
        {"kind":"verify","fingerprint":"same","workerMs":180,"queueMs":150,"verifyMs":5},
        {"kind":"verify","fingerprint":"same","workerMs":50,"queueMs":30,"verifyMs":6}]},
      {"id":"two","records":[{"kind":"worker","fingerprint":"a","workerMs":15},{"kind":"worker","fingerprint":"b","workerMs":5}]},
      {"id":"three","records":[{"kind":"scope","fingerprint":"c"},{"kind":"pass","workerMs":22,"verified":true}]},
      {"id":"blocked","records":[]}
    ]})).unwrap();
    assert_eq!(report["slowest"]["taskId"], "one");
    assert_eq!(report["slowest"]["workerMs"], 230);
    assert_eq!(report["queueMs"], 180);
    assert_eq!(report["verifyMs"], 11);
    assert_eq!(report["repeated"][0]["id"], "one");
    assert_eq!(report["repeated"].as_array().unwrap().len(), 1);
    assert_eq!(report["recovered"], 1);
    assert_eq!(report["tasksRetried"], 3);
    assert_eq!(report["attemptedTasks"], 3);
    assert_eq!(report["retryRate"], 1.0);
    let empty = execute("retrospect", json!({"tasks":[]})).unwrap();
    assert!(empty["retryRate"].is_null());
}

#[test]
fn release_requires_three_current_pieces_of_evidence() {
    let good = json!({"head":"abc","snapshot":"input1","audit":"pass","auditHead":"abc","reviewRevision":"r1",
        "checks":{"head":"abc","snapshot":"input1","reviewRevision":"r1","ci":true,"smoke":true}});
    assert_eq!(execute("release", good.clone()).unwrap()["ready"], true);
    for (field, v) in [
        ("head", json!("newer")),
        ("snapshot", json!("input2")),
        ("auditHead", json!("old")),
        ("audit", json!("revise")),
        ("reviewRevision", json!("r2")),
        ("checks", Value::Null),
    ] {
        let mut evidence = good.clone();
        evidence[field] = v;
        assert_eq!(
            execute("release", evidence).unwrap()["ready"],
            false,
            "{field}"
        );
    }
    for failed in ["ci", "smoke"] {
        let mut evidence = good.clone();
        evidence["checks"][failed] = json!(false);
        assert_eq!(execute("release", evidence).unwrap()["ready"], false);
    }
}
