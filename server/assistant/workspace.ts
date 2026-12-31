import { join } from "node:path";
import { git, headSha, IDENTITY, repoRoot } from "../git.ts";
import { checkPath, treeFile, treePage } from "../inbox-tree.ts";
import { listProjects } from "../project-store.ts";
import { fail, type Fields, fields, number, stale, string, uid } from "./common.ts";

const path = { type: "string", description: "相对于项目仓库的路径" };
const text = { type: "string" };
function spec(name: string, description: string, properties: Fields, required: string[]) {
  return { name, description, schema: { type: "object", properties, required, additionalProperties: false } };
}
export const files = [
  spec("list_files", "列出当前项目 Git 提交中的目录。根目录用空字符串表示。", { path }, []),
  spec("read_file", "读取已提交的普通文本文件。可按字符位置 offset 继续读取。", {
    path,
    offset: { type: "integer", minimum: 0 },
  }, ["path"]),
  spec("find_in_files", "在指定目录的前 24 个小型文本文件中按字面内容搜索。", { path, query: text }, ["query"]),
  spec("write_file", "在新的本机提案分支中新建文本文件，文件必须不存在。不会改变当前工作树。", { path, text }, [
    "path",
    "text",
  ]),
  spec("edit_file", "在新提案分支中替换文件中的一段唯一原文。提供原文与完整替换文字。", {
    path,
    find: text,
    replace: text,
  }, ["path", "find", "replace"]),
];
export type WorkspacePlan = {
  name: string;
  project: string;
  repo: string;
  base: string;
  path: string;
  branch?: string;
  mode?: string;
  before?: string;
  after?: string;
};
function projectForTools(id: string) {
  const p = listProjects().projects.get(id);
  if (!p || p.archived || !p.repo) fail("请先关联未归档项目的 Git 工作区。");
  return p;
}
export async function workspacePreview(name: string, project: string, input: Fields): Promise<WorkspacePlan> {
  const { repo } = projectForTools(project);
  const args = fields(input, Object.keys(files.find((f) => f.name === name)!.schema.properties));
  try {
    const base = await headSha(repo);
    if (!base || await repoRoot(repo) !== repo) stale();
    const directory = name === "list_files" || name === "find_in_files";
    const path = checkPath(string(args.path, "相对路径", 512, directory), directory);
    const plan: WorkspacePlan = { name, project, repo, base, path };
    if (name === "read_file") number(args.offset, 131072);
    if (name === "find_in_files") string(args.query, "查询内容", 256);
    if (name !== "write_file" && name !== "edit_file") return plan;
    if (path.split("/").some((part) => /^[.-]|[.: ]$|[:*?"<>|]|\p{Cf}/u.test(part))) {
      fail("此文件路径不适用于编辑工具。");
    }
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent) await treePage(repo, base, parent);
    const seen = (await git(repo, ["--literal-pathspecs", "ls-tree", "-z", base, "--", path])).stdout;
    plan.branch = "dsh/proposal-" + uid();
    if (name === "write_file") {
      if (seen) fail("文件已存在，请使用编辑工具。");
      plan.mode = "100644";
      plan.before = "";
      plan.after = string(args.text, "新文件内容", 20000, false, true);
    } else {
      const entry = /^(100644|100755) blob ([0-9a-f]{40,64})\t/.exec(seen);
      if (!entry) fail("需要现有的普通文件。");
      const raw = await treeFile(repo, base, path);
      const before = string(raw.text, "原文件", 64000, false, true);
      const oid = (await git(repo, ["hash-object", "--stdin"], { input: before })).stdout.trim();
      if (oid !== entry[2]) fail("文件经过过滤或转码，无法安全编辑。");
      const find = string(args.find, "原文", 16000, false, true);
      const replacement = string(args.replace, "替换文本", 20000, false, true);
      if (before.indexOf(find) < 0 || before.indexOf(find) !== before.lastIndexOf(find) || find === replacement) {
        fail("请提供只出现一次的原文和不同的替换文本。");
      }
      plan.before = before;
      plan.mode = entry[1];
      plan.after = before.replace(find, () => replacement);
    }
    return plan;
  } catch (e) {
    if (e instanceof Error && "status" in e) throw e;
    fail("工作区、路径或文件不可用，请核对最新提交与目标文件。", 409);
  }
}
async function propose(p: WorkspacePlan) {
  const root = await Deno.makeTempDir({ prefix: "wo-index-" });
  try {
    const { repo, base, branch, path, after, mode } = p;
    if (!branch || !after || !mode) stale();
    const env = { ...IDENTITY, GIT_INDEX_FILE: join(root, "stage") };
    await git(repo, ["read-tree", base], { env });
    const blob = (await git(repo, ["hash-object", "-w", "--stdin"], { input: after, env })).stdout.trim();
    await git(repo, ["update-index", "--add", "--cacheinfo", mode, blob, path], { env });
    const tree = (await git(repo, ["write-tree"], { env })).stdout.trim();
    const commit = (await git(repo, ["commit-tree", tree, "-p", base, "-m", "Propose " + path], { env })).stdout.trim();
    if (await headSha(repo) !== base || projectForTools(p.project).repo !== repo) stale();
    await git(repo, ["update-ref", "refs/heads/" + branch, commit, ""], { env });
    return JSON.stringify(
      { branch, base, commit, path, summary: "已在独立本机分支生成提案，当前分支、索引和文件保持不变。" },
      null,
      2,
    );
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}
export async function runWorkspace(plan: WorkspacePlan, args: Fields) {
  const { repo, base, path, name } = plan;
  if (projectForTools(plan.project).repo !== repo || await repoRoot(repo) !== repo || await headSha(repo) !== base) {
    stale();
  }
  if (plan.branch) return propose(plan);
  if (name === "read_file") {
    const result = await treeFile(repo, base, path);
    const start = number(args.offset, 131072);
    return path + " · " + base.slice(0, 10) + " · " + start + "/" + result.text.length + "\n" +
      result.text.slice(start, start + 14000);
  }
  const listing = await treePage(repo, base, path);
  if (name === "list_files") return JSON.stringify({ base, ...listing }, null, 2);
  const files = listing.entries.filter((f) => f.type === "file" && f.size <= 131072);
  const query = string(args.query, "查询内容", 256).toLowerCase();
  const matches = [];
  let checked = 0;
  for (const file of files.slice(0, 24)) {
    const body = await treeFile(repo, base, file.path).catch(() => null);
    if (!body) continue;
    checked++;
    for (const [i, line] of body.text.split("\n").entries()) {
      const pos = line.toLowerCase().indexOf(query);
      if (pos >= 0) matches.push({ path: file.path, line: i + 1, text: line.slice(Math.max(0, pos - 60), pos + 200) });
      if (matches.length === 40) break;
    }
    if (matches.length === 40) break;
  }
  return JSON.stringify(
    { base, checked, truncated: checked < files.length || listing.truncated || matches.length === 40, matches },
    null,
    2,
  );
}
