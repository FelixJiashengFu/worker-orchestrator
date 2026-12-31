import { strict as assert } from "node:assert";

const client = Deno.readTextFileSync(new URL("../server/inbox/app.js", import.meta.url));

// Run the actual thread-selection and request code without a browser or live workers.
function inboxClient(profile: (repo: string) => Promise<string>) {
  const element = () => ({
    open: true,
    value: "",
    dataset: {},
    addEventListener() {},
    append() {},
    replaceChildren() {},
    querySelector: () => ({}),
    querySelectorAll: () => [],
  });
  const document = { ...element(), getElementById: element };
  const identity = { id: "reviewer", name: "复核", engine: "dsh-acp" };
  const panelRequest = async (_url: string, options: RequestInit) => {
    const { action, ref, repo } = JSON.parse(String(options.body));
    if (action === "thread") {
      const task = {
        ref,
        taskId: identity.id,
        agent: identity.name,
        engine: identity.engine,
        canHandoff: ref === "failed",
      };
      return Response.json({ row: { repo: ref, key: ref, selected: ref }, prefs: {}, turns: [{ tasks: [task] }] });
    }
    assert.equal(action, "profile");
    const instructions = await profile(repo);
    return Response.json({ repo, profile: { members: [{ ...identity, instructions }] } });
  };
  const run = new Function(
    "document",
    "matchMedia",
    "_deskFormat",
    "embedded",
    "globalThis",
    "controlKey",
    client + `
      paintThread = () => {};
      return { choose, state };
    `,
  );
  return run(document, () => ({}), { node: element, icon: element }, true, { panelRequest }, "") as {
    choose: (ref: string) => Promise<void>;
    state: { project: string; mode: string; member: { instructions: string } };
  };
}

Deno.test("identical Bot identities use only the selected workspace's instructions", async () => {
  const { choose, state } = inboxClient((repo) =>
    repo === "offline" ? Promise.reject(new Error("offline")) : Promise.resolve("role in " + repo)
  );
  await choose("first");
  assert.equal(state.member.instructions, "role in first");
  await choose("second");
  assert.equal(state.member.instructions, "role in second");
  await choose("failed");
  assert.equal(state.mode, "handoff");
  assert.equal(state.member.instructions, "role in failed");
  await choose("offline");
  assert.equal(state.member.instructions, "");
});

Deno.test("a delayed workspace profile cannot replace the latest selection", async () => {
  const started = Promise.withResolvers<void>(), old = Promise.withResolvers<string>();
  const { choose, state } = inboxClient((repo) => {
    if (repo === "latest") return Promise.resolve("latest role");
    started.resolve();
    return old.promise;
  });
  const pending = choose("slow");
  await started.promise;
  await choose("latest");
  old.resolve("earlier role");
  await pending;
  assert.equal(state.project, "latest");
  assert.equal(state.member.instructions, "latest role");
});
