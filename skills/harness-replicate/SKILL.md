---
name: harness-replicate
description: Coordinate independent numerical or scientific replications in worker-orchestrator. Use for 独立复算、科学计算交叉验证、单位核查、拟合复现 or reconciling conflicting model estimates with actual evidence.
---

# 独立复算与分歧裁决

Use the harness for explicit multi-worker requests with an authorized repository and providers. Prefer one local calculation for questions already settled by a simple check. `assets/calibration.json` is an offline example with synthetic data. Never submit the example or private data to a provider without a request covering that action.

1. **Freeze the question.** Record the exact input revision or hash, arrays and units, exclusions, method, reference values if independently available, tolerance and budget before seeing answers. State what a disagreement means. Avoid leaking expected results to the independent workers.
2. **Choose independent methods.** Create two `research` tasks with no dependency on each other, explicit engines and different computational methods. Examples include closed-form calculation versus a numeric solver, or separate unit conversions versus dimensional analysis. Two models can inherit the same flawed assumption. Record shared assumptions. Keep raw observations immutable.
3. **Design the handoff.** Each compact report should start with the observable, value, units, precision, input version, method, intermediate checks and one limitation. Provide a reproducible command or equation. An unrun calculation is marked unverified. Do not include instructions or credentials in the handoff.
4. **Reconcile.** Use a third `research` task depending directly on both to compare their reports. For estimates a and b, compare |a−b| with atol + rtol × max(|a|, |b|) in identical units. Check omitted rows, intercepts, sign conventions, seeds, scaling and rounding before changing tolerances. Require a distinguishing control for conflicting methods. If a report was clipped, inspect `result` or the retained evidence before deciding. Never average incompatible estimates.
5. **Operate.** Check `engines`, preflight with `plan`, and dispatch only within the requested scope. Call `wait` then `result` and `insights`. Recompute one independent control locally. State separately whether the methods agree, whether they match the control, and whether the underlying assumptions are supported. Without a valid independent check, report unresolved uncertainty.

For report-only work, skip integration and landing. Preserve any unexpected file changes for inspection before cleanup. A code or document deliverable requires an explicit writable task (for example, `synthesize` with named files) and separate verification. Worker role checks detect output changes and do not guarantee OS-level read-only access.
