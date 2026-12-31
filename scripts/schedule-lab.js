"use strict";
const get = (id) => document.getElementById(id);
const moduleBytes = Uint8Array.from(atob("__WASM__"), (c) => c.charCodeAt(0));
const samples = {
  engine: __SOURCE__,
  shared: {
    maxParallel: 2,
    tasks: [
      { id: "both", files: ["src/**"], weight: 4 },
      { id: "x", files: ["src/x.rs"], weight: 3 },
      { id: "y", files: ["src/y.rs"], weight: 3 },
      { id: "test", role: "research", dependsOn: ["x", "y"] },
    ],
  },
  retry: {
    maxParallel: 2,
    tasks: [
      { id: "base", state: "done", headSha: "same", attempt: 2 },
      {
        id: "check",
        state: "done",
        headSha: "reviewed",
        attempt: 1,
        dependsOn: ["base"],
        pins: [{ id: "base", headSha: "same", attempt: 1 }],
      },
      { id: "release", dependsOn: ["check"] },
      { id: "docs", weight: 3 },
      { id: "lint", weight: 2 },
    ],
  },
};
const labels = {
  critical: "保留原顺序",
  downstream: "先做后续工作量大的任务",
  shortest: "先做短任务",
  independent: "先做文件冲突少的任务",
};
const states = {
  done: "已完成",
  failed: "失败",
  blocked: "受阻",
  cancelled: "已取消",
  interrupted: "已中断",
  timeout: "超时",
};
let kernel, source, request, results;

function plan(input, scheduling) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(["plan", { ...input, scheduling, timeline: true }]),
  );
  const core = new WebAssembly.Instance(kernel).exports;
  const ptr = core.reserve(bytes.length);
  if (!ptr) throw Error("输入超过 16 MiB，请缩小任务图。");
  new Uint8Array(core.memory.buffer, ptr, bytes.length).set(bytes);
  const len = core.invoke();
  const out = JSON.parse(
    new TextDecoder().decode(
      new Uint8Array(core.memory.buffer, core.response(), len),
    ),
  );
  if (out.error) throw Error(out.error);
  return out.value;
}
function compare(input) {
  if (!input || Array.isArray(input) || typeof input !== "object") {
    throw Error("请提供含 tasks 和 maxParallel 的 JSON 对象。");
  }
  return {
    critical: plan(input, "critical"),
    balanced: plan(input, "balanced"),
  };
}

function node(type, cls, text) {
  const el = document.createElement(type);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function input(task, key, label, min, max) {
  const el = node("input", "");
  Object.assign(el, {
    type: "number",
    value: task[key] ?? min,
    min,
    max,
    required: true,
  });
  el.setAttribute("aria-label", task.id + " " + label);
  el.oninput = update;
  return el;
}

function makeRows() {
  get("parallel").value = request.maxParallel;
  const list = document.createDocumentFragment();
  for (const t of request.tasks) {
    const row = node("div", "row");
    const title = node("div", "task", t.id);
    const meta = [
      t.engine,
      t.dependsOn?.length ? "← " + t.dependsOn.join(", ") : "",
      states[t.state],
    ].filter(Boolean).join(" · ");
    title.append(node("div", "meta", meta || "独立任务"));
    title.title = meta;
    row.append(
      title,
      input(t, "weight", "工作量", 1, 1000000),
      input(t, "priority", "优先级", 0, 100),
      node("div", "track"),
      node("div", "range"),
    );
    list.append(row);
  }
  get("rows").replaceChildren(list);
}

function plot(row, pair, scale, status) {
  const chart = row.querySelector(".track"),
    range = row.querySelector(".range");
  chart.replaceChildren();
  range.replaceChildren();
  if (!pair[0] && !pair[1]) {
    chart.classList.add("dim");
    chart.textContent = status || "未排期";
    chart.style.background = "none";
    return;
  }
  for (const [index, item] of pair.entries()) {
    const line = node("div", "line");
    const kind = index ? "best" : "old";
    if (item) {
      const bar = node("div", "bar " + kind);
      bar.style.left = item.start / scale * 100 + "%";
      bar.style.width = (item.end - item.start) / scale * 100 + "%";
      line.append(bar);
    }
    chart.append(line);
    const value = node("span", kind, item ? item.start + "–" + item.end : "—");
    value.setAttribute(
      "aria-label",
      (index ? "均衡调度 " : "关键路径 ") + value.textContent,
    );
    range.append(value);
  }
}
function render() {
  const { critical, balanced } = results;
  const { makespan, lowerBound, baselineMakespan, strategy } =
    balanced.optimization;
  const gain = baselineMakespan - makespan;
  get("old").textContent = baselineMakespan;
  get("best").textContent = makespan;
  get("bound").textContent = lowerBound;
  get("summary").textContent = gain > 0
    ? "预计缩短 " + gain + " 个单位（" +
      (100 * gain / baselineMakespan).toFixed(1) + "%）"
    : (makespan === 0 ? "没有待执行的任务" : "两种策略预计同时完成");
  get("detail").textContent = labels[strategy] + " · 峰值并发 " +
    balanced.timeline.peakParallel +
    (makespan > 0 && makespan === lowerBound ? " · 达到工期下界" : "");
  const limits = Object.entries(request.engineLimits || {}).map(([id, n]) =>
    id + " × " + n
  );
  get("limits").textContent = limits.length
    ? "引擎上限  " + limits.join("  /  ")
    : "未单独限制引擎并发";
  const scale = Math.max(1, baselineMakespan);
  get("ticks").replaceChildren(
    ...Array.from({ length: 5 }, (_, i) => node("span", "", scale * i / 4)),
  );
  const tracks = [critical, balanced].map((p) =>
    new Map(p.timeline.tasks.map((t) => [t.id, t]))
  );
  const stale = new Set(balanced.stale.map((t) => t.id));
  request.tasks.forEach((task, i) =>
    plot(
      get("rows").children[i],
      tracks.map((m) => m.get(task.id)),
      scale,
      stale.has(task.id) ? "输入过期" : states[task.state] || "依赖或预算受阻",
    )
  );
  const notes = [];
  if (stale.size) {
    notes.push("输入过期 · " + [...stale].join("、") + "。请按依赖顺序刷新。");
  }
  if (balanced.blocked.length) {
    notes.push(
      "已阻止启动 · " + balanced.blocked.map((t) => t.id).join("、") + "。",
    );
  }
  if (balanced.risk.reasons.includes("shared")) {
    notes.push(
      request.workflow === "advisory"
        ? "存在共享写入范围，当前仅提示。"
        : "写入范围重叠的任务已错开。",
    );
  }
  get("alerts").textContent = notes.join(" ");
  get("issue").textContent = "";
  get("export").disabled = false;
}

function update() {
  try {
    if (
      !get("parallel").validity.valid || get("rows").querySelector(":invalid")
    ) {
      throw Error(
        "请填入有效整数。并发上限为 1–1,024，工作量为 1–1,000,000，优先级为 0–100。图表保留上次结果。",
      );
    }
    request.maxParallel = get("parallel").valueAsNumber;
    request.tasks.forEach((task, i) => {
      const [weight, priority] = get("rows").children[i].querySelectorAll(
        "input",
      );
      task.weight = weight.valueAsNumber;
      task.priority = priority.valueAsNumber;
    });
    results = compare(request);
    render();
  } catch (error) {
    get("issue").textContent = error.message;
    get("export").disabled = true;
  }
}
function load(input) {
  const next = compare(input);
  source = structuredClone(input);
  request = structuredClone(input);
  results = next;
  makeRows();
  render();
}
get("scenario").onchange = () => {
  const scenario = get("scenario");
  load(samples[scenario.value]);
  scenario.querySelector('[value="custom"]')?.remove();
};
get("parallel").oninput = update;
get("reset").onclick = () => load(source);
get("edit").onclick = () => {
  get("json").value = JSON.stringify(request, null, 2);
  get("invalid").textContent = "";
  get("editor").showModal();
};
get("cancel").onclick = () => get("editor").close();
get("apply").onclick = () => {
  try {
    load(JSON.parse(get("json").value));
    const menu = get("scenario");
    if (!menu.querySelector('[value="custom"]')) {
      menu.add(new Option("自定义任务图", "custom"));
    }
    menu.value = "custom";
    get("editor").close();
  } catch (error) {
    get("invalid").textContent = error.message;
  }
};
get("export").onclick = () => {
  const link = node("a", "");
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(results, null, 2)], { type: "application/json" }),
  );
  link.download = "worker-schedule.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
try {
  kernel = new WebAssembly.Module(moduleBytes);
  load(samples.engine);
} catch (error) {
  get("summary").textContent = "无法载入内核";
  get("issue").textContent = error.message;
  for (const control of document.querySelectorAll("button,select,input")) {
    control.disabled = true;
  }
}
