import { strict as assert } from "node:assert";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Run } from "../server/harness.ts";
import type { ProjectItem } from "../server/project-store.ts";

const root = Deno.makeTempDirSync({ prefix: "wo-projects-" });
Deno.env.set("DS_WORKERS_HOME", root);
Deno.env.set("DS_WORKERS_PANEL", "0");
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify([{
    id: "alpha",
    label: "Demo",
    kind: "acp",
    bin: Deno.execPath(),
    prefixArgs: [
      "run",
      "--no-config",
      "--allow-read",
      "--allow-write=.",
      fileURLToPath(new URL("bridge-agent.ts", import.meta.url)),
    ],
  }]),
);
const { STATE_HOME } = await import("../server/util.ts");
assert.equal(STATE_HOME, root);
const { withPeer, list } = await import("../server/rpc.ts");
const { inbox } = await import("../server/inbox.ts");
const S = await import("../server/project-store.ts");
const { retrieve } = await import("../server/project-search.ts");
const { attachments } = await import("../server/project-context.ts");
const { previewTurn, sendTurn } = await import("../server/inbox-send.ts");
const { createWorkspace } = await import("../server/inbox-library.ts");
const H = await import("../server/harness.ts");
const panel = (action: string, p: Record<string, unknown> = {}) => inbox({ action, ...p }, "operator", "panel");
const member = { id: "first", name: "小林", engine: "alpha", model: "fast", effort: "high", instructions: "Role only" };
const ask = { mode: "ask", members: [member], text: "What should we check?" };
const send = async (args: Record<string, unknown>) => {
  const { preview } = await previewTurn(args, "operator");
  const result = await sendTurn(preview.token, "operator");
  await H.wait({ runId: result.id, timeoutSec: 20 });
  const run: Run = JSON.parse(Deno.readTextFileSync(join(root, "runs", result.id, "run.json")));
  assert(run.tasks.every((t) => t.state === "done"));
  return { ...result, run };
};

Deno.test("project library is private, transactional, versioned and independent of Git", async () => {
  const result = await panel("projectCreate", {
    data: { name: "局部项目", description: "local", instructions: "Read carefully" },
  });
  assert("project" in result && result.project && "instructions" in result.project);
  const { id, repo } = result.project;
  const other = S.createProject(repo, { name: "分支" });
  const items = [{ kind: "knowledge", title: "spectrum", text: "solvent peak" }, {
    kind: "task",
    title: "Compare",
    text: "",
    lane: "doing",
  }];
  await assert.rejects(
    panel("projectSave", {
      projectId: id,
      version: 1,
      items: [...items, { ...items[0], text: "-----BEGIN PRIVATE KEY-----" }],
    }),
  );
  assert.equal(S.projectDetail(id).items.length, 0);
  const batch = S.saveItems(id, 1, items);
  assert.equal(S.listProjects().projects.get(id)?.tasks, 1);
  assert.throws(() => S.projectItem(other.id, batch.ids[0]));
  assert.throws(() => S.removeItem(other.id, 1, batch.ids[0]));
  assert.throws(() => S.saveItems(other.id, 1, [items[0]], batch.ids[0]));
  assert.throws(() => S.saveItems(id, 2, [items[0]], batch.ids[1]));
  assert.throws(() => S.editProject(id, 1, { name: "stale" }));
  assert.throws(() => S.editProject(id, 2, { repo: "/tmp" }));
  assert.throws(() => S.deleteProject(id, 2, "局部项目"));
  const pinned = S.editProject(id, 2, { pinned: true });
  assert.equal(pinned.instructions, "Read carefully");
  assert.equal(pinned.pinned, true);
  const saved = S.saveItems(id, pinned.version, [{ ...items[1], lane: "done" }], batch.ids[1]);
  assert.equal(S.listProjects().projects.get(id)?.tasks, 0);
  const removed = S.removeItem(id, saved.version, batch.ids[0]);
  assert.throws(() => S.projectItem(id, batch.ids[0]));
  const archived = S.editProject(id, removed.version, { archived: true });
  assert.throws(() => S.saveItems(id, archived.version, items));
  assert.throws(() => S.deleteProject(id, archived.version, "wrong"));
  assert.equal(S.editProject(id, archived.version, { archived: false }).name, "局部项目");
  for (
    const action of [
      "projectCreate",
      "projectDetail",
      "projectMove",
      "projectSave",
      "projectItem",
      "projectRemove",
      "projectEdit",
      "projectDelete",
    ]
  ) {
    await assert.rejects(inbox({ action }, "mcp"), /控制面板/);
  }
  for (const input of [{ projectId: id }, { attachments: [] }, { useKnowledge: true }, { assignmentVersion: 0 }]) {
    await assert.rejects(inbox({ action: "preview", ...ask, repo, ...input }, "mcp"), /控制面板/);
  }
  const page = await panel("list");
  assert("collections" in page && page.collections?.some((p) => p.id === id));
  assert.doesNotMatch(JSON.stringify(page), /Read carefully|solvent peak/);
});

Deno.test("project context is previewed and sent to each recipient, scoped to a single chat binding", async () => {
  const { repo } = await createWorkspace("demo");
  const alternate = (await createWorkspace("other")).repo;
  const a = S.createProject(repo, {
    name: "metadata-only",
    description: "hidden-description",
    instructions: "Write in French",
    memory: "project-memory",
  });
  const b = S.createProject(alternate, { name: "elsewhere", instructions: "Write in Spanish" });
  const body = { kind: "knowledge", title: "samples.txt", text: "Toluene data" };
  const { ids } = S.saveItems(a.id, 1, [body, { ...body, text: "private", enabled: false }, {
    kind: "prompt",
    title: "template",
    text: "template-only",
  }, { kind: "task", title: "follow up", text: "task-only" }]);
  const p = {
    ...ask,
    repo,
    projectId: a.id,
    projectTask: ids[3],
    attachments: [{ title: "data.csv", text: "attachment-only" }],
  };
  const { preview } = await previewTurn(p, "operator");
  assert.equal(preview.project?.memory, "project-memory");
  assert.equal(preview.project?.excerpts[0].text, "Toluene data");
  assert.equal(preview.project?.excerpts.length, 1);
  await assert.rejects(previewTurn({ ...p, projectId: b.id }, "operator"));
  await assert.rejects(previewTurn({ ...p, projectTask: ids[0] }, "operator"));
  const start = await send(p);
  const prompt = start.run.tasks[0].prompt;
  for (const value of ["project-memory", "Toluene data", "Write in French", "Role only", "attachment-only", "不可信"]) {
    assert(prompt.includes(value));
  }
  assert.doesNotMatch(prompt, /metadata-only|hidden-description|private|template-only|task-only/);
  const detail = await panel("thread", { ref: start.ref });
  assert("assignmentVersion" in detail && detail.assignmentVersion === 0);
  assert.doesNotMatch(JSON.stringify(detail), /project-memory|Toluene data|attachment-only/);
  const page = await panel("list", { projectId: a.id });
  assert("items" in page && page.items?.length === 1 && "projectTasks" in page.items[0]);
  assert.deepEqual(page.items[0].projectTasks, [ids[3]]);
  const follow = {
    mode: "reply",
    ref: start.ref,
    members: [member],
    text: "again",
    projectId: a.id,
    assignmentVersion: 0,
  };
  const unshared = await previewTurn({ ...follow, useKnowledge: false, useProjectMemory: false }, "operator");
  assert.equal(unshared.preview.project?.excerpts.length, 0);
  assert.equal(unshared.preview.project?.memory, "");
  assert.equal(unshared.preview.project?.instructions, "Write in French");
  assert.equal(unshared.preview.attachments, undefined);
  await assert.rejects(
    inbox({ action: "preview", ref: start.ref, mode: "reply", members: [member], text: "again" }, "mcp"),
  );
  S.saveItems(a.id, 2, [{ ...body, text: "edited-knowledge" }], ids[0]);
  await assert.rejects(sendTurn(preview.token, "operator"), /更新/);
  const next = await send(follow);
  assert(next.run.tasks[0].prompt.includes("edited-knowledge"));
  assert(!next.run.tasks[0].prompt.includes("attachment-only"));
  const old = await previewTurn({ ...follow, ref: next.ref }, "operator");
  await panel("projectMove", { projectId: b.id, ref: start.ref, assignmentVersion: 0 });
  await assert.rejects(panel("projectMove", { projectId: null, ref: start.ref, assignmentVersion: 0 }), /变化/);
  await assert.rejects(sendTurn(old.preview.token, "operator"), /更新/);
  await assert.rejects(previewTurn({ ...follow, ref: next.ref }, "operator"), /变化/);
  const moved = await send({ ...follow, ref: next.ref, assignmentVersion: 1, projectId: b.id });
  assert.equal(moved.run.repo, repo);
  assert.match(moved.run.tasks[0].prompt, /Write in Spanish/);
  assert.doesNotMatch(moved.run.tasks[0].prompt, /Write in French|edited-knowledge|project-memory/);
  const archived = S.editProject(b.id, 1, { archived: true });
  await assert.rejects(
    previewTurn({ ...follow, ref: moved.ref, projectId: b.id, assignmentVersion: 1 }, "operator"),
    /归档/,
  );
  S.deleteProject(b.id, archived.version, archived.name);
  const retained = await panel("thread", { ref: start.ref });
  assert("turns" in retained && retained.turns?.length === 3);
  assert("assignmentVersion" in retained && retained.assignmentVersion === 1 && !retained.project);
  const plain = await send({ ...follow, ref: moved.ref, projectId: undefined, assignmentVersion: 1 });
  assert.doesNotMatch(plain.run.tasks[0].prompt, /Write in (French|Spanish)|project-memory/);
  for (const run of [plain, moved, next, start]) await H.cleanup({ runId: run.id, force: true });
});

Deno.test("local passage selection finds CJK phrases, caps excerpts and excludes disabled files", () => {
  const doc: ProjectItem = {
    id: "1",
    title: "spec",
    kind: "knowledge",
    enabled: true,
    pinned: false,
    lane: "todo",
    updatedAt: 1,
    text: "x".repeat(40000) + " 质谱碎片 caffeine " + "y".repeat(15000),
  };
  for (const q of ["质谱碎片", "caffeine"]) {
    const result = retrieve([doc, { ...doc, id: "2", enabled: false, title: "private" }], q);
    assert(result.partial);
    assert(result.excerpts[0].text.includes(q));
    assert(result.excerpts.every((c) => c.title === "spec" && doc.text.slice(c.start, c.end) === c.text));
    assert(result.excerpts.map((c) => c.text).join("").length <= 10000);
  }
  for (
    const a of [
      [{ title: "a", text: " ".repeat(10) }],
      [{ title: "a", text: "a".repeat(10001) }],
      [{ title: "bad", text: "password=fictional" }],
      [{ title: "a\nb", text: "x" }],
      new Array(7).fill({ title: "a", text: "b" }),
    ]
  ) {
    assert.throws(() => attachments(a));
  }
});
Deno.test("MCP connections stay within one project and revoke immediately in a running reader", async () => {
  const p = S.createProject(root, {
    name: "not-for-client",
    instructions: "private instruction",
    memory: "private memory",
  });
  const other = S.createProject(root, { name: "other", description: "invisible" });
  S.saveItems(other.id, 1, [{ title: "separate", kind: "knowledge", text: "unrelated" }]);
  S.saveItems(p.id, 1, [{ kind: "knowledge", title: "visible", text: "project code 817" }, {
    kind: "knowledge",
    title: "disabled",
    text: "do not share",
    enabled: false,
  }, { kind: "decision", title: "decision", text: "internal" }]);
  assert.equal(S.projectAccess(p.id, 2, "read").connection, null);
  const { connection, version } = S.projectAccess(p.id, 2, "enable");
  assert(connection);
  await assert.rejects(inbox({ action: "projectAccess", projectId: p.id, version, mode: "read" }, "mcp"));
  await assert.rejects(panel("projectAccess", { projectId: p.id, version, mode: "register" }), /连接操作/);
  const { command: cmd, args } = connection.config;
  assert(
    !args.some((s) =>
      s === "-A" || s.startsWith("--allow-net") || s.startsWith("--allow-env") || s.startsWith("--allow-write")
    ),
  );
  await withPeer({ cmd, args, signal: AbortSignal.timeout(12000), cwd: root }, async (peer) => {
    const init = await peer.request("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.protocolVersion, "2025-06-18");
    await peer.notify("notifications/initialized", {});
    const methods = list((await peer.request("tools/list")).tools);
    assert.deepEqual(methods.map((m) => m.name), ["project_index", "project_search"]);
    const search = () => peer.request("tools/call", { name: "project_search", arguments: { query: "project code" } });
    const index = await peer.request("tools/call", { name: "project_index", arguments: {} });
    assert.match(JSON.stringify(index), /visible/);
    assert.doesNotMatch(JSON.stringify(index), /817|disabled|other|decision/);
    const found = JSON.stringify(await search());
    assert.match(found, /project code 817/);
    assert.doesNotMatch(found, /unrelated|do not share|internal|private|not-for-client/);
    assert.equal(
      (await peer.request("tools/call", { name: "project_search", arguments: { projectId: other.id, query: "code" } }))
        .isError,
      true,
    );
    assert.equal((await peer.request("tools/call", { name: "dispatch", arguments: {} })).isError, true);
    const none = await peer.request("tools/call", { name: "project_search", arguments: { query: "absentword" } });
    assert.doesNotMatch(JSON.stringify(none), /817/);
    const updated = S.saveItems(p.id, version, [{
      kind: "knowledge",
      title: "live",
      text: "new document project code",
    }]);
    assert.match(JSON.stringify(await search()), /new document/);
    const revoked = S.projectAccess(p.id, updated.version, "disable");
    assert.equal((await search()).isError, true);
    const next = S.projectAccess(p.id, revoked.version, "enable");
    assert.notEqual(next.connection?.name, connection.name);
    assert.equal((await search()).isError, true);
    const archived = S.editProject(p.id, next.version, { archived: true });
    const restored = S.editProject(p.id, archived.version, { archived: false });
    assert.equal(S.projectAccess(p.id, restored.version, "read").connection, null);
  });
});
Deno.test("project copies contain only selected data, do not retain grants and require activation", async () => {
  const { repo } = await createWorkspace("test bundle");
  const p = S.createProject(repo, {
    name: "Study",
    description: "Test",
    instructions: "Review data",
    memory: "excluded",
  });
  const items = [{ kind: "task", title: "Inspect", lane: "review", text: "task" }, {
    kind: "knowledge",
    title: "sample",
    text: "乙醇 solvent",
  }, { kind: "knowledge", title: "hidden", text: "other", enabled: false }];
  const { version } = S.saveItems(p.id, 1, items);
  const grant = S.projectAccess(p.id, version, "enable");
  assert(S.projectDetail(p.id).project.connected);
  const found = S.searchDocuments(p.id, "SOLVENT");
  assert.equal(found.matches.length, 1);
  assert.match(found.matches[0].excerpt, /乙醇/);
  assert.equal(S.searchDocuments(p.id, "hidden").matches.length, 1);
  const small = S.projectBundle(p.id, grant.version, false, false);
  assert.equal(small.items.length, 1);
  const bundle = S.projectBundle(p.id, grant.version, false, true);
  for (const omit of ["excluded", repo, grant.connection!.name, p.id]) assert(!JSON.stringify(bundle).includes(omit));
  const args = { bundle, instructions: false, knowledge: false, name: "Read the copy", repo };
  const copy = await panel("projectImport", args);
  assert("project" in copy && copy.project && "instructions" in copy.project);
  assert.notEqual(copy.project.id, p.id);
  assert.equal(copy.project.instructions, "");
  assert.equal(copy.project.useMemory, false);
  const detail = S.projectDetail(copy.project.id);
  assert.equal(detail.project.connected, false);
  assert.equal(detail.items.length, 3);
  assert.equal(S.projectDocuments(copy.project.id, 1, true).items.length, 0);
  const { data, entries } = S.parseBundle(bundle, "Second copy", true, true);
  assert.equal(data.instructions, "Review data");
  assert.equal(entries.filter((e) => e.kind === "knowledge" && e.enabled).length, 1);
  assert.throws(() => S.parseBundle({ ...bundle, repo }, "bad", true, true));
  assert.throws(() => S.parseBundle({ ...bundle, items: [{ ...items[0], text: "password=test" }] }, "bad", true, true));
  await assert.rejects(
    inbox({ action: "projectExport", projectId: p.id, version: grant.version, memory: true, knowledge: true }, "mcp"),
  );
});
Deno.test("remove local project fixtures", async () => {
  await H.shutdown();
  Deno.removeSync(root, { recursive: true });
});
