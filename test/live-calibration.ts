// Isolated synthetic exercise. No worker imports, providers or writes without
// an explicit mode. This module is also inert when imported by a test runner.
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../examples/check-calibration.py", import.meta.url),
);

async function selfTest() {
  const { core } = await import("../server/core.ts");
  const good = "7.62755102 mg/L\nDerived from the stated data.";
  const cases = [
    ["centered", good, "normal", good, true],
    ["centered", good, "normal", "7.627551 mg/L", true],
    ["centered", good, "normal", "7.62755300 mg/L", false],
    ["centered", good, "normal", "-7.62755102 mg/L", false],
    ["centered", good, "normal", "7.62755102 g/L", false],
    ["centered", good, "normal", "0.00000000 mg/L\n" + good, false],
    ["centered", good, "centered", good, false],
    ["centered", good, "normal", "", false],
  ] as const;
  for (const [id, report, second, text, expected] of cases) {
    const prompt = core<string>("handoff", {
      role: "research",
      parents: [{ id, report }, { id: second, report: text }],
    });
    const child = new Deno.Command(Deno.build.os === "windows" ? "python" : "python3", {
      clearEnv: true,
      args: ["-I", script],
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(prompt));
    await writer.close();
    const result = await child.output();
    if (
      result.code !== (expected ? 0 : 1) ||
      (expected &&
        !new TextDecoder().decode(result.stdout).includes("1495/196"))
    ) {
      throw new Error("Calibration checker self-test failed");
    }
  }
  console.log(
    `Offline calibration checker passed ${cases.length} synthetic cases. No model calls.`,
  );
}

// Match the successful trial. No pinned Codex model, no implicit retries,
// no setup or verification command, no checkout of the user's working files.
const context = [
  "Synthetic calibration. x (mg/L) = [0,1,2,3], y (absorbance) = [0.02,0.21,0.43,0.60].",
  "Fit y=a+b*x by ordinary least squares with free intercept and equal weights.",
  "Unknown diluted sample y=0.32, original/diluted concentration ratio 5.",
  "Report ORIGINAL concentration in mg/L. Do this directly from the supplied numbers.",
  "No tools, file access, edits, network, or delegation.",
  "Begin your final answer with the original concentration printed with eight decimal places followed by mg/L, then report coefficients, show a short calculation and one uncertainty.",
  "Plain text, at most 90 words.",
].join(" ");
const museModel = "muse-ember-1.1";

async function live(base: string) {
  // Prevent inherited Git overrides from redirecting writes to an existing repository.
  for (const key of Object.keys(Deno.env.toObject())) {
    if (key.startsWith("GIT_")) Deno.env.delete(key);
  }
  Deno.env.set("GIT_CONFIG_GLOBAL", "/dev/null");
  Deno.env.set("GIT_CONFIG_NOSYSTEM", "1");
  Deno.env.set("DS_WORKERS_HOME", base + "/state");
  Deno.env.set("DS_WORKERS_NESTED", "off");
  Deno.env.set("DS_WORKERS_MUSE_PROVIDER", "meta");
  Deno.env.set("DS_WORKERS_PANEL", "off");

  // Set the private state root before importing modules that capture it.
  const { findOnPath, findMuse } = await import("../server/util.ts");
  const codex = findOnPath("DS_WORKERS_CODEX", "codex");
  if (!codex) throw new Error("Codex CLI unavailable");
  Deno.env.set("CALIBRATION_CODEX", Deno.realPathSync(codex));
  Deno.env.set("DS_WORKERS_MUSE", Deno.realPathSync(findMuse()));
  const wrapper = base + "/codex-isolated";
  const checker = base + "/check-result";
  Deno.copyFileSync(script, checker + ".py");
  // Static wrappers only. Paths and argv are quoted and never evaluated as code.
  Deno.writeTextFileSync(
    wrapper,
    `#!/bin/sh
set -eu
test "$1" = "-a" && test "$2" = never && test "$3" = exec || exit 3
shift 3
exec "$CALIBRATION_CODEX" -a never exec --ignore-user-config --ephemeral "$@"
`,
    { mode: 0o700 },
  );
  Deno.writeTextFileSync(
    checker,
    `#!/bin/sh
set -eu
exec python3 -I "$0.py"
`,
    { mode: 0o700 },
  );
  Deno.env.set("DS_WORKERS_CODEX", wrapper);
  Deno.env.set("CROSSCHECK_BIN", checker);
  Deno.env.set(
    "DS_WORKERS_CUSTOM_ENGINES",
    JSON.stringify([{
      id: "crosscheck",
      label: "Deterministic reference",
      kind: "generic",
      bin: "checker",
      binEnv: "CROSSCHECK_BIN",
      eventFormat: "plain",
      promptDelivery: "stdin",
    }]),
  );

  const G = await import("../server/git.ts");
  const H = await import("../server/harness.ts");
  const repo = base + "/calibration";
  Deno.mkdirSync(repo);
  await G.git(repo, ["init", "-q"]);
  Deno.writeTextFileSync(
    repo + "/data.csv",
    "x_mg_L,absorbance\n0,0.02\n1,0.21\n2,0.43\n3,0.60\n",
  );
  await G.git(repo, ["add", "data.csv"]);
  await G.git(repo, ["commit", "-qm", "Synthetic example"], {
    env: G.IDENTITY,
  });
  let runId: string | undefined;
  try {
    const message = await H.dispatch({
      repo,
      context,
      base: "head",
      sandbox: "on",
      maxParallel: 2,
      timeoutMin: 3,
      tasks: [
        {
          id: "centered",
          role: "research",
          engine: "codex",
          model: "",
          effort: "high",
          prompt:
            "Use centered covariance and variance sums and check residuals.",
        },
        {
          id: "normal",
          role: "research",
          engine: "muse",
          model: museModel,
          effort: "max",
          maxTurns: 2,
          prompt:
            "Solve the normal equations with rational arithmetic. Include the determinant.",
        },
        {
          id: "audit",
          role: "research",
          engine: "crosscheck",
          model: "",
          dependsOn: ["centered", "normal"],
          prompt: "Check both estimates to absolute tolerance 1e-6 mg/L.",
        },
      ],
    });
    runId = message.match(/run ([a-zA-Z0-9_-]+);/)?.[1];
    if (!runId) throw new Error("Missing run");
    await H.wait({ runId, timeoutSec: 220 });
    const summary = JSON.parse(await H.insights({ runId }));
    const [centered, normal, audit] = summary.tasks;
    const passed = summary.taskCount === 3 && summary.states.done === 3 &&
      summary.tasksOutsideScope === 0 && audit.engine === "crosscheck" &&
      audit.attempts === 1;
    // Exclude provider messages, paths, session details, raw prompts and reports.
    console.log(JSON.stringify(
      {
        codex: centered.state,
        codexModelReported: Boolean(centered.lastReportedModel),
        muse: normal.state,
        museModelMatched: normal.lastReportedModel === museModel,
        checker: audit.state,
        reportedTokens: summary.reportedTokens,
        passed,
      },
      null,
      2,
    ));
    if (!passed) throw new Error("Inconclusive or failed check");
  } finally {
    try {
      if (runId) await H.cleanup({ runId, force: true, deleteLogs: true });
    } finally {
      await H.shutdown();
    }
  }
}

if (import.meta.main) {
  if (Deno.args.length === 1 && Deno.args[0] === "--self-test") {
    await selfTest();
  } else if (Deno.args.length === 1 && Deno.args[0] === "--live") {
    if (Deno.build.os !== "darwin" && Deno.build.os !== "linux") {
      throw new Error("Live calibration requires macOS or Linux");
    }
    await selfTest();
    const base = Deno.makeTempDirSync({ prefix: "harness-calibration-" });
    try {
      await live(base);
    } catch {
      console.error(
        "Live calibration did not complete successfully. Check local CLIs, authentication, usage limits and report format.",
      );
      Deno.exitCode = 1;
    } finally {
      Deno.removeSync(base, { recursive: true });
    }
  } else {
    console.log(
      "Skipped. Use --self-test for offline checks. Only --live permits paid model calls.",
    );
    if (Deno.args.length) Deno.exitCode = 2;
  }
}
