// Local stand-in for Qoder CLI. Exercise the actual argv, stdin and worktree.
import { strict as assert } from "node:assert";

const args = Deno.args;
const flag = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
assert(args.includes("--strict-mcp-config"));
assert.equal(flag("--setting-sources"), "user");
assert(!args.includes("--yolo") && !args.includes("bypass_permissions"));
assert.equal(Deno.env.get("DEEPSEEK_API_KEY"), undefined);
assert.equal(Deno.env.get("QODER_PERSONAL_ACCESS_TOKEN"), "fixture-only");
assert.equal(Deno.env.get("DS_WORKERS_NESTED"), "off");
if (args.includes("--acp")) {
  assert(!args.includes("--print"));
  assert.equal(flag("--tools"), "Read,Glob,Grep");
  await import("./bridge-agent.ts");
} else {
  assert(args.includes("--print"));
  assert.equal(flag("--output-format"), "stream-json");
  assert.equal(Deno.realPathSync(flag("--cwd")!), Deno.realPathSync("."));
  const prompt = await new Response(Deno.stdin.readable).text();
  assert(!args.join(" ").includes("fixture-"));
  assert(prompt.includes("fixture-"));
  const send = (data: unknown) => console.log(JSON.stringify(data));
  send({ type: "system", subtype: "init", session_id: "q-session", model: "fast" });
  if (prompt.includes("fixture-truncate")) Deno.exit(0);
  if (prompt.includes("fixture-fail")) {
    send({ type: "result", subtype: "error_max_turns", errors: ["turn limit"] });
    Deno.exit(0);
  }
  const read = prompt.includes("fixture-read");
  if (read) {
    assert.equal(flag("--permission-mode"), "dont_ask");
    assert.equal(flag("--tools"), "Read,Glob,Grep");
  } else {
    assert.equal(flag("--permission-mode"), "accept_edits");
    assert.equal(flag("--tools"), "Read,Glob,Grep,Edit,Write");
    assert.equal(flag("--model"), "fast");
    assert.equal(flag("--max-turns"), "3");
    assert.equal(flag("--resume"), prompt.includes("fixture-retry") ? "q-session" : undefined);
    Deno.writeTextFileSync("greeting.txt", prompt.includes("fixture-retry") ? "second" : "first");
  }
  send({ type: "assistant", message: { id: "a", content: [{ type: "tool_use", name: "Read", input: {} }] } });
  send({ type: "result", subtype: "success", is_error: false, num_turns: 2, result: "reviewed",
    usage: { input_tokens: 8, cache_read_input_tokens: 3, output_tokens: 5 } });
}
