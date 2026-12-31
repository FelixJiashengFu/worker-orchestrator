// Deterministic stdio worker fixture. No credentials, network or model calls.
import { strict as assert } from "node:assert";
import { createInterface } from "node:readline";
import { stdin } from "node:process";

const send = (fields: Record<string, unknown>) => console.log(JSON.stringify({ jsonrpc: "2.0", ...fields }));
let promptId = 0;
let input = "";
let resumed = false;
const sessionId = "session-fixture";
const event = (update: Record<string, unknown>, session = sessionId) =>
  send({ method: "session/update", params: { sessionId: session, update } });
const message = (text: string, session = sessionId) =>
  event({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, session);
const options = [
  { id: "choice", category: "model", currentValue: "slow", options: [{ value: "fast" }, { value: "slow" }] },
  { id: "effort", category: "thought_level", currentValue: "low", options: [{ value: "low" }, { value: "high" }] },
];
for await (const line of createInterface({ input: stdin, crlfDelay: Infinity })) {
  const { method, params, id, result } = JSON.parse(line);
  const reply = (data: unknown) => send({ id, result: data });
  switch (method) {
    case "initialize":
      if (Deno.args.includes("bad")) {
        reply({ protocolVersion: 98 });
        break;
      }
      assert.equal(params.protocolVersion, 1);
      assert.deepEqual(params.clientCapabilities, {});
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
      break;
    case "session/load":
    case "session/new":
      assert.equal(Deno.realPathSync(params.cwd), Deno.realPathSync("."));
      assert.deepEqual(params.mcpServers, []);
      resumed = method === "session/load";
      if (resumed && Deno.args.includes("forgetful")) {
        send({ id, error: { code: -32602, message: "unknown session" } });
        break;
      }
      if (resumed) {
        assert.equal(params.sessionId, sessionId);
        message("stale-approval");
      }
      reply({ sessionId, configOptions: options });
      break;
    case "session/set_config_option": {
      const opt = options.find((o) => o.id === params.configId)!;
      assert(opt.options.some((x) => x.value === params.value));
      opt.currentValue = params.value;
      reply({ configOptions: options });
      break;
    }
    case "session/prompt":
      promptId = id;
      input = params.prompt[0].text;
      if (input.includes("hold turn") && !input.includes("respond now")) {
        event({ sessionUpdate: "tool_call", title: "waiting" });
        break;
      }
      if (input.includes("simulate error")) {
        send({ id, error: { code: -32001, message: "provider-private-error" } });
        break;
      }
      message("other session content", "other-session");
      event({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private" } });
      send({
        id: 800,
        method: "session/request_permission",
        params: {
          sessionId,
          options: [{ kind: "allow_always", optionId: "always" }, { kind: "allow_once", optionId: "once" }, {
            kind: "reject_once",
            optionId: "deny",
          }],
        },
      });
      break;
    case "session/cancel":
      Deno.writeTextFileSync("cancelled", params.sessionId);
      break;
    case undefined:
      assert.equal(id, 800);
      if (input.includes("create demo")) Deno.writeTextFileSync("demo", resumed ? "retry" : "first");
      event({ sessionUpdate: "tool_call", title: "examined demo" });
      message("fixture ");
      message([resumed, result.outcome.optionId, ...options.map((o) => o.currentValue)].join(" "));
      if (input.includes("review demo")) {
        assert.equal(Deno.readTextFileSync("demo").trimEnd(), "retry");
        // Agents send each message on its own, without a line break between them.
        event({ sessionUpdate: "tool_call", title: "read demo again" });
        message("VERDICT: PASS");
      }
      send({
        id: promptId,
        result: {
          stopReason: input.includes("refuse task") ? "refusal" : "end_turn",
          usage: { inputTokens: 30, outputTokens: 4, cachedReadTokens: 2 },
        },
      });
      break;
    default:
      throw new Error("unexpected method " + method);
  }
}
