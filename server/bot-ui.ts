// The worker panel and the MCP App share this markup and the same panelRequest bridge.
const icon = `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
<path d="M12 3v4M10 3h4M2 13h2m16 0h2"/><rect x="4" y="7" width="16" height="13" rx="4"/><path d="M9 12v2m6-2v2M10 17h4"/>
</svg>`;

export const botButton = `<button id="bot-open" type="button" aria-haspopup="dialog" aria-controls="bot-dialog">${icon}会话 Bot</button>`;

export const botDialog = `
<dialog id="bot-dialog" aria-labelledby="bot-title" aria-describedby="bot-note" data-glass-skip>
  <div class="bot-head">
    <span class="bot-icon">${icon}</span>
    <div><h2 id="bot-title">会话 Bot</h2><p id="bot-note">在本机查询会话，不调用模型</p></div>
    <button type="button" id="bot-refresh">刷新</button>
    <button type="button" id="bot-close" aria-label="关闭会话 Bot">×</button>
  </div>
  <nav class="bot-tabs" aria-label="会话快捷指令">
    <button type="button" data-bot="list">会话</button>
    <button type="button" data-bot="active">进行中</button>
    <button type="button" data-bot="attention">待处理</button>
    <button type="button" data-bot="archive">已归档</button>
    <button type="button" data-bot="summary">概览</button>
    <button type="button" data-bot="help">帮助</button>
  </nav>
  <div id="bot-scroll" tabindex="0" role="region" aria-label="会话查询结果">
    <div class="bot-context"><button id="bot-back" type="button" hidden>‹ 返回</button><code id="bot-query"></code>
      <label class="bot-follow" hidden><input id="bot-follow" type="checkbox">自动刷新 · 5 秒</label>
    </div>
    <p id="bot-status" role="status" aria-live="polite"></p>
    <div id="bot-results"></div>
  </div>
  <div id="bot-pager" hidden>
    <button type="button" id="bot-prev">上一页</button><span id="bot-range"></span><button type="button" id="bot-next">下一页</button>
  </div>
  <div class="bot-compose">
    <input type="text" maxlength="2000" id="bot-command" autofocus autocomplete="off" spellcheck="false"
      aria-label="会话指令" placeholder="输入指令，例如 /list dsh 或 进行中">
    <button type="button" id="bot-send">发送</button>
  </div>
</dialog>`;

export const botScript = String.raw`
;(function(){
  const byId = id => document.getElementById('bot-'+id);
  const modal = byId('dialog'), input = byId('command'), send = byId('send');
  const results = byId('results'), status = byId('status'), scroll = byId('scroll');
  const tabs = modal.querySelectorAll('[data-bot]'), refresh = byId('refresh'), back = byId('back');
  const prev = byId('prev'), next = byId('next'), pager = byId('pager');
  const states = {queued:'排队中',preparing:'准备中',running:'进行中',finishing:'收尾中',done:'已完成',
    failed:'失败',timeout:'超时',blocked:'受阻',interrupted:'中断',cancelled:'已取消'};
  const follow = byId('follow'), pageSize = 8;
  let watchTimer, watching, snapshot;
  let view, trail = [], request = 0, busy = false, expiry;
  const node = (tag, text, cls) => {
    const el = document.createElement(tag);
    if(text != null) el.textContent = text;
    if(cls) el.className = cls;
    return el;
  };
  const button = (label, click, cls) => {
    const el = node('button', label, cls);
    el.type = 'button';
    el.onclick = click;
    return el;
  };
  const time = ms => new Date(ms).toLocaleString('zh-CN',{hour12:false});
  function modelLabel(model) {
    if(model && model.startsWith('[')){
      try {
        const pair = JSON.parse(model);
        if(Array.isArray(pair) && pair.length===2 && pair.every(x=>typeof x==='string')) return pair.join(' / ');
      } catch { /* Engine-specific IDs may also be plain strings. */ }
    }
    return model || '默认模型';
  }
  const engine = row => [
    row.engine, modelLabel(row.model)+(row.modelReported ? '' : '（配置）'),
    row.effort && row.effort+(row.effortReported ? '' : '（请求）')
  ].filter(Boolean).join(' · ');

  function session(row, detail){
    const ref = row.runId+'/'+row.taskId;
    const card = node('div',null,'bot-row');
    const state = Object.hasOwn(states,row.state) ? states[row.state] : row.state;
    const badge = node('span',(row.cleaned?'已归档 · ':'')+state,'bot-badge');
    badge.dataset.bucket = row.bucket;
    const identity = node('div',null,'bot-identity');
    identity.append(node('strong',row.taskId),badge);
    const meta = node('div',null,'bot-meta');
    meta.append(node('code',row.runId),node('span',row.attempts+' 次尝试'),node('span',time(row.updatedAt)));
    const info = node('div');
    info.append(identity,node('div',engine(row),'bot-engine'),meta);
    card.append(info);
    if(!detail){
      const open = button('详情',()=>ask('/show '+ref));
      open.setAttribute('aria-label','详情 '+ref);
      card.append(open);
    }
    results.append(card);
    if(!detail) return;
    const actions = node('div',null,'bot-actions');
    actions.append(button('同组会话',()=>ask('/run '+row.runId)));
    if(controlKey && detail.canStop) actions.append(button('停止…',()=>ask('/stop '+ref),'bot-danger'));
    if(controlKey && detail.canRetry) actions.append(button('重试…',()=>{
      pauseFollow();
      input.value='/retry '+ref+' ';
      input.focus();
      input.setSelectionRange(input.value.length,input.value.length);
      status.textContent='在指令末尾补充重试要求，发送后还需确认。重试可能产生费用。';
      scroll.scrollTop=0;
    }));
    results.append(actions);
    const attempts = detail.attempts || [];
    if(attempts.length) results.append(node('h3','尝试记录'));
    for(const a of attempts){
      const line = node('div',null,'bot-attempt');
      line.append(node('strong','#'+a.n),node('span',engine(a)),
        node('small',time(a.startedAt)+(a.endedAt?' — '+time(a.endedAt):' · 尚未结束')));
      results.append(line);
    }
  }

  function preview(command, ticket){
    const cancel = button('取消',()=>reload());
    const confirm = button('确认执行',()=>ask(command,0,'confirm',ticket.token),'bot-danger');
    confirm.id='bot-confirm';
    const actions = node('div',null,'bot-actions');
    actions.append(cancel,confirm);
    results.append(node('code',command,'bot-proposal'),node('small','请在 '+new Date(ticket.expiresAt).toLocaleTimeString('zh-CN',{hour12:false})+' 前确认。'),actions);
    expiry = setTimeout(()=>{
      confirm.disabled=true;
      status.textContent='确认已过期，请重新发送指令。';
    }, Math.max(0,ticket.expiresAt-Date.now()));
    cancel.focus();
  }
  function render(command, offset, data, navigation){
    status.textContent=data.message;
    if(data.preview){
      if(!controlKey) throw new Error('请从插件打开面板后再操作。');
      preview(command,data.preview);
      return;
    }
    if(navigation==='confirm'){
      requestView({});
      results.append(button('返回会话',()=>reload()));
      return;
    }
    if(navigation!=='reload') follow.checked=false;
    if(navigation==='back') trail.pop();
    else if(view && navigation==='new' && command!==view.command){
      trail.push(view);
      if(trail.length>10) trail.shift();
    }
    view={command,offset};
    back.hidden=!trail.length;
    for(const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.bot===data.kind));
    byId('query').textContent=command;
    if(data.kind==='summary' && data.counts){
      const counts=node('div',null,'bot-counts');
      for(const [key,label] of [['active','进行中'],['attention','待处理'],['done','已完成'],['archived','已归档']]){
        const cell=node('div');
        cell.append(node('strong',data.counts[key]),node('span',label));
        counts.append(cell);
      }
      results.append(counts);
    }
    if(data.kind==='list' && data.total===0){
      const links=node('div',null,'bot-actions');
      links.append(button('查看概览',()=>ask('/summary')),button('查找归档会话',()=>ask(command.replace(/^\S+/,'/archive'))));
      results.append(links);
    }
    for(const row of data.items || []) session(row,data.detail);
    if(data.kind==='show'){
      follow.parentElement.hidden=false;
      snapshot=JSON.stringify(data);
      scheduleFollow();
    }
    const limit = data.limit || pageSize;
    if(!data.detail && data.kind!=='summary' && (offset>0 || data.total>limit)){
      prev.disabled=offset===0;
      next.disabled=offset+limit>=data.total;
      byId('range').textContent='第 '+(Math.floor(offset/limit)+1)+' 页 · 共 '+data.total+' 条';
      prev.onclick=()=>ask(command,Math.max(0,offset-limit),'page');
      next.onclick=()=>ask(command,offset+limit,'page');
      pager.hidden=false;
    }
  }
  function reload(target=view, navigation='reload'){
    ask(target?.command || '/list',target?.offset || 0,navigation);
  }
  async function read(command,offset,confirm,signal){
    const response=await window.panelRequest('/api/bot',{
      method:'POST', headers:{'Content-Type':'application/json','X-Panel-Session':controlKey||''},
      body:JSON.stringify({command,offset,limit:pageSize,confirm}),signal
    });
    const data=await response.json();
    if(!response.ok || data.error) throw new Error(data.error || '无法查询，请重试。');
    return data;
  }
  function pauseFollow(){
    clearTimeout(watchTimer);
    watching?.abort();
  }
  function scheduleFollow(){
    pauseFollow();
    if(modal.open && !document.hidden && !follow.parentElement.hidden && follow.checked && !input.value){
      watchTimer=setTimeout(updateDetail,5000);
    }
  }
  async function updateDetail(){
    if(input.value || !modal.open || document.hidden || !follow.checked) return;
    const controller = watching = new AbortController();
    try {
      const data=await read(view.command,view.offset,undefined,controller.signal);
      // Embedded requests cannot be interrupted, so always check after the reply.
      if(controller.signal.aborted || !modal.open || document.hidden || input.value) return;
      if(JSON.stringify(data)!==snapshot){
        const focused=results.contains(document.activeElement) ? document.activeElement.textContent : null;
        const top=scroll.scrollTop;
        results.replaceChildren();
        render(view.command,view.offset,data,'reload');
        if(focused){
          const replacement=Array.from(results.querySelectorAll('button')).find(el=>el.textContent===focused);
          (replacement || scroll).focus({preventScroll:true});
        }
        scroll.scrollTop=top;
      }
    } catch {
      if(controller.signal.aborted) return;
      status.textContent='自动刷新已暂停，请手动刷新。';
      follow.checked=false;
    } finally {
      if(!controller.signal.aborted) scheduleFollow();
    }
  }
  follow.onchange=scheduleFollow;
  input.oninput=()=>{
    if(byId('confirm')){
      clearTimeout(expiry);
      results.replaceChildren(button('返回会话',()=>reload()));
      status.textContent='已取消上次预览，请发送新指令。';
    }
    scheduleFollow();
  };
  document.addEventListener('visibilitychange',scheduleFollow);
  async function ask(command,offset=0,navigation='new',confirm){
    if(busy || !modal.open) return;
    const generation = ++request, initialText=input.value;
    pauseFollow();
    follow.parentElement.hidden=true;
    clearTimeout(expiry);
    busy = send.disabled = true;
    results.setAttribute('aria-busy','true');
    status.className='';
    status.textContent=confirm?'正在提交…':'正在查询…';
    results.replaceChildren();
    back.hidden=pager.hidden=true;
    byId('query').textContent='';
    scroll.scrollTop=0;
    try {
      let data=await read(command,offset,confirm);
      if(generation!==request || !modal.open) return;
      if(!confirm && offset>0 && data.total<=offset && !data.items?.length){
        const size=data.limit || pageSize;
        offset=Math.max(0,Math.floor((data.total-1)/size)*size);
        if(data.total>0) data=await read(command,offset);
      }
      if(generation!==request || !modal.open) return;
      if(data.preview && input.value!==initialText){
        status.textContent='输入已修改，请重新发送指令。';
        results.replaceChildren(button('返回会话',()=>reload()));
        return;
      }
      if(input.value.trim()===command) input.value='';
      render(command,offset,data,navigation);
    } catch(error) {
      if(generation!==request || !modal.open) return;
      status.className='bot-error';
      status.textContent=error instanceof TypeError ? '连接失败，请刷新重试。' : error.message || '查询失败。';
      results.replaceChildren(button('返回会话',()=>reload()));
    } finally {
      if(generation===request){
        busy = send.disabled = false;
        results.removeAttribute('aria-busy');
        if(modal.open && !modal.contains(document.activeElement)) scroll.focus({preventScroll:true});
      }
    }
  }
  byId('open').onclick=()=>{
    byId('note').textContent=controlKey?'在本机查询会话，不调用模型':'只读模式 · 从插件打开面板可管理会话';
    modal.showModal();
    reload();
  };
  if(!embedded && new URLSearchParams(location.search).get('bot')==='1') byId('open').click();
  byId('close').onclick=()=>modal.close();
  modal.addEventListener('close',()=>{
    request++;
    pauseFollow();
    follow.checked=false;
    snapshot=undefined;
    clearTimeout(expiry);
    busy=send.disabled=false;
    view=undefined;
    trail=[];
    input.value=status.textContent=byId('query').textContent='';
    results.replaceChildren();
    prev.onclick=next.onclick=null;
    byId('open').focus();
  });
  for(const tab of tabs) tab.onclick=()=>ask('/'+tab.dataset.bot);
  refresh.onclick=()=>reload();
  back.onclick=()=>reload(trail.at(-1),'back');
  send.onclick=()=>{
    if(!input.value.trim()) return input.focus();
    ask(input.value.trim());
    input.focus();
  };
  input.onkeydown=e=>{
    if(e.key==='Enter' && !e.isComposing && e.keyCode!==229){
      e.preventDefault();
      send.click();
    }
  };
})();
`;
