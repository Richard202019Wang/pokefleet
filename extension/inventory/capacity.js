import {highlightJsonError, reviewBundle} from '../ui/preset_import.js';
import {accountSearchKey} from '../lib/account_search.js';
import {smartCandyControls} from './smart-candy-controls.js';
import { createPagination } from "../ui/pagination.js";
import { capacityCandidates, capacityHealth } from '../lib/inventory_capacity.js';
import { normalizeCandyConfig, CANDY_RULES } from '../lib/fleet_candy.js';

export function installCapacity({ getAccounts, refresh, send, showAccount, getThresholds = () => ({ pokemon:95, item:95 }), setThresholds = () => {} }) {
  const $=id=>document.getElementById(id), selected=new Set(); let config=normalizeCandyConfig(), page=1, lastActive=false;
  const host=$('view-capacity');
  host.innerHTML='<div class="capacity-header"><h2>容量整理</h2><p class="muted">按占用率筛选账号，选择清理预设或喂糖果规则后单独执行。每号派发前重查实时容量。</p></div><div class="panel capacity-filters"><label><input id="capacity-full" type="checkbox" checked>道具已满</label><label><input id="capacity-percent-on" type="checkbox" checked>使用率达到 <input id="capacity-percent" type="number" min="1" max="100" value="95"> %</label><input id="capacity-query" type="search" placeholder="搜索账号"><button id="capacity-refresh" class="ghost">刷新在线账号</button></div><div class="capacity-selection"><span id="capacity-count"></span><button id="capacity-select" class="ghost">选择全部匹配</button><button id="capacity-clear" class="ghost">清空选择</button></div><div class="capacity-pager warehouse-result-nav"><button id="capacity-prev" class="ghost">上一页</button><span id="capacity-page"></span><button id="capacity-next" class="ghost">下一页</button></div><div class="capacity-table-wrap"><table class="capacity-table"><thead><tr><th>选择</th><th>账号</th><th>道具占用</th><th>普通 / XL 糖果</th><th>快照时间</th></tr></thead><tbody id="capacity-rows"></tbody></table></div><section class="panel capacity-rules"><h3>喂糖果规则</h3><label>Candy 执行方式<input id="capacity-candy-concurrency" type="number" min="1" step="1" value="1"></label><p id="capacity-rule-source" class="muted"></p><div class="capacity-rule-grid"><label>目标选择<select id="capacity-strategy"><option value="priority">仅固定名单</option><option value="priority_weighted">固定名单优先，其余按权重</option><option value="weighted">按权重随机</option><option value="highest">最高权重优先</option><option value="smart">极巨输出 · 智能分配彩色糖果</option></select></label><label>优先图鉴编号<input id="capacity-preferred" placeholder="例如 150,384"></label><label>排除图鉴编号<input id="capacity-excluded"></label><label>最低 IV<input id="capacity-iv" type="number" min="0" max="100" value="0"></label><label><input id="capacity-capped" type="checkbox" checked>排除糖果已达上限的种类</label></div><div id="capacity-types" class="capacity-rule-grid"></div><section><h4>候选权重与高级设置</h4><div id="capacity-weights" class="capacity-rule-grid"></div><div class="capacity-rule-grid"><label>GL 排名前<input id="capacity-gl" type="number" min="1" max="4096"></label><label>UL 排名前<input id="capacity-ul" type="number" min="1" max="4096"></label></div></section></section><p id="capacity-message" role="status"></p><div class="capacity-actions"><button id="capacity-review">预览选中账号并确认</button><button id="capacity-stop" class="danger" hidden>停止容量整理</button></div><section class="panel"><h3>本次整理结果</h3><p id="capacity-state" class="muted">尚未启动</p><div id="capacity-results"></div></section>';
  const modes = document.createElement('div'); modes.className='panel capacity-filters';
  modes.innerHTML='<label>容量类型<select id="capacity-kind"><option value="item">道具背包</option><option value="pokemon">精灵仓库</option></select></label><label>执行操作<select id="capacity-action"><option value="candy">使用 Rare Candy</option><option value="cleanup">按预设清理背包</option></select></label>';
  host.querySelector('.capacity-header').after(modes);
  const batching=document.createElement('section');batching.className='panel capacity-filters';
  batching.innerHTML='<label>每批登录账号 <input id="capacity-batch" type="number" min="1" max="100" step="1" value="5"></label><label id="capacity-tether-label" hidden><input id="capacity-tether" type="checkbox">车头模式</label><span id="capacity-batch-note" class="muted"></span><p class="muted">启动时先停止任务、解除跟随并退出非保留账号；确认清场后才上号。每批人数受剩余在线名额限制。</p>';
  modes.after(batching);
  const cleanup = document.createElement('section'); cleanup.className='panel capacity-cleanup'; cleanup.hidden=true;
  cleanup.innerHTML='<h3>清理预设</h3><div class="capacity-rule-grid"><label>预设配置页<select id="cleanup-page"><option value="">当前预设库</option></select></label><label>清理任务预设<select id="cleanup-preset"><option value="">请选择预设</option></select></label><label>每号时间上限（分钟）<input id="cleanup-timeout" type="number" min="1" max="120" value="10"></label></div><p class="muted">只执行选中预设的清理任务；完成即收队。达到时间上限会停止任务并标记待核对。</p><section><h4>导入清理预设 JSON</h4><textarea id="cleanup-json" placeholder="粘贴 LPM 导出的预设或 Bundle JSON"></textarea><div class="capacity-actions"><input id="cleanup-file" type="file" accept=".json,application/json"><button id="cleanup-import" class="ghost">检查并导入预设</button></div></section><button id="cleanup-reload" class="ghost">刷新预设列表</button>';
  host.querySelector('.capacity-rules').before(cleanup);
  let presetList=[], presetPages=[], cleanupDefaults={}, catalogSequence=0, activeCommand='inventoryCandyCapacity';
  const kind=()=>$('capacity-kind').value, isCleanup=()=>$('capacity-action').value==='cleanup';
  const command=()=>isCleanup()?'inventoryCleanup':'inventoryCandyCapacity';
  function renderCleanupPresets(preferred=$('cleanup-preset').value) {
    const page=presetPages.find(p=>p.id===$('cleanup-page').value);
    const choices=($('cleanup-page').value ? page?.presets??[] : presetList).filter(p=>p.taskType===(kind()==='pokemon'?'box_cleanup':'item_cleanup'));
    $('cleanup-preset').replaceChildren(new Option('请选择清理预设',''));
    for(const p of choices)$('cleanup-preset').append(new Option(p.name,p.id));
    if(preferred){if(!choices.some(p=>p.id===preferred))$('cleanup-preset').append(new Option('预设已删除，请重新选择',preferred));$('cleanup-preset').value=preferred;}
  }
  async function loadCatalog(useDefaults=false) {
    const seq=++catalogSequence;
    const results=await Promise.all([send({cmd:'listPresets'}),send({cmd:'listPresetPages'}),send({cmd:'inventoryCleanupDefaults'})]);
    if(seq!==catalogSequence)return;
    for(const r of results)if(!r.ok)throw Error(r.error);
    [presetList,presetPages,cleanupDefaults]=results.map(r=>r.data);
    const desired=useDefaults?cleanupDefaults[kind()]?.presetPageId??'':$('cleanup-page').value;
    $('cleanup-page').replaceChildren(new Option('当前预设库',''));
    for(const p of presetPages)$('cleanup-page').append(new Option(p.name,p.id));
    if(desired&&!presetPages.some(p=>p.id===desired))$('cleanup-page').append(new Option('配置页已删除，请重新选择',desired));
    $('cleanup-page').value=desired;
    renderCleanupPresets(useDefaults?cleanupDefaults[kind()]?.presetId??'':$('cleanup-preset').value);
    if(useDefaults){$('cleanup-timeout').value=cleanupDefaults[kind()]?.timeoutMinutes??10;if(isCleanup()){$('capacity-batch').value=cleanupDefaults[kind()]?.batchSize??5;$('capacity-tether').checked=cleanupDefaults[kind()]?.tether===true;}}
  }
  function renderMode() {
    $('capacity-tether-label').hidden=!isCleanup();
    $('capacity-batch-note').textContent=isCleanup()?'可选择车头编队；每个账号分别复查清理结果。':'批量登录，每号独立选精灵和使用糖果，不使用车头。';
    cleanup.hidden=!isCleanup(); host.querySelector('.capacity-rules').hidden=isCleanup();
    $('capacity-full').parentElement.lastChild.textContent=kind()==='pokemon'?'精灵已满':'道具已满';
    host.querySelectorAll('thead th')[2].textContent=kind()==='pokemon'?'精灵占用':'道具占用';
    $('capacity-percent').value=getThresholds()[kind()];
  }
  for(const [key,title] of [['regular','普通 Rare Candy'],['xl','XL Rare Candy']]){
    const box=document.createElement('fieldset');box.innerHTML=`<legend>${title}</legend><label><input id="capacity-${key}-enabled" type="checkbox">启用</label><label>使用方式<select id="capacity-${key}-mode"><option value="fixed">固定数量</option><option value="percent">可用余额百分比</option><option value="excess">使用超出保留量的部分</option><option value="all">全部使用（仍受整批预算限制）</option></select></label>`;
    for(const [field,label] of [['amount','数量 / 百分比'],['reserve','每号保留'],['accountCap','每号最多使用'],['budget','每批总预算（所有账号共用）']]){
      const l=document.createElement('label');l.textContent=label;const input=document.createElement('input');input.type='number';input.min='0';input.max='1000000';input.id=`capacity-${key}-${field}`;l.append(input);box.append(l);
    }$('capacity-types').append(box);
  }
  for(const [key,label] of CANDY_RULES){const l=document.createElement('label');l.textContent=label;const input=document.createElement('input');input.id=`capacity-weight-${key}`;input.type='number';input.min='0';input.max='10000';l.append(input);$('capacity-weights').append(l);}
  const message=text=>$('capacity-message').textContent=text;
  const filters=()=>({kind:kind(),full:$('capacity-full').checked,thresholdEnabled:$('capacity-percent-on').checked,threshold:Number($('capacity-percent').value)});
  let candidateCache,warningCache;
  function eligibleRows(){
    const accounts=getAccounts(),config=filters(),key=JSON.stringify(config),minute=Math.floor(Date.now()/60000);
    if(candidateCache?.accounts!==accounts||candidateCache.key!==key||candidateCache.minute!==minute){
      candidateCache={accounts,key,minute,rows:capacityCandidates(accounts,config)};
    }
    return candidateCache.rows;
  }
  const candidates=()=>{const q=accountSearchKey($('capacity-query').value);return eligibleRows().filter(a=>!q||[a.label,a.gameAccount,a.credentialId].some(v=>accountSearchKey(v).includes(q)));};
  function updateWarning(){
    const accounts=getAccounts(),threshold=getThresholds().pokemon;
    if(warningCache?.accounts===accounts&&warningCache.threshold===threshold)return;
    const count=accounts.reduce((n,a)=>n+Number((capacityHealth(a).pokemonPercent??-1)>=threshold),0);
    warningCache={accounts,threshold};$('capacity-warning').hidden=!count;
    $('capacity-warning-text').textContent=`${count} 个账号精灵占用 ≥ ${threshold}% · 筛选并清理。以最后一次快照为准。`;
  }
  const capacityPager=createPagination({label:'容量整理分页',idPrefix:'capacity',onPage:next=>{page=next;render();}});
  host.querySelector('.capacity-pager').replaceChildren(capacityPager);
  const render=()=>{try{
    if(document.activeElement!==$('capacity-percent'))$('capacity-percent').value=getThresholds()[kind()];
    updateWarning();
    if(host.hidden)return;
    const rows=candidates(),outside=selected.size-rows.reduce((n,r)=>n+Number(selected.has(String(r.credentialId))),0);
    page=Math.max(1,Math.min(page,Math.ceil(rows.length/50)||1));$('capacity-count').textContent=`${rows.length} 个匹配 · 已选 ${selected.size} 个${outside?' · 当前结果外 '+outside+' 个':''}`;
    capacityPager.update({page,pages:Math.ceil(rows.length/50)||1,total:rows.length});
    $('capacity-rows').replaceChildren();for(const row of rows.slice((page-1)*50,page*50)){
      const tr=document.createElement('tr'),choose=document.createElement('td'),check=document.createElement('input');check.type='checkbox';check.checked=selected.has(String(row.credentialId));check.setAttribute('aria-label',`选择 ${row.label || row.credentialId}`);check.onchange=()=>{check.checked?selected.add(String(row.credentialId)):selected.delete(String(row.credentialId));render();};choose.append(check);tr.append(choose);
      tr.dataset.pfCid=row.credentialId;
      const name=document.createElement('td'),button=document.createElement('button');button.className='ghost';button.textContent=row.label||row.gameAccount||`CID ${row.credentialId}`;button.onclick=()=>showAccount(row.credentialId,1);if(globalThis.pfDesktopArtwork)name.append(globalThis.pfDesktopArtwork.avatar(row.credentialId,'capacity-avatar'));name.append(button);tr.dataset.cid=row.credentialId;tr.append(name);
      for(const text of [`${kind()==='pokemon'?row.pokemonCount:row.itemCount}/${kind()==='pokemon'?row.maxPokemonStorage:row.maxItemStorage} · ${row.capacity[kind()+'Percent'].toFixed(1)}%`,`${row.rareCandy??0} / ${row.rareCandyXl??0}`,`${new Date((kind()==='item'?row.capacityUpdatedAt:null)??row.capturedAt).toLocaleString()}${(kind()==='item'?row.capacity.itemStale:row.capacity.stale)?' · 数据较旧，执行前重查':''}`]){const td=document.createElement('td');td.textContent=text;if(globalThis.pfDesktop&&tr.children.length===2){const meter=document.createElement('progress');meter.max=100;meter.value=Math.min(100,row.capacity[kind()+'Percent']);meter.setAttribute('aria-label','容量占用');td.append(meter);td.dataset.severity=row.capacity[kind()+'Percent']>=95?'full':'near';}tr.append(td);}$('capacity-rows').append(tr);
    }
  }catch(error){message(error.message);}};
  const smartControls=smartCandyControls(host.querySelector('.capacity-rules'),{prefix:'capacity-smart'});const showSmart=()=>{smartControls.root.hidden=$('capacity-strategy').value!=='smart';};$('capacity-strategy').addEventListener('change',showSmart);
  const applyConfig=value=>{config=normalizeCandyConfig(value);$('capacity-candy-concurrency').value=config.concurrency;smartControls.set(config.smart);$('capacity-strategy').value=config.strategy;showSmart();$('capacity-preferred').value=config.preferred.join(',');$('capacity-excluded').value=config.excluded.join(',');$('capacity-iv').value=config.minIv;$('capacity-gl').value=config.glRank;$('capacity-ul').value=config.ulRank;$('capacity-capped').checked=config.excludeCapped;
    for(const type of ['regular','xl'])for(const key of ['enabled','mode','amount','reserve','accountCap','budget']){const el=$(`capacity-${type}-${key}`);key==='enabled'?el.checked=config[type][key]:el.value=config[type][key];}for(const [key] of CANDY_RULES)$(`capacity-weight-${key}`).value=config.weights[key];};
  const collect=()=>({...config,concurrency:Number($('capacity-candy-concurrency').value),smart:smartControls.read(),strategy:$('capacity-strategy').value,preferred:$('capacity-preferred').value,excluded:$('capacity-excluded').value,minIv:Number($('capacity-iv').value),glRank:Number($('capacity-gl').value),ulRank:Number($('capacity-ul').value),excludeCapped:$('capacity-capped').checked,
    weights:Object.fromEntries(CANDY_RULES.map(([key])=>[key,Number($(`capacity-weight-${key}`).value)])),
    ...Object.fromEntries(['regular','xl'].map(type=>[type,Object.fromEntries(['enabled','mode','amount','reserve','accountCap','budget'].map(key=>[key,key==='enabled'?$(`capacity-${type}-${key}`).checked:key==='mode'?$(`capacity-${type}-${key}`).value:Number($(`capacity-${type}-${key}`).value)]))]))});
  for(const id of ['capacity-full','capacity-percent-on','capacity-percent','capacity-query'])$(id).oninput=()=>{page=1;render();};
  $('capacity-select').onclick=()=>{for(const a of candidates())selected.add(String(a.credentialId));render();};$('capacity-clear').onclick=()=>{selected.clear();render();};$('capacity-refresh').onclick=async()=>{const button=$('capacity-refresh');button.disabled=true;try{const r=await send({cmd:'captureOnlineInventory'});message(r.ok?`已排队刷新 ${r.data.queued} 个在线账号；离线账号保留旧快照，采集期间请保持在线。`:r.error);await refresh();render();}finally{button.disabled=false;}};
  $('capacity-warning').onclick=()=>render.open('pokemon');
  $('capacity-review').onclick=async()=>{try{
    $('capacity-review').disabled=true;message('正在检查候选名单…');
    const cmd=command(), cleaning=isCleanup();
    const eligible=new Set(eligibleRows().map(a=>String(a.credentialId)));
    const ids=[...selected].filter(id=>eligible.has(id)),excluded=selected.size-ids.length;
    if(!ids.length)throw Error('已选账号中没有符合当前容量条件的账号');
    const response=await send({cmd:cmd+'Preview',ids,filters:filters(),batchSize:Number($('capacity-batch').value),tether:isCleanup()&&$('capacity-tether').checked,config:collect(),presetId:$('cleanup-preset').value,presetPageId:$('cleanup-page').value,timeoutMinutes:Number($('cleanup-timeout').value)});if(!response.ok)throw Error(response.error);
    const p=response.data,dialog=document.createElement('dialog');dialog.className='capacity-confirm';
    const title=document.createElement('h2');title.textContent=`确认对 ${p.ids.length} 个账号${cleaning?(kind()==='pokemon'?'清理精灵':'清理背包'):'喂糖果'}`;
    const summary=document.createElement('p');summary.textContent=cleaning?`预设「${p.presetName}」。将按该预设${kind()==='pokemon'?'转移精灵':'丢弃道具'}；每号最多 ${p.timeoutMinutes} 分钟。每批 ${p.batchSize} 个账号，${p.tether?'车头编队':'独立处理'}。只处理下方确认名单。`:[`将实际上号并消耗糖果。按当前规则选择精灵，每批 ${p.batchSize} 个账号，不使用车头。`,...['regular','xl'].filter(t=>p.config[t].enabled).map(t=>`${t==='regular'?'普通':'XL'}：每号最多 ${p.config[t].accountCap}，保留 ${p.config[t].reserve}`)].join(' ');
    if(excluded)summary.textContent+='；另有 '+excluded+' 个勾选账号未达到容量条件，已保留勾选。';
    const list=document.createElement('div');list.className='capacity-confirm-list';for(const account of p.accounts){const row=document.createElement('p');row.textContent=`${account.label||account.id} · 占用 ${account.usage.toFixed(1)}%${cleaning?'':` · 糖果 ${account.rareCandy??0} / XL ${account.rareCandyXl??0}`}`;list.append(row);}
    const actions=document.createElement('div'),cancel=document.createElement('button'),confirm=document.createElement('button');actions.className='capacity-actions';cancel.textContent='取消';confirm.textContent='确认启动';cancel.className='ghost';actions.append(cancel,confirm);if(cleaning){const detail=document.createElement('details'),label=document.createElement('summary'),pre=document.createElement('pre');label.textContent='查看本次清理配置';pre.textContent=JSON.stringify(p.config,null,2);detail.append(label,pre);list.prepend(detail);}const startup=document.createElement('p');startup.textContent='启动前将停止并退出所有非保留账号，清场失败则不登录新账号。';dialog.append(title,summary,startup,list,actions);document.body.append(dialog);dialog.showModal();
    const close=()=>{dialog.close();dialog.remove();};cancel.onclick=close;dialog.oncancel=e=>{e.preventDefault();close();};confirm.onclick=async()=>{confirm.disabled=true;try{const r=await send({cmd:cmd+'Start',token:p.token});if(!r.ok)throw Error(r.error);activeCommand=cmd;close();message('容量整理已启动；只处理确认名单。');await status();}catch(e){message(e.message);close();}};
    message('请检查名单和规则后确认。');
  }catch(e){message(e.message);}finally{$('capacity-review').disabled=false;}};
  $('capacity-stop').onclick=async()=>{const r=await send({cmd:activeCommand+'Stop'});message(r.ok?'已请求停止并收队':r.error);};
  let resultPage=1, known, timer=null, reading=false, rerun=false, viewEpoch=0;
  const visible=()=>!host.hidden&&!document.hidden;
  const resultPager=createPagination({label:'容量整理记录分页',onPage:n=>{resultPage=n;known=undefined;void status();}});
  resultPager.classList.add('warehouse-result-nav');
  $('capacity-results').before(resultPager);
  function resultText(item,label){
    const reason=item.reason||(item.actions??[]).map(a=>`${a.itemId===1302?'XL':'普通'} ${a.count} 个 → ${a.name||'#'+a.speciesId} · ${a.state}${a.reason?'：'+a.reason:''}`).join('，');
    return `${label||item.id} · ${{success:'成功',failed:'失败',running:'清理中',skipped:'跳过',unknown:'结果未知，需核对',rejected:'服务端拒绝',preview:'预览'}[item.state]||item.state} · ${reason}`;
  }
  async function status(){
    if(!visible())return;
    if(reading){rerun=true;return;}
    clearTimeout(timer);reading=true;
    const epoch=viewEpoch, requested=command(), requestedPage=resultPage;
    try{
      const r=await send({cmd:'inventoryCapacityStatusPage',command:requested,page:requestedPage,known});
      if(!visible()||epoch!==viewEpoch||requested!==command()||requestedPage!==resultPage)return;
      if(!r.ok)throw Error(r.error);
      const s=r.data;if(s.unchanged)return;
      known=s.revision;resultPage=s.page;
      if(s.active)activeCommand=s.command;
      $('capacity-stop').hidden=!s.active;$('capacity-review').disabled=s.active;
      $('capacity-state').textContent=s.total?`${s.message} · 已处理 ${s.processed}/${s.total}`:'尚未启动';
      const names=new Map(getAccounts().map(a=>[Number(a.credentialId),a.label]));
      const box=$('capacity-results');
      for(const [i,item] of s.results.entries()){
        const row=box.children[i]??document.createElement('div'), text=resultText(item,names.get(item.id)),cls='capacity-result '+item.state;
        if(row.className!==cls)row.className=cls;
        if(row.textContent!==text)row.textContent=text;
        if(!row.parentNode)box.append(row);
      }
      while(box.children.length>s.results.length)box.lastChild.remove();
      resultPager.hidden=s.pages<=1;resultPager.update({page:s.page,pages:s.pages,total:s.resultCount});
      const finished=lastActive&&!s.active;lastActive=s.active;
      if(finished){await refresh();if(visible())render();}
    }catch(error){if(visible())message(error.message);}
    finally{
      reading=false;clearTimeout(timer);
      if(visible())timer=setTimeout(()=>void status(),rerun?0:5000);
      rerun=false;
    }
  }
  function visibility(){
    viewEpoch++;clearTimeout(timer);timer=null;
    if(visible()){openDefaults();known=undefined;render();void status();}
  }
  new MutationObserver(visibility).observe(host,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',visibility);
  $('capacity-kind').onchange=()=>{selected.clear();page=1;$('capacity-action').replaceChildren(...(kind()==='pokemon'?[new Option('按预设清理精灵','cleanup')]:[new Option('使用 Rare Candy','candy'),new Option('按预设清理背包','cleanup')]));renderMode();render();if(visible())void loadCatalog(true).catch(e=>message(e.message));};
  $('capacity-action').onchange=()=>{renderMode();void status();};
  $('capacity-percent').onchange=()=>{try{setThresholds({[kind()]:$('capacity-percent').value});message('容量阈值已保存');}catch(e){message(e.message);}};
  $('cleanup-page').onchange=()=>renderCleanupPresets('');
  $('cleanup-reload').onclick=()=>loadCatalog().catch(e=>message(e.message));
  $('cleanup-file').onchange=async()=>{try{const file=$('cleanup-file').files[0];if(file)$('cleanup-json').value=await file.text();}catch(e){message(e.message);}};
  $('cleanup-import').onclick=async()=>{
    const field=$('cleanup-json'), button=$('cleanup-import');
    let json;
    try {json=JSON.parse(field.value);} catch(error){message(highlightJsonError(field,error));return;}
    button.disabled=true;
    try {
      const result=await reviewBundle({send,field,json});
      if (!result) {message('已取消，预设未修改');return;}
      if (!result.imported) {message('没有可导入的有效预设');return;}
      $('cleanup-page').value='';await loadCatalog();renderCleanupPresets('');
      message(`已导入 ${result.imported} 项预设，请选择对应清理任务。`);
    } catch(error){message(error.message);}
    finally {button.disabled=false;}
  };
  render.open=type=>{$('capacity-kind').value=type;$('capacity-kind').dispatchEvent(new Event('change'));document.querySelector('[data-view="capacity"]').click();};
  renderMode();applyConfig(config);
  let edited=false,opened=false;host.addEventListener('input',()=>{edited=true;});
  function openDefaults(){
    if(opened)return;opened=true;void loadCatalog(true).catch(e=>message(e.message));
    void send({cmd:'inventoryCandyCapacityDefaults'}).then(r=>{if(r.ok){if(!edited){applyConfig(r.data.config);if(!isCleanup())$('capacity-batch').value=r.data.batchSize??5;}$('capacity-rule-source').textContent=r.data.source;}});
  }
  resultPager.hidden=true;if(visible()){openDefaults();void status();}
  return render;
}

