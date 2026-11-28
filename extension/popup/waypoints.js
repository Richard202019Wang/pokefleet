const number = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?';
const numeric=new RegExp('^'+number+'$','i');
const pairs=new RegExp('('+number+')\\s*[,，]\\s*('+number+')','gi');
const rowPattern = new RegExp('^('+number+')(?:\\s*[,，]\\s*|\\s+)('+number+')(?:\\s*[,，]\\s*(.+))?$','i');
function point(lat, lon, name, index) {
  function valid(value, max) {
    return (typeof value === 'number' || typeof value === 'string' && numeric.test(value.trim()))
      && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= max;
  }
  if (!valid(lat,90) || !valid(lon,180)) throw Error('第 '+index+' 个点的纬度或经度无效');
  return {lat:Number(lat),lon:Number(lon),name:String(name??'').replace(/[\r\n]+/g,' ').trim().slice(0,40)};
}

export function importPoints(input) {
  const text=String(input).trim();
  if (!text || text.length>8*1024*1024) throw Error('请提供 8 MB 以内的路线');
  let rows, source;
  if (text.startsWith('<')) {
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if (doc.documentElement.localName!=='gpx'||doc.getElementsByTagNameNS('*','parsererror').length) throw Error('GPX 文件格式无效');
    const kind=['trkpt','rtept','wpt'].find(k=>doc.getElementsByTagNameNS('*',k).length);
    source={trkpt:'GPX 轨迹点',rtept:'GPX 路线点',wpt:'GPX 航点'}[kind];
    rows=Array.from(doc.getElementsByTagNameNS('*',kind||'wpt'),(e,i)=>point(e.getAttribute('lat'),e.getAttribute('lon'),
      Array.from(e.children).find(c=>c.localName==='name')?.textContent,i+1));
  } else if (/^[[{]/.test(text)) {
    const data=JSON.parse(text), list=Array.isArray(data)?data:data?.waypoints;
    if (!Array.isArray(list)) throw Error('JSON 中缺少 waypoints 数组');
    rows=list.map((p,i)=>point(p?.lat??p?.latitude??p?.[0],p?.lon??p?.lng??p?.longitude??p?.[1],p?.name,i+1));
    source='JSON';
  } else {
    source='坐标文本';rows=[];
    for (const [i,part] of text.split(/[\r\n;；]+/).entries()) {
      const row=part.trim().replace(/^\((.*)\)$/,'$1');
      if (!row || row.startsWith('#') || /^(lat(?:itude)?|纬度)[,，\s]+(lon(?:gitude)?|lng|经度)(?:[,，\s]+(?:name|名称|站名))?$/i.test(row)) continue;
      // Accept multiple coordinate pairs copied onto one line, including (lat, lon), (lat, lon).
      const grouped=[...row.matchAll(pairs)];
      if(grouped.length>1 && /^[\s,，()]*$/.test(row.replace(pairs,''))){
        for(const m of grouped)rows.push(point(m[1],m[2],'',i+1));continue;
      }
      const match=rowPattern.exec(row);
      if (!match) throw Error('第 '+(i+1)+' 行无法识别，请检查坐标');
      rows.push(point(match[1],match[2],match[3],i+1));
    }
  }
  if (!rows.length) throw Error('没有读到坐标点');
  return {rows,source};
}

export function replaceWaypoints(raw,rows) {
  if(rows.length<2) throw Error('Routing 路线至少需要 2 个点');
  const config=JSON.parse(raw.trim()||'{}');
  if (!config || typeof config!=='object'||Array.isArray(config)) throw Error('现有任务配置必须是 JSON 对象');
  config.waypoints=rows.map(({lat,lon})=>({lat,lon}));
  return JSON.stringify(config,null,2);
}

export function installWaypointImport(editor,{config=false,type}={}) {
  const launch=document.createElement('button');launch.type='button';launch.className='btn tiny';launch.textContent=config?'替换 waypoints…':'导入路线…';
  const anchor=editor.closest('label')||editor;anchor.after(launch);
  launch.onclick=()=>{
    if(config && type?.value!=='routing' && !/"waypoints"\s*:/.test(editor.value)) {
      launch.title='用于 Routing 或已有 waypoints 的任务配置';
      window.alert('请选择 Routing 任务或打开已有 waypoints 的配置');return;
    }
    const before=editor.value, dialog=document.createElement('dialog');
    dialog.className='waypoint-import';dialog.setAttribute('aria-label','导入路线');
    dialog.innerHTML='<h3>导入路线</h3><label>选择 GPX、TXT 或 JSON 文件<input type="file" accept=".gpx,.txt,.csv,.json,application/gpx+xml,text/plain"></label><label>或粘贴坐标<textarea rows="5" placeholder="纬度, 经度 · 每行一个点"></textarea></label><p role="status"></p><div><button type="button">取消</button><button type="button" class="btn primary" disabled>替换坐标</button></div>';
    const file=dialog.querySelector('input'),area=dialog.querySelector('textarea'),status=dialog.querySelector('p'),[cancel,apply]=dialog.querySelectorAll('button');
    let points=null,revision=0;
    function preview(text) {
      points=null;apply.disabled=true;
      try{
        const {rows,source}=importPoints(text);
        if(config)replaceWaypoints(before,rows);
        points=rows;apply.disabled=false;
        const fmt=p=>p.lat+', '+p.lon;
        status.textContent=source+' · '+rows.length+' 个点 · 首点 '+fmt(rows[0])+' → 末点 '+fmt(rows.at(-1));
      }catch(e){status.textContent=e.message;}
    }
    file.onchange=async()=>{const current=++revision,f=file.files[0];if(!f)return;points=null;apply.disabled=true;
      try{if(f.size>8*1024*1024)throw Error('文件超过 8 MB');const text=await f.text();if(current===revision){area.value='';preview(text);}}
      catch(e){if(current===revision)status.textContent=e.message;}};
    area.oninput=()=>{revision++;file.value='';preview(area.value);};
    cancel.onclick=()=>dialog.close();
    apply.onclick=()=>{if(!points)return;if(editor.value!==before){status.textContent='当前配置已修改，请重新打开导入';apply.disabled=true;return;}
      editor.value=config?replaceWaypoints(before,points):points.map(p=>[p.lat,p.lon,...(p.name?[p.name]:[])].join(',')).join('\n');
      editor.dispatchEvent(new Event('input',{bubbles:true}));editor.dispatchEvent(new Event('change',{bubbles:true}));dialog.close();};
    dialog.onclose=()=>{revision++;dialog.remove();launch.focus();};document.body.append(dialog);dialog.showModal();
  };
}
