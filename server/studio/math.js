// Mathematics shares the workbench transport. Only an explicit action grants
// model turns, and an imported study stays editable before project creation.
export function bindMath(
  {
    $,
    api,
    button,
    text,
    download,
    confirmAction,
    setOptions,
    toast,
    attachNote,
  },
) {
  let visible = false,
    active = null,
    catalogOffset = null,
    ready = false,
    timer,
    busy = false;
  let cursor = 0, journal = [], view = "report", revision = 0, pollVersion = 0;
  const issue = (e) => {
    $("math-notice").textContent = e.message || String(e);
  };
  // Pausing and closing stop spending, so they always go through, even while a tool call is pending.
  const run = async (fn, urgent = false) => {
    if (busy && !urgent) {
      toast("上一步还没做完，请稍等一下再试。");
      return;
    }
    busy = true;
    $("math-notice").textContent = "";
    $("math").setAttribute("aria-busy", "true");
    try {
      await fn();
    } catch (e) {
      issue(e);
    } finally {
      busy = false;
      $("math").removeAttribute("aria-busy");
    }
  };
  const selected = () =>
    document.querySelector('input[name="math-mode"]:checked').value;
  const send = (action, params = {}) =>
    api("math", { action, ...(active ? { id: active.id } : {}), ...params });
  async function invoke(action, params = {}) {
    const id = active?.id;
    let value = await send(action, params);
    while (value.pending && value.job) {
      $("math-message").textContent = "操作正在执行，读取任务 " + value.job;
      value = await send("result", { id, job: value.job, waitMs: 15000 });
    }
    if (value.job && value.next != null) {
      throw new Error(
        "结果超过自动读取上限。请使用 math result 分页读取任务 " + value.job,
      );
    }
    return value;
  }
  function checkRow(label, value) {
    $("math-check").append(text("dt", label), text("dd", value));
  }
  async function refreshProjects() {
    const { projects } = await send("list");
    const items = $("math-projects");
    items.replaceChildren();
    for (const p of projects) {
      const b = button(
        "",
        () => run(async () => activate(await invoke("open", { id: p.id }))),
        "math-project",
      );
      b.append(
        text("strong", p.problem),
        text(
          "small",
          p.preset.toUpperCase() + " · " +
            new Date(p.createdAt).toLocaleDateString("zh-CN") +
            (p.open ? " · 已打开" : ""),
        ),
      );
      b.setAttribute("aria-current", String(active?.id === p.id));
      items.append(b);
    }
    if (!projects.length) {
      items.append(text("p", "暂无课题。输入问题或选择一个证明示例。", "hint"));
    }
  }
  async function show() {
    visible = true;
    await run(async () => {
      if (!ready) {
        const info = await api("info");
        if (!info.launch) {
          $("math-create").disabled = true;
          throw new Error(
            "请用 research 的 studio 操作或 deno task studio 打开专用工作台，以管理数学课题。",
          );
        }
        $("math-online").textContent = "正在加载";
        const d = await send("doctor");
        $("math-online").textContent = "本机就绪";
        const check = $("math-check");
        check.replaceChildren();
        checkRow("内核版本", d.revision.slice(0, 8));
        checkRow("Node.js", d.node);
        checkRow("Codex CLI", d.codex ? "已检测到" : "未检测到");
        checkRow("外部计算", d.execMode === "sandbox" ? "沙箱" : "已关闭");
        setOptions($("math-pack"), [
          ["v5r", "v5r"],
          ...d.packs.filter((p) => p !== "v5r").map((p) => [p, p]),
          ["", "仅框架"],
        ]);
        ready = true;
      }
      await refreshProjects();
      if (active) await poll();
    });
  }
  function hide() {
    visible = false;
    clearTimeout(timer);
    pollVersion++;
  }
  function fresh(problem) {
    active = null;
    cursor = 0;
    journal = [];
    revision++;
    pollVersion++;
    clearTimeout(timer);
    $("math-active").hidden = true;
    $("math-form").hidden = false;
    $("math-question").value = problem;
    $("math-notice").textContent = "";
    for (const e of document.querySelectorAll(".math-project")) {
      e.setAttribute("aria-current", "false");
    }
  }
  function updateCounts(w) {
    const labels = [["授权回合", w.budget], ["已启动", w.started], [
      "运行中",
      w.running,
    ], ["剩余回合", w.available]];
    $("math-counts").replaceChildren(...labels.map(([label, n]) => {
      const cell = document.createElement("div");
      cell.append(text("small", label), text("strong", String(n ?? 0)));
      return cell;
    }));
    for (const id of ["math-start", "math-resume", "math-step"]) {
      $(id).disabled = !w.available;
    }
  }
  const print = (v) => typeof v === "string" ? v : JSON.stringify(v, null, 2);
  function drawEvents() {
    $("math-output").textContent = journal.length
      ? journal.slice().reverse().map((e) => print(e)).join("\n\n")
      : "尚无事件。开启成员研究后可查看进度和报告。";
  }
  async function poll() {
    clearTimeout(timer);
    if (!visible || !active) return;
    const version = ++pollVersion;
    try {
      const events = await invoke("events", { after: cursor, waitMs: 0 });
      if (version !== pollVersion || !visible || !active) return;
      journal = [...journal, ...(events.events || [])].slice(-128);
      cursor = events.cursor;
      updateCounts(events.workers || {});
      if (view === "events") drawEvents();
      if (events.workers?.budget > 0) {
        timer = setTimeout(() => void poll(), 3000);
      }
    } catch (e) {
      if (version !== pollVersion || !visible || !active) return;
      issue(e);
      timer = setTimeout(() => void poll(), 5000);
    }
  }
  function output(result) {
    $("math-output").textContent = print(result.report ?? result);
  }
  async function describe(current = revision) {
    const tool = $("math-tools").value;
    $("math-schema").textContent = "";
    $("math-args").value = "{}";
    $("math-invoke").disabled = !tool;
    if (!tool) {
      $("math-output").textContent = "没有匹配的工具。";
      return;
    }
    const spec = await invoke("catalog", { tool });
    if (current !== revision) return;
    $("math-schema").textContent = print(spec.parameters);
    $("math-output").textContent = spec.description;
  }
  async function catalog(more = false, current = revision) {
    const r = await invoke("catalog", {
      query: $("math-filter").value.trim(),
      offset: more ? catalogOffset : 0,
    });
    if (current !== revision) return;
    if (!more) $("math-tools").replaceChildren();
    for (const item of r.tools) {
      $("math-tools").add(new Option(item.name, item.name));
    }
    catalogOffset = r.next;
    $("math-more").hidden = r.next == null;
    $("math-message").textContent = "已显示 " + $("math-tools").length + " / " +
      r.total + " 个工具。调用前先检查参数定义。";
    if (!more) await describe(current);
  }
  async function display(next) {
    const current = ++revision;
    view = next;
    for (const b of document.querySelectorAll("[data-math-view]")) {
      b.setAttribute("aria-pressed", String(b.dataset.mathView === next));
    }
    $("math-output").textContent = "";
    $("math-message").textContent = "";
    $("math-catalog").hidden = next !== "catalog";
    $("artifact-label").hidden = next !== "files";
    $("math-download").textContent = next === "files"
      ? "下载所选记录"
      : "下载研究记录";
    if (next === "files") {
      const result = await invoke("files");
      if (current !== revision) return;
      setOptions($("math-file"), result.files.map((f) => [f, f]));
      $("math-message").textContent = result.files.length
        ? "已列出 " + result.files.length + " 个成果文件。"
        : "尚无可查看的成果文件。";
      if (result.files.length) await showFile(current);
      return;
    }
    if (next === "catalog") return await catalog(false, current);
    if (next === "events") {
      drawEvents();
      return;
    }
    const result = await invoke(next);
    if (current === revision) output(result);
  }
  async function activate(project) {
    active = project;
    cursor = 0;
    journal = [];
    pollVersion++;
    clearTimeout(timer);
    $("math-form").hidden = true;
    $("math-active").hidden = false;
    document.querySelector('[data-math-view="files"]').hidden =
      project.preset === "vmu-member";
    $("math-title").textContent = project.preset.toUpperCase() + " · " +
      project.tools + " 个工具";
    $("math-subject").textContent = project.problem;
    $("math-path").textContent = project.workspace + "\n" + project.session;
    $("math-control").hidden = project.preset === "vmu-member";
    $("math-step").hidden = project.preset !== "vmu";
    $("math-start").hidden = project.preset === "vmu" &&
      !project.packs?.includes("v5r");
    $("math-filter").value = "";
    $("math-tools").replaceChildren();
    updateCounts(project.workers);
    await refreshProjects();
    await poll();
    await display("report");
  }
  $("math-new").onclick = () => {
    fresh("");
    $("math-question").focus();
  };
  $("math-refresh").onclick = show;
  $("math-modes").onchange = () => {
    $("math-pack-label").hidden = !selected().startsWith("vmu");
    $("math-parallel").disabled = selected() === "vmu-member";
  };
  $("math-example").onclick = () => {
    $("math-question").value =
      "证明对每个正整数 n，都有 1 + 3 + … + (2n − 1) = n²。分别给出归纳证明和几何解释，核对 n = 1 的情形。";
  };
  $("math-create").onclick = () =>
    run(async () => {
      const preset = selected(),
        problem = $("math-question").value.trim(),
        model = $("math-model").value.trim();
      if (!problem) throw new Error("请填写数学问题。");
      const pack = $("math-pack").value;
      const project = await send("create", {
        problem,
        preset,
        parallel: Number($("math-parallel").value),
        confirm: true,
        ...(model ? { model } : {}),
        ...(preset.startsWith("vmu") ? { packs: pack ? [pack] : [] } : {}),
      });
      await activate(project);
    });
  for (const el of document.querySelectorAll("[data-math-view]")) {
    el.onclick = () => run(() => display(el.dataset.mathView));
  }
  $("math-search").onsubmit = (e) => {
    e.preventDefault();
    run(() => catalog());
  };
  $("math-more").onclick = () => run(() => catalog(true));
  $("math-tools").onchange = () => run(() => describe(revision));
  async function showFile(current = revision) {
    const result = await invoke("read", { file: $("math-file").value });
    if (current === revision) $("math-output").textContent = result.text;
  }
  $("math-file").onchange = () => run(() => showFile(revision));
  function selectedNote() {
    if (view === "files" && !$("math-file").value) {
      throw new Error("请选择一个已有的成果文件。");
    }
    return invoke(
      "attach",
      view === "files" ? { file: $("math-file").value } : {},
    );
  }
  function mutation(action, label, description, params = {}) {
    const id = active.id;
    confirmAction(label, description, label, () =>
      run(async () => {
        if (id !== active?.id) throw new Error("课题已切换，请重新确认。");
        const result = await invoke(action, { ...params, confirm: true });
        if (id !== active?.id) return; // closed while this was running
        if (action === "close") {
          fresh("");
          await refreshProjects();
          toast("会话已关闭，课题已保留。");
          return;
        }
        await poll();
        if (action !== "call") await display("events");
        $("math-message").textContent = label + "已完成。";
        output(result);
      }, action === "pause" || action === "close"));
  }
  $("math-budget").onclick = () => {
    const turns = Number($("math-turns").value);
    if (!Number.isInteger(turns) || turns < 1 || turns > 10000) {
      issue(new Error("请填写 1 至 10000 的整数。"));
      return;
    }
    mutation(
      "budget",
      "授权 " + turns + " 个回合",
      "已有任务可能立即使用新额度。成员会通过本机 Codex 处理课题内容，可能产生费用。回合数不等于费用上限。",
      { turns },
    );
  };
  for (
    const [action, label] of [
      ["start", "开始研究"],
      ["pause", "暂停"],
      ["resume", "继续研究"],
      ["step", "推进一步"],
      ["close", "关闭会话"],
    ]
  ) {
    $("math-" + action).onclick = () =>
      mutation(
        action,
        label,
        action === "close"
          ? "将停止当前成员并保留研究文件，剩余回合不结转。"
          : action === "pause"
          ? "暂停新的成员调度。请在事件记录中核对在途任务。"
          : "将使用已授权的 Codex 成员回合，课题内容会传给所选模型服务商。",
      );
  }
  $("math-invoke").onclick = () => {
    try {
      const tool = $("math-tools").value;
      const args = JSON.parse($("math-args").value);
      if (!args || Array.isArray(args) || typeof args !== "object") {
        throw new Error("请输入 JSON 对象。");
      }
      mutation(
        "call",
        "调用工具",
        "将执行 " + tool +
          "。请先核对参数。此操作可能修改当前课题、使用已授权回合或触发已启用的沙箱计算。",
        { tool, args },
      );
    } catch (e) {
      issue(e);
    }
  };
  $("math-download").onclick = () =>
    run(async () => {
      const note = await selectedNote();
      download(note.name, note.text);
    });
  $("math-to-study").onclick = () =>
    run(async () => {
      const note = await selectedNote();
      await attachNote(note, active.problem);
    });
  return { show, hide, fresh };
}
