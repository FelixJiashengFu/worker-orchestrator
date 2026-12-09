// Local worker panel (调度与工人): a tiny loopback-only web page that pops open in the user's
// browser the first time a dispatch succeeds, then live-refreshes every second with each
// worker's working/resting state. Data comes from harness.panelSnapshot() (in-memory runs merged
// with the shared state folder, so one panel covers servers driven by other hosts too).
// Controlled by env: DS_WORKERS_PANEL=0 disables, DS_WORKERS_PANEL_OPEN=0 keeps it headless,
// DS_WORKERS_PANEL_PORT picks the port (default 37421; 0 = ephemeral, for tests).

import { panelSnapshot } from "./harness.ts";
import { log } from "./util.ts";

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
  const n = Number(Deno.env.get("DS_WORKERS_PANEL_PORT") ?? "");
  return Number.isFinite(n) && n >= 0 && n <= 65535 ? Math.floor(n) : DEFAULT_PORT;
}

function openBrowser(url: string): boolean {
  try {
    const [cmd, args]: [string, string[]] = Deno.build.os === "windows"
      ? ["cmd", ["/c", "start", "", url]]
      : Deno.build.os === "darwin"
      ? ["open", [url]]
      : ["xdg-open", [url]];
    new Deno.Command(cmd, { args, stdout: "null", stderr: "null", stdin: "null" }).spawn();
    return true;
  } catch {
    return false;
  }
}

function handler(req: Request): Response {
  if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
  const url = new URL(req.url);
  if (url.pathname === "/" || url.pathname === "/index.html") {
    return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.pathname === "/api/status") {
    return Response.json(panelSnapshot());
  }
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
  starting ??= ((): Promise<PanelInfo | null> => {
    const wanted = opts.port ?? envPort();
    try {
      server = Deno.serve({ hostname: "127.0.0.1", port: wanted, onListen: () => {} }, handler);
    } catch (e) {
      log("panel: port", String(wanted), "unavailable, assuming another harness panel is serving:", String(e));
      return Promise.resolve(wanted ? { port: wanted, baseUrl: `http://127.0.0.1:${wanted}/`, opened: false, existed: true } : null);
    }
    const port = (server.addr as Deno.NetAddr).port;
    const baseUrl = `http://127.0.0.1:${port}/`;
    log(`panel: 调度与工人 board at ${baseUrl}`);
    const wantOpen = opts.open ?? Deno.env.get("DS_WORKERS_PANEL_OPEN") !== "0";
    const opened = wantOpen ? openBrowser(baseUrl) : false;
    return Promise.resolve({ port, baseUrl, opened, existed: false });
  })();
  return starting;
}

export async function shutdownPanel(): Promise<void> {
  starting = null;
  const s = server;
  server = null;
  if (s) {
    try {
      await s.shutdown();
    } catch { /* already closed */ }
  }
}

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>调度与工人 · 工人面板</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#0f1115;color:#e8ebf0}
header{position:sticky;top:0;background:rgba(15,17,21,.92);backdrop-filter:blur(6px);border-bottom:1px solid #242a35;padding:14px 20px 10px;z-index:2}
h1{margin:0;font-size:20px;letter-spacing:.02em}
.sub{color:#8a93a3;font-size:12px;margin-top:2px}
.hrow{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap}
#updated{color:#8a93a3;font-size:12px}
.conn{display:inline-block;width:8px;height:8px;border-radius:50%;background:#555;margin-right:6px}
.conn.ok{background:#2fbf71}.conn.bad{background:#f2555a}
#summary{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.chip{font-size:12px;padding:4px 10px;border-radius:999px;border:1px solid #2b3342;background:#171a21}
.chip.work{color:#9db4ff;border-color:#3350b8}.chip.rest{color:#aab3c2}.chip.done{color:#7fe0ab;border-color:#1f6b45}.chip.fail{color:#ff9a9e;border-color:#7a2b30}
main{padding:16px 20px 32px;max-width:1060px;margin:0 auto}
.run{background:#14171e;border:1px solid #242a35;border-radius:12px;padding:12px 14px;margin-bottom:14px}
.run-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid #20262f;padding-bottom:8px;margin-bottom:4px}
.run-id{font-weight:700;font-size:14px}
.tag{font-size:11px;color:#9db4ff;background:#1b2440;border-radius:6px;padding:2px 7px}
.tag.ok{color:#7fe0ab;background:#12291c}
.repo{color:#aab3c2;font-size:12px}
.rhs{margin-left:auto;color:#8a93a3;font-size:12px}
.task{display:grid;grid-template-columns:14px 1fr auto;gap:10px;align-items:start;padding:9px 2px;border-bottom:1px solid #1b2029}
.task:last-child{border-bottom:none}
.dot{width:9px;height:9px;border-radius:50%;margin-top:6px;background:#555}
.phase-working .dot{background:#4d6bfe;animation:pulse 1.2s ease-in-out infinite}
.phase-resting .dot{background:#6b7484}
.phase-done .dot{background:#2fbf71}
.phase-failed .dot{background:#f2555a}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}
.tline{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.pill{font-size:11px;padding:2px 8px;border-radius:999px;background:#232a38;color:#c8d0de}
.phase-working .pill{background:#1d2f6e;color:#c3d2ff}
.phase-done .pill{background:#123324;color:#8fe6b6}
.phase-failed .pill{background:#3d1518;color:#ffa3a7}
.ttitle{color:#aab3c2;font-size:13px}
.tnow{color:#d6dbe4;font-size:13px;margin-top:3px;word-break:break-word}
.tlast{color:#7d8595;font-size:12px;margin-top:2px;word-break:break-word}
.terr{color:#ff9a9e;font-size:12px;margin-top:2px;word-break:break-word}
.tmeta{color:#8a93a3;font-size:12px;text-align:right;max-width:290px;line-height:1.7}
.vok{color:#7fe0ab}.vbad{color:#ff9a9e}.vskip{color:#aab3c2}
.empty{border:1px dashed #2b3342;border-radius:12px;padding:44px 20px;text-align:center;color:#8a93a3}
.empty-title{font-size:17px;color:#d6dbe4;margin-bottom:8px}
footer{color:#5c6575;font-size:12px;text-align:center;padding:0 20px 22px}
</style>
</head>
<body>
<header>
<div class="hrow">
<div><h1>调度与工人</h1><div class="sub">工人面板 · 工作与休息情况 · DeepSeek Harness</div></div>
<div id="updated"><span class="conn" id="conn"></span>连接中…</div>
</div>
<div id="summary"></div>
</header>
<main id="runs"></main>
<footer>面板由 harness 服务在本机提供（127.0.0.1），数据每秒刷新；关闭网页不会影响工人，浏览器里重新打开本页即可。</footer>
<script>
var updated=document.getElementById('updated');
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function fmtMs(ms){if(!ms)return '0s';var s=Math.round(ms/1000);if(s<60)return s+'s';var m=Math.floor(s/60);if(m<60)return m+'m'+String(s%60).padStart(2,'0')+'s';return Math.floor(m/60)+'h'+String(m%60).padStart(2,'0')+'m';}
function verifyLabel(v){return v==='passed'?' <span class="vok">检查通过</span>':v==='failed'?' <span class="vbad">检查失败</span>':v==='skipped'?' <span class="vskip">检查跳过</span>':'';}
function render(snap){
  var totals={working:0,resting:0,done:0,failed:0};
  (snap.runs||[]).forEach(function(r){['working','resting','done','failed'].forEach(function(k){totals[k]+=r.counts[k]||0;});});
  document.getElementById('summary').innerHTML='<span class="chip work">工作中 '+totals.working+'</span><span class="chip rest">休息待命 '+totals.resting+'</span><span class="chip done">已完工 '+totals.done+'</span><span class="chip fail">异常 '+totals.failed+'</span>';
  var el=document.getElementById('runs');
  if(!snap.runs||!snap.runs.length){el.innerHTML='<div class="empty"><div class="empty-title">还没有工人开工</div><div>调度方发出 dispatch 后，这里会立刻出现工人们的工作与休息情况。</div></div>';return;}
  el.innerHTML=snap.runs.map(function(r){
    var repoBase=String(r.repo||'').replace(/\\\\/g,'/').replace(/\\/+$/,'').split('/').pop()||r.repo;
    var head='<div class="run-head"><span class="run-id">'+esc(r.id)+'</span><span class="tag">'+esc(r.engineLabel)+' 工人</span><span class="repo">'+esc(repoBase)+'</span>'+(r.landed?'<span class="tag ok">已落地</span>':'')+'<span class="rhs">墙钟 '+fmtMs(r.wallMs)+' · 工人合计 '+fmtMs(r.workerMs)+(r.ratio?' · '+r.ratio.toFixed(1)+'x 并行':'')+'</span></div>';
    var rows=r.tasks.map(function(t){
      var meta=[];
      if(t.attempts)meta.push('第 '+t.attempts+' 次 · '+fmtMs(t.elapsedMs));
      if(t.turns)meta.push(t.turns+' 步');
      if(t.tools)meta.push(t.tools+' 次工具');
      if(t.changed)meta.push(t.changed+' 文件');
      if(t.model)meta.push(esc(t.model));
      return '<div class="task phase-'+esc(t.phase)+'"><span class="dot"></span><div><div class="tline"><span class="pill">'+esc(t.phaseLabel)+'</span><b>'+esc(t.id)+'</b><span class="ttitle">'+esc(t.title)+'</span></div><div class="tnow">'+esc(t.now)+'</div>'+(t.lastText?'<div class="tlast">'+esc(t.lastText)+'</div>':'')+(t.error?'<div class="terr">'+esc(t.error)+'</div>':'')+'</div><div class="tmeta">'+meta.join(' · ')+verifyLabel(t.verify)+(t.outOfScope?' · <span class="vbad">'+t.outOfScope+' 越界文件</span>':'')+'</div></div>';
    }).join('');
    return '<section class="run">'+head+rows+'</section>';
  }).join('');
}
async function tick(){
  try{
    var r=await fetch('/api/status');
    var s=await r.json();
    render(s);
    document.getElementById('conn').className='conn ok';
    updated.childNodes[1].textContent='更新于 '+new Date().toLocaleTimeString();
  }catch(e){
    document.getElementById('conn').className='conn bad';
    updated.childNodes[1].textContent='连接中断，重试中…';
  }
}
tick();setInterval(tick,1000);
</script>
</body>
</html>
`;
