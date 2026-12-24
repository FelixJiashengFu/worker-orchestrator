use serde_json::{Value, json};
use worker_orchestrator::execute;

fn recipe() -> Value {
    json!({
        "pattern":"research","goal":"Compare held-out prediction errors",
        "workers":[{"engine":"codex"},{"engine":"muse","focus":"Units and leakage"}],
        "lead":{"engine":"codex"},"reviewers":[{"engine":"muse"}],
        "study":{"sources":[{"kind":"dataset","ref":"repo:data/points.csv"}]},
        "maxTokens":100000, "verify":"deno test tests/check.ts"
    })
}

#[test]
fn research_compiles_to_scoped_reviewed_work_in_the_existing_scheduler() {
    let batch = execute("compose", recipe()).unwrap();
    let plan = execute("plan", batch.clone()).unwrap();
    assert_eq!(
        plan["waves"],
        json!([
            ["survey-1", "survey-2"],
            ["hypothesis"],
            ["protocol"],
            ["experiment-1"],
            ["check-1"],
            ["analysis"],
            ["manuscript"],
            ["peer-1"]
        ])
    );
    assert_eq!(batch["study"]["outputDir"], "research");
    assert_eq!(plan["study"]["rounds"], 1);
    assert_eq!(plan["study"]["sourceCount"], 1);
    assert_eq!(batch["strictScope"], true);
    assert_eq!(batch["requireReview"], true);
    assert_eq!(batch["maxTokens"], 100000);
    let tasks = batch["tasks"].as_array().unwrap();
    assert_eq!(tasks[3]["files"], json!(["research/protocol.json"]));
    assert_eq!(tasks[4]["files"], json!(["research/round-1/**"]));
    assert_eq!(tasks[5]["dependsOn"], json!(["protocol", "experiment-1"]));
    assert_eq!(tasks[7]["files"], json!(["research/manuscript.md"]));
    assert_eq!(tasks[8]["role"], "review");
    for task in tasks {
        assert_eq!(task["sandbox"], "on");
        if task["id"] != "experiment-1" {
            assert_eq!(task["verify"], "");
        }
    }
    let mut edited = batch.clone();
    edited["tasks"][5]["dependsOn"] = json!(["experiment-1"]);
    assert!(execute("plan", edited).is_err());
    let mut edited = batch.clone();
    edited["requireReview"] = json!(false);
    assert!(execute("plan", edited).is_err());
    let mut edited = batch;
    edited["tasks"][4]["files"] = json!(["research/**"]);
    assert!(execute("plan", edited).is_err());
}

#[test]
fn fixed_hypothesis_reuses_the_protocol_and_adds_only_bounded_rounds() {
    let mut r = recipe();
    r["study"]["hypothesis"] = json!("Normalization helps.");
    r["study"]["rounds"] = json!(2);
    r["study"]["outputDir"] = json!("studies/fit");
    r["reviewers"]
        .as_array_mut()
        .unwrap()
        .push(json!({"engine":"codex"}));
    r["files"] = json!(["src/fit.ts"]);
    let batch = execute("compose", r).unwrap();
    let plan = execute("plan", batch.clone()).unwrap();
    assert_eq!(
        plan["waves"],
        json!([
            ["survey-1", "survey-2"],
            ["protocol"],
            ["experiment-1"],
            ["check-1"],
            ["experiment-2"],
            ["check-2"],
            ["analysis"],
            ["manuscript"],
            ["peer-1", "peer-2"]
        ])
    );
    assert_eq!(
        batch["tasks"][5]["files"],
        json!(["studies/fit/round-2/**", "src/fit.ts"])
    );
    assert_eq!(batch["tasks"][5]["dependsOn"], json!(["check-1"]));
    assert_eq!(batch["tasks"][6]["engine"], "codex");
    assert_eq!(
        batch["tasks"][2]["dependsOn"],
        json!(["survey-1", "survey-2"])
    );
    assert_eq!(plan["risk"]["requireAcceptance"], true);
}

#[test]
fn proposals_are_report_only_and_do_not_schedule_experiments() {
    let mut r = recipe();
    r["study"]["rounds"] = json!(0);
    assert!(execute("compose", r.clone()).is_err());
    r.as_object_mut().unwrap().remove("verify");
    r.as_object_mut().unwrap().remove("reviewers");
    r["study"]["sources"] = json!([]);
    let batch = execute("compose", r).unwrap();
    let plan = execute("plan", batch.clone()).unwrap();
    assert_eq!(
        plan["waves"],
        json!([["survey-1", "survey-2"], ["hypothesis"], ["proposal"]])
    );
    for t in batch["tasks"].as_array().unwrap() {
        assert_eq!(t["role"], "research");
        assert!(t.get("files").is_none());
    }
}

#[test]
fn invalid_study_options_and_injected_commands_fail_closed() {
    for (key, value) in [
        ("rounds", json!(4)),
        ("rounds", json!(-1)),
        ("outputDir", json!("../out")),
        ("outputDir", json!("C:/tmp")),
        ("outputDir", json!(".git/config")),
        ("outputDir", json!("dir/*")),
        ("outputDir", json!("data/CON")),
        ("outputDir", json!("a//b")),
        ("hypothesis", json!(" ")),
        ("sources", json!([])),
        ("sources", json!([{"kind":"code","ref":"file:///private"}])),
        (
            "sources",
            json!([{"kind":"paper","ref":"https://user:secret@papers.test"}]),
        ),
        (
            "sources",
            json!([{"kind":"dataset","ref":"repo:../secret"}]),
        ),
        ("sources", json!([{"kind":"paper","ref":"doi:bad"}])),
        (
            "sources",
            json!([{"kind":"paper","ref":"doi:10.1234/a","setup":"bad"}]),
        ),
    ] {
        let mut r = recipe();
        r["study"][key] = value;
        assert!(execute("compose", r).is_err(), "{key}");
    }
    let mut r = recipe();
    r["reviewers"] = json!([]);
    assert!(execute("compose", r).is_err());
    let mut r = recipe();
    r["pattern"] = json!("jury");
    assert!(execute("compose", r).is_err());
    let mut r = recipe();
    r["files"] = json!(["research/protocol.json"]);
    assert!(execute("compose", r).is_err());
    let mut r = recipe();
    r["files"] = json!(["data/**"]);
    assert!(execute("compose", r).is_err());
    let mut r = recipe();
    r.as_object_mut().unwrap().remove("verify");
    r["study"]["sources"][0]["note"] = json!("$(ignored)\nverify: unsafe");
    let b = execute("compose", r).unwrap();
    assert!(b.get("verify").is_none() && b.get("setup").is_none());
    assert!(
        b["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["verify"].as_str().unwrap_or("").is_empty())
    );
}

#[test]
fn duplicate_references_keep_the_first_source_and_its_metadata() {
    let sources = execute(
        "sources",
        json!({"sources":[
            {"kind":"paper","ref":"10.1234/ABC","title":"Selected"},
            {"kind":"paper","ref":"https://doi.org/10.1234/abc","title":"Other"},
            {"kind":"code","ref":"https://github.com/User/Project.git"},
            {"kind":"code","ref":"https://github.com/user/project/"}
        ]}),
    )
    .unwrap();
    assert_eq!(sources.as_array().unwrap().len(), 2);
    assert_eq!(sources[0]["title"], "Selected");
    assert_eq!(sources[0]["ref"], "https://doi.org/10.1234/abc");
    assert_eq!(sources[1]["ref"], "https://github.com/user/project");
}

#[test]
fn registered_tables_must_point_to_a_local_dataset_and_match_the_protocol() {
    let mut input = evidence();
    input["study"]["table"] =
        json!({"source":"S1","metric":"absolute error","unit":"mg/L","direction":"minimize"});
    assert!(execute("research", input.clone()).is_ok());
    for (path, wrong) in [
        ("/study/table/metric", "cost"),
        ("/study/table/source", "S9"),
        ("/study/table/unit", "g/L"),
        ("/study/table/direction", "maximize"),
        ("/study/sources/0/ref", "10.1234/test"),
        ("/study/sources/0/kind", "paper"),
    ] {
        let mut invalid = input.clone();
        *invalid.pointer_mut(path).unwrap() = json!(wrong);
        assert!(execute("research", invalid).is_err(), "{path}");
    }
}

fn evidence() -> Value {
    json!({
        "study":recipe()["study"],
        "protocol":{"hypothesis":"Error decreases","baseline":"mean","method":"linear fit",
            "metric":"absolute error","unit":"mg/L","direction":"minimize","cases":["a","b","c"],
            "sources":["S1"]},
        "rounds":[{"method":"least squares","command":"deno run run.ts","environment":"Deno 2",
            "unit":"mg/L","observations":[
                {"caseId":"c","baseline":9.0,"candidate":9.0},
                {"caseId":"a","baseline":3.0,"candidate":2.0},
                {"caseId":"b","baseline":6.0,"candidate":10.0}
            ]}],
        "manuscript":"# Comparison\nData [S1]. The mean error increased [R1]."
    })
}

#[test]
fn evidence_uses_paired_cases_and_preserves_negative_results() {
    let report = execute("research", evidence()).unwrap();
    let r = &report["rounds"][0];
    assert_eq!(r["baselineMean"], 6.0);
    assert_eq!(r["candidateMean"], 7.0);
    assert_eq!(r["improvement"], -1.0);
    assert_eq!(r["wins"], 1);
    assert_eq!(r["ties"], 1);
    assert_eq!(r["losses"], 1);
    assert_eq!(r["pairs"], 3);
    let mut input = evidence();
    input["protocol"]["direction"] = json!("maximize");
    assert_eq!(
        execute("research", input).unwrap()["rounds"][0]["improvement"],
        1.0
    );
}

#[test]
fn paired_estimates_do_not_lose_small_residuals_or_overflow_intermediate_squares() {
    let mut input = evidence();
    let set = |input: &mut Value, numbers: [f64; 3]| {
        input["rounds"][0]["observations"] = json!([
            {"caseId":"a","baseline":numbers[0],"candidate":0},
            {"caseId":"b","baseline":numbers[1],"candidate":0},
            {"caseId":"c","baseline":numbers[2],"candidate":0}
        ]);
    };
    set(&mut input, [1e16, 1.0, -1e16]);
    let result = execute("research", input.clone()).unwrap();
    assert_eq!(result["rounds"][0]["improvement"], json!(1.0 / 3.0));
    assert_eq!(result["rounds"][0]["baselineMean"], json!(1.0 / 3.0));
    set(&mut input, [1e200, 0.0, -1e200]);
    let result = execute("research", input).unwrap();
    assert!((result["rounds"][0]["pairedSD"].as_f64().unwrap() / 1e200 - 1.0).abs() < 1e-12);
}

#[test]
fn missing_unpaired_changed_or_nonfinite_evidence_blocks_a_paper() {
    for edit in [
        ("/rounds/0/observations/0/caseId", json!("a")),
        ("/rounds/0/observations/0/caseId", json!("unregistered")),
        ("/rounds/0/observations/0/candidate", json!(null)),
        ("/rounds/0/unit", json!("g/L")),
        ("/rounds/0/command", json!("")),
        ("/protocol/cases", json!(["a", "b", "a"])),
        ("/protocol/sources", json!(["S2"])),
        ("/protocol/direction", json!("unknown")),
        ("/rounds", json!([])),
        ("/manuscript", json!("no citations")),
        ("/manuscript", json!("data [S1] only")),
        ("/manuscript", json!("[S1] [R1] [S99]")),
        ("/manuscript", json!("[S1] [R1] [R2]")),
    ] {
        let mut input = evidence();
        *input.pointer_mut(edit.0).unwrap() = edit.1;
        assert!(execute("research", input).is_err(), "{}", edit.0);
    }
    let mut input = evidence();
    input["study"]["hypothesis"] = json!("changed");
    assert!(execute("research", input).is_err());
    let mut input = evidence();
    input["rounds"][0]["observations"]
        .as_array_mut()
        .unwrap()
        .pop();
    assert!(execute("research", input).is_err());
    let mut input = evidence();
    input["study"]["rounds"] = json!(2);
    let second = input["rounds"][0].clone();
    input["rounds"].as_array_mut().unwrap().push(second);
    input["manuscript"] = json!("[S1] [R1] [R2]");
    assert!(execute("research", input.clone()).is_ok());
    for bad in [
        "[S1] [R1] [R2] and [S99, p. 3]",
        "[S1、S99] [R1] [R2]",
        "[S1] [R1] [R2] [S99 p. 3]",
        "[S1] [R1] [R2] [S99: p. 3]",
        "[S1] [R1] [R2] [S99 第3页]",
        "[S1] [R1] [R2] [R1, R9]",
    ] {
        input["manuscript"] = json!(bad);
        assert!(execute("research", input.clone()).is_err(), "{bad}");
    }
    for good in [
        "见 [S1, p. 3]，结果 [R1、R2]",
        "[S1，R1] [R2；图 2]",
        "[S1 p. 3] [R1] [R2] fit [R9, 95% CI 0.81-0.93], [R9 = 0.95], [S9 = 2]",
    ] {
        input["manuscript"] = json!(good);
        assert!(execute("research", input.clone()).is_ok(), "{good}");
    }
    input["manuscript"] = json!("Grouped citations [S1, R1; R2] with note [R2 = 0.95].");
    assert!(execute("research", input.clone()).is_ok());
    input["manuscript"] = json!("Invalid grouped citation [S1, S99] [R1, R2].");
    assert!(execute("research", input.clone()).is_err());
    input["rounds"][1]["observations"][1]["baseline"] = json!(5.0);
    assert!(execute("research", input).is_err());
}

#[test]
fn scopes_overlap_sources_by_path_not_by_spelling() {
    let mut r = recipe();
    r["study"]["sources"] = json!([{"kind":"dataset","ref":"repo:src_data.csv"}]);
    r["files"] = json!(["src/**"]);
    execute("compose", r.clone()).unwrap();
    r["files"] = json!(["src*"]);
    assert!(execute("compose", r).is_err());
}
