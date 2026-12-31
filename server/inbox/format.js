// Browser code embedded in both the standalone view and the MCP App.
const deskIcons = {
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
function deskInline(node,text){
  const tokens=/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\[[^\]\n]{1,180}\]\(https?:\/\/[^\s)]{1,800}\))/g;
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
    }else node.append(part);
  }
}
function deskMarkdown(source,onCopy){
  const body=deskNode('div',null,'rich');
  let code=null,fence='',list=null,para=null;
  for(const raw of source.split('\n')){
    const marker=raw.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(code){
      if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim()){
        code=null;fence='';
      }else code.textContent+=raw+'\n';
      continue;
    }
    if(marker){
      fence=marker[1];list=para=null;
      const box=deskNode('div',null,'code'),head=deskNode('div',marker[2].trim().slice(0,45)||'代码');
      const pre=deskNode('pre'),copy=deskNode('button','复制');
      code=deskNode('code');const active=code;
      copy.type='button';copy.onclick=()=>onCopy(active.textContent);head.append(copy);
      pre.append(code);box.append(head,pre);body.append(box);continue;
    }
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
