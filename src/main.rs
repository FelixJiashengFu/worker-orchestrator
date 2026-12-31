use std::{
    env,
    io::{self, Read},
    process::ExitCode,
};
use worker_orchestrator::{MAX_INPUT, execute};

fn run() -> Result<(), String> {
    let op = env::args().nth(1).unwrap_or_default();
    match op.as_str() {
        "-V" | "--version" => {
            println!("worker-orchestrator {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        "-h" | "--help" | "" => {
            println!(
                "worker-orchestrator <compose|plan|classify|sources|research|metrics|compare|gate|verdict|handoff|retrospect|release> < input.json\nOffline JSON in/out. See docs/collaboration.md and docs/research.md for examples."
            );
            return Ok(());
        }
        _ => (),
    }
    let mut bytes = Vec::new();
    io::stdin()
        .take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_INPUT {
        return Err("Input exceeds 16 MiB".into());
    }
    let input = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let result = execute(&op, input)?;
    println!("{result:#}");
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
