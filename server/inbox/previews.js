// Render user-selected text without running document scripts or fetching linked resources.
function _staticPreview(text,kind) {
  if(kind==='csv'||kind==='tsv'){
    const rows=[],sep=kind==='tsv'?'\t':',';
    let quoted=false,cell='',row=[];
    const save=()=>{if(row.length<40)row.push(cell);cell='';};
    for(let i=0;i<text.length&&rows.length<101;i++){
      const c=text[i];
      if(c==='"'){
        if(quoted&&text[i+1]==='"'){cell+='"';i++;}
        else quoted=!quoted;
      }else if(!quoted&&c===sep)save();
      else if(!quoted&&c==='\n'){save();rows.push(row);row=[];}
      else if(c!=='\r')cell+=c;
    }
    if(row.length||cell){save();rows.push(row);}
    if(!rows.length)return;
    const table=document.createElement('table');
    for(const [i,values] of rows.entries()){
      const tr=table.insertRow();
      for(const v of values){
        const td=document.createElement(i===0?'th':'td');td.textContent=v;tr.append(td);
      }
    }
    const pane=document.createElement('div');pane.className='desk-static';
    pane.append(table);return pane;
  }
  if(!['html','htm','svg'].includes(kind))return;
  // Parse in inert template contents. Construct a new tree with no event, link, style or resource attributes.
  const template=document.createElement('template');
  template.innerHTML=text;
  const html=new Set('h1 h2 h3 h4 h5 h6 b strong i em u p div span small s code pre blockquote ul ol li table tbody tr td th thead section article hr br sub sup'.split(' '));
  const skip=new Set('script noscript style link meta object embed iframe img picture video audio source canvas template title'.split(' '));
  const vector=new Set('svg g line circle rect text tspan ellipse path polyline polygon'.split(' '));
  const attrs=new Set('x y x1 y1 x2 y2 r rx ry cx cy width height viewBox d points fill stroke stroke-width stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity font-size font-weight text-anchor transform'.split(' '));
  const pane=document.createElement('div');pane.className='desk-static';
  let remaining=1600;
  function visit(parent,source,depth,inSvg){
    if(depth>28)return;
    for(const child of source.childNodes){
      if(--remaining<0)break;
      if(child.nodeType===3){parent.append(child.textContent);continue;}
      if(child.nodeType!==1)continue;
      const tag=child.localName;
      if(skip.has(tag))continue;
      const svg=inSvg||tag==='svg';
      if(svg&&!vector.has(tag))continue;
      if(!svg&&!html.has(tag)){visit(parent,child,depth+1,false);continue;}
      const safe=svg?document.createElementNS('http://www.w3.org/2000/svg',tag):document.createElement(tag==='h1'?'h3':tag);
      if(svg){
        for(const {name,value} of Array.from(child.attributes)){
          if(!attrs.has(name)||value.length>16000)continue;
          if(name==='stroke'||name==='fill'){
            if(!/^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d.,% ]+\))$/i.test(value))continue;
          }else if(!/^[0-9a-z .,%()+-]+$/i.test(value))continue;
          safe.setAttribute(name,value);
        }
      }
      parent.append(safe);visit(safe,child,depth+1,svg);
    }
  }
  visit(pane,template.content,0,false);
  return pane.children.length?pane:null;
}
