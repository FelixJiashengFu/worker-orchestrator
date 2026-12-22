// Local worker panel (调度与工人): a tiny loopback-only web page that pops open in the user's
// browser the first time a dispatch succeeds, then live-refreshes every second with each
// worker's working/resting state. Data comes from harness.panelSnapshot() (in-memory runs merged
// with the shared state folder, so one panel covers servers driven by other hosts too).
// Controlled by env: DS_WORKERS_PANEL=0 disables, DS_WORKERS_PANEL_OPEN=0 keeps it headless,
// DS_WORKERS_PANEL_PORT picks the port (default 37421; 0 = ephemeral, for tests).

import { allEngines, BUILTIN_ENGINES, type EngineSpec } from "./engines.ts";
import { panelSnapshot, setPanelWorkerSettings } from "./harness.ts";
import { clearStudio, enableStudio, studioHandler } from "./studio.ts";
import { cleanEnv, EFFORT_TIERS, log, MUSE_MODEL_ALIASES, resolveWorkerModel } from "./util.ts";

export interface PanelInfo {
  port: number;
  baseUrl: string;
  opened: boolean;
  existed: boolean;
}

const DEFAULT_PORT = 37421;
let server: Deno.HttpServer | null = null;
let starting: Promise<PanelInfo | null> | null = null;

export function panelEnabled(): boolean {
  return Deno.env.get("DS_WORKERS_PANEL") !== "0";
}

function envPort(): number {
  const value = Deno.env.get("DS_WORKERS_PANEL_PORT")?.trim();
  const n = value ? Number(value) : DEFAULT_PORT;
  return Number.isFinite(n) && n >= 0 && n <= 65535 ? Math.floor(n) : DEFAULT_PORT;
}

function openBrowser(url: string): boolean {
  try {
    const [cmd, args]: [string, string[]] = Deno.build.os === "windows"
      ? ["cmd", ["/c", "start", "", url]]
      : Deno.build.os === "darwin"
      ? ["open", [url]]
      : ["xdg-open", [url]];
    new Deno.Command(cmd, { args, env: cleanEnv(), clearEnv: true, stdout: "null", stderr: "null", stdin: "null" }).spawn();
    return true;
  } catch {
    return false;
  }
}

function settingsError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

async function updateSettings(req: Request, url: URL, runId: string, taskId: string): Promise<Response> {
  if (req.method !== "PUT") return settingsError(405, "请使用 PUT 保存设置。");
  // The browser may only save from this loopback page. Reject other origins and DNS rebinding.
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || req.headers.get("Origin") !== url.origin) {
    return settingsError(403, "请从本机工人面板保存设置。");
  }
  if (req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return settingsError(415, "设置必须以 JSON 提交。");
  }
  let body: { model?: unknown; effort?: unknown; sandbox?: unknown } | null;
  try {
    const raw = await req.text();
    if (raw.length > 1024) return settingsError(413, "设置内容太长。");
    body = JSON.parse(raw);
  } catch {
    return settingsError(400, "设置格式无效。");
  }
  const model = typeof body?.model === "string" ? body.model.trim() : "";
  const effort = body?.effort;
  if (!model || model.length > 128 || typeof effort !== "string" || !(EFFORT_TIERS as readonly string[]).includes(effort)) {
    return settingsError(400, "请输入模型，并选择有效的推理档位。");
  }
  // Sandbox column: "on"/"off" set an override, "default" (or omitted) follows the permission mode.
  const sandboxRaw = body?.sandbox;
  if (sandboxRaw !== undefined && sandboxRaw !== "on" && sandboxRaw !== "off" && sandboxRaw !== "default" && sandboxRaw !== null) {
    return settingsError(400, "沙箱设置无效，请选择跟随默认、开启或关闭。");
  }
  const sandbox = sandboxRaw === "on" || sandboxRaw === "off" ? sandboxRaw : null;
  try {
    const result = setPanelWorkerSettings(runId, taskId, { model, effort, sandbox });
    return "error" in result ? settingsError(result.status, result.error) : Response.json(result);
  } catch (e) {
    log("panel settings save failed", String(e));
    return settingsError(500, "保存失败，请重试。");
  }
}

const ASSETS = new Map([
  ["/assets/panel.css", { path: "./panel.css", contentType: "text/css; charset=utf-8" }],
  ["/assets/liquid-glass.css", { path: "./panel-assets/liquid-glass.css", contentType: "text/css; charset=utf-8" }],
  ["/assets/liquid-glass.js", { path: "./panel-assets/liquid-glass.js", contentType: "text/javascript; charset=utf-8" }],
]);

async function serveAsset(asset: { path: string; contentType: string }): Promise<Response> {
  try {
    const file = await Deno.readFile(new URL(asset.path, import.meta.url));
    return new Response(file, { headers: { "content-type": asset.contentType, "cache-control": "no-cache" } });
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return new Response("not found", { status: 404 });
    throw e;
  }
}

const PANEL_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function handler(req: Request, info: Deno.ServeHandlerInfo): Response | Promise<Response> {
  const url = new URL(req.url);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return new Response("Forbidden", { status: 403 });
  if (url.pathname === "/studio" || url.pathname.startsWith("/studio/")) return studioHandler(req, url, info);
  const settings = /^\/api\/runs\/([a-z0-9][a-z0-9_-]{0,39})\/tasks\/([a-z0-9][a-z0-9_-]{0,39})\/settings$/i.exec(url.pathname);
  if (settings) return updateSettings(req, url, settings[1], settings[2]);
  if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
  if (url.pathname === "/" || url.pathname === "/index.html") {
    return new Response(HTML, { headers: PANEL_HEADERS });
  }
  if (url.pathname === "/api/status") {
    return Response.json({ ...panelSnapshot(), hub: Deno.args[0] === "--hub" }, {
      headers: {
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      },
    });
  }
  const asset = ASSETS.get(url.pathname);
  if (asset) return serveAsset(asset);
  return new Response("not found", { status: 404 });
}

/**
 * Start the panel server if needed. Returns null when disabled via DS_WORKERS_PANEL=0.
 * If another harness server already holds the port, that panel is serving the same state
 * folder, so we simply point at it instead of failing the dispatch.
 */
export function ensurePanel(opts: { port?: number; open?: boolean } = {}): Promise<PanelInfo | null> {
  if (!panelEnabled() && opts.port === undefined && opts.open === undefined) return Promise.resolve(null);
  if (server) {
    const port = (server.addr as Deno.NetAddr).port;
    return Promise.resolve({ port, baseUrl: `http://127.0.0.1:${port}/`, opened: false, existed: true });
  }
  if (starting) return starting;
  const attempt = ((): Promise<PanelInfo | null> => {
    const wanted = opts.port ?? envPort();
    try {
      server = Deno.serve({ hostname: "127.0.0.1", port: wanted, onListen: () => {} }, handler);
    } catch (e) {
      log("panel: port", String(wanted), "unavailable, assuming another harness panel is serving:", String(e));
      // Do not cache a failed bind so a later openStudio({ port: 0 }) or retry can start cleanly.
      starting = null;
      return Promise.resolve(wanted ? { port: wanted, baseUrl: `http://127.0.0.1:${wanted}/`, opened: false, existed: true } : null);
    }
    const port = (server.addr as Deno.NetAddr).port;
    const baseUrl = `http://127.0.0.1:${port}/`;
    log(`panel: 调度与工人 board at ${baseUrl}`);
    const wantOpen = opts.open ?? Deno.env.get("DS_WORKERS_PANEL_OPEN") !== "0";
    const opened = wantOpen ? openBrowser(baseUrl) : false;
    return Promise.resolve({ port, baseUrl, opened, existed: false });
  })();
  if (server) starting = attempt;
  return attempt;
}

export async function openStudio(open=false) {
  const info=await ensurePanel({port:0,open:false});
  if (!info || !server) throw new Error("Start a dedicated workbench with deno task studio.");
  const url=info.baseUrl+"studio"+enableStudio();
  return {url,opened:open?openBrowser(url):false};
}

export async function shutdownPanel(): Promise<void> {
  clearStudio();
  starting = null;
  const s = server;
  server = null;
  if (s) {
    try {
      await s.shutdown();
    } catch { /* already closed */ }
  }
}

// Per-engine model suggestions for the settings dialog, keyed by engine id. Legacy
// engines keep their exact historical lists; every other engine offers its default
// model plus its alias targets (the dialog always unions in the task's current
// model, so engines with neither simply show that). Built once at startup.
function buildModelOptions(): Record<string, string[]> {
  const options: Record<string, string[]> = {
    muse: Object.values(MUSE_MODEL_ALIASES),
    dsh: ["flash", "pro"].map((m) => resolveWorkerModel("dsh", m)),
    claude: ["flash", "pro"].map((m) => resolveWorkerModel("claude", m)),
  };
  let specs: EngineSpec[];
  try {
    specs = allEngines();
  } catch {
    specs = BUILTIN_ENGINES; // a broken custom-engine env must not take the panel down
  }
  for (const spec of specs) {
    if (spec.id in options) continue;
    const seen = new Set<string>();
    const list: string[] = [];
    for (const model of [spec.defaultModel, ...Object.values(spec.modelAliases ?? {})]) {
      if (model && !seen.has(model)) {
        seen.add(model);
        list.push(model);
      }
    }
    options[spec.id] = list;
  }
  return options;
}

const MODEL_OPTIONS = buildModelOptions();

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>调度与工人 · 工人面板</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/assets/panel.css">
<link rel="stylesheet" href="/assets/liquid-glass.css">
<script defer src="/assets/liquid-glass.js"></script>
</head>
<body>
<header>
<div class="hrow">
<div><h1>调度与工人</h1><div class="sub">工人面板 · <span id="connection-mode">本地会话</span> · DeepSeek Harness</div></div>
<a href="/studio" style="color:inherit" title="预览与数据分析模式（启动研究需使用带会话令牌的专用链接）">研究工作台</a>
<div id="updated"><span class="conn" id="conn"></span>连接中…</div>
</div>
<div class="overview"><div id="summary"></div><div id="glass-stage"></div></div>
</header>
<section id="workflow" aria-labelledby="flow-title" hidden>
<div class="flow-top">
<h2 id="flow-title">复盘与验收</h2>
<select id="flow-picker" aria-label="查看运行记录"></select>
<span id="flow-level"></span>
<span id="flow-state" role="status"></span>
</div>
<div class="flow-body">
<dl id="flow-metrics"></dl>
<div class="flow-evidence">
<div id="flow-gates"></div>
<div id="flow-guidance"></div>
</div>
</div>
</section>
<main id="runs"></main>
<div id="glass-runs"></div>
<div id="glass-dialog"></div>
<footer>面板由 harness 服务在本机提供（127.0.0.1），数据每秒刷新；关闭网页不会影响工人，浏览器里重新打开本页即可。</footer>
<dialog id="settings" aria-labelledby="settings-title" aria-describedby="settings-note">
<form id="settings-form">
<h2 id="settings-title">更换模型和档位</h2>
<p id="settings-note">设置在工人下一次启动或重试时生效。</p>
<div class="settings-fields">
<label>模型<input name="model" list="worker-models" maxlength="128" required autofocus></label>
<datalist id="worker-models"></datalist>
<label>推理档位<select name="effort" required></select></label>
<label>沙箱<select name="sandbox"><option value="default">跟随默认（审批模式）</option><option value="on">开启</option><option value="off">关闭</option></select></label>
</div>
<div class="settings-error" id="settings-error" role="alert"></div>
<div class="settings-actions">
<button id="settings-cancel" type="button">取消</button>
<button id="settings-save" type="submit">保存设置</button>
</div>
</form>
</dialog>
<script>
var updated=document.getElementById('updated');
var runsEl=document.getElementById('runs');
var dialog=document.getElementById('settings');
var form=document.getElementById('settings-form');
var modelField=form.elements.namedItem('model');
var effortField=form.elements.namedItem('effort');
var sandboxField=form.elements.namedItem('sandbox');
var saveButton=document.getElementById('settings-save');
var cancelButton=document.getElementById('settings-cancel');
var errorEl=document.getElementById('settings-error');
var latest, editor, previousMarkup, pollId=0;
var modelOptions=${safeInlineJson(MODEL_OPTIONS)};
var effortOptions=${safeInlineJson(EFFORT_TIERS)};
effortOptions.forEach(function(e){effortField.add(new Option(e,e));});
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function fmtMs(ms){if(!ms)return '0s';var s=Math.round(ms/1000);if(s<60)return s+'s';var m=Math.floor(s/60);if(m<60)return m+'m'+String(s%60).padStart(2,'0')+'s';return Math.floor(m/60)+'h'+String(m%60).padStart(2,'0')+'m';}
function verifyLabel(v){return v==='passed'?' <span class="vok">检查通过</span>':v==='failed'?' <span class="vbad">检查失败</span>':v==='skipped'?' <span class="vskip">检查跳过</span>':'';}
var picker=document.getElementById('flow-picker');
var flowSignature='',pickerSignature='';
var reasonNames={security:'权限与凭据',release:'发布',contract:'接口契约',dependencies:'依赖变更',
  payments:'支付',data:'数据变更',shared:'文件重叠',unknownCause:'原因未明',repeatedFailure:'重复失败',
  projectHistory:'历史问题',broadScope:'宽泛范围'};
function renderWorkflow(snap){
  var rows=snap.runs.filter(function(r){return r.workflow;});
  document.getElementById('workflow').hidden=!rows.length;
  if(!rows.length)return;
  var options=rows.map(function(r){return r.id;}).join('|');
  if(options!==pickerSignature){
    var old=picker.value;
    picker.replaceChildren();
    rows.forEach(function(r){picker.add(new Option(r.id,r.id));});
    picker.value=rows.some(function(r){return r.id===old;})?old:rows[0].id;
    pickerSignature=options;
  }
  var r=rows.find(function(row){return row.id===picker.value;})||rows[0];
  var v=r.workflow;
  var signature=JSON.stringify([r.id,v,r.landed]);
  if(signature===flowSignature)return;
  flowSignature=signature;
  var level=document.getElementById('flow-level');
  level.textContent=({high:'高风险',normal:'常规',low:'低风险'})[v.level]||'待评估';
  level.dataset.risk=v.level;
  var status=document.getElementById('flow-state');
  status.textContent=v.conflict?'合并冲突':v.failedCheck?'集成检查失败':v.stale?'证据已过期':
    !v.finished?'执行中':v.missing.includes('integration')?'待重新集成':v.required&&v.missing.length?'待验收':r.landed?'已写回':v.required?'三项通过':'本轮结束';
  var metrics=document.getElementById('flow-metrics');
  metrics.replaceChildren();
  function metric(name,value){
    var item=document.createElement('div'),term=document.createElement('dt'),val=document.createElement('dd');
    term.textContent=name;val.textContent=value;
    item.append(term,val);metrics.append(item);
  }
  metric('返工率',v.retryRate==null?'—':Math.round(v.retryRate*100)+'%');
  metric('已验证修复',v.recovered==null?'—':String(v.recovered));
  metric('累计等待',v.queueMs==null?'—':fmtMs(v.queueMs));
  metric('耗时最长',v.slowest?v.slowest.taskId+' · '+fmtMs(v.slowest.workerMs):'—');
  var gates=document.getElementById('flow-gates');
  gates.replaceChildren();
  if(v.required){
    [['audit','代码复核'],['ci','CI'],['smoke','运行验证']].forEach(function(it){
      var item=document.createElement('span'),ok=!v.missing.includes(it[0]);
      item.textContent=(ok?'✓ ':'○ ')+it[1];
      item.className=ok?'passed':'pending';gates.append(item);
    });
  } else gates.textContent='按当前任务的检查要求验收';
  var text=(v.reasons||[]).map(function(k){return reasonNames[k]||k;});
  if(v.head)text.unshift(v.head);
  if(v.lessonCount)text.push(v.lessonCount+' 个任务匹配经验');
  if(v.blocked)text.push(v.blocked+' 个任务阻塞');
  if(v.repeated&&v.repeated.length)text.push('需调整方案：'+v.repeated.join('、'));
  document.getElementById('flow-guidance').textContent=text.join(' · ')||'暂无额外风险信号';
}
picker.addEventListener('change',function(){if(latest)renderWorkflow(latest);});
function render(snap){
  latest=snap;
  renderWorkflow(snap);
  document.getElementById('connection-mode').textContent=snap.hub?'共享 Hub':'本地会话';
  var totals={working:0,resting:0,done:0,failed:0};
  (snap.runs||[]).forEach(function(r){['working','resting','done','failed'].forEach(function(k){totals[k]+=r.counts[k]||0;});});
  document.getElementById('summary').innerHTML='<span class="chip work">工作中 '+totals.working+'</span><span class="chip rest">休息待命 '+totals.resting+'</span><span class="chip done">已完工 '+totals.done+'</span><span class="chip fail">异常 '+totals.failed+'</span>';
  document.dispatchEvent(new CustomEvent('worker-panel-summary',{detail:totals}));
  document.dispatchEvent(new CustomEvent('worker-panel-snapshot',{detail:snap}));
  if(dialog.open)return;
  var markup=(snap.runs||[]).map(function(r){
    var repoBase=String(r.repo||'').replace(/\\\\/g,'/').replace(/\\/+$/,'').split('/').pop()||r.repo;
    var head='<div class="run-head"><span class="run-id">'+esc(r.id)+'</span><span class="tag">'+esc(r.engineLabel)+' 工人</span><span class="repo">'+esc(repoBase)+'</span>'+(r.landed?'<span class="tag ok">已落地</span>':'')+'<span class="rhs">墙钟 '+fmtMs(r.wallMs)+' · 工人合计 '+fmtMs(r.workerMs)+(r.ratio?' · '+r.ratio.toFixed(1)+'x 并行':'')+'</span></div>';
    var rows=r.tasks.map(function(t){
      var meta=[];
      if(t.attempts)meta.push('第 '+t.attempts+' 次 · '+fmtMs(t.elapsedMs));
      if(t.turns)meta.push(t.turns+' 步');
      if(t.tools)meta.push(t.tools+' 次工具');
      if(t.changed)meta.push(t.changed+' 文件');
      if(t.engineLabel||t.engine)meta.push(esc(t.engineLabel||t.engine));
      if(t.model)meta.push(esc(t.model));
      if(t.effort)meta.push('请求档位 '+esc(t.effort));
      if(t.sandbox&&t.sandbox!=='default')meta.push('沙箱'+(t.sandbox==='on'?'开':'关'));
      var next=t.nextSettings;
      var pending=next?'<div class="next-settings">下次启动：'+esc(next.model)+' · '+esc(next.effort)+(next.sandbox?' · 沙箱'+(next.sandbox==='on'?'开':next.sandbox==='off'?'关':'跟随默认'):'')+'</div>':'';
      var edit='<button type="button" class="settings-open" data-run="'+esc(r.id)+'" data-task="'+esc(t.id)+'" aria-label="'+esc(t.id)+' 更换模型和档位">更换模型和档位</button>';
      return '<div class="task phase-'+esc(t.phase)+'"><span class="dot"></span><div><div class="tline"><span class="pill">'+esc(t.phaseLabel)+'</span><b>'+esc(t.id)+'</b><span class="ttitle">'+esc(t.title)+'</span></div><div class="tnow">'+esc(t.now)+'</div>'+(t.lastText?'<div class="tlast">'+esc(t.lastText)+'</div>':'')+(t.error?'<div class="terr">'+esc(t.error)+'</div>':'')+'</div><div class="tmeta">'+meta.join(' · ')+verifyLabel(t.verify)+(t.outOfScope?' · <span class="vbad">'+t.outOfScope+' 越界文件</span>':'')+pending+'<div>'+edit+'</div></div></div>';
    }).join('');
    return '<section class="run">'+head+rows+'</section>';
  }).join('');
  if(!markup)markup='<div class="empty"><div class="empty-title">还没有工人开工</div><div>调度方发出 dispatch 后，这里会立刻出现工人们的工作与休息情况。</div></div>';
  if(markup===previousMarkup)return;
  var active=document.activeElement?.closest('.settings-open');
  var focus=active&&active.dataset;
  runsEl.innerHTML=markup;
  previousMarkup=markup;
  if(focus)Array.from(runsEl.querySelectorAll('.settings-open')).find(function(b){
    return b.dataset.run===focus.run&&b.dataset.task===focus.task;
  })?.focus({preventScroll:true});
}
runsEl.addEventListener('click',function(event){
  var button=event.target.closest('.settings-open');
  if(!button||!latest)return;
  var run=latest.runs.find(function(item){return item.id===button.dataset.run;});
  var task=run?.tasks.find(function(item){return item.id===button.dataset.task;});
  if(!task)return;
  var values=task.nextSettings||task;
  editor={runId:run.id,taskId:task.id};
  document.getElementById('settings-title').textContent=task.id+' · 更换模型和档位';
  var engine=task.engine||run.engine||(task.model&&task.model.startsWith('muse-')?'muse':'dsh');
  var options=new Set([values.model].concat(modelOptions[engine]||[]));
  document.getElementById('worker-models').replaceChildren(...Array.from(options,function(model){
    return new Option(model,model);
  }));
  modelField.value=values.model;
  effortField.value=values.effort;
  sandboxField.value=values.sandbox||'default';
  errorEl.textContent='';
  dialog.showModal();
});
cancelButton.addEventListener('click',function(){dialog.close();});
dialog.addEventListener('cancel',function(event){if(saveButton.disabled)event.preventDefault();});
form.addEventListener('submit',async function(event){
  event.preventDefault();
  if(saveButton.disabled)return;
  saveButton.disabled=true;
  cancelButton.disabled=true;
  errorEl.textContent='';
  try{
    var url='/api/runs/'+encodeURIComponent(editor.runId)+'/tasks/'+encodeURIComponent(editor.taskId)+'/settings';
    var r=await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      model:modelField.value,effort:effortField.value,sandbox:sandboxField.value
    })});
    var reply=await r.json();
    if(!r.ok){errorEl.textContent=reply.error;return;}
    dialog.close();
    await tick();
  }catch(e){errorEl.textContent='无法保存，请检查面板连接后重试。';}
  finally{saveButton.disabled=false;cancelButton.disabled=false;}
});
async function tick(){
  var poll=++pollId;
  try{
    var r=await fetch('/api/status');
    var s=await r.json();
    if(poll!==pollId)return;
    render(s);
    document.getElementById('conn').className='conn ok';
    updated.childNodes[1].textContent='更新于 '+new Date().toLocaleTimeString();
  }catch(e){
    if(poll!==pollId)return;
    document.getElementById('conn').className='conn bad';
    updated.childNodes[1].textContent='连接中断，重试中…';
  }
}
document.addEventListener('worker-settings-open',function(event){
  var d=event.detail||{};
  if(!latest)return;
  var run=latest.runs.find(function(item){return item.id===d.runId;});
  var task=run?.tasks.find(function(item){return item.id===d.taskId;});
  if(!run||!task)return;
  var values=task.nextSettings||task;
  var engine=task.engine||run.engine||(task.model&&task.model.startsWith('muse-')?'muse':'dsh');
  var options=Array.from(new Set([values.model].concat(modelOptions[engine]||[])));
  document.dispatchEvent(new CustomEvent('worker-settings-dialog',{detail:{
    runId:run.id,taskId:task.id,title:task.id+' · 更换模型和档位',
    model:values.model,effort:values.effort,sandbox:values.sandbox||'default',
    modelOptions:options,effortOptions:effortOptions
  }}));
});
document.addEventListener('worker-panel-refresh',function(){tick();});
document.addEventListener('visibilitychange',function(){if(!document.hidden)tick();});
tick();setInterval(function(){if(!document.hidden)tick();},1000);
</script>
</body>
</html>
`;
