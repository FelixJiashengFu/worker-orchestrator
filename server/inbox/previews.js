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
    pane.tabIndex=0;
    pane.setAttribute('role','region');pane.setAttribute('aria-label','表格预览');
    pane.append(table);
    return chartPreview(rows,pane);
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

function chartPreview(rows,table){
  const [names,...values]=rows;
  if(values.length<2||names.length<2)return table;
  const numeric=names.map((_,i)=>i).filter(i=>values.every(row=>{
    const v=(row[i]||'').trim();
    return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v)&&Number.isFinite(Number(v))&&Math.abs(Number(v))<1e100;
  }));
  if(!numeric.length)return table;
  const index=numeric.find(i=>i!==0)??numeric[0];
  const display=el('div','chart-view');
  const plot=el('div','chart-plot');
  const series=select(numeric.map(i=>[String(i),names[i]||'第 '+(i+1)+' 列']),String(index));
  const mode=select([['table','表格'],['bar','柱状图'],['scatter','散点图'],['line','折线图']],'table');
  mode.setAttribute('aria-label','数据视图');series.setAttribute('aria-label','纵轴数据');
  const caption=node('output'),scrub=node('input');scrub.type='range';scrub.min='0';scrub.max=String(values.length-1);scrub.value='0';
  scrub.setAttribute('aria-label','检查数据行');
  const controls=el('div','chart-tools',mode,series);
  const chart=el('div','chart',plot,caption,scrub);
  const shape=(tag,attrs,text)=>{
    const svg=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [k,v] of Object.entries(attrs))svg.setAttribute(k,String(v));
    if(text!==undefined)svg.textContent=text;
    return svg;
  };
  const fmt=n=>String(Number(n.toPrecision(4)));
  function draw(){
    const show=mode.value!=='table';
    chart.hidden=series.hidden=!show;table.hidden=show;
    if(!show)return;
    const yIndex=Number(series.value),bars=mode.value==='bar';
    const xNumeric=!bars&&numeric.includes(0)&&yIndex!==0;
    const rowNumbers=yIndex===0;
    const xName=rowNumbers?'行号':names[0]||'第 1 列',yName=names[yIndex]||'第 '+(yIndex+1)+' 列';
    const xs=values.map((r,i)=>xNumeric?Number(r[0]):i);
    const ys=values.map(row=>Number(row[yIndex]));
    const xMin=Math.min(...xs),xMax=Math.max(...xs);
    let yMin=Math.min(...ys),yMax=Math.max(...ys);
    if(bars){yMin=Math.min(0,yMin);yMax=Math.max(0,yMax);}
    if(yMin===yMax){const pad=Math.abs(yMin)*.05||1;yMin-=pad;yMax+=pad;}
    const px=i=>bars?75+(i+.5)*456/xs.length:75+456*(xMin===xMax?.5:(xs[i]-xMin)/(xMax-xMin));
    const py=v=>232-(v-yMin)/(yMax-yMin)*198;
    const xLabel=i=>rowNumbers?String(i+1):values[i][0];
    const graph=shape('svg',{viewBox:'0 0 580 280',role:'img','aria-label':xName+' 与 '+yName+' · '+values.length+' 行'});
    graph.append(shape('text',{x:75,y:17},yName.slice(0,42)));
    for(let tick=0;tick<=4;tick++){
      const value=yMin+(yMax-yMin)*tick/4;
      graph.append(shape('line',{x1:75,x2:531,y1:py(value),y2:py(value),class:'gridline'}),
        shape('text',{x:67,y:py(value)+4,'text-anchor':'end'},fmt(value)));
    }
    if(mode.value==='line'){
      graph.append(shape('polyline',{points:ys.map((y,i)=>px(i)+','+py(y)).join(' '),fill:'none',stroke:'currentColor','stroke-width':1.6}));
    }
    const points=[];
    const inspect=i=>{
      const active=Math.max(0,Math.min(i,values.length-1));
      for(const [k,dot] of points.entries())dot.setAttribute('data-selected',String(k===active));
      caption.textContent=xName+'  '+xLabel(active)+'     ·     '+yName+'  '+values[active][yIndex];
      scrub.value=String(active);
    };
    const step=Math.max(1,Math.ceil(values.length/5));
    const width=Math.max(1,Math.min(36,320/values.length));
    for(const [i,y] of ys.entries()){
      const point=bars?shape('rect',{x:px(i)-width/2,y:Math.min(py(y),py(0)),height:Math.max(1,Math.abs(py(0)-py(y))),width,rx:1}):
        shape('circle',{cx:px(i),cy:py(y),r:3.9});
      point.addEventListener('pointerenter',()=>inspect(i));
      point.addEventListener('click',()=>inspect(i));
      point.append(shape('title',{},xLabel(i)+' · '+values[i][yIndex]));
      graph.append(point);points.push(point);
      if(!xNumeric&&i%step===0)graph.append(shape('text',{x:px(i),y:252,'text-anchor':'middle'},String(xLabel(i)).slice(0,8)));
    }
    if(xNumeric){
      const ticks=xMax===xMin?1:5;
      for(let i=0;i<ticks;i++)graph.append(shape('text',{x:75+456*(ticks===1?.5:i/4),y:252,'text-anchor':'middle'},fmt(xMin+(xMax-xMin)*i/4)));
    }
    graph.append(shape('text',{x:303,y:275,'text-anchor':'middle'},xName.slice(0,42)));
    plot.replaceChildren(graph);scrub.oninput=()=>inspect(Number(scrub.value));inspect(Number(scrub.value));
  }
  mode.onchange=series.onchange=draw;
  display.append(controls,table,chart);draw();
  return display;
}
