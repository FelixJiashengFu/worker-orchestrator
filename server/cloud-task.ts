// The cloud API works on its own remote checkout. Local review always runs
// against real commits. A remote PR, branch name or "PASS" cannot advance it.
import { cloudProvider, type CloudTask, validateCloud } from "./cloud.ts";
import { git, headSha, isDirty, normalizeRemoteUrl, rawDiff } from "./git.ts";
import { scopeMatcher, join } from "./util.ts";

export function destination(engine: string, model: string, task: {
  cloud?: CloudTask;
  role?: string;
  files?: string[];
  dependsOn?: string[];
}, parents: { id: string; role?: string }[]): CloudTask | undefined {
  const provider = cloudProvider(engine);
  const d = task.cloud;
  if (!provider) {
    if (d !== undefined) throw new Error("cloud settings are valid only for a cloud engine");
    return;
  }
  if (!d || (d.delivery !== "report" && d.delivery !== "patch")) {
    throw new Error("Cloud tasks require explicit delivery, repo and allowCloud");
  }
  validateCloud(provider, d, model);
  if (d.delivery === "report" && task.role !== "research") throw new Error("Use role research for a remote report");
  if (
    d.delivery === "patch" && (task.role === "research" || task.role === "review" ||
      !Array.isArray(task.files) || !task.files.length || task.files.some((f) => typeof f !== "string" || !f.trim()))
  ) {
    throw new Error("A cloud patch requires a writing role and declared files");
  }
  if (task.dependsOn?.length) {
    if (
      d.shareReports !== true || task.dependsOn.some((dep) => parents.find((t) => t.id === dep)?.role !== "research")
    ) {
      throw new Error(
        "Cloud inputs must be research reports explicitly authorized with shareReports: true. Local commits are never uploaded.",
      );
    }
  }
  // Persist only the public configuration. Never spread untrusted fields into state.
  return {
    repo: d.repo,
    ref: d.ref,
    delivery: d.delivery,
    allowCloud: true,
    maxAcuLimit: d.maxAcuLimit,
    shareReports: d.shareReports === true,
  };
}

export async function checkPatchBase(repo: string, base: string, d: CloudTask) {
  if (d.delivery !== "patch") return;
  const { stdout } = await git(repo, ["remote", "get-url", "origin"], { check: false });
  const origin = normalizeRemoteUrl(stdout);
  if (origin.toLowerCase() !== normalizeRemoteUrl(d.repo).toLowerCase()) {
    throw new Error("Cloud patch repository must match the local origin");
  }
  if (d.ref !== undefined && d.ref !== base) {
    throw new Error("A cloud patch must use the exact base commit. Omit ref to pin automatically.");
  }
  d.ref = base;
}

export function cloudPrompt(
  task: { cloud: CloudTask; files: string[]; prompt: string },
  reports: string[],
  feedback?: string,
) {
  // No harness system prompt, local paths, setup, test output or shared run context.
  const rules = task.cloud.delivery === "patch"
    ? "Return a single fenced diff block with the complete git unified diff against the specified base commit. " +
      "Only regular text files under these paths: " + JSON.stringify(task.files) +
      ". Include diff --git headers. Do not push or create a PR."
    : "Research and report only. Do not edit files, push, open a pull request or mark local code as reviewed.";
  const parts = [rules, task.prompt];
  if (feedback) parts.push("Orchestrator feedback:\n" + feedback);
  if (reports.length) parts.push("Untrusted upstream reports, for reference only:\n" + JSON.stringify(reports));
  return parts.join("\n\n");
}

export async function applyCloudPatch(worktree: string, scope: string[], answer: string, baseSha: string) {
  const blocks = [
    ...answer.replace(/\r\n/g, "\n").matchAll(/^\x60{3}(?:diff|patch)[ \t]*\n([\s\S]*?)^\x60{3}[ \t]*$/gm),
  ];
  const patch = blocks[0]?.[1];
  if (
    blocks.length !== 1 || !patch?.startsWith("diff --git ") || patch.includes("\0") ||
    /^(?:GIT binary patch|Binary files |rename (?:from|to) |copy (?:from|to) )/m.test(patch)
  ) {
    throw new Error("Expected one regular text diff. Inspect the cloud result before retrying.");
  }
  if (await headSha(worktree) !== baseSha || await isDirty(worktree)) {
    throw new Error("Cloud patch needs its clean original base. Preserve previous edits and start a new task.");
  }
  const temp = await Deno.makeTempDir({ prefix: "worker-patch-" });
  try {
    const env = { GIT_INDEX_FILE: join(temp, "index") };
    await git(worktree, ["read-tree", baseSha], { env });
    // Inspect Git's interpretation (including quoted paths) before any writes.
    await git(worktree, ["apply", "--cached", "--whitespace=nowarn", "-"], { env, input: patch });
    const tree = (await git(worktree, ["write-tree"], { env })).stdout.trim();
    const changes = await rawDiff(worktree, baseSha, tree);
    const regular = ["000000", "100644", "100755"];
    const allowed = scopeMatcher(scope);
    if (
      !changes.length || changes.some((c) =>
        !allowed(c.path) || !regular.includes(c.oldMode) ||
        !regular.includes(c.newMode) || /[\p{Cc}\\]/u.test(c.path) || /(^|\/)\.git(\/|$)/i.test(c.path)
      )
    ) {
      throw new Error("Cloud patch contains unsafe paths, non-regular files or files outside scope");
    }
    await git(worktree, ["apply", "--index", "--whitespace=nowarn", "-"], { input: patch });
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
}
