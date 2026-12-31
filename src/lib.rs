//! A single pure JSON protocol used by the native CLI and every plugin host.
mod compose;
mod eval;
mod evidence;
mod plan;
mod research;
mod workflow;

use serde_json::Value;
pub const MAX_INPUT: usize = 16 * 1024 * 1024;

pub fn execute(op: &str, input: Value) -> Result<Value, String> {
    match op {
        "compose" => compose::compose(input),
        "sources" => research::sources(input),
        "research" => research::assess(input),
        "plan" => plan::plan(input),
        "classify" => workflow::classify(input),
        "gate" => evidence::gate(input),
        "handoff" => evidence::handoff(input),
        "verdict" => evidence::verdict(input),
        "metrics" => eval::metrics(input),
        "retrospect" => workflow::retrospect(input),
        "release" => workflow::release(input),
        "compare" => eval::compare(input),
        _ => Err(format!("Unknown operation {op}")),
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    // The host writes one request into the reserved slice, invokes synchronously, then
    // copies out the response. No raw pointer provided by the caller is dereferenced.
    thread_local! {static BUFFER: RefCell<Vec<u8>> = const {RefCell::new(Vec::new())};}

    #[unsafe(no_mangle)]
    pub extern "C" fn reserve(size: usize) -> *mut u8 {
        if size > MAX_INPUT {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|b| {
            b.resize(size, 0);
            b.as_mut_ptr()
        })
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn invoke() -> usize {
        BUFFER.with_borrow_mut(|b| {
            let result = serde_json::from_slice::<(String, Value)>(b)
                .map_err(|e| e.to_string())
                .and_then(|(op, input)| execute(&op, input));
            let out = match result {
                Ok(v) => json!({"value":v}),
                Err(e) => json!({"error":e}),
            };
            *b = out.to_string().into_bytes();
            b.len()
        })
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn response() -> *const u8 {
        BUFFER.with_borrow(|b| b.as_ptr())
    }
}
