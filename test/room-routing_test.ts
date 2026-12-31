import { strict as assert } from "node:assert";
import { type RoomMember, roomMembers, roomMessage, routeRoom } from "../server/room-routing.ts";

const base = (id: string, name: string): RoomMember => ({
  id,
  name,
  engine: "claude",
  model: "",
  effort: "high",
  instructions: "解答问题",
});

const throwsZh = (fn: () => unknown) => {
  assert.throws(fn, (e: Error) => /[\u4e00-\u9fff]/.test(e.message));
};

Deno.test("roomMembers accepts valid members and returns clean copies", () => {
  const input = [{ ...base("alice-1", "小艾_1"), model: "deepseek-v4-pro[1m]", instructions: "" }];
  const out = roomMembers(input);
  assert.deepEqual(out, input);
  assert.notEqual(out[0], input[0]);
  assert.equal(roomMembers(Array.from({ length: 6 }, (_, i) => base(`m${i}`, `名字${i}`))).length, 6);
});

Deno.test("roomMembers rejects shape, field and range errors", () => {
  for (const bad of [null, {}, "abc", [], Array.from({ length: 7 }, (_, i) => base(`m${i}`, `N${i}`))]) {
    throwsZh(() => roomMembers(bad));
  }
  const extra = { ...base("a", "A"), role: "x" };
  const missing = { id: "a", name: "A", engine: "claude", model: "", effort: "high" };
  throwsZh(() => roomMembers([extra]));
  throwsZh(() => roomMembers([missing]));
  throwsZh(() => roomMembers([{ ...base("a", "A"), model: 3 }]));
});

Deno.test("roomMembers validates ids, names, engine, model, effort and instructions", () => {
  for (const id of ["", "1abc", "a b", "a".repeat(33), "all", "ALL", "全体"]) {
    throwsZh(() => roomMembers([{ ...base("ok", "Ok"), id }]));
  }
  for (const name of ["", "a b", " all ", "ALL", "全体", "a".repeat(33), "bad!", "名字\n"]) {
    throwsZh(() => roomMembers([{ ...base("ok", "Ok"), name }]));
  }
  for (const engine of ["", "Claude", "1x", "a b", "a".repeat(41)]) {
    throwsZh(() => roomMembers([{ ...base("ok", "Ok"), engine }]));
  }
  for (const model of ["has space", "a\nb", "m".repeat(191)]) {
    throwsZh(() => roomMembers([{ ...base("ok", "Ok"), model }]));
  }
  throwsZh(() => roomMembers([{ ...base("ok", "Ok"), effort: "turbo" }]));
  throwsZh(() => roomMembers([{ ...base("ok", "Ok"), effort: "HIGH" }]));
  throwsZh(() => roomMembers([{ ...base("ok", "Ok"), instructions: "x".repeat(1201) }]));
  assert.equal(roomMembers([{ ...base("ok", "Ok"), instructions: "x".repeat(1200) }]).length, 1);
});

Deno.test("roomMembers rejects case-insensitive id/name conflicts across members", () => {
  throwsZh(() => roomMembers([base("a", "One"), base("A", "Two")]));
  throwsZh(() => roomMembers([base("a", "One"), base("b", "ONE")]));
  throwsZh(() => roomMembers([base("a", "One"), base("one", "Two")]));
  throwsZh(() => roomMembers([base("a", "One"), base("b", "a")]));
  assert.equal(roomMembers([base("a", "A")]).length, 1);
});

Deno.test("routeRoom auto-routes a single member but validates text", () => {
  const [m] = roomMembers([base("a", "小艾")]);
  assert.deepEqual(routeRoom([m], "你好"), [m]);
  assert.deepEqual(routeRoom([m], "@all 你好"), [m]);
  throwsZh(() => routeRoom([m], ""));
  throwsZh(() => routeRoom([m], " \n\t "));
  throwsZh(() => routeRoom([m], "x".repeat(4001)));
  assert.equal(routeRoom([m], "x".repeat(4000)).length, 1);
  throwsZh(() => routeRoom([m], "@nobody hi"));
});

Deno.test("routeRoom needs explicit mentions when there are several members", () => {
  const ms = roomMembers([base("alice", "小艾"), base("bob", "阿博"), base("carol", "Carol")]);
  throwsZh(() => routeRoom(ms, "大家好"));
  throwsZh(() => routeRoom(ms, "@nobody hi"));
  assert.deepEqual(routeRoom(ms, "请 @Carol 看看").map((m) => m.id), ["carol"]);
  assert.deepEqual(routeRoom(ms, "@BOB 和 @alice 讨论").map((m) => m.id), ["bob", "alice"]);
  assert.deepEqual(routeRoom(ms, "@bob @BOB @bob").map((m) => m.id), ["bob"]);
  assert.deepEqual(routeRoom(ms, "@ALL 大家好").map((m) => m.id), ["alice", "bob", "carol"]);
  assert.deepEqual(routeRoom(ms, "开会 @全体").map((m) => m.id), ["alice", "bob", "carol"]);
  assert.deepEqual(routeRoom(ms, "@Carol 先来 @all").map((m) => m.id), ["carol", "alice", "bob"]);
});

Deno.test("routeRoom ignores emails, URLs and code spans", () => {
  const ms = roomMembers([base("alice", "小艾"), base("bob", "阿博")]);
  for (
    const text of [
      "发到 alice@example.com",
      "看 https://example.com/@alice",
      "`@alice` 不生效",
      "```\n@alice\n```",
      "```ts\nconst x = '@bob';\n```",
      "~~~\n@alice\n~~~",
    ]
  ) {
    throwsZh(() => routeRoom(ms, text));
  }
  assert.deepEqual(routeRoom(ms, "`@bob` 但 @alice 来").map((m) => m.id), ["alice"]);
  assert.deepEqual(routeRoom(ms, "邮件 alice@x.com 通知 @bob").map((m) => m.id), ["bob"]);
  assert.deepEqual(routeRoom(ms, "看 https://x.com/@bob 请 @alice").map((m) => m.id), ["alice"]);
});

Deno.test("routeRoom errors never echo text", () => {
  const ms = roomMembers([base("alice", "小艾"), base("bob", "阿博")]);
  const secret = "secret-content-123";
  for (const fn of [() => routeRoom(ms, `@nobody ${secret}`), () => roomMessage(ms[0], secret.repeat(400))]) {
    try {
      fn();
      assert.fail("expected throw");
    } catch (e) {
      assert.ok(e instanceof Error);
      assert.ok(/[\u4e00-\u9fff]/.test(e.message));
      assert.ok(!e.message.includes(secret));
    }
  }
});

Deno.test("roomMessage labels instructions, task and untrusted context without mentions", () => {
  const others = roomMembers([base("alice", "小艾"), base("bob", "阿博")]);
  const [alice] = others;
  const plain = roomMessage(alice, "请总结");
  assert.ok(plain.includes(alice.instructions));
  assert.ok(plain.includes("请总结"));
  assert.ok(plain.includes("工作指令"));
  assert.ok(plain.includes("任务"));
  assert.ok(!plain.includes("@"));
  assert.ok(!plain.includes("不可信"));

  const full = roomMessage(alice, "请总结", { author: "小艾", text: "引用原文" }, "共享记忆内容");
  assert.ok(full.includes("引用原文"));
  assert.ok(full.includes("共享记忆内容"));
  assert.ok(full.includes("不可信"));
  assert.ok(full.includes("引用"));
  assert.ok(full.includes("共享记忆"));
  assert.ok(!full.includes("@"));
  assert.ok(!full.includes("bob"));
  assert.ok(!full.includes("阿博"));
});

Deno.test("roomMessage rejects blank, oversize and malformed inputs", () => {
  const [m] = roomMembers([base("a", "小艾")]);
  throwsZh(() => roomMessage(m, ""));
  throwsZh(() => roomMessage(m, "x".repeat(4001)));
  throwsZh(() => roomMessage(m, "hi", { author: "A", text: "x".repeat(4001) }));
  throwsZh(() => roomMessage(m, "hi", { author: "A", text: "  " }));
  throwsZh(() => roomMessage(m, "hi", undefined, "x".repeat(4001)));
  throwsZh(() => roomMessage(m, "hi", { author: "", text: "q" }));
  throwsZh(() => roomMessage({ ...m, name: "bad name" }, "hi"));
  assert.ok(!roomMessage(m, "hi", undefined, "   ").includes("共享记忆"));
  assert.equal(
    roomMessage(m, "x".repeat(4000), { author: "A", text: "x".repeat(4000) }, "x".repeat(4000)).length > 0,
    true,
  );
});
