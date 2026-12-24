// Check one immutable integration snapshot. Verified commands run from
// separate disposable detached checkouts; their stdout is not sent to other workers.
import { core } from "./core.ts";
import { digest } from "./experience.ts";
import * as G from "./git.ts";
import type { Run } from "./harness.ts";
import { object } from "./rpc.ts";
import { cleanEnv, exec, join, Mutex, positiveEnvInt, shellArgs, STATE_HOME, tailText } from "./util.ts";

const worktreeLocks = new Map<string, Mutex>();
function defaultLock(repo: string): Mutex {
  const key = repo.toLowerCase();
  if (!worktreeLocks.has(key)) worktreeLocks.set(key, new Mutex());
  return worktreeLocks.get(key)!;
}

function sanitizeError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/[\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 180);
}

export interface GitHubCheck {
  repository: string;
  workflow: string;
  runId: number;
}
export interface AcceptanceInput {
  runId: string;
  action: "status" | "audit" | "check";
  engine?: string;
  model?: string;
  effort?: string;
  focus?: string;
  ci?: string;
  github?: GitHubCheck;
  smoke?: string;
}
interface Detail {
  ok: boolean;
  source: "local" | "github";
  elapsedMs: number;
  code?: number;
  logFile?: string;
  commandHash?: string;
  reason?: string;
  github?: GitHubCheck;
  attempt?: number;
}
export interface Evidence {
  head: string;
  snapshot: string;
  reviewRevision: string;
  ci: boolean;
  smoke: boolean;
  checkedAt: number;
  checks?: { ci: Detail; smoke: Detail };
}
interface Decision {
  ready: boolean;
  missing: string[];
  stale: boolean;
}

export function decision(run: Run, snapshot: string) {
  const integration = run.integration!;
  const head = integration.headSha!;
  const reviews = run.tasks.filter((t) => t.auditFor?.head === head && t.auditFor?.snapshot === snapshot);
  const revision = digest(reviews.map((t) => [t.id, t.state, t.verdict, t.attempts.length, t.headSha]));
  const approved = reviews.length > 0 &&
    reviews.every((t) =>
      t.state === "done" && t.verdict === "PASS" && t.role === "review" &&
      t.baseSha === head && t.headSha === head && !t.changed?.length &&
      integration.merged.every((id) => {
        const source = run.tasks.find((s) => s.id === id);
        return source?.merged && source.state === "done" &&
          t.pins?.some((p) => p.id === id && p.attempt === source.attempts.length && p.headSha === source.headSha);
      })
    );
  const result = core<Decision>("release", {
    head,
    snapshot,
    reviewRevision: revision,
    audit: approved ? "pass" : "pending",
    auditHead: approved ? head : null,
    checks: integration.acceptance,
  });
  const failedIntegration = integration.conflict || integration.verifyResult &&
      (!integration.verifyResult.ok || integration.checkedSha !== head || integration.checkedInputs !== snapshot);
  if (failedIntegration || integration.merged.some((id) => !run.tasks.find((t) => t.id === id)?.merged)) {
    result.ready = false;
    result.missing.push("integration");
  }
  return {
    ...result,
    head,
    snapshot,
    reviewRevision: revision,
    required: !!run.requireAcceptance,
    audits: reviews.map((t) => ({ taskId: t.id, state: t.state, verdict: t.verdict, attempts: t.attempts.length })),
    evidence: integration.acceptance,
  };
}

export function checkGitHubRun(target: GitHubCheck, raw: unknown, head: string): boolean {
  const doc = object(raw);
  const same = (value: unknown) => typeof value === "string" && value.toLowerCase() === target.repository.toLowerCase();
  return doc.id === target.runId && doc.head_sha === head && same(object(doc.repository).full_name) &&
    same(object(doc.head_repository).full_name) && doc.status === "completed" && doc.conclusion === "success" &&
    doc.path === ".github/workflows/" + target.workflow;
}

function validCommand(cmd: unknown): cmd is string {
  return typeof cmd === "string" && !!cmd.trim() && !cmd.includes("\0") && cmd.length <= 4096;
}

export function validateChecks(a: AcceptanceInput) {
  if (!validCommand(a.smoke)) throw new Error("Specify a trusted runtime smoke command.");
  if ((a.ci !== undefined) === (a.github !== undefined)) throw new Error("Specify exactly one of ci or github.");
  if (a.ci !== undefined) {
    if (!validCommand(a.ci)) throw new Error("Invalid local CI command.");
    const canonical = (s: string) => s.trim().replace(/\s+/g, " ");
    if (canonical(a.smoke) === canonical(a.ci)) {
      throw new Error("CI and runtime smoke checks must use distinct commands.");
    }
  } else {
    const g = a.github;
    if (
      !g || typeof g.repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(g.repository) ||
      g.repository.includes("..") ||
      typeof g.workflow !== "string" || !/^[\w.-]+\.ya?ml$/.test(g.workflow) || !Number.isSafeInteger(g.runId) ||
      g.runId < 1
    ) {
      throw new Error("GitHub CI requires repository owner/name, workflow file name and numeric runId.");
    }
  }
}

export async function githubCheck(repo: string, head: string, target: GitHubCheck): Promise<Detail> {
  const started = Date.now();
  const github = { repository: target.repository, workflow: target.workflow, runId: target.runId };
  const result = (ok: boolean, reason?: string, attempt?: number): Detail => ({
    source: "github",
    github,
    ok,
    elapsedMs: Date.now() - started,
    reason,
    attempt,
  });
  const remote = (await G.git(repo, ["remote", "get-url", "origin"], { check: false })).stdout.trim();
  const origin = G.normalizeRemoteUrl(remote).replace(/^https:\/\/github\.com\//i, "");
  if (!/^https:\/\/github\.com\//i.test(G.normalizeRemoteUrl(remote)) || origin.toLowerCase() !== target.repository.toLowerCase()) {
    return result(false, "GitHub repository differs from origin.");
  }
  try {
    const response = await exec("gh", [
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "repos/" + target.repository + "/actions/runs/" + target.runId,
    ], { timeoutMs: 30_000, env: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } });
    if (response.code !== 0) return result(false, "Cannot read the requested Actions run.");
    const run = object(JSON.parse(response.stdout));
    if (!checkGitHubRun(target, run, head)) {
      return result(false, "CI did not pass for the requested repository, workflow and commit.");
    }
    return result(true, undefined, Number(run.run_attempt));
  } catch {
    return result(false, "GitHub CLI or Actions data unavailable.");
  }
}

async function verify(
  run: Run,
  head: string,
  phase: "ci" | "smoke",
  command: string,
  lock: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<Detail> {
  const start = Date.now();
  const path = join(STATE_HOME, "wt", run.id, "_accept-" + phase + "-" + crypto.randomUUID().slice(0, 8));
  const logFile = join(STATE_HOME, "runs", run.id, "_accept-" + phase + ".log");
  const output: Detail = { ok: false, source: "local", elapsedMs: 0, commandHash: digest(command) };
  let created = false;
  try {
    await lock(async () => {
      await G.git(run.repo, ["worktree", "add", "--detach", path, head]);
      created = true;
    });
    const clean = async () => await G.headSha(path) === head && !(await G.isDirty(path));
    if (!await clean()) throw new Error("Checkout was not clean");
    const [cmd, args] = shellArgs(command);
    const res = await exec(cmd, args, {
      cwd: path,
      clearEnv: true,
      group: true,
      maxOutputBytes: 4 * 1024 * 1024,
      timeoutMs: positiveEnvInt("DS_WORKERS_VERIFY_TIMEOUT_MIN", 15) * 60_000,
      env: {
        ...cleanEnv(),
        DS_WORKERS_HUB: "off",
        DS_WORKERS_NESTED: "off",
        DS_WORKERS_ACCEPT_HEAD: head,
        DS_WORKERS_ACCEPT_PHASE: phase,
      },
    });
    output.code = res.code;
    output.logFile = logFile;
    const unchanged = await clean();
    output.ok = res.code === 0 && !res.timedOut && unchanged;
    if (!output.ok) {
      output.reason = !unchanged ? "Check modified its checkout." : res.timedOut ? "Check timed out." : "Check failed.";
    }
    Deno.writeTextFileSync(logFile, tailText(res.stdout + "\n" + res.stderr, 500, 64000), { mode: 0o600 });
  } catch (e) {
    output.ok = false;
    output.reason = "Check did not establish a clean result: " + sanitizeError(e);
  } finally {
    if (created) {
      try {
        // Only remove an ephemeral checkout registered to this repository.
        const p = await G.repoRoot(path);
        if (Deno.realPathSync(path) === Deno.realPathSync(p)) {
          await lock(async () => {
            let lastErr: unknown;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                await G.git(run.repo, ["worktree", "remove", "--force", path]);
                lastErr = undefined;
                break;
              } catch (err) {
                lastErr = err;
                await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
              }
            }
            if (lastErr) throw lastErr;
          });
        } else {
          output.ok = false;
          output.reason = "Temporary checkout identity changed.";
        }
      } catch (e) {
        output.ok = false;
        output.reason = "Cannot safely remove temporary check checkout: " + sanitizeError(e);
      }
    }
    output.elapsedMs = Date.now() - start;
  }
  return output;
}

export async function runChecks(
  run: Run,
  a: AcceptanceInput,
  receipt: Evidence,
  lock: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => defaultLock(run.repo).run(fn),
) {
  const [ci, smoke] = await Promise.all([
    a.github ? githubCheck(run.repo, receipt.head, a.github) : verify(run, receipt.head, "ci", a.ci!, lock),
    verify(run, receipt.head, "smoke", a.smoke!, lock),
  ]);
  return { ...receipt, ci: ci.ok, smoke: smoke.ok, checkedAt: Date.now(), checks: { ci, smoke } };
}

export async function assertUnchanged(repo: string, expected: string, runId: string) {
  const index = join(STATE_HOME, "runs", runId, "preflight-" + crypto.randomUUID() + ".index");
  const current = await G.snapshot(repo, index);
  const tree = async (sha: string) => (await G.git(repo, ["rev-parse", sha + "^{tree}"])).stdout.trim();
  if (await tree(current) !== await tree(expected)) {
    throw new Error(
      "Working tree changed since the accepted snapshot. Preserve your edits and re-integrate on the current files.",
    );
  }
}
