// Browser code embedded in both the standalone view and the MCP App.
const deskIcons = {
  compass:'M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M12 7l2 3 3 2-3 2-2 3-2-3-3-2 3-2z',
  device:'M7 2h10v20H7zM11 18h2',
  globe:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3c6 4 6 14 0 18M12 3c-6 4-6 14 0 18',
  settings:'M4 6h16M4 12h16M4 18h16M9 4v4m7 2v4m-9 2v4',
  branch:'M6 3v12m0 0v2a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 14c11 0 12-2 12-7m0 0a2 2 0 1 0 0-4 2 2 0 1 0 0 4',
  split:'M3 4h8v16H3zM14 4h7v16h-7z',
  art:'M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4M14 8h1',
  mic:'M9 5a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0zM5 11a7 7 0 0 0 14 0m-7 7v4m-4 0h8',
  tick:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  bookmark:'M6 4h12v17l-6-4-6 4z',
  box:'M3 7l9-5 9 5-9 5zM3 7v10l9 5 9-5V7m-9 5v10',
  bolt:'M13 2 5 14h6v8l8-12h-6z',
  weave:'M3 12 12 3l3 3-9 9zm6 6 9-9 3 3-9 9zm-3-9L3 6l3-3 3 3m6 12 3 3 3-3-3-3',
  plus:'M5 12h14M12 5v14',up:'M12 20V4M5 11l7-7 7 7',
  sidebar:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4v16',
  books:'M4 4v16M8 4v16m4-16v16m4-16 4 16',
  plug:'M9 3v6m6-6v6M6 9h12v3a6 6 0 1 1-12 0zM12 18v3',
  clip:'M21 11 12 20a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
  board:'M3 4h18v16H3zM9 4v16m6-16v16M5 8h2m4 0h2m4 0h2',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  archiveUp:'M3 4h18v5H3zM5 9v11h14V9M9 15l3-3 3 3m-3-3v6',
  trash:'M4 7h16M9 4h6m-9 3 1 14h10l1-14M10 11v6m4-6v6',
  next:'M9 5l7 7-7 7',
  pen:'M15 4l5 5m-4-6 5 5L9 20l-6 1 1-6zM13 21h8',
  panels:'M3 4h18v16H3zM15 4v16',
  upload:'M4 16v4h16v-4M12 15V3M7 8l5-5 5 5',
  sound:'M4 9v6h4l5 4V5L8 9zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  stack:'M3 8l9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5',
  exit:'M14 3H4v18h10M10 12h11m-4-4 4 4-4 4',
  compose:'M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M17 3l4 4-10 10-5 1 1-5z',
  search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0zm-2 6 5 5',
  text:'M5 5h14m-14 5h9M5 15h6m3 0h7m-7 4h7',
  mail:'M3 6h13m5 5v8H3V6l9 7 5-4m5-4a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  inbox:'M3 12l3-8h12l3 8v8H3v-8zm0 0h6l1 3h4l1-3h6',
  alert:'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16M12 8v5m0 3v.1',
  clock:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18m0 5v5l3 2',
  today:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18m-13 5h3',
  filter:'M3 6h6m4 0h8M9 4v4M3 12h13m0-2v4m4-2h1M3 18h2m4 0h12m-16-2v4',
  terminal:'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  group:'M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM3 20c0-7 14-7 14 0M17 5a3 3 0 0 1 0 6m1 4c2 0 3 2 3 5',
  refresh:'M20 5v6h-6m6-1a8 8 0 1 0-1 7',
  close:'M6 6l12 12M6 18 18 6',
  back:'M15 5l-7 7 7 7',
  more:'M5 12h.1M12 12h.1M19 12h.1',
  send:'M4 12L21 3l-6 18-4-7-7-2zm7 2L21 3',
  save:'M5 3h12l4 4v14H3V3zm2 0v6h9V3M7 21v-7h10v7',
  pin:'M15 3l6 6-3 1-4 5v4L5 10l4 .1 5-4zM9 15l-6 6',
  check:'M4 13l5 5L20 6',
  archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  copy:'M9 9h11v12H9zM5 15H3V3h11v2',
  reply:'M10 6l-6 6 6 5v-4c5 0 8 1 11 5 0-6-5-10-11-9z',
  folder:'M3 5h7l2 3h9v12H3z',
  play:'M7 4v16l13-8z',
  star:'M12 3l3 6 6 1-4.5 4.4 1 6.3-5.5-3-5.5 3 1-6.3L3 10l6-1z',
  edit:'M14 6l4 4m-2-6 4 4L8 20l-5 1 1-5z',
  file:'M6 3h8l5 5v13H6zM14 3v6h5M9 13h7m-7 4h5',
  down:'M5 9l7 7 7-7',note:'M4 4h16v11l-5 5H4zM15 20v-5h5M8 9h8m-8 4h4',
  chat:'M20 11c0 5-4 8-9 8l-7 2 1-5a8 8 0 1 1 15-5z',
  stop:'M6 6h12v12H6z',moon:'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12',
  focus:'M3 4h18v16H3zm11 0v16',download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
};
function deskIcon(name){
  const ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',deskIcons[name]||deskIcons.chat);
  path.setAttribute('stroke-width',name==='more'?'3.4':'1.8');
  svg.append(path);
  return svg;
}
function deskNode(tag,text,cls){
  const n=document.createElement(tag);
  if(cls)n.className='desk-'+cls;
  if(text!=null)n.textContent=String(text);
  return n;
}
function deskFormula(source,display=false){
  if(typeof WorkerRichText==='undefined'||!WorkerRichText.formula)return;
  return WorkerRichText.formula(source,display);
}
function deskInline(node,text){
  const tokens=/(\x60[^\x60\n]+\x60|\\\([^\n]{1,1024}?\\\)|(?<![\\$])\$(?![\s$])[^$\n]{1,1024}?(?<!\s)\$(?!\$)|\*\*[^*\n]+\*\*|\[[^\]\n]{1,180}\]\(https?:\/\/[^\s)]{1,800}\))/g;
  for(const part of text.split(tokens)){
    if(!part)continue;
    if(part.startsWith('`')&&part.endsWith('`')&&part.length>2)node.append(deskNode('code',part.slice(1,-1)));
    else if(part.startsWith('**')&&part.endsWith('**')&&part.length>4)node.append(deskNode('strong',part.slice(2,-2)));
    else if(/^\[.*\]\(https?:\/\//.test(part)&&part.endsWith(')')){
      const split=part.indexOf('](');
      const a=deskNode('a',part.slice(1,split));
      const url=part.slice(split+2,-1);
      if(/^https?:\/\//i.test(url)){a.href=url;a.target='_blank';a.rel='noopener noreferrer';node.append(a);}
      else node.append(part);
    }else if(part.startsWith('\\(')&&part.endsWith('\\)')){
      node.append(deskFormula(part.slice(2,-2))||part);
    }else if(part.startsWith('$')&&part.endsWith('$')&&part.length>2){
      node.append(deskFormula(part.slice(1,-1))||part);
    }else node.append(part);
  }
}
function deskCells(row){
  return row.trim().replace(/^\||(?<!\\)\|$/g,'').split(/(?<!\\)\|/).map(s=>s.trim().replaceAll('\\|','|'));
}
function deskTable(lines,start){
  if(!lines[start].includes('|')||!lines[start+1]?.includes('|'))return;
  const header=deskCells(lines[start]),separator=deskCells(lines[start+1]);
  if(header.length!==separator.length||header.length>40||!separator.every(s=>/^:?-{3,}:?$/.test(s)))return;
  const table=deskNode('table');
  const insert=(values,head=false)=>{
    const row=table.insertRow();
    separator.forEach((mark,index)=>{
      const cell=deskNode(head?'th':'td');
      if(head)cell.scope='col';
      if(mark.endsWith(':'))cell.style.textAlign=mark.startsWith(':')?'center':'right';
      deskInline(cell,values[index]||'');row.append(cell);
    });
  };
  insert(header,true);
  let end=start+1;
  while(end<start+101&&lines[end+1]?.includes('|')){
    const cells=deskCells(lines[end+1]);
    if(cells.length>header.length)break;
    end++;insert(cells);
  }
  const wrap=deskNode('div',null,'static');
  wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','消息中的表格');
  wrap.append(table);
  return {end,wrap};
}
function deskMarkdown(source,onCopy,onPreview){
  const body=deskNode('div',null,'rich');
  let code=null,fence='',list=null,para=null;
  const lines=source.split('\n');
  for(let index=0;index<lines.length;index++){
    const raw=lines[index];
    const marker=raw.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(code){
      if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim()){
        if(typeof WorkerRichText!=='undefined')WorkerRichText.highlight(code,code.dataset.language);
        code=null;fence='';
      }else code.append(raw+'\n');
      continue;
    }
    if(marker){
      fence=marker[1];list=para=null;
      const box=deskNode('div',null,'code'),head=deskNode('div',marker[2].trim().slice(0,45)||'代码');
      const pre=deskNode('pre'),copy=deskNode('button','复制');
      code=deskNode('code');const active=code;
      code.dataset.language=marker[2].trim().split(/\s+/)[0].slice(0,22).toLowerCase();
      const buttons=deskNode('span',null,'row');
      if(onPreview){
        const lang=marker[2].trim().split(/\s+/)[0].toLowerCase()||'text';
        const preview=deskNode('button','查看产物');
        preview.type='button';preview.onclick=()=>onPreview(active.textContent,lang);
        buttons.append(preview);
      }
      copy.type='button';copy.onclick=()=>onCopy(active.textContent);buttons.append(copy);head.append(buttons);
      pre.append(code);box.append(head,pre);body.append(box);continue;
    }
    const trimmed=raw.trim();
    const open=trimmed.startsWith('$$')?'$$':trimmed.startsWith('\\[')?'\\[':null;
    if(open){
      const closing=open==='$$'?'$$':'\\]';
      let end=index,source=trimmed.slice(2);
      while(!source.endsWith(closing)&&source.length<=4096&&end+1<lines.length&&end-index<80)source+='\n'+lines[++end].trimEnd();
      if(source.endsWith(closing)){
        const math=deskFormula(source.slice(0,-2),true);
        if(math){body.append(math);index=end;list=para=null;continue;}
      }
    }
    const table=deskTable(lines,index);
    if(table){body.append(table.wrap);index=table.end;list=para=null;continue;}
    if(!raw.trim()){list=para=null;continue;}
    const bullet=raw.match(/^\s*(?:[-*+] |(\d+)\. )(.+)$/);
    if(bullet){
      const tag=bullet[1]?'ol':'ul';
      if(!list||list.localName!==tag){list=deskNode(tag);body.append(list);}
      para=null;
      const li=deskNode('li');deskInline(li,bullet[2]);list.append(li);continue;
    }
    list=null;
    if(/^#{1,6}\s/.test(raw)||/^>\s/.test(raw)){
      const h=deskNode(raw.startsWith('>')?'blockquote':'h4');
      deskInline(h,raw.replace(/^(?:#+|>)\s+/,''));body.append(h);para=null;continue;
    }
    if(!para){para=deskNode('p');body.append(para);}
    else para.append('\n');
    deskInline(para,raw);
  }
  return body;
}

const _deskFormat = { icon:deskIcon, markdown:deskMarkdown, node:deskNode };
