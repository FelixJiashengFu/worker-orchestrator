// This block runs inside the panel's existing control session, including in an embedded MCP App.
const {icon, markdown, node} = _deskFormat;
const $ = key => document.getElementById('desk-' + key);
const desk=document.getElementById('desk'), sheet=$('sheet'), input=$('message');
const glyph=(el,name)=>el.append(icon(name));
desk.querySelectorAll('[data-glyph]').forEach(el=>glyph(el,el.dataset.glyph));
const names={inbox:'收件箱',attention:'等你处理',today:'今天',active:'进行中',pinned:'置顶',later:'稍后处理',archive:'已归档',unread:'未读',done:'已完成',all:'全部记录'};
const statusNames={queued:'排队中',preparing:'准备中',running:'进行中',finishing:'收尾中',done:'已完成',cancelled:'已取消',timeout:'已超时',interrupted:'已中断',blocked:'受阻',failed:'失败',finished:'已退出',working:'工作中',idle:'空闲',live:'运行中',error:'错误'};
const mobile=matchMedia('(max-width:760px)');
const prefs={filter:'inbox',offset:0,limit:36,query:'',project:'',group:'',body:false};
const drafts=new Map();
const state={
  list:null,detail:null,ref:null,tab:'chat',project:'',team:null,engines:[],mode:'ask',member:null,quote:null,
  focus:null,view:'list',herdr:null,device:null,version:0,searchSerial:0,sheetSerial:0,now:null,historyDepth:0,
  collection:null,attachments:[],useKnowledge:true,useProjectMemory:true,projectTask:null,
  projectPage:null,showInspector:false,
};
let timer, queryTimer, noticeTimer;
const time=value=>value?new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}):'';
function day(value){
  const d=new Date(value),now=new Date();
  if(d.toDateString()===now.toDateString())return '今天';
  now.setDate(now.getDate()-1);
  if(d.toDateString()===now.toDateString())return '昨天';
  return d.toLocaleDateString('zh-CN',{month:'short',day:'numeric',...(d.getFullYear()===now.getFullYear()?{}:{year:'numeric'})});
}
function modelLabel(value){
  if(!value)return '默认模型';
  if(value.startsWith('[')){
    try{
      const ar=JSON.parse(value);
      if(Array.isArray(ar)&&ar.length===2&&ar.every(x=>typeof x==='string'))return ar[1]+' · '+ar[0];
    }catch{ /* model id is plain text */ }
  }
  return value;
}
function el(tag,cls,...children){
  const element=node(tag,null,cls);
  for(const c of children)if(c!=null)element.append(c);
  return element;
}
function note(txt){return node('p',txt,'note');}
function toast(msg){
  clearTimeout(noticeTimer);const bar=$('status');
  bar.textContent=msg;bar.hidden=false;noticeTimer=setTimeout(()=>{bar.hidden=true;},4200);
}
function problem(e){
  const message=e instanceof TypeError?'连接失败，请检查本地面板服务。':(e?.message||'操作失败，请重试。');
  if(sheet.open){$('alert').textContent=message;$('alert').hidden=false;}
  else toast(message);
}
function act(fn){return ev=>{Promise.resolve().then(()=>fn(ev)).catch(problem);};}
function btn(text,fn,svg,cls){
  const b=node('button',null,cls);b.type='button';
  if(svg)glyph(b,svg);
  if(text)b.append(text);
  b.addEventListener('click',act(fn));return b;
}
function ib(label,fn,svg){
  const b=btn('',fn,svg);b.setAttribute('aria-label',label);b.title=label;return b;
}
function options(el,items,selected){
  const key=JSON.stringify(items);
  if(el.dataset.set!==key){
    el.dataset.set=key;
    el.replaceChildren(...items.map(([v,t])=>new Option(t,v)));
  }
  el.value=selected;
  if(el.selectedIndex===-1)el.selectedIndex=0;
}
function select(items,selected){
  const box=node('select');options(box,items,selected);return box;
}
function field(label,control,help){
  const wrap=el('label','field',node('span',label),control);
  if(help)wrap.append(node('small',help));
  return wrap;
}
function textbox(value,placeholder,max=80,lines=0){
  const t=node(lines?'textarea':'input');
  if(lines)t.rows=lines;else t.type='text';
  t.maxLength=max;t.placeholder=placeholder;t.value=value??'';t.autocomplete='off';
  return t;
}
function badge(text,phase){
  const mark=node('span',text,'badge');mark.dataset.phase=phase;return mark;
}
function face(name){
  const id=name||'AI';
  const n=node('span',/^[A-Za-z]/.test(id)?id.slice(0,2).toUpperCase():Array.from(id)[0],'face');
  n.dataset.tone=String(Array.from(id).reduce((sum,c)=>sum+c.codePointAt(0),0)%6);
  return n;
}
function clearBusy(){
  $('sheet-close').disabled=false;
  $('sheet-actions').querySelectorAll('button').forEach(b=>b.disabled=false);
}
function modal(title,parts,submit,sendLabel='保存',cancelLabel='取消'){
  state.sheetSerial++;
  $('sheet-title').textContent=title;$('sheet-body').replaceChildren(...parts);$('sheet-body').scrollTop=0;
  $('alert').hidden=true;
  const cancel=btn(cancelLabel,()=>sheet.close());
  const footer=$('sheet-actions');
  footer.replaceChildren(cancel);
  if(submit){
    const current=state.sheetSerial;
    const accept=btn(sendLabel,async()=>{
      if(current!==state.sheetSerial||accept.disabled)return;
      $('alert').hidden=true;
      cancel.disabled=accept.disabled=$('sheet-close').disabled=true;
      try{
        const keep=await submit();
        if(current===state.sheetSerial && keep!==false)sheet.close();
      }finally{if(current===state.sheetSerial)clearBusy();}
    },null,'primary');
    footer.append(accept);
  }
  clearBusy();
  if(!sheet.open)sheet.showModal();
  (parts.length && $('sheet-body').querySelector('input,textarea,select')||cancel).focus({preventScroll:true});
}
sheet.oncancel=e=>{if($('sheet-close').disabled)e.preventDefault();};
$('sheet-close').onclick=()=>sheet.close();
sheet.addEventListener('close',()=>{
  if(sheet.open)return;
  state.sheetSerial++;
  $('sheet-body').replaceChildren();$('sheet-actions').replaceChildren();$('alert').hidden=true;
});
function copy(text){
  const fallback=()=>{
    const t=textbox(text,'',text.length+1,8);
    t.readOnly=true;modal('复制内容',[t],null,'','关闭');t.select();
  };
  if(!navigator.clipboard?.writeText)return fallback();
  navigator.clipboard.writeText(text).then(()=>toast('已复制')).catch(fallback);
}
async function post(args,route='/api/inbox'){
  const r=await globalThis.panelRequest(route,{method:'POST',headers:{'Content-Type':'application/json','X-Panel-Session':controlKey||''},body:JSON.stringify(args)});
  const data=await r.json();
  if(!r.ok||data.error)throw new Error(data.error||'无法加载，请刷新后再试。');
  return data;
}
const request=(action,params={})=>post({action,...params});
const askBot=(command,confirm)=>post({command,confirm},'/api/bot');
const navIcon={inbox:'inbox',attention:'alert',today:'today',active:'play',pinned:'pin',later:'clock',archive:'archive',all:'stack',done:'check',unread:'mail'};
function scope(which){
  prefs.filter=which;prefs.offset=0;
  $('more-filters').hidden=true;$('filter-extra').setAttribute('aria-expanded','false');
  state.screenTick=null;state.screenText='';
  state.searchSerial++;
  loadList(true).catch(problem);
}
function tabButton(k){
  const b=btn(names[k],()=>k==='today'?activity():scope(k),navIcon[k]);
  b.dataset.filter=k;b.append(node('small','0'));return b;
}
$('filters').append(...['inbox','attention','today'].map(tabButton));
$('more-filters').append(...['active','done','pinned','later','archive','all'].map(tabButton));
$('unread').onclick=()=>scope(prefs.filter==='unread'?'inbox':'unread');
$('filter-extra').onclick=()=>{
  $('more-filters').hidden=!$('more-filters').hidden;
  $('filter-extra').setAttribute('aria-expanded',String(!$('more-filters').hidden));
};
$('search').oninput=e=>{
  if(e.isComposing)return;
  if(desk.dataset.mode==='assistant')return _assistantSearch();
  state.searchSerial++;
  clearTimeout(queryTimer);
  queryTimer=setTimeout(()=>{prefs.query=$('search').value.trim();scope(prefs.filter);},220);
};
$('search').oncompositionend=()=>{if(desk.dataset.mode==='assistant')return _assistantSearch();prefs.query=$('search').value.trim();scope(prefs.filter);};
$('fulltext').onclick=()=>{
  prefs.body=!prefs.body;$('fulltext').setAttribute('aria-pressed',String(prefs.body));
  $('search').placeholder=prefs.body?'搜索正文和会话':'搜索会话、工人或笔记';
  scope(prefs.filter);$('search').focus();
};
$('project').onchange=()=>{prefs.project=$('project').value;prefs.group='';scope(prefs.filter);};
$('groups').onchange=()=>{prefs.group=$('groups').value;scope(prefs.filter);};
$('clear-scope').onclick=()=>{prefs.project=prefs.group='';scope(prefs.filter);};
function itemButton(r){
  const b=btn('',()=>choose(r.selected),null,'item');
  b.dataset.key=r.key;b.dataset.phase=r.phase;b.setAttribute('aria-current',String(state.detail?.row.key===r.key&&state.view==='thread'));
  const meta=el('div','item-meta');
  if(r.unread)meta.append(node('span','','unread'));
  if(r.pinned)glyph(meta,'pin');
  if(r.muted)glyph(meta,'moon');
  if(r.draft)meta.append(node('em','草稿'));
  if(r.queuedMessages)meta.append(node('em','待发 '+r.queuedMessages));
  if(r.note)glyph(meta,'note');
  meta.append(node('span',r.projectName||r.group||r.workspace),node('time',r.later?'稍后 '+time(r.laterUntil):day(r.updatedAt)==='今天'?time(r.updatedAt):day(r.updatedAt)));
  const h=el('div','item-title',node('strong',r.title));
  h.title=r.title;
  const route=el('div','item-line',node('span',r.agents.join('、')),badge(r.asked?'待答复':r.phase==='archive'?'已归档':statusNames[r.state]||r.state,r.phase));
  b.append(h,meta,route);
  b.title=[r.title,r.workspace,r.agents.join('、'),route.lastChild.textContent].join(' · ');
  return b;
}
function renderList(data){
  _renderPins(data.collections||[]);
  const counts=data.counts;
  desk.querySelectorAll('[data-filter]').forEach(b=>{
    const active=state.view==='today'?'today':['thread','list'].includes(state.view)?prefs.filter:'';
    b.querySelector('small').textContent=counts[b.dataset.filter];b.setAttribute('aria-pressed',String(b.dataset.filter===active));
  });
  $('filter-label').textContent=names[prefs.filter]+' · '+data.total;
  $('unread').setAttribute('aria-pressed',String(prefs.filter==='unread'));
  const nameCounts=new Map();
  for(const {name} of data.projects)nameCounts.set(name,(nameCounts.get(name)||0)+1);
  const projects=[['','全部工作区'],...data.projects.map(p=>[p.path,
    nameCounts.get(p.name)>1?p.name+' · '+(p.path.split(/[\\/]/).at(-2)||p.path):p.name])];
  if(prefs.project&&!projects.some(([key])=>key===prefs.project))projects.push([prefs.project,prefs.project.split(/[\\/]/).pop()]);
  options($('project'),projects,prefs.project);
  options($('groups'),[['','全部分组'],...data.groups.map(g=>[g,g])],prefs.group);
  $('groups').hidden=data.groups.length===0;
  $('clear-scope').hidden=!prefs.project&&!prefs.group;
  $('clear-scope').replaceChildren(node('span',[prefs.project && $('project').selectedOptions[0]?.text,prefs.group].filter(Boolean).join(' · ')),icon('close'));
  const list=$('list');
  const focused=list.contains(document.activeElement)?document.activeElement.dataset?.key:null;
  const top=list.scrollTop;
  const rows=[], shown=new Set();
  for(const row of data.items){
    const section=prefs.filter==='today'?day(row.updatedAt)+' · '+time(row.updatedAt).split(':')[0]+' 时':
      row.phase==='attention'&&!row.muted&&!row.later?'需要你':row.pinned?'已置顶':row.open?'工作中':'最近更新';
    if(!shown.has(section)){shown.add(section);rows.push(node('div',section,'section'));}
    rows.push(itemButton(row));
  }
  if(!rows.length)rows.push(el('div','empty-list',node('strong',prefs.query?'没有匹配的会话':data.counts.all?'当前视图没有会话':'还没有对话'),note(prefs.query?'试试别的关键词，或开启正文搜索。':'发送第一条消息后，对话会出现在这里。')));
  list.replaceChildren(...rows);list.scrollTop=top;
  if(focused)Array.from(list.querySelectorAll('button')).find(n=>n.dataset.key===focused)?.focus({preventScroll:true});
  const pager=$('page');pager.hidden=data.total<=data.limit;
  const prev=btn('上一页',()=>paginate(-1)),next=btn('下一页',()=>paginate(1));
  prev.disabled=!data.offset;next.disabled=data.offset+data.limit>=data.total;
  pager.replaceChildren(prev,node('span',Math.floor(data.offset/data.limit)+1+' / '+Math.max(1,Math.ceil(data.total/data.limit))),next);
}
function paginate(direction){prefs.offset+=direction*prefs.limit;$('list').scrollTop=0;return loadList(true);}
async function loadList(reset=false){
  const serial=++state.searchSerial;
  const data=await request('list',prefs);
  if(!desk.open||serial!==state.searchSerial)return;
  const signature=JSON.stringify([prefs.filter,data.items,data.counts,data.projects,data.groups,data.collections]);
  const changed=signature!==state.listSignature;
  prefs.offset=data.offset;state.list=data;
  if(changed||reset)renderList(data);
  state.listSignature=signature;
  if(reset){
    $('list').scrollTop=0;
    if(!mobile.matches&&data.items.length)await choose(data.items[0].selected,false);
    else {welcome();if(mobile.matches)desk.dataset.nav='list';}
  }
}


function title(main,sub){
  $('current').textContent=main;$('sub').textContent=sub;
  $('current').title=main;$('sub').title=sub;
}
function empty(heading,body,buttons=[],glyph='chat'){
  return el('div','empty',el('div','medallion',icon(glyph)),node('h3',heading),note(body),el('div','row',...buttons));
}
function visible(kind){
  if(typeof _assistantView==='function')_assistantView(kind);
  const composer=$('compose');
  if(composer.parentElement && !composer.parentElement.classList.contains('desk-main'))desk.querySelector('.desk-main').append(composer);
  state.view=kind;desk.dataset.view=kind;
  desk.dataset.nav='main';
  $('parent').hidden=true;
  if(kind!=='hc')state.screenTick=state.screenText=null;
  $('projects').setAttribute?.('aria-pressed',String(kind==='projects'||kind==='project'));
  if(state.list)_renderPins(state.list.collections||[]);
  desk.querySelectorAll('#desk-list [aria-current=true]').forEach(b=>b.setAttribute('aria-current','false'));
  for(const [key,view] of [['hc','hc'],['store','store']])$(key).setAttribute?.('aria-pressed',String(kind===view));
  desk.querySelectorAll('[data-filter]').forEach(b=>{
    const selected=kind==='today'?'today':['thread','list'].includes(kind)?prefs.filter:'';
    b.setAttribute('aria-pressed',String(b.dataset.filter===selected));
  });
  $('body').scrollTop=0;
  $('actions').replaceChildren();$('inspect').replaceChildren();$('body').replaceChildren();
  $('tabs').replaceChildren();$('tabs').hidden=true;
  $('compose').hidden=true;desk.dataset.info='no';
}
function welcome(){
  stashDraft();
  ++state.version;state.detail=null;state.ref=null;state.profile=null;
  visible('list');
  title('会话中心','本机工作区');
  $('body').append(empty(prefs.query?'没有匹配的会话':'从一个问题开始',prefs.query?'换个关键词，或在搜索框右侧开启正文搜索。':'选择已有会话继续，或从项目里发起新对话。',[
    btn('新建对话',()=>_quickChat(),'compose','primary'),
    btn('项目',()=>projectsPage(),'folder')
  ]));
}
function stashDraft(){
  if(state.view==='new'||state.view==='project'){
    if(state.draftKey)drafts.set(state.draftKey,input.value);
    return;
  }
  if(!state.detail||state.view!=='thread')return;
  const key=state.detail.row.key;
  if(input.value||state.detail.prefs.draft)drafts.set(key,input.value);
  else drafts.delete(key);
}
function chooseMember(t){
  const id=/^[a-z][a-z0-9_-]{0,31}$/i.test(t.taskId)&&t.taskId.toLowerCase()!=='all'?t.taskId:'worker';
  const name=/^[\p{L}\p{N}_-]{1,32}$/u.test(t.agent)&&!['all','全体'].includes(t.agent.toLowerCase())?t.agent:'工人';
  const matching=state.profile?.members.find(m=>m.id===id&&m.name===name&&m.engine===t.engine);
  return {id,name,engine:t.engine,model:t.configModel??t.model,effort:t.configEffort||t.effort||'high',instructions:matching?.instructions||''};
}
function selected(){
  const all=state.detail?.turns.flatMap(t=>t.tasks)||[];
  return all.find(t=>t.ref===state.focus)||all.at(-1);
}
async function choose(ref,mark=true){
  const version=++state.version;
  const detail=await request('thread',{ref});
  if(version!==state.version||!desk.open)return;
  const row=detail.row;
  const profile=await request('profile',{repo:row.repo}).catch(()=>null);
  if(version!==state.version||!desk.open)return;
  stashDraft();
  state.profile=profile?.profile??null;
  state.collection=detail.project||null;state.projectTask=null;state.attachments=[];
  state.queued=null;
  state.useProjectMemory=state.useKnowledge=true;
  state.anchorChanged=false;state.detail=detail;state.ref=row.selected;state.project=row.repo;state.tab='chat';
  state.historyDepth=0;memoryIds.clear();
  state.scope=[];state.focus=detail.turns.at(-1)?.tasks.some(t=>t.ref===ref)?ref:row.selected;
  const task=selected();
  state.member=chooseMember(task);state.mode=task.canHandoff?'handoff':'reply';state.quote=null;
  input.value=drafts.get(row.key)??detail.prefs.draft??'';
  $('checkpoint').querySelector('input').checked=false;
  $('context').querySelector('input').checked=false;
  $('memory').querySelector('input').checked=false;
  visible('thread');
  paintThread();
  if(state.list)renderList(state.list);
  if(mark&&row.unread&&document.hasFocus()) void writePrefs({readRevision:row.revision},false).catch(problem);
}
async function writePrefs(patch,redraw=true){
  const detail=state.detail;
  if(!detail)return;
  const result=await request('update',{ref:state.ref,version:detail.prefs.version??0,patch});
  if(state.detail?.row.key!==detail.row.key)return;
  state.detail.prefs=result.prefs;
  const r=state.detail.row;
  Object.assign(r,{pinned:!!result.prefs.pinned,muted:!!result.prefs.muted,later:result.prefs.laterUntil>Date.now(),
    laterUntil:result.prefs.laterUntil,group:result.prefs.group||'',unread:result.prefs.readRevision!==r.revision});
  if(redraw){
    const d=await request('thread',{ref:state.ref});
    if(state.detail?.row.key!==r.key)return;
    state.detail=d;paintHead();inspector();
  }
  await loadList();
}
function prefEditor(){
  const p=state.detail.prefs;
  const alias=textbox(p.alias,'留空使用任务原标题'),group=textbox(p.group,'例如：文档、复核、实验');
  const memo=textbox(p.note,'仅留在本机，不会发送给工人。',4000,6);
  const delay=select([['keep','保持当前设置'],['0','回到收件箱'],['15','15 分钟后'],['60','1 小时后'],['240','4 小时后'],['tomorrow','明天上午 9 点']], 'keep');
  const mute=node('input');mute.type='checkbox';mute.checked=!!p.muted;
  modal('会话设置',[field('标题',alias),field('分组',group),field('稍后处理',delay),field('会话笔记',memo),el('label','inline',mute,'在收件箱中静音')],async()=>{
    const patch={alias:alias.value.trim(),group:group.value.trim(),note:memo.value,muted:mute.checked};
    if(delay.value==='tomorrow'){
      const target=new Date();target.setDate(target.getDate()+1);target.setHours(9,0,0,0);patch.laterUntil=target.getTime();
    }else if(delay.value!=='keep')patch.laterUntil=delay.value==='0'?0:Date.now()+Number(delay.value)*60000;
    await writePrefs(patch);toast('会话设置已保存');
  });
}
function sectionHeading(label,hint){
  return el('div','sect-head',node('h3',label),hint?node('small',hint):null);
}
async function stopOrRetry(t,action){
  let text;
  if(action==='retry'){
    text=textbox('','说明如何调整本次任务',1600,3);
    modal('重试 '+t.taskId,[field('反馈',text)],async()=>{
      if(!text.value.trim())throw new Error('请填写反馈。');
      await botPreview('/retry '+t.ref+' '+text.value.trim(),t);
      return false;
    },'预览重试');return;
  }
  await botPreview('/stop '+t.ref,t);
}
async function botPreview(command,t){
  const result=await askBot(command);
  modal('核对任务操作',[note(result.message),node('pre',command,'proposal')],async()=>{
    const sent=await askBot(command,result.preview.token);
    toast(sent.message);requestView({});await choose(t.ref);
  },'确认执行');
}
function saveText(title,text,type='md'){
  const filename=title.replace(/[\\/:*?"<>|\p{Cc}]/gu,'-').slice(0,80)||'worker-session';
  const blob=new Blob([text],{type:'text/plain;charset=utf-8'});
  const link=node('a');link.href=URL.createObjectURL(blob);link.download=filename+'.'+type;
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}
function exportChat(){
  const d=state.detail;
  const parts=['# '+d.row.title,'工作区 '+d.row.workspace];
  for(const turn of d.turns){
    parts.push('## '+turn.id,'**我**\n\n'+turn.tasks[0].message);
    for(const t of turn.tasks){
      parts.push('### '+t.agent+' · '+t.engine+' · '+modelLabel(t.model));
      for(const l of t.lines)parts.push((l.kind==='request'?'**我**\n\n':'')+l.text);
    }
  }
  if(d.more!=null)parts.push('以上为当前已加载的对话片段。');
  const txt=parts.join('\n\n');
  if(embedded)copy(txt);else saveText(d.row.title,txt);
}
function paintHead(){
  const d=state.detail,r=d.row;
  projectCrumb(state.collection);
  title(r.title,[state.profile?.name||r.workspace,r.group,r.turns+' 轮',r.asked?'等待回答':statusNames[r.state]].filter(Boolean).join(' · '));
  const pin=ib(r.pinned?'取消置顶':'置顶',()=>writePrefs({pinned:!r.pinned}),'pin');
  pin.setAttribute('aria-pressed',String(r.pinned));
  const mark=ib(r.unread?'标为已读':'标为未读',()=>writePrefs({readRevision:r.unread?r.revision:'unread'}),'mail');
  mark.setAttribute('aria-pressed',String(r.unread));
  const info=ib('会话设置',prefEditor,'more');
  const move=ib('移动到项目',()=>_moveDialog(d),'folder');
  const side=ib('切换会话信息',()=>{state.showInspector=!state.showInspector;paintHead();},'panels');
  side.className='desk-wide';side.setAttribute('aria-pressed',String(state.showInspector));
  $('actions').replaceChildren(move,pin,mark,ib('导出已加载的对话',exportChat,'download'),side,info);
  $('tabs').hidden=false;desk.dataset.info=state.showInspector?'yes':'no';
  const tabs=[['chat','对话'],['diff','变更'],['files','工作区'],['outputs','产物'],['memory','记忆'],['info','详情']];
  $('tabs').replaceChildren(...tabs.map(([key,label])=>{
    const b=btn(label,()=>changeTab(key));
    b.dataset.tab=key;
    b.setAttribute('aria-pressed',String(state.tab===key));return b;
  }));
}
function metric(label,value){
  const item=node('div',null,'metric');item.append(node('span',label),node('b',value));return item;
}
function infoView(target){
  const d=state.detail,r=d.row,t=selected();
  target.replaceChildren();
  if(!t)return;
  const summary=el('div','meta-group',sectionHeading('当前工人'),
    el('div','profile',face(t.agent),el('div',null,node('strong',t.agent),node('small',t.engine))),node('p',modelLabel(t.model),'break'),
    metric('推理档位', (t.effort||'默认')+(t.effortReported?' · 已确认':' · 请求')),
    metric('工具调用',t.tools||0),metric('尝试次数',t.attempts),metric('用量',t.usage.reported==null?'未回报':t.usage.reported.toLocaleString()+' tokens'),
    metric('起始提交',t.base?.slice(0,8)||'—'),metric('结果提交',t.head?.slice(0,8)||'—'),
    el('div','ref',node('code',t.ref),ib('复制任务编号',()=>copy(t.ref),'copy')));
  if(t.changed>0 && !t.cleaned)summary.append(btn('复制复核请求',()=>copy('请在调度器中复核 '+t.ref+' 的报告、变更和验证结果。先预览，不自动合并。'),'copy'));
  if(t.canStop)summary.append(btn('停止任务',()=>stopOrRetry(t,'stop'),'stop','danger'));
  if(t.canHandoff)summary.append(btn('交给其他工人',changeRoute,'reply'));
  if(t.canRetry)summary.append(btn('重试任务',()=>stopOrRetry(t,'retry'),'refresh'));
  target.append(summary);
  const links=el('div','meta-group',sectionHeading('同组工人',String(d.siblings.length)));
  for(const w of d.siblings){
    const item=btn('',()=>{
      if(w.key!==r.key)return choose(w.ref);
      focusTask(w.ref);
    },null,'sibling');
    const dot=node('i',null,'state');dot.dataset.state=w.state;
    item.append(dot,el('div',null,node('b',w.id),node('small',w.dependsOn.length?'依赖 '+w.dependsOn.join('、'):w.name)));
    item.setAttribute('aria-pressed',String(w.ref===t.ref));links.append(item);
  }
  target.append(links);
  const box=el('div','meta-group',sectionHeading('会话笔记'),note(d.prefs.note||'记下下一步或待确认的问题。'),
    btn(d.prefs.note?'编辑笔记':'添加笔记',prefEditor,'edit'));
  target.append(box);
  target.append(el('div','meta-group',sectionHeading('会话管理'),
    btn('移动到项目',()=>_moveDialog(d),'folder'),
    btn(r.unread?'标为已读':'标为未读',()=>writePrefs({readRevision:r.unread?r.revision:'unread'}),'mail'),
    btn(r.later?'立即收回':'一小时后处理',()=>writePrefs({laterUntil:r.later?0:Date.now()+3600000}),'clock'),
    btn(r.muted?'取消静音':'静音',()=>writePrefs({muted:!r.muted}),'moon'),
    btn('导出对话',exportChat,'download')));
}
function inspector(){
  if(state.view!=='thread')return;
  infoView($('inspect'));
  if(state.tab==='info')infoView($('body'));
}
function focusTask(ref){
  const task=state.detail.turns.flatMap(t=>t.tasks).find(t=>t.ref===ref);
  if(!task)return;
  $('checkpoint').querySelector('input').checked=false;
  state.anchorChanged=false;state.focus=ref;state.scope=[];state.member=chooseMember(task);state.mode=task.canHandoff?'handoff':'reply';state.quote=null;
  inspector();paintComposer();
  if(state.tab==='chat'){
    Array.from($('body').querySelectorAll('[data-ref]')).find(e=>e.dataset.ref===ref)?.scrollIntoView({block:'center',behavior:'smooth'});
  }else changeTab(state.tab);
}
function lineActions(t,txt,asAnswer,attempt){
  const row=el('div','line-actions',ib('复制',()=>copy(txt),'copy'));
  if(asAnswer){
    if(state.collection&&!state.collection.archived)row.append(ib('加入项目知识',()=>_captureKnowledge(t.name,txt),'books'));
    if(_canSpeak())row.append(ib('朗读或停止',()=>_speak(txt),'sound'));
    if(t.state==='done'&&!t.cleaned)row.append(ib('引用这条回复',()=>{
      state.quote={ref:t.ref,agent:t.agent,text:txt,attempt};paintComposer();input.focus();
    },'reply'));
    row.append(ib('保存为工作区记忆',()=>cardEditor('memory',{title:t.name,text:txt.slice(0,4000),source:t.ref}),'note'));
    row.append(ib('收藏为产物',()=>cardEditor('artifact',{title:t.name,text:txt,source:t.ref,language:'markdown'}),'star'));
  }
  if(!asAnswer)row.append(ib('在新对话中编辑',()=>_quickChat({repo:state.project,collection:state.collection,seed:txt}),'pen'));
  return row;
}
function taskBlock(t){
  const block=node('div',null,'answer');block.dataset.ref=t.ref;
  const waiting=t.ask&&state.detail.turns.at(-1)?.id===t.runId&&!t.cleaned;
  const head=el('div','speaker',face(t.agent),node('strong',t.agent),node('small',modelLabel(t.model)),badge(waiting?'待答复':statusNames[t.state]||t.state,waiting?'attention':t.bucket));
  block.append(head);
  const details=el('details','recap',node('summary',t.recap));
  details.append(node('code',t.ref));
  for(const step of t.steps)details.append(el('div','tool',node('time',time(step.at)),node('span',step.tool),node('small','第 '+step.attempt+' 次尝试'+(step.count>1?' × '+step.count:''))));
  block.append(details);
  if(!t.lines.length)block.append(note(t.waitingFor||'等待工人回复…'));
  for(const l of t.lines){
    if(l.kind==='answer'){
      const txt=l.text.replace(/\n?QUESTION:[^\n]*(\nOPTION:[^\n]*){0,4}\s*$/u, suffix=>t.ask?'':suffix);
      if(txt)block.append(markdown(txt,copy,(text,language)=>previewFile({title:t.name+' · '+language,text,language,source:t.ref},'来自工人回复')));
      if(l.truncated)block.append(note('长消息已截取，完整报告保留在运行记录中。'));
      block.append(lineActions(t,l.text,true,l.attempt));
    }else if(l.kind==='request')block.append(el('div','outgoing',node('div',l.text)));
    else {
      const line=node('div',l.text,l.kind);
      if(l.kind==='check')line.dataset.ok=String(t.check);
      block.append(line);
    }
  }
  if(waiting){
    const q=el('div','question',node('strong',t.ask.text));
    const picks=el('div','row');
    for(const choice of t.ask.choices)picks.append(btn(choice,()=>{focusTask(t.ref);input.value=choice;state.quote={ref:t.ref,agent:t.agent,text:t.ask.text};paintComposer();input.focus();}));
    q.append(picks);block.append(q);
  }
  return block;
}
function paintChat(keep=false){
  const body=$('body'),top=body.scrollTop,stick=!keep||body.scrollHeight-top-body.clientHeight<80;
  const opened=new Set(Array.from(body.querySelectorAll('.desk-answer details[open]')).map(e=>e.parentElement?.dataset.ref));
  const expanded=new Set(Array.from(body.querySelectorAll('.desk-request[open]')).map(e=>e.dataset.turn));
  const output=node('div',null,'stream');
  if(state.detail.more!==null)output.append(btn('更早的对话',earlier,'clock','older'));
  for(const turn of state.detail.turns){
    const first=turn.tasks[0];
    const at=el('div','date',node('span',day(turn.at)+'  '+time(turn.at)));
    output.append(at);
    if(first.mode==='handoff')output.append(node('div','交接给 '+first.agent,'handoff'));
    if(first.mode==='room')output.append(node('div','讨论组 · '+turn.tasks.map(t=>t.agent).join('、'),'handoff'));
    if(first.message){
      const wrap=el('div','outgoing');
      if(first.quoted||first.sharedMemory)wrap.append(node('small',[first.quoted?'引用 '+first.quoted:'',first.sharedMemory?'已附记忆':''].filter(Boolean).join(' · ')));
      const long=first.message.length>320||first.message.split('\n').length>6;
      if(long){
        const message=el('details','request',node('summary','查看原始消息 · '+first.message.length+' 字'),node('div',first.message));
        message.dataset.turn=turn.id;
        message.open=expanded.has(turn.id);
        wrap.append(node('strong',first.name),message);
      }else wrap.append(node('div',first.message));
      wrap.append(lineActions(first,first.message,false));output.append(wrap);
    }
    for(const t of turn.tasks){
      const block=taskBlock(t);output.append(block);
      if(opened.has(t.ref))block.querySelector('details').open=true;
    }
  }
  body.replaceChildren(output);
  if(!keep){
    const last=output.querySelectorAll('.desk-date');
    body.scrollTop=last.length>1?Math.max(0,last[last.length-1].offsetTop-12):0;
  }else body.scrollTop=stick?body.scrollHeight:top;
}
async function earlier(){
  const d=state.detail;
  if(!d||d.more===null)return;
  const page=await request('thread',{ref:state.ref,before:d.more});
  if(state.detail!==d || state.tab!=='chat')return;
  const old=$('body').scrollHeight,oldTop=$('body').scrollTop;
  d.turns.unshift(...page.turns);d.more=page.more;
  state.historyDepth++;paintChat(true);$('body').scrollTop=oldTop+$('body').scrollHeight-old;
}
function paintThread(){
  paintHead();inspector();paintComposer();paintChat(false);
}
async function changeTab(tab){
  if(state.view==='store')return storeView(tab);
  if(!state.detail)return;
  state.tab=tab;paintHead();paintComposer();$('body').scrollTop=0;
  if(tab==='chat')return paintChat();
  if(tab==='info')return infoView($('body'));
  $('body').replaceChildren(note('正在加载…'));
  try{
    if(tab==='diff')await changes();
    if(tab==='files')await files('');
    if(tab==='outputs'||tab==='memory')await collection(tab);
  }catch(e){if(state.tab===tab)$('body').replaceChildren(empty('无法加载',e.message, [btn('重新加载',()=>changeTab(tab),'refresh')]));}
}


const memoryIds=new Set();
function defaultMember(){
  const preferred=['dsh-acp','dsh','codex'].map(id=>state.engines.find(e=>e.id===id)).find(Boolean)||state.engines[0];
  return {id:'worker',name:'工人',engine:preferred?.id||'',model:'',effort:'high',instructions:''};
}
function memberEditor(member,index=0,editable=false,picker=null){
  let id=member.id||'member'+(index+1);
  const nick=textbox(member.name||'工人'+(index+1),'不含空格的昵称',32);
  const list=state.engines.map(e=>[e.id,e.id]);
  if(member.engine&&!list.some(([key])=>key===member.engine))list.unshift([member.engine,member.engine+'（未安装）']);
  const engine=select(list,member.engine);
  const model=textbox(member.model,'留空沿用引擎默认模型',190);
  const choices=node('datalist');
  choices.id='desk-models-'+index;
  model.setAttribute('list',choices.id);
  const effort=select(effortOptions.map(t=>[t,t]),member.effort||'high');
  const instruction=textbox(member.instructions,'例如：只分析实现成本，列出验证步骤。',1200,2);
  const box=el('div','member');
  const update=()=>{
    const e=state.engines.find(e=>e.id===engine.value);
    choices.replaceChildren(...(modelOptions[engine.value]||[]).map(value=>new Option(value,value)));
    model.disabled=e?.selectable===false;
    if(model.disabled)model.value='';
    model.placeholder=model.disabled?'由 CLI 选择':engine.value==='dsh-acp'?'默认或完整 ACP 模型标识':e?.defaultModel||'引擎默认';
  };
  engine.onchange=()=>{model.value='';update();};update();
  box.append(el('div','pair',field(editable?'Bot 昵称':'工人昵称',nick),field('本机引擎',engine)),
    el('div','model-row',field('模型',model),field('推理档位',effort)),choices,field('角色指令（可选）',instruction));
  const read=()=>({id,name:nick.value.trim(),engine:engine.value,model:model.value.trim(),effort:effort.value,instructions:instruction.value.trim()});
  if(!editable&&state.profile?.members.length){
    const {members}=state.profile,repo=state.project;
    const presets=select([['','选择已保存的 Bot'],...members.map(m=>[m.id,m.name+' · '+m.engine])],'');
    const apply=chosen=>{
      id=chosen.id;engine.value=chosen.engine;update();
      nick.value=chosen.name;model.value=chosen.model;effort.value=chosen.effort;instruction.value=chosen.instructions;
    };
    presets.onchange=()=>apply(members.find(m=>m.id===presets.value)||member);
    const saved=field('工作区成员',presets);
    box.prepend(saved);
    if(picker){
      const sync=()=>{
        saved.hidden=picker.path.value.trim()!==repo;
        if(saved.hidden&&presets.value){presets.value='';apply(member);}
      };
      picker.wrapper.addEventListener('change',sync);
      picker.path.addEventListener('input',sync);
      sync();
    }
  }
  return {box,read};
}
function workspaceInput(current){
  const path=textbox(current||'','Git 仓库绝对路径',2048);
  const available=[...(state.list?.projects||[])];
  if(state.currentRepo){
    const i=available.findIndex(p=>p.path===state.currentRepo);
    if(i>=0)available.splice(i,1);
    available.unshift({name:'当前项目',path:state.currentRepo});
  }
  const wrapper=el('div','workspace-picker');
  if(available.length){
    const recent=select([['','输入其他路径'],...available.map(p=>[p.path,p.name+' · '+p.path])],current);
    recent.setAttribute('aria-label','最近工作区');
    recent.onchange=()=>{path.value=recent.value;};
    path.oninput=()=>recent.value=path.value;
    wrapper.append(recent);
  }
  wrapper.append(field('Git 工作区',path,'从已提交的版本开始。暂存区和未提交改动不会带入。'));
  return {path,wrapper};
}
async function openLibrary(repo){
  const {repo:root,profile}=await request('profile',{repo});
  const title=textbox(profile.name,'默认使用项目文件夹名',64);
  const memory=textbox(profile.memory,'长期偏好、项目术语、约定。只有勾选共享时才会交给模型。',4000,3);
  const list=node('div',null,'people');
  const editors=[];
  const add=member=>{
    if(editors.length>=6)throw new Error('讨论组上限为 6 位 Bot。');
    const editor=memberEditor(member,editors.length,true);
    const label=node('strong','成员 · @'+(member.name||member.id));
    editor.box.prepend(el('div','member-top',label,btn('移除',()=>{editors.splice(editors.indexOf(editor),1);editor.box.remove();})));
    editors.push(editor);list.append(editor.box);return editor;
  };
  profile.members.forEach(add);
  const addButton=btn('添加成员',()=>{
    const m=defaultMember();
    const used=editors.map(t=>t.read());
    let i=1;
    while(used.some(p=>p.name==='工人'+i||p.id==='bot'+i))i++;
    const editor=add({...m,id:'bot'+i,name:'工人'+i});
    editor.box.querySelector('input').focus();
  },'group');
  const preset=btn('使用三人模板',()=>{
    if(editors.length)throw new Error('模板适用于空团队。请先移除当前编辑区中的成员，或直接编辑已有成员。');
    const defaults=defaultMember();
    if(!defaults.engine)throw new Error('没有找到可用的本机工人。');
    for(const [id,name,instructions] of [
      ['planner','方案','分析目标和约束，给出清晰的实施顺序以及需要确认的假设。'],
      ['reviewer','复核','独立检查方案和已有结果，列出影响最大的遗漏，并给出改进依据。'],
      ['tester','验证','设计可执行的验证步骤和边界用例，区分实际验证和建议验证。'],
    ])add({...defaults,id,name,instructions});
    list.scrollIntoView({block:'start'});
  },'group');
  const parts=[note(root),field('工作区名称',title),field('工作区记忆',memory),
    sectionHeading('讨论组','最多 6 位'),note('发送时用 @昵称 点名，或 @全体 邀请每位成员独立回答。每位工人单独计费。'),
    preset,list,addButton];
  modal('工作区与 Bot 团队',parts,async()=>{
    const data=await request('configure',{repo:root,profile:{version:profile.version,name:title.value.trim(),memory:memory.value,members:editors.map(e=>e.read())}});
    if(state.project===root){
      state.profile=data.profile;
      if(state.mode==='room'&&!data.profile.members.length)state.mode=state.detail?'reply':'ask';
      if(state.mode==='reply'&&state.detail)state.member=chooseMember(selected());
      paintComposer();
    }
    await loadList();
    toast('工作区和团队已保存');
  });
}
function pickLibrary(){
  const picker=workspaceInput(prefs.project||state.currentRepo||state.project||state.list?.projects[0]?.path);
  modal('选择要管理的工作区',[picker.wrapper],async()=>{
    await openLibrary(picker.path.value.trim());return false;
  },'管理团队');
}
function newThread({repo,seed}={}){
  const picker=workspaceInput(repo||(state.view==='store'?state.project:prefs.project||state.currentRepo||state.project||state.list?.projects[0]?.path));
  const label=textbox('','根据第一条消息自动命名',100);
  const channel=select([['ask','单独提问'],['room','团队讨论']],'ask');
  const m=memberEditor(defaultMember(),0,false,picker);
  channel.onchange=()=>{m.box.hidden=channel.value==='room';};
  const fresh=btn('创建空白工作区',()=>createSpace(), 'folder');
  modal('新建对话',[picker.wrapper,fresh,field('标题（可选）',label),field('方式',channel),m.box,note('继续后可编写消息。发送前会预览接收人、模型和提交。')],async()=>{
    const p=await request('profile',{repo:picker.path.value.trim()});
    if(channel.value==='room'&&!p.profile.members.length){await openLibrary(p.repo);return false;}
    if(channel.value!=='room'&&!m.read().engine)throw new Error('没有发现本机引擎。');
    stashDraft();state.version++;
    setUpComposer({repo:p.repo,profile:p.profile,mode:channel.value,member:m.read(),label:label.value.trim(),
      seed,retainCards:state.project===p.repo&&state.view==='store'});
    homeView(p.base);
    setTimeout(()=>input.focus(),40);
  },'继续');
}
function changeRoute(){
  const current=selected();
  const choices=[];
  if(!current)choices.push(['ask','单独提问']);
  if(current?.canDiscuss)choices.push(['reply','追问 · 沿用当前引擎和模型']);
  if(current)choices.push(['handoff','交接 · 交给其他工人或模型']);
  if(!current?.canHandoff)choices.push(['room','讨论组 · @ 指定成员']);
  const mode=select(choices,state.mode);
  const m=memberEditor(state.member||defaultMember());
  const identity=note(current?current.engine+' · '+modelLabel(current.model):'');
  const room=el('div','box',note(state.profile?.members.length?state.profile.members.map(b=>'@'+b.name).join('  '):'先添加你的 Bot 团队。'),btn('管理团队',()=>openLibrary(state.project),'group'));
  const update=()=>{m.box.hidden=['reply','room'].includes(mode.value);room.hidden=mode.value!=='room';identity.hidden=mode.value!=='reply';};
  mode.onchange=update;update();
  modal('选择接收人',[field('发送方式',mode),identity,m.box,room,note('每次发送使用独立工作树。项目指令和启用的项目资料会进入预览。近期对话、引用与工作区记忆需要手动选择。')],()=>{
    if(mode.value==='room'&&!state.profile?.members.length)throw new Error('请先设置 Bot 团队。');
    state.scope=[];state.mode=mode.value;state.member=mode.value==='reply'?chooseMember(current):m.read();
    $('context').querySelector('input').checked=false;
    $('memory').querySelector('input').checked=false;
    paintComposer();
  },'使用此配置');
}
function paintComposer(){
  const t=selected(),box=$('compose');
  const writing=!!state.detail?.row.open;
  const possible=!state.collection?.archived&&(state.view==='new'||state.view==='project'&&!!state.profile&&!state.projectDirect||state.view==='thread'&&state.tab==='chat'&&(writing||t?.canDiscuss||t?.canHandoff));
  box.hidden=!possible;
  if(!possible)return;
  $('preview').disabled=false;
  $('preview').title=writing?'加入待发列表，不会自动派工':'先核对再发送（⌘/Ctrl + Enter）';
  $('preview').setAttribute('aria-label',writing?'加入待发列表':'预览发送');
  $('preview').replaceChildren(icon(writing?'clock':'up'));
  $('route').disabled=writing;
  $('scope-edit').disabled=writing;
  const writable=state.scope?.length>0;
  $('checkpoint').hidden=!t?.canResume;
  const carry=t?.canResume && $('checkpoint').querySelector('input').checked;
  $('scope-edit').hidden=state.mode==='room';
  $('scope-edit').setAttribute('aria-pressed',String(writable));
  $('scope-label').hidden=!writable&&!t?.canHandoff;
  $('scope-label').textContent=(t?.canHandoff?(carry?'将使用尚未验证的中间提交。 ':'将从任务原始提交开始，不会带入失败的改动。 '):'')+(writable?'允许在工作树修改 '+state.scope.join('、'):'');
  const model=state.member.model?modelLabel(state.member.model):state.member.engine||'选择工人';
  const routeName=state.mode==='room'?'讨论组':(state.mode==='handoff'?'交接 · ':'')+(state.member.name==='工人'?'':state.member.name+' · ')+model;
  $('route').replaceChildren(node('span',routeName),icon('down'));
  $('route').title=state.mode==='room'?'管理收件人':state.member.engine+' · '+modelLabel(state.member.model);
  $('audience').replaceChildren();
  const queued=state.detail?.prefs.outbox;
  if(queued?.length)$('audience').append(btn('待发 '+queued.length,()=>_outboxDialog(),'clock'));
  if(state.anchorChanged){
    $('audience').append(btn('会话已更新 · 选择最新回复',()=>focusTask(state.detail.row.selected),'refresh'));
  }
  if(state.mode==='room'){
    const add=s=>{input.setRangeText('@'+s+' ',input.selectionStart,input.selectionEnd,'end');input.focus();};
    for(const item of state.profile?.members||[])$('audience').append(btn('@'+item.name,()=>add(item.name)));
    $('audience').append(btn('@全体',()=>add('全体')));
  }
  $('quote').hidden=!state.quote;
  if(state.quote)$('quote').replaceChildren(node('span','引用 '+state.quote.agent+' · '+state.quote.text.slice(0,96)),ib('取消引用',()=>{state.quote=null;paintComposer();},'close'));
  if(memoryIds.size)$('audience').append(btn('已选 '+memoryIds.size+' 条资料',()=>{memoryIds.clear();paintComposer();},'close'));
  $('context').hidden=!state.detail;
  $('memory').hidden=!state.profile?.memory;
  $('draft').hidden=!state.detail;
  input.placeholder=writing?'工人正在回复，可先写下并保存草稿…':state.mode==='room'?'输入 @昵称 或 @全体，邀请团队讨论…':state.view==='new'?'给工人发消息…':state.view==='project'?'在这个项目中发起对话…':'继续追问，或切换工人交接…';
  _composeExtras();
}
$('attach').onclick=act(()=>_attachDialog());
$('project-context').onclick=act(()=>projectOptions());
$('checkpoint').querySelector('input').onchange=paintComposer;
$('route').onclick=changeRoute;
$('draft').onclick=act(async()=>{
  await writePrefs({draft:input.value},false);toast(input.value?'草稿已保存到本机':'已清空本机草稿');
});
input.oninput=()=>{if(!state.detail&&state.draftKey)drafts.set(state.draftKey,input.value);composerSize();};
input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&(e.ctrlKey||e.metaKey)){e.preventDefault();$('preview').click();}};
function detailBox(label,text,open=false){
  const d=el('details','fold',node('summary',label),node('pre',text));
  d.open=open;return d;
}
$('preview').onclick=act(async()=>{
  if(!input.value.trim()){input.focus();return;}
  if(state.detail?.row.open)return _queueDraft();
  if(!state.project)return newThread({seed:input.value});
  if(state.anchorChanged)throw new Error('请先选择最新回复，核对草稿和接收人。');
  const v=state.version,current=selected(),existed=state.detail;
  const req={ref:current?.ref,repo:state.project,text:input.value,mode:state.mode,title:existed?undefined:state.subject,
    projectId:state.collection?.id,projectTask:state.projectTask?.id,assignmentVersion:existed?.assignmentVersion,
    useProjectMemory:state.useProjectMemory,useKnowledge:state.useKnowledge,attachments:state.attachments.length?state.attachments:undefined,
    members:state.mode==='room'?undefined:[state.member],quote:state.quote?.ref,quoteAttempt:state.quote?.attempt,
    shareContext:!!current&&$('context').querySelector('input').checked,shareMemory:$('memory').querySelector('input').checked,
    useCheckpoint:!!current?.canResume&&$('checkpoint').querySelector('input').checked,memoryIds:[...memoryIds],files:state.scope?.length?state.scope:undefined};
  $('preview').disabled=true;
  try{
    const {preview:p}=await request('preview',req);
    if(v!==state.version||!desk.open||input.value!==req.text)return;
    const parts=[note((p.files?.length?'隔离工作树内修改':'只读派工')+' · '+p.recipients.length+' 位工人 · 可能消耗模型额度'),
      el('div','box',node('strong',p.repo),note('起始提交 '+p.base+(p.useCheckpoint?' · 尚未验证的中间提交':p.recovery?' · 失败前的原始版本':' · 使用此快照')) )];
    if(p.files?.length)parts.push(detailBox('允许修改的文件，超出范围会被标记为失败，不自动合并',p.files.join('\n'),true));
    if(p.project)parts.push(..._contextPreview(p.project));
    for(const f of p.attachments||[])parts.push(detailBox('单轮附件 · '+f.title,f.text,true));
    for(const m of p.recipients){
      parts.push(el('div','profile',face(m.name),el('div',null,node('strong',m.name+' · '+m.engine),node('small',modelLabel(m.resolved)+' · '+m.effort))));
      if(m.instructions)parts.push(detailBox('成员指令',m.instructions));
    }
    parts.push(detailBox('本次消息',p.text,true));
    if(p.parent)parts.push(note('来自 '+p.parent));
    if(p.context)parts.push(detailBox('将共享近期对话',p.context,true));
    if(p.quote)parts.push(detailBox('将引用 '+p.quote.author,p.quote.text,true));
    if(p.memory)parts.push(detailBox('将共享工作区资料',p.memory,true));
    parts.push(note('工人将读取所选提交，模型供应商可能收到项目内容。预览在 '+time(p.expiresAt)+' 前有效。'));
    modal('确认发送',parts,async()=>{
      const r=await request('send',{token:p.token});
      if(existed){
        drafts.delete(existed.row.key);
        const patch={};
        if(existed.prefs.draft)patch.draft='';
        if(state.queued&&existed.prefs.outbox?.includes(state.queued))patch.outbox=existed.prefs.outbox.filter(item=>item!==state.queued);
        if(Object.keys(patch).length)await request('update',{ref:state.ref,version:existed.prefs.version,patch}).catch(()=>{});
      }
      if(!existed)drafts.delete(state.draftKey);state.detail=null;input.value='';state.attachments=[];
      Object.assign(prefs,{filter:'inbox',query:'',group:'',project:'',offset:0});$('search').value='';
      requestView({});toast('已派给 '+r.recipients+' 位工人');
      sheet.close();
      await loadList();await choose(r.ref);
    },'确认派工');
  }finally{$('preview').disabled=false;}
});


function consistent(version,tab,serial){
  return desk.open&&state.version===version&&state.tab===tab&&serial===state.contentSerial;
}
state.contentSerial=0;
async function changes(){
  const t=selected(), v=state.version, serial=++state.contentSerial;
  const data=await request('files',{ref:t.ref});
  if(!consistent(v,'diff',serial))return;
  const panel=node('div',null,'section-body');
  const chips=el('div','row',badge(data.fileCount+' 个文件','done'),
    badge(({none:'未设检查',passed:'验证通过',failed:'验证未通过',skipped:'跳过验证'})[data.verification],data.verification==='failed'?'attention':'active'));
  if(data.outside)chips.append(badge('超出范围 '+data.outside,'attention'));
  panel.append(sectionHeading('变更记录',t.agent),chips);
  if(data.files.length){
    const files=el('div','entries');
    for(const f of data.files)files.append(btn(f,()=>filePreview(f,t),'file'));
    panel.append(files);
    if(data.files.length<data.fileCount)panel.append(note('仅展示前 '+data.files.length+' 项。'));
  }
  if(data.diff){
    const header=sectionHeading('补丁预览',data.truncated?'已截取':'');
    header.append(btn('收藏补丁',()=>cardEditor('artifact',{title:'变更 · '+t.taskId,text:data.diff,language:'diff',source:t.ref}),'star'));
    panel.append(header,diffBlock(data.diff));
  }else panel.append(note(data.fileCount?'此补丁不可用、为二进制或涉及敏感文件。':'本次任务没有记录文件变更。'));
  $('body').replaceChildren(panel);
}
function diffBlock(text){
  const pre=node('pre',null,'diff');
  for(const line of text.split('\n')){
    const n=node('span',line+'\n');
    if(line.startsWith('+'))n.dataset.add='';
    else if(line.startsWith('-'))n.dataset.remove='';
    else if(line.startsWith('@@')||line.startsWith('diff --git'))n.dataset.range='';
    pre.append(n);
  }
  return pre;
}
async function files(dir){
  const t=selected(),v=state.version,serial=++state.contentSerial;
  const data=await request('tree',{ref:t.ref,dir});
  if(!consistent(v,'files',serial))return;
  const box=node('div',null,'section-body');
  const crumbs=el('div','row',btn(t.workspace,()=>files(''),'folder'));
  let parent='';
  for(const part of dir.split('/').filter(Boolean)){
    const path=parent?parent+'/'+part:part;parent=path;
    crumbs.append(node('span','/'),btn(part,()=>files(path)));
  }
  box.append(sectionHeading('提交中的文件',data.sha.slice(0,10)),crumbs,note('只读快照 · 仅支持预览小型文本文件。'));
  const rows=el('div','entries');
  for(const f of data.entries){
    const entry=btn('',()=>f.type==='tree'?files(f.path):filePreview(f.path,t),f.type==='tree'?'folder':'file');
    entry.append(node('span',f.name),node('small',f.type==='file'?fileSize(f.size):'文件夹'));rows.append(entry);
  }
  box.append(rows);
  if(!data.entries.length)box.append(note('这个目录没有可显示的文件。'));
  if(data.truncated)box.append(note('目录较大，当前仅列出部分文件。'));
  $('body').replaceChildren(box);
}
function fileSize(n){return n>1024?(n/1024).toFixed(1)+' KB':n+' B';}
async function filePreview(path,t){
  const v=state.version;
  const data=await request('file',{ref:t.ref,path});
  if(state.version!==v)return;
  previewFile({title:path,text:data.text,language:data.language,source:t.ref},data.sha.slice(0,10)+' · '+fileSize(data.size));
}
function viewContent(text,lang){
  const code=lang?.toLowerCase();
  if(code==='markdown'||code==='md')return markdown(text,copy);
  if(code==='diff'||code==='patch')return diffBlock(text);
  if(code==='json'){try{return node('pre',JSON.stringify(JSON.parse(text),null,2),'source');}catch{ /* use plain text */ }}
  return node('pre',text,'source');
}
function previewFile(item,label){
  const {text,title,language}=item;
  const format=language?.trim().toLowerCase()||'text';
  const sanitized=_staticPreview(text,format);
  const box=el('div','file-preview',sanitized||viewContent(text,language));
  const buttons=el('div','row',btn('复制',()=>copy(text),'copy'));
  if(sanitized||['md','markdown','diff','json'].includes(format)){
    const toggle=btn('查看源码',()=>{
      const mode=toggle.textContent==='查看源码';
      box.replaceChildren(mode?node('pre',text,'source'):sanitized||viewContent(text,language));
      toggle.textContent=mode?'返回预览':'查看源码';
    });
    buttons.append(toggle);
  }
  if(!embedded)buttons.append(btn('导出文本',()=>saveText(title,text,'txt'),'download'));
  if(item.id)buttons.append(btn('编辑',()=>cardEditor(item.kind,item),'edit'));
  else buttons.append(btn('收藏为产物',()=>cardEditor('artifact',item),'star'));
  if(item.source)buttons.append(btn('原会话',async()=>{sheet.close();await choose(item.source);},'reply'));
  if(state.view==='thread'&&state.collection&&!state.collection.archived)buttons.append(btn('加入项目知识',()=>_captureKnowledge(item.title,text),'books'));
  const description=['html','htm','svg'].includes(format)?'静态预览 · 禁止脚本及外部资源':
    ['csv','tsv'].includes(format)?'表格预览 · 最多 100 行数据、40 列':label;
  modal(title,[note(description),buttons,box],null,'','关闭');
}
function cardEditor(kind,initial={}){
  const repo=state.project;
  const type=kind==='memory'?'记忆':'产物';
  const title=textbox(initial.title?.slice(0,100),'用一句话辨认这条'+type,100);
  const tags=textbox(initial.tags?.join('，'),'用逗号分隔，最多 8 个',220);
  const lang=textbox(initial.language||'text','markdown、json、diff 或代码语言',32);
  const max=kind==='memory'?4000:100000;
  const content=textbox(initial.text?.slice(0,max),'输入要保留的内容',max,8);
  const parts=[field('标题',title),field('标签',tags)];
  if(kind==='artifact')parts.push(field('格式',lang));
  parts.push(field('内容',content,'仅保存在本机。'+(initial.text?.length>max?'已截到 '+max+' 字，请检查。':'最多 '+max+' 字。')));
  if(initial.id)parts.push(btn('移除此条'+type,()=>{
    modal('移除'+type,[note('将从工作区资料库中移除「'+initial.title+'」。已保存的原会话不变。')],async()=>{
      await request('forget',{repo,id:initial.id,version:initial.version});
      memoryIds.delete(initial.id);await changeTab(state.tab);
    },'确认移除');
  },null,'danger'));
  modal((initial.id?'编辑':'保存')+type,parts,async()=>{
    if(!title.value.trim()||!content.value.trim())throw new Error('标题和内容不能为空。');
    const card={kind,title:title.value.trim(),text:content.value,
      tags:tags.value.split(/[，,]/).map(s=>s.trim()).filter(Boolean),source:initial.source,id:initial.id,version:initial.version,
      language:kind==='artifact'?lang.value.trim():undefined};
    await request('collect',{repo,card});
    if(state.tab==='memory'||state.tab==='outputs')await changeTab(state.tab);
    toast('已保存到此工作区的'+type+'中');
  });
}
function codeArtifacts(detail){
  const result=[];
  for(const t of detail.turns.flatMap(turn=>turn.tasks)){
    for(const line of t.lines.filter(l=>l.kind==='answer')){
      for(const block of line.text.matchAll(/^(\x60{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1\s*$/gm)){
        if(result.length>=60)return result;
        if(block[3].trim())result.push({title:t.agent+' · 代码片段 '+(result.length+1),text:block[3],language:block[2].trim().split(' ')[0]||'text',source:t.ref});
      }
    }
  }
  return result;
}
async function collection(tab,query='',offset=0){
  const kind=tab==='memory'?'memory':'artifact',memory=kind==='memory';
  const v=state.version,serial=++state.contentSerial;
  const repo=state.project;
  const data=await request('cards',{repo,kind,query,offset});
  if(!consistent(v,tab,serial))return;
  const box=node('div',null,'section-body');
  const head=sectionHeading(memory?'长期记忆':'收藏的产物',data.total+' 条');
  head.append(btn(memory?'添加记忆':'新建文本',()=>cardEditor(kind),'compose','primary'));
  box.append(head);
  if(memory){
    box.append(note('手动选择后，在发送预览中检查共享内容。新对话不会自动附带记忆。'));
    if(state.profile?.memory)box.append(detailBox('工作区默认记忆',state.profile.memory));
    box.append(el('div','row',btn('工作区设置',()=>openLibrary(repo),'edit'),state.view==='store'?btn('新建对话',newThread,'chat'):btn('回到对话',()=>changeTab('chat'),'chat')));
  }
  if(!memory&&state.view==='store')box.append(el('div','row',btn('带入新对话',newThread,'chat')));
  const filter=textbox(query,'搜索标题、标签、正文',120);
  filter.type='search';filter.setAttribute('aria-label','搜索收藏');
  const apply=()=>collection(tab,filter.value.trim());
  filter.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)act(apply)();};
  box.append(el('div','find',filter,btn('搜索',apply,'search')));
  for(const item of data.items){
    const lookup=async()=> (await request('card',{repo,id:item.id})).card;
    const section=el('div','saved',sectionHeading(item.title,item.language||''),node('p',item.preview),
      node('small',[...item.tags.map(t=>'#'+t),day(item.updatedAt)+' '+time(item.updatedAt)].join('  ')));
    const buttons=el('div','row',btn('查看',async()=>previewFile(await lookup(),item.title),'file'),
      btn('编辑',async()=>cardEditor(kind,await lookup()),'edit'));
    if(state.detail||state.view==='store'){
      const attach=btn(memoryIds.has(item.id)?'取消附带':'附到下条消息',()=>{
        if(memoryIds.has(item.id))memoryIds.delete(item.id);
        else if(memoryIds.size>=6)throw new Error('一次最多选择 6 条资料。');
        else memoryIds.add(item.id);
        attach.textContent=memoryIds.has(item.id)?'取消附带':'附到下条消息';
        attach.setAttribute('aria-pressed',String(memoryIds.has(item.id)));
      });
      attach.setAttribute('aria-pressed',String(memoryIds.has(item.id)));buttons.append(attach);
    }
    section.append(buttons);box.append(section);
  }
  if(!data.total)box.append(note(query?'没有匹配的内容。':memory?'在工人回复旁点笔记图标，即可把结论保存为记忆。':'点击回复旁的星标收藏内容，清理工作树后仍可打开。'));
  if(data.total>24){
    const row=el('div','row');
    if(offset>0)row.append(btn('上一页',()=>collection(tab,query,offset-24)));
    if(offset+24<data.total)row.append(btn('下一页',()=>collection(tab,query,offset+24)));
    box.append(row);
  }
  if(!memory&&state.detail){
    const t=selected();
    const files=await request('files',{ref:t.ref}).catch(()=>null);
    if(!consistent(v,tab,serial))return;
    const blocks=codeArtifacts(state.detail);
    const out=el('div','entries');
    for(const name of files?.files||[])out.append(btn(name,()=>filePreview(name,t),'file'));
    for(const item of blocks)out.append(btn(item.title+' · '+item.language,()=>previewFile(item,'来自工人回复'),'terminal'));
    box.append(sectionHeading('本次会话产出'),out);
    if(!out.children.length)box.append(note('此会话还没有可预览的文件或代码片段。'));
  }
  $('body').replaceChildren(box);
}
async function activity(date=''){
  const v=++state.version;
  const data=await request('activity',{date,project:prefs.project});
  if(!desk.open||v!==state.version)return;
  stashDraft();state.detail=null;state.ref=null;
  visible('today');title('今天与最近七天',data.date+' · '+(state.list?.projects.find(p=>p.path===prefs.project)?.name||'全部工作区'));
  const box=node('div',null,'section-body'),g=data.totals;
  const summary=el('div','stats');
  for(const [caption,n] of [['活动任务',g.total],['待处理',g.attention],['已完成',g.done],['变更文件次',g.changed]]){
    summary.append(el('div',null,node('strong',String(n)),node('small',caption)));
  }
  box.append(summary,sectionHeading('每日活动','按任务最近更新时间统计'));
  const graph=el('div','days'),peak=Math.max(1,...data.days.map(d=>d.total));
  for(const d of data.days){
    const col=btn('',()=>activity(d.date));
    col.append(node('strong',String(d.total)));
    const bar=node('span');
    bar.style.height=Math.max(2,Math.round(64*d.total/peak))+'px';
    col.append(bar,node('small',d.date.slice(5).replace('-','/')));
    col.setAttribute('aria-pressed',String(data.date===d.date));graph.append(col);
  }
  box.append(graph,note(g.reportedTokens==null?'未收到用量回报。':'所列任务累计 '+g.reportedTokens.toLocaleString()+' tokens，覆盖 '+g.covered+' / '+g.attempts+' 次尝试。'));
  if(data.projects.length>1){
    const byProject=el('div','row');
    for(const p of data.projects)byProject.append(btn(p.name+' · '+p.total,()=>{prefs.project=p.repo;return activity(data.date);},'folder'));
    box.append(byProject);
  }
  box.append(sectionHeading('活动时间线','最近 100 项'));
  const feed=el('div','entries');
  for(const row of data.items){
    const line=btn('',()=>choose(row.ref));
    line.append(node('time',time(row.at)),node('span',row.title),badge(statusNames[row.state]||row.state,row.state==='done'?'done':'other'));
    feed.append(line);
  }
  box.append(feed);
  if(!data.items.length)box.append(note('这一天没有工人活动。'));
  $('body').replaceChildren(box);
  desk.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filter==='today')));
}


async function terminalConfirm(args){
  const {preview:p}=await request('terminalPreview',args);
  const start=p.action==='start';
  const body=start?[note(p.repo),node('pre',p.argv.join(' '),'proposal'),note('将直接在此项目启动本机助手，使用其自己的权限和登录配置。不会创建隔离工作树。')]:
    [note('发送到本机终端 '+p.terminal),node('pre',p.text,'proposal'),note('助手可能读取和编辑项目并产生费用。不会自动同意权限请求。')];
  modal(start?'启动 herdr 助手':'核对终端消息',body,async()=>{
    const result=await request('terminalConfirm',{token:p.token});
    toast(result.message);await terminals();
  },start?'确认启动':'确认发送');
}
function terminalNew(agents){
  const picker=workspaceInput(prefs.project||state.currentRepo||state.project||'');
  const agent=select(agents.map(a=>[a,a]),agents[0]);
  modal('新建本机终端',[picker.wrapper,field('交互式编程助手',agent),note('只启动选择的 CLI，工作目录是所选项目本身。')],async()=>{
    await terminalConfirm({repo:picker.path.value.trim(),agent:agent.value});return false;
  },'预览启动');
}
function _terminalReply(id){
  const text=textbox('','发送给编程助手的单行消息',2000);
  modal('向 '+id+' 发送消息',[field('消息',text,'只接受普通文本。请在原终端处理权限或登录。')],async()=>{
    await terminalConfirm({terminal:id,text:text.value});return false;
  },'预览消息');
}
async function terminals(){
  stashDraft();
  const version=++state.version;
  visible('hc');state.detail=null;state.ref=null;state.device=null;
  title('herdr 终端','仅连接已选择的本机 herdr-core');
  $('actions').append(ib('刷新终端列表',terminals,'refresh'));
  $('body').append(note('连接中…'));
  let data;
  try{data=await request('terminals');}
  catch(e){if(version===state.version)$('body').replaceChildren(empty('未能连接本机服务',e.message,[btn('重试',terminals,'refresh')],'terminal'));return;}
  if(version!==state.version)return;
  if(!data.connected){
    $('body').replaceChildren(empty('连接本机 herdr-core','先在终端运行 hc server start，再点「重新连接」。如地址不同，可在启动面板前设置 DS_WORKERS_HERDR_SOCKET。',[btn('复制启动命令',()=>copy('hc server start'),'copy'),btn('重新连接',terminals,'refresh')],'terminal'));
    return;
  }
  state.devices=data.terminals;
  const rows=el('div','entries');
  const filter=textbox('','搜索终端名、状态或程序',100);filter.type='search';filter.setAttribute('aria-label','筛选本机终端');
  const controls=el('div','row');
  if(data.agents?.length)controls.append(btn('新建助手终端',()=>terminalNew(data.agents),'compose','primary'));
  const summary=note(data.agents?.length?'选择一个终端查看屏幕。只有从这里启动并已就绪的编程助手可以接收消息。':'当前只读。点击具体终端后才会加载该屏幕。');
  const box=el('div','section-body',sectionHeading('本地会话',data.total+' 个终端'),controls,summary,filter,rows);
  filter.oninput=()=>{for(const b of rows.children)b.hidden=!b.textContent.toLowerCase().includes(filter.value.trim().toLowerCase());};
  for(const t of data.terminals){
    const b=btn('',()=>screen(t),'terminal');
    const reason=({permission:'等待授权',question:'等待回答',auth:'等待登录'})[t.reason]||t.reason;
    b.append(el('div',null,node('strong',t.name),node('small',[t.id,t.agent,t.parent?'来自 '+t.parent:'',t.children?.length?t.children.length+' 个子终端':'',reason,t.progress!=null?t.progress+'%':'',time(t.at)].filter(Boolean).join(' · '))),
      badge(statusNames[t.state]||t.state,t.attention?'attention':t.state==='finished'?'done':'active'));
    rows.append(b);
  }
  if(!data.terminals.length)box.append(note('已连接，当前没有可显示的终端。'));
  if(data.total>data.terminals.length)box.append(note('仅显示最近的 200 个终端。'));
  $('body').replaceChildren(box);
}
function _openRelatedTerminal(t){return screen(t);}
function screen(t){
  if(state.view!=='hc'){stashDraft();visible('hc');state.detail=null;state.ref=null;}
  const version=++state.version;
  state.device=t;
  title(t.name,'herdr · '+t.id+' · '+(statusNames[t.state]||t.state));
  return _terminalView(t,version,problem);
}
function preserveControls(render){
  const target=document.activeElement;
  const group=[$('actions'),$('tabs'),$('inspect'),$('quote'),$('audience')].find(g=>g.contains(target));
  const key=group&&target.matches('button')?[target.dataset.tab,target.getAttribute('aria-label'),target.textContent]:null;
  const idx=group?Array.from(group.querySelectorAll('button')).indexOf(target):-1;
  const top=$('inspect').scrollTop;
  render();
  $('inspect').scrollTop=top;
  if(key&&desk.open&&!sheet.open){
    const buttons=Array.from(group.querySelectorAll('button'));
    const next=buttons.find(b=>key[0]?b.dataset.tab===key[0]:key[1]?b.getAttribute('aria-label')===key[1]:b.textContent===key[2]);
    (next||buttons[idx]||$('body')).focus({preventScroll:true});
  }
}
async function refreshThread(force=false){
  if(state.view!=='thread'||!state.detail||sheet.open)return;
  const version=state.version;
  const now=state.detail;
  const latest=state.list?.items.find(t=>t.key===now.row.key);
  if(!force&&!now.row.open&&latest?.revision===now.row.revision&&latest.version===now.prefs.version&&
    latest.projectId===now.project?.id&&(!now.project||state.list.collections?.find(p=>p.id===now.project.id)?.version===now.project.version))return;
  const updated=await request('thread',{ref:state.ref});
  if(state.version!==version||now!==state.detail||sheet.open)return;
  const scopeChanged=now.assignmentVersion!==updated.assignmentVersion||now.project?.id!==updated.project?.id;
  if(!scopeChanged&&updated.project?.version===now.project?.version&&updated.row.revision===now.row.revision&&updated.prefs.version===now.prefs.version&&
    updated.turns.every(t=>JSON.stringify(t)===JSON.stringify(now.turns.find(v=>v.id===t.id)))&&!force)return;
  if(state.historyDepth){
    const ids=new Set(updated.turns.map(t=>t.id));
    const old=now.turns.filter(t=>!ids.has(t.id));
    updated.turns.unshift(...old);if(updated.more!==null)updated.more+=old.length;
  }
  if((now.row.open&&!updated.row.open||!now.row.asked&&updated.row.asked)&&!updated.row.muted&&!updated.row.later)toast(updated.row.asked?'工人有问题等你回答':'工人已结束本轮任务');
  const move=now.row.selected!==updated.row.selected;
  state.collection=updated.project||null;
  if(scopeChanged){
    state.useKnowledge=state.useProjectMemory=true;
    state.attachments=[];memoryIds.clear();state.quote=null;
    toast('会话所属项目已更新，已清除待附资料。请核对新的项目指令。');
  }
  if(move && (input.value||state.quote||state.scope?.length)){
    if(!state.anchorChanged)toast('会话有新回复，草稿已保留，请核对回复对象。');
    state.anchorChanged=true;
    state.detail=updated;
  }else{
    state.detail=updated;state.ref=updated.row.selected;
    if(move){
      $('checkpoint').querySelector('input').checked=false;state.focus=updated.row.selected;state.member=chooseMember(selected());state.mode=selected()?.canHandoff?'handoff':'reply';state.scope=[];state.quote=null;
    }
  }
  if(selected()?.canHandoff && state.mode==='reply')state.mode='handoff';
  preserveControls(()=>{paintHead();inspector();paintComposer();});
  if(state.tab==='chat'){
    if(!globalThis.getSelection()?.toString()&&!$('body').contains(document.activeElement))paintChat(true);
    else if(force)paintChat(true);
    else state.mustRepaint=true;
  }else if(force)await changeTab(state.tab);
}
async function tickDesk(force=false){
  if(!desk.open||document.hidden||sheet.open)return;
  if(force&&state.view==='projects')return projectsPage(state.directoryOptions);
  if(force&&state.view==='project')return projectPage(state.collection.id,state.projectTab);
  if(state.view==='assistant')return force?_assistantRefresh():undefined;
  if(state.view==='hc'&&!force){state.screenTick?.();return;}
  if(state.view==='store'&&!force)return;
  if(state.view==='today'&&!force)return;
  if(force&&state.view==='hc'){if(state.device)return screen(state.device);return terminals();}
  if(force&&state.view==='today')return activity();
  if(!prefs.body||!prefs.query||force)await loadList();
  if(state.view==='thread'){
    await refreshThread(force);
    if(state.mustRepaint&&state.tab==='chat'&&!globalThis.getSelection()?.toString()&&!$('body').contains(document.activeElement)){
      state.mustRepaint=false;paintChat(true);
    }
  }
}
async function loop(){
  clearTimeout(timer);
  if(!desk.open)return;
  try{await tickDesk();}
  catch(e){if(!document.hidden)problem(e);}
  finally{
    if(desk.open)timer=setTimeout(loop,document.hidden?18000:state.detail?.row.open||state.view==='hc'?2500:7500);
  }
}
async function openDesk(view='home'){
  if(desk.open)return;
  state.trigger=view==='projects'?$('open-projects'):$('open');
  desk.showModal();
  if(typeof _workbenchMode==='function')_workbenchMode(view==='assistant'?'assistant':'worker');
  desk.dataset.nav='list';
  $('search').focus();
  try{
    const info=await request('engines');
    state.engines=info.engines;state.currentRepo=info.current;
    if(view==="assistant"){await loadList();await _startChat();return;}
    if(view==='projects'){
      await projectsPage();
      return;
    }
    await loadList();
    if(!desk.open)return;
    if(mobile.matches){welcome();desk.dataset.nav='list';}
    else await _quickChat();
  }catch(e){problem(e);welcome();}
  finally{if(desk.open)timer=setTimeout(loop,3000);}
}
function closeDesk(){
  if(!sheet.open)desk.close();
}
if(typeof _initAssistant==='function')_initAssistant();
desk.addEventListener('close',()=>{
  if(desk.open)return;
  if(_canSpeak()&&globalThis.speechSynthesis.speaking)globalThis.speechSynthesis.cancel();
  stashDraft();state.version++;state.searchSerial++;state.now=state.detail=state.screenText=state.screenTick=state.list=null;
  state.listSignature=null;clearTimeout(timer);clearTimeout(queryTimer);
  desk.querySelector('.desk-main').append($('compose'));
  $('compose').hidden=true;
  state.collection=state.projectPage=state.profile=state.ref=state.draftKey=null;
  state.view='list';
  state.attachments=[];state.quote=null;input.value='';
  $('body').replaceChildren();$('inspect').replaceChildren();$('list').replaceChildren();
  (state.trigger||$('open')).focus();
});
$('open').hidden=false;
$('open').onclick=()=>openDesk();
$('open-projects').hidden=false;
$('open-projects').onclick=()=>openDesk('projects');
$('new').onclick=act(()=>desk.dataset.mode==='assistant'?_startChat():_quickChat());
$('projects').onclick=act(()=>projectsPage());
$('add-project').onclick=act(()=>projectEditor());
$('assistant').onclick=act(()=>_startChat());
$('workers-mode').onclick=act(()=>_quickChat());
$('board').onclick=closeDesk;
$('close').onclick=$('exit').onclick=closeDesk;
$('hc').onclick=act(terminals);
$('fold').onclick=()=>{desk.dataset.fold='yes';$('menu').focus();};
$('menu').onclick=()=>{desk.dataset.fold='no';desk.dataset.nav='list';$('search').focus();};
$('theme').onclick=()=>{
  const dark=(desk.dataset.theme||document.documentElement.dataset.theme)==='dark';
  desk.dataset.theme=dark?'light':'dark';
  $('theme').replaceChildren(icon(dark?'moon':'sun'));
};
$('library').onclick=pickLibrary;
$('refresh').onclick=act(()=>tickDesk(true));
document.addEventListener('keydown',e=>{
  if(e.isComposing||sheet.open||!e.ctrlKey&&!e.metaKey)return;
  const key=e.key.toLowerCase();
  if(key==='k'&&!document.querySelector('dialog[open]:not(#desk)')){
    e.preventDefault();if(!desk.open)void openDesk();else{$('menu').click();}
  }else if((key==='n'||key==='o'&&e.shiftKey)&&desk.open){e.preventDefault();$('new').click();}
  else if(key==='p'&&e.shiftKey&&desk.open){e.preventDefault();projectsPage().catch(problem);}
});
document.addEventListener('visibilitychange',()=>{if(desk.open&&!document.hidden)void loop();});
if(!embedded&&new URLSearchParams(location.search).get('inbox')==='1')void openDesk(new URLSearchParams(location.search).get('view'));


$('scope-edit').onclick=()=>{
  const scope=textbox((state.scope||[]).join('\n'),'例如 src/index.ts，每行一个项目内文件。',6000,4);
  modal('修改范围',[note('留空时只生成报告。指定文件后，单个工人可在独立的 Git 工作树里编辑。调度器检查结果是否超出范围，不会自动写回。引擎的沙箱能力因客户端而异。'),
    field('项目相对文件路径',scope,'最多 24 个文件，不支持目录和通配符。'),
    btn('恢复只读',()=>{scope.value='';scope.focus();},'file')],()=>{
      const paths=scope.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if(paths.length>24)throw new Error('最多 24 个文件。');
      state.scope=[...new Set(paths)];paintComposer();
    },'应用到此消息');
};
function createSpace(){
  const name=textbox('','工作区名称',64);
  modal('创建空白工作区',[field('名称',name),note('在本机调度器的 projects 目录中创建新的 Git 仓库，现有项目保持原样。不会启动模型。')],async()=>{
    const {repo}=await request('create',{name:name.value});
    await loadList();prefs.project=repo;
    newThread({repo});return false;
  },'创建并继续');
}
function pickStore(){
  const picker=workspaceInput(prefs.project||state.project||state.list?.projects[0]?.path);
  modal('打开项目资料库',[picker.wrapper,btn('创建空白工作区',createSpace,'folder')],async()=>{
    const path=picker.path.value.trim();
    const found=state.list?.projects.find(p=>p.path===path);
    const saved=await request('profile',{repo:path}).catch(()=>null);
    if(!saved&&!found)throw new Error('请填写一个有效的项目路径。');
    stashDraft();state.version++;
    state.detail=state.ref=null;state.project=saved?.repo||path;state.profile=saved?.profile||null;
    memoryIds.clear();visible('store');
    title(state.profile?.name||found?.name||'资料库',state.project);
    $('actions').append(btn('团队',()=>openLibrary(state.project),'group'));
    await storeView('memory');
  },'打开资料库');
}
async function storeView(tab){
  state.tab=tab;
  $('tabs').hidden=false;
  $('tabs').replaceChildren(...[['memory','工作区记忆'],['outputs','收藏产物']].map(([key,name])=>{
    const b=btn(name,()=>storeView(key));
    b.setAttribute('aria-pressed',String(tab===key));
    return b;
  }));
  await collection(tab);
}
$('store').onclick=pickStore;
