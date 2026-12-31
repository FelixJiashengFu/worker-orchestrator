// Opt-in browser test host. The parent owns a new directory and the only control URL.
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strict as assert } from "node:assert";
const root = Deno.env.get("DS_WORKERS_HOME")!;
assert(basename(root).startsWith("wo-e2e-") && !Array.from(Deno.readDirSync(root)).length);
for (
  const name of [
    "DS_WORKERS_HERDR_SOCKET",
    "DS_WORKERS_HERDR_CONTROL",
  ]
) Deno.env.delete(name);
Deno.env.set("DS_WORKERS_DEPTH", "0");
for (
  const key of [
    "WO_MOBILE_HOST",
    "WO_MOBILE_PORT",
    "WO_MOBILE_ORIGIN",
    "WO_MOBILE_TLS_KEY",
    "WO_MOBILE_TLS_CERT",
    "DS_WORKERS_MCP_FILE",
    "DS_WORKERS_SKILL_DIRS",
    "WO_LLAMA_SERVER",
  ]
) Deno.env.delete(key);
Deno.env.set("DS_WORKERS_PANEL_OPEN", "0");
Deno.env.set(
  "DS_WORKERS_CUSTOM_ENGINES",
  JSON.stringify([{
    id: "fixture",
    label: "Fixture",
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
const { createWorkspace } = await import("../server/inbox-library.ts");
const { createProject, saveItems } = await import("../server/project-store.ts");
const { headSha } = await import("../server/git.ts");
const { ensurePanel, controlPage, shutdownPanel, panelAppPage, panelRequest } = await import("../server/panel.ts");
const { shutdown } = await import("../server/harness.ts");
const { repo } = await createWorkspace("光谱工作区");
const head = await headSha(repo), now = Date.now();
const projects = [
  ["光谱分析与数据复核", "整理核磁与质谱的关键证据，统一标注格式，记录每次复核的结论。"],
  ["计算化学读书会", "比较模型假设和计算成本，整理每周讨论的开放问题。"],
  ["实验报告", "管理原始记录、图表和报告的修改意见。"],
  ["模型评估", "对照不同工人的回答和验证记录，分析模型选择。"],
  ["文献与引文管理", "保存论文摘要，核对引用、页码与原始结论。"],
  ["开源工具箱", "梳理跨平台构建、界面和文档中的待办事项。"],
].map(([name, description], i) =>
  createProject(repo, {
    name,
    description,
    pinned: i < 2,
    instructions: i === 0 ? "使用中文回答，保留关键英文术语。先列出证据，再说明假设和不确定性。" : "",
    memory: i === 0 ? "化学位移用 ppm，耦合常数用 Hz。原始数据保留在独立目录。" : "",
  })
);
const primary = projects[0];
saveItems(primary.id, primary.version, [
  { kind: "knowledge", title: "核磁实验记录.md", pinned: true, text: "## 样品 A\n400 MHz · 溶剂 CDCl3 · 参考物 TMS" },
  {
    kind: "knowledge",
    title: "原始峰表.csv",
    text:
      "时间 (min),响应值,温度 (°C)\n0,0.5,22\n1,1.3,24\n2,4.1,25\n3,3.2,23\n4,6.8,25\n5,8.3,26\n6,7.4,24\n7,5.7,23\n8,8.2,24\n9,11.5,25\n10,9.3,24\n11,10.1,25",
  },
  { kind: "knowledge", title: "数据标注规范.txt", text: "各样品独立编号，标明数据来源、单位和测定日期。" },
  { kind: "knowledge", title: "早期假设.md", enabled: false, text: "not-for-preview" },
  ...["检查原始峰表", "校对交叉峰归属", "复核参考文献", "记录实验条件"].map((title, i) => ({
    kind: "task",
    title,
    lane: ["todo", "doing", "review", "done"][i],
    text: ["按样品编号核查缺失值。", "对照两种方法的交叉信号。", "补充引文与页码。", "确认单位与测量频率。"][i],
  })),
  { kind: "prompt", title: "复核样品数据", text: "请核对 {{样品}} 的原始记录，列出证据和不确定性。" },
  { kind: "decision", title: "保留原始文件", text: "所有变换只作用于工作副本。" },
]);
const samples = [
  ["检查样品 A 的核磁数据", "请对照实验记录，整理样品 A 的谱图复核清单。"],
  ["对比 COSY 和 TOCSY 的交叉峰", "整理两种谱图可互相印证的信号。"],
  ["整理原始数据的导出格式", "保存原始精度。"],
  ["计算方法的选择依据", "请列出参考计算的关键假设。"],
  ["实验报告中的数据来源", "给每张图补上来源。"],
  ["对比不同模型的复核结果", "请列出两次复核的一致结论。"],
  ["整理下次读书会的问题", "请列出待讨论的问题。"],
];
for (const [i, [title, text]] of samples.entries()) {
  const project = projects[[0, 0, 0, 1, 2, 3, 1][i]];
  const at = now - (i * 37 + 4) * 60000;
  const id = "example-" + i, taskId = "review";
  const answer = i === 0
    ? [
      "### 复核清单",
      "实验记录里有三项条件可以确认。建议先核对原始谱图的采集参数，再进行信号归属。",
      "",
      "| 项目 | 记录值 | 复核动作 |",
      "| --- | --- | --- |",
      "| 仪器频率 | 400 MHz | 对照采集文件 |",
      "| 氘代溶剂 | CDCl₃ | 标记残余溶剂峰 |",
      "| 化学位移参考 | TMS | 检查零点 |",
      "",
      "**尚待确认**　当前记录没有给出积分区间，暂时无法判断各信号的相对面积。",
      "",
      "QUESTION: 接下来先核对哪项内容？",
      "OPTION: 检查溶剂峰",
      "OPTION: 整理积分区间",
    ].join("\n")
    : "已记录。";
  const task = {
    id: taskId,
    title,
    prompt: text,
    files: [],
    engine: "fixture",
    model: "fast",
    effort: "high",
    role: "research",
    timeoutMin: 15,
    branch: "demo/" + i,
    worktree: join(root, "wt", id),
    baseSha: head,
    headSha: head,
    state: "done",
    queuedAt: at,
    conversation: {
      projectId: project.id,
      thread: id + "/" + taskId,
      text,
      agent: ["小林", "小周"][i % 2],
      mode: "ask",
    },
    attempts: [{ n: 1, startedAt: at, endedAt: at + 23000, exitCode: 0, resultText: answer }],
    finishedAt: at + 23000,
    progress: { turns: 1, tools: 2 },
    steps: [{ at: at + 8000, attempt: 1, tool: "Read", count: 2 }],
  };
  Deno.mkdirSync(join(root, "runs", id), { recursive: true });
  Deno.writeTextFileSync(
    join(root, "runs", id, "run.json"),
    JSON.stringify({
      id,
      repo,
      createdAt: at,
      baseSha: head,
      baseLabel: "HEAD",
      link: [],
      allowedTools: [],
      permissionMode: "acceptEdits",
      maxParallel: 2,
      engine: "fixture",
      tasks: [task],
    }),
  );
}
const direct = Deno.args.includes("--assistant");
const local = direct
  ? Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/v1/models") return Response.json({ data: [{ id: "Review" }, { id: "Notes" }] });
    if (req.method !== "POST" || path !== "/v1/chat/completions") return new Response(null, { status: 404 });
    const { messages, model } = await req.json();
    const input = JSON.stringify(messages);
    if (input.includes("not-for-preview") || !["Review", "Notes"].includes(model)) {
      return new Response(null, { status: 400 });
    }
    const source = input.includes("400 MHz") && input.includes("CDCl3");
    const reply = source
      ? model === "Review"
        ? "## 样品 A 的复核清单\n\n记录中的测量频率为 **400 MHz**，使用 **CDCl3** 作为溶剂，以 TMS 为参考物。\n\n1. 核对谱图文件头的仪器频率和溶剂。\n2. 在原始谱图中检查参考峰的位置。\n3. 将化学位移记录为 ppm，耦合常数记录为 Hz。\n\n化学位移可用 $\\delta = (\\nu - \\nu_0)/\\nu_0$ 表示。还缺少峰位和积分数据，暂时不能完成结构归属。"
        : "## 实验条件\n\n- 样品编号为 A\n- 测量频率为 400 MHz\n- 溶剂为 CDCl3\n- 参考物为 TMS\n\n请把这些条件与实测文件逐项对照。"
      : input.includes("MathML")
      ? "$$\\ce{2H2 + O2 -> 2H2O}$$\n\n\x60\x60\x60python\nprint('sample')\n\x60\x60\x60"
      : input.includes("image_url")
      ? "已收到一张照片。"
      : "已收到这条测试消息。";
    const packets = [{ choices: [{ delta: { content: reply } }] }, {
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 160, completion_tokens: 85 },
    }];
    return new Response(packets.map((v) => "data: " + JSON.stringify(v) + "\n\n").join("") + "data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  })
  : null;
const panel = await ensurePanel({ port: 0, open: false });
assert(panel && !panel.existed);
await Deno.writeTextFile(join(root, "sandbox.html"), await panelAppPage());
console.log(
  local
    ? JSON.stringify({
      url: panel.baseUrl + "?inbox=1&view=assistant" + controlPage,
      base: "http://127.0.0.1:" + local.addr.port + "/v1",
    })
    : panel.baseUrl + "?inbox=1&view=projects" + controlPage,
);
let partial = "";
for await (const chunk of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
  partial += chunk;
  const lines = partial.split("\n");
  partial = lines.pop()!;
  for (const line of lines) {
    const { id, path, method, body } = JSON.parse(line);
    if (
      path !== "/api/status" &&
      !(path === "/api/inbox" &&
        ["list", "projectDetail", "engines", "profile", "projectEdit", "thread"].includes(body?.action))
    ) {
      throw new Error("Unexpected bridge test request");
    }
    console.log(JSON.stringify({ id, reply: await panelRequest(path, method, body) }));
  }
}
await shutdownPanel();
await local?.shutdown();
await shutdown();
