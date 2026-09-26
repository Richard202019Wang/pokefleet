import {parseTargetReplacement,validateReplacement} from '../lib/preset_replace.js';
export function installPresetReplacement({send,refresh,taskLabel}) {
  const dialog=document.createElement('dialog');dialog.id='preset-replace-dialog';dialog.className='preset-replace-dialog';
  dialog.innerHTML=`<header><h2>批量快速替换</h2><button type="button" class="btn" data-close>关闭</button></header>
  <div class="replace-body">
    <p>跨配置页选择预设。替换全部筛选规则中的目标，包括未启用规则；保留各自的闪光、IV、队伍和其他条件。已运行任务及已保存的预约快照不变。</p>
    <div class="toolbar"><input id="replace-search" placeholder="搜索配置页、预设名称或任务"><button class="btn" id="replace-all">勾选搜索结果</button><button class="btn" id="replace-none">清空选择</button><span id="replace-count"></span></div>
    <div id="replace-entries" class="replace-entries"></div>
    <fieldset><legend><label><input id="replace-targets" type="checkbox" checked> 替换所有目标</label></legend>
      <p>可直接粘贴你提供的完整设置 JSON，自动提取顶层和所有 filters 的目标并去重；也可只填写下面两组数组。所有选中规则都会换成这同一组目标。</p>
      <textarea id="replace-target-json" rows="5" spellcheck="false" placeholder='{"target_boss_dex_ids":[889,796],"target_boss_keys":["889:2579-5","796:3141-8"]}'></textarea>
      <label><input id="replace-clear-targets" type="checkbox"> 明确清空目标（取消目标限制）</label>
      <p class="muted">仅提供编号时清空旧形态 key，表示按编号匹配所有形态；不修改团体战等级筛选。</p>
    </fieldset>
    <fieldset><legend><label><input id="replace-coordinates" type="checkbox"> 替换坐标</label></legend>
      <input id="replace-coordinate-text" placeholder="纬度, 经度，例如 35.701536, 139.767525">
      <label>区域 <select id="replace-area"><option value="0">第 1 个区域</option><option value="all">所有区域</option><option value="1">第 2 个区域</option><option value="2">第 3 个区域</option><option value="3">第 4 个区域</option><option value="4">第 5 个区域</option></select></label>
      <p class="muted">保留区域名称及半径；无对应区域的配置不会新增区域。直接存储的中心坐标也会替换。</p>
    </fieldset>
    <div id="replace-preview" aria-live="polite"></div>
  </div>
  <footer><span id="replace-status" role="status"></span><button class="btn" id="replace-undo">撤销上次替换</button><button class="btn" id="replace-preview-btn">预览修改</button><button class="btn primary" id="replace-apply" disabled>应用替换</button></footer>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),selected=new Set();let entries=[],preview=null,patch=null,busy=false;
  const status=text=>{$('replace-status').textContent=text;};
  function invalidate(){preview=null;patch=null;$('replace-apply').disabled=true;$('replace-preview').textContent='';}
  function filtered(){const q=$('replace-search').value.trim().toLowerCase();return entries.filter(e=>`${e.pageName} ${e.name} ${taskLabel(e.taskType)}`.toLowerCase().includes(q));}
  function render(){
    $('replace-entries').textContent='';let page='';
    for(const e of filtered()){
      if(page!==e.pageName){page=e.pageName;const h=document.createElement('strong');h.textContent=page;$('replace-entries').append(h);}
      const label=document.createElement('label'),check=document.createElement('input'),text=document.createElement('span');check.type='checkbox';check.checked=selected.has(e.key);check.dataset.key=e.key;
      check.addEventListener('change',()=>{check.checked?selected.add(e.key):selected.delete(e.key);invalidate();count();});
      text.textContent=`${e.name} · ${taskLabel(e.taskType)}${!e.hasTargets&&!e.hasCoordinates?'（无可替换字段）':''}`;label.append(check,text);$('replace-entries').append(label);
    } count();
  }
  function count(){$('replace-count').textContent=`已选 ${selected.size} / 共 ${entries.length} 项`;}
  async function call(cmd,rest={}){const r=await send({cmd,...rest});if(!r.ok)throw Error(r.error||'操作失败');return r.data;}
  function readPatch(){
    const p={};if($('replace-targets').checked){p.clearTargets=$('replace-clear-targets').checked;p.targets=parseTargetReplacement($('replace-target-json').value,p.clearTargets);}
    if($('replace-coordinates').checked){const parts=$('replace-coordinate-text').value.trim().split(/[,，\s]+/);if(parts.length!==2||parts.some(v=>!v.trim()))throw Error('请输入一组纬度、经度');p.coordinates={lat:Number(parts[0]),lon:Number(parts[1]),area:$('replace-area').value==='all'?'all':Number($('replace-area').value)};}
    validateReplacement(p);return p;
  }
  async function run(message,fn){if(busy)return;busy=true;status(message);dialog.setAttribute('aria-busy','true');
    const controls=[...dialog.querySelectorAll('button,input,textarea,select')],was=controls.map(c=>c.disabled);controls.forEach(c=>c.disabled=true);
    try{await fn();}catch(e){status(e.message);}finally{controls.forEach((c,i)=>c.disabled=was[i]);busy=false;dialog.removeAttribute('aria-busy');$('replace-apply').disabled=!preview?.some(r=>r.changes.length);}
  }
  async function load(){const data=await call('listPresetReplacementEntries');entries=data.entries;selected.forEach(k=>{if(!entries.some(e=>e.key===k))selected.delete(k);});render();$('replace-undo').dataset.available=String(data.canUndo);}
  $('replace-search').addEventListener('input',render);
  $('replace-all').onclick=()=>{filtered().forEach(e=>selected.add(e.key));invalidate();render();};
  $('replace-none').onclick=()=>{selected.clear();invalidate();render();};
  for(const id of ['replace-targets','replace-clear-targets','replace-target-json','replace-coordinates','replace-coordinate-text','replace-area'])$(id).addEventListener('input',invalidate);
  $('replace-preview-btn').onclick=()=>run('正在核对所选预设…',async()=>{
    invalidate();patch=readPatch();preview=await call('previewPresetReplacement',{keys:[...selected],patch});
    const root=$('replace-preview');root.textContent='';for(const row of preview){const detail=document.createElement('details'),summary=document.createElement('summary');summary.textContent=`${row.pageName} / ${row.name}：${row.changes.length?row.changes.length+' 处修改':'无需修改（无匹配字段或值相同）'}`;detail.append(summary);
      for(const c of row.changes){const p=document.createElement('p');p.textContent=`${c.path}：${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`;detail.append(p);}root.append(detail);
    }status(`预览完成：${preview.filter(r=>r.changes.length).length} 项将修改，${preview.filter(r=>!r.changes.length).length} 项无需修改`);
  });
  $('replace-apply').onclick=()=>run('正在保存选中预设…',async()=>{
    if(!preview)throw Error('请先预览');const r=await call('applyPresetReplacement',{preview,patch});invalidate();await load();await refresh();status(`已保存 ${r.changed} 项；${r.unchanged} 项无需修改。可撤销上次替换。`);
  });
  $('replace-undo').onclick=()=>run('正在撤销上次替换…',async()=>{const r=await call('undoPresetReplacement');invalidate();await load();await refresh();status(`已恢复 ${r.restored} 项。`);});
  dialog.querySelector('[data-close]').onclick=()=>{if(!busy)dialog.close();};dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  document.getElementById('btn-preset-replace').onclick=()=>{dialog.showModal();run('正在读取所有配置页…',async()=>{invalidate();await load();status('勾选需要修改的预设，再预览。');});};
}
