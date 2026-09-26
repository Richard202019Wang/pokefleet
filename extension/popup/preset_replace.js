import {parseTargetReplacement,validateReplacement} from '../lib/preset_replace.js';
import {suggestPresetName,uniquePresetName} from '../lib/preset_replace_plan.js';
export function installPresetReplacement({send,refresh,taskLabel}) {
  const dialog=document.createElement('dialog');dialog.id='preset-replace-dialog';dialog.className='preset-replace-dialog';
  dialog.innerHTML=`<header><h2>批量修改预设</h2><button type="button" class="btn" data-close>关闭</button></header>
  <nav class="replace-steps" aria-label="修改步骤"><span>1 选择预设</span><span>2 选择任务</span><span>3 修改及命名</span><span>4 确认保存</span></nav>
  <div class="replace-body">
    <section data-step="1"><p>先勾选需要处理的整套预设，再选择其中的任务。</p>
      <div class="toolbar"><input id="replace-search" placeholder="搜索预设名称"><button class="btn" id="replace-all">全选搜索结果</button><button class="btn" id="replace-none">清空选择</button><span id="replace-count"></span></div>
      <div id="replace-groups" class="replace-entries"></div>
    </section>
    <section data-step="2" hidden><h3>选择这些预设中要修改的任务</h3><p id="replace-task-summary"></p><div id="replace-tasks" class="replace-entries"></div><p class="muted">只修改选中任务。没有该任务的预设会明确列为未处理；同一任务的全部筛选规则一起更换，包括未启用规则。</p></section>
    <section data-step="3" hidden>
      <fieldset><legend>保存方式</legend><select id="replace-mode"><option value="replace">替换原预设</option><option value="copy">另存为新方案（保留原预设）</option></select><p id="replace-mode-hint"></p></fieldset>
      <fieldset><legend><label><input id="replace-targets" type="checkbox" checked> 替换所选任务的所有目标</label></legend>
        <p>粘贴完整设置 JSON，或只填写目标编号和 boss key。保留每条规则的闪光、IV、抓捕等条件。</p>
        <textarea id="replace-target-json" rows="4" spellcheck="false" placeholder='{"target_boss_dex_ids":[889,796],"target_boss_keys":["889:2579-5","796:3141-8"]}'></textarea>
        <label><input id="replace-clear-targets" type="checkbox"> 明确清空目标（取消目标限制）</label>
      </fieldset>
      <fieldset><legend><label><input id="replace-coordinates" type="checkbox"> 替换所选任务的坐标</label></legend>
        <input id="replace-coordinate-text" placeholder="纬度, 经度，例如 40.758, -73.9855">
        <label>区域 <select id="replace-area"><option value="0">第 1 个区域</option><option value="all">所有区域</option><option value="1">第 2 个区域</option><option value="2">第 3 个区域</option><option value="3">第 4 个区域</option><option value="4">第 5 个区域</option></select></label>
        <p class="muted">保留各区域半径和标签；无对应区域的任务不会新增区域。</p>
      </fieldset>
      <fieldset><legend>按新地点命名</legend>
        <label>新地点简称 <input id="replace-location" placeholder="例如 ny；互动 日本 → 互动 ny"></label>
        <label>原地点文字（可选） <input id="replace-old-place" placeholder="例如 日本；用于处理互动日本这类无空格名称"></label>
        <p class="muted">地点简称由你填写。默认替换名称最后一段；每个新名称都可直接修改。另存时重名会自动加序号。</p>
        <div id="replace-names"></div>
      </fieldset>
    </section>
    <section data-step="4" hidden><h3 id="replace-preview-title"></h3><p>核对新名称及任务变更后保存。运行中的任务和已保存预约中的配置快照不变。</p><div id="replace-preview" aria-live="polite"></div></section>
  </div>
  <footer><span id="replace-status" role="status"></span><button class="btn" id="replace-undo">撤销上次保存</button><button class="btn" id="replace-back" hidden>上一步</button><button class="btn primary" id="replace-next">下一步：选择任务</button><button class="btn primary" id="replace-apply" hidden disabled>确认保存</button></footer>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),selected=new Set(),tasks=new Set(),names=new Map();let groups=[],preview=null,options=null,busy=false,step=1;
  const status=text=>{$('replace-status').textContent=text;};
  function invalidate(){preview=null;options=null;$('replace-preview').textContent='';$('replace-apply').disabled=true;}
  function showStep(n){step=n;dialog.querySelectorAll('[data-step]').forEach(s=>s.hidden=Number(s.dataset.step)!==n);dialog.querySelectorAll('.replace-steps span').forEach((s,i)=>s.toggleAttribute('data-current',i+1===n));$('replace-back').hidden=n===1;$('replace-next').hidden=n===4;$('replace-apply').hidden=n!==4;$('replace-undo').hidden=n!==1;$('replace-next').textContent=n===1?'下一步：选择任务':n===2?'下一步：修改及命名':'预览修改';dialog.querySelector('.replace-body').scrollTop=0;}
  const chosen=()=>groups.filter(g=>selected.has(g.key));
  const filtered=()=>{const q=$('replace-search').value.trim().toLowerCase();return groups.filter(g=>g.name.toLowerCase().includes(q));};
  function selectionChanged(){invalidate();renderTasks();renderNames();$('replace-count').textContent=`已选 ${selected.size} 个预设 / 共 ${groups.length} 个`;}
  function renderGroups(){
    $('replace-groups').textContent='';
    for(const g of filtered()){
      const label=document.createElement('label'),check=document.createElement('input'),text=document.createElement('span');check.type='checkbox';check.checked=selected.has(g.key);check.dataset.key=g.key;
      check.onchange=()=>{check.checked?selected.add(g.key):selected.delete(g.key);selectionChanged();};
      text.textContent=`${g.name} · ${g.scope==='role'?'共享角色':g.scope==='page'?'已保存预设':'当前配置'} · ${g.tasks.length} 个任务`;label.append(check,text);$('replace-groups').append(label);
    }
    $('replace-count').textContent=`已选 ${selected.size} 个预设 / 共 ${groups.length} 个`;
  }
  function renderTasks(){
    const selectedGroups=chosen(),available=[...new Set(selectedGroups.flatMap(g=>g.tasks))];
    for(const t of tasks)if(!available.includes(t))tasks.delete(t);
    $('replace-tasks').textContent='';$('replace-task-summary').textContent=`已选 ${selectedGroups.length} 个预设：${selectedGroups.map(g=>g.name).join('、')}`;
    for(const t of available){
      const label=document.createElement('label'),c=document.createElement('input'),text=document.createElement('span');c.type='checkbox';c.value=t;c.checked=tasks.has(t);c.onchange=()=>{c.checked?tasks.add(t):tasks.delete(t);invalidate();};
      text.textContent=`${taskLabel(t)}（${selectedGroups.filter(g=>g.tasks.includes(t)).length} / ${selectedGroups.length} 个预设包含此任务）`;label.append(c,text);$('replace-tasks').append(label);
    }
  }
  function renderNames(){
    names.clear();$('replace-names').textContent='';const copy=$('replace-mode').value==='copy',location=$('replace-location').value.trim(),old=$('replace-old-place').value.trim();
    const used={page:new Set(groups.filter(g=>g.scope==='page').map(g=>g.name.toLocaleLowerCase())),role:new Set(groups.filter(g=>g.scope==='role').map(g=>g.name.toLocaleLowerCase()))};
    $('replace-mode-hint').textContent=copy?'每个选中的预设另存一份完整方案，原预设保留。未选任务和账号分配一并复制。':'在原预设内修改所选任务，并使用下面的新名称。';
    for(const g of chosen()){
      let name=suggestPresetName(g.name,location,old,copy);if(!copy&&g.scope==='current')name=g.name;
      if(copy)name=uniquePresetName(name,used[g.scope==='role'?'role':'page']);names.set(g.key,name);
      const label=document.createElement('label'),text=document.createElement('span'),input=document.createElement('input');text.textContent=`${g.name} → `;input.value=name;input.maxLength=80;input.dataset.groupName=g.key;input.disabled=!copy&&g.scope==='current';input.oninput=()=>{names.set(g.key,input.value);invalidate();};label.append(text,input);$('replace-names').append(label);
    }
  }
  async function call(cmd,rest={}){const r=await send({cmd,...rest});if(!r.ok)throw Error(r.error||'操作失败');return r.data;}
  function readOptions(){
    const patch={};if($('replace-targets').checked){patch.clearTargets=$('replace-clear-targets').checked;patch.targets=parseTargetReplacement($('replace-target-json').value,patch.clearTargets);}
    if($('replace-coordinates').checked){const parts=$('replace-coordinate-text').value.trim().split(/[,，\s]+/);if(parts.length!==2||parts.some(v=>!v.trim()))throw Error('请输入一组纬度、经度');if(!$('replace-location').value.trim())throw Error('请填写新地点简称，例如 ny，用于给方案命名');patch.coordinates={lat:Number(parts[0]),lon:Number(parts[1]),area:$('replace-area').value==='all'?'all':Number($('replace-area').value)};}
    validateReplacement(patch);
    return {groupKeys:[...selected],taskTypes:[...tasks],patch,mode:$('replace-mode').value,location:$('replace-location').value.trim(),oldPlace:$('replace-old-place').value.trim(),names:Object.fromEntries(names)};
  }
  async function run(message,fn){if(busy)return;busy=true;status(message);dialog.setAttribute('aria-busy','true');const controls=[...dialog.querySelectorAll('button,input,textarea,select')],was=controls.map(c=>c.disabled);controls.forEach(c=>c.disabled=true);
    try{await fn();}catch(e){status(e.message);}finally{controls.forEach((c,i)=>c.disabled=was[i]);busy=false;dialog.removeAttribute('aria-busy');$('replace-apply').disabled=!preview?.rows.some(r=>r.actionable);}
  }
  async function load(){const data=await call('listPresetReplacementGroups');groups=data.groups;for(const k of selected)if(!groups.some(g=>g.key===k))selected.delete(k);renderGroups();renderTasks();renderNames();}
  $('replace-search').oninput=renderGroups;
  $('replace-all').onclick=()=>{filtered().forEach(g=>selected.add(g.key));renderGroups();selectionChanged();};
  $('replace-none').onclick=()=>{selected.clear();renderGroups();selectionChanged();};
  for(const id of ['replace-targets','replace-clear-targets','replace-target-json','replace-coordinates','replace-coordinate-text','replace-area'])$(id).addEventListener('input',invalidate);
  for(const id of ['replace-mode','replace-location','replace-old-place'])$(id).addEventListener('input',()=>{invalidate();renderNames();});
  $('replace-back').onclick=()=>{invalidate();showStep(step-1);status('可调整选择后重新预览。');};
  $('replace-next').onclick=()=>run('正在核对…',async()=>{
    if(step===1){if(!selected.size)throw Error('请先勾选预设');renderTasks();showStep(2);status('选择要修改的任务。');return;}
    if(step===2){if(!tasks.size)throw Error('请选择对应任务');showStep(3);status('选择保存方式，填写修改内容及新名称。');return;}
    invalidate();options=readOptions();preview=await call('previewGroupedPresetReplacement',options);const root=$('replace-preview');root.textContent='';
    for(const row of preview.rows){const detail=document.createElement('details'),summary=document.createElement('summary');summary.textContent=`${row.oldName} → ${row.name}：${row.actionable?(preview.mode==='copy'?'另存新方案':'替换原预设'):'未处理 / 无需修改'}`;detail.open=true;detail.append(summary);
      if(row.missing.length){const p=document.createElement('p');p.textContent='未包含任务：'+row.missing.map(taskLabel).join('、');detail.append(p);}
      for(const t of row.tasks){const p=document.createElement('p');p.textContent=`${taskLabel(t.taskType)} · ${t.name}：${t.changes.length} 处修改`;detail.append(p);for(const c of t.changes){const line=document.createElement('p');line.textContent=`${c.path}：${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`;detail.append(line);}}
      root.append(detail);
    }
    $('replace-preview-title').textContent=preview.mode==='copy'?'确认另存为新方案':'确认替换原预设';$('replace-apply').textContent=preview.mode==='copy'?'确认另存':'确认替换';showStep(4);status(`将处理 ${preview.rows.filter(r=>r.actionable).length} 个预设；未处理 ${preview.rows.filter(r=>!r.actionable).length} 个。`);
  });
  $('replace-apply').onclick=()=>run('正在保存方案…',async()=>{if(!preview)throw Error('请先预览');const r=await call('applyGroupedPresetReplacement',{options,preview});invalidate();await load();await refresh();showStep(1);status(`完成：替换 ${r.changed} 个，另存 ${r.created} 个，未处理 ${r.skipped} 个。${r.names?.length?'名称：'+r.names.join('、'):''}`);});
  $('replace-undo').onclick=()=>run('正在撤销上次保存…',async()=>{const r=await call('undoPresetReplacement');invalidate();await load();await refresh();status(`已撤销 ${r.restored} 项保存（新副本已移除，原预设已恢复）。`);});
  dialog.querySelector('[data-close]').onclick=()=>{if(!busy)dialog.close();};dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  document.getElementById('btn-preset-replace').onclick=()=>{dialog.showModal();showStep(1);run('正在读取预设…',async()=>{invalidate();await load();status('先选预设，再选任务。');});};
}
