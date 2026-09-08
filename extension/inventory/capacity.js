import { capacityCandidates, capacityHealth } from '../lib/inventory_capacity.js';
import { normalizeCandyConfig, CANDY_RULES } from '../lib/fleet_candy.js';

export function installCapacity({ getAccounts, refresh, send, showAccount }) {
  const $=id=>document.getElementById(id), selected=new Set(); let config=normalizeCandyConfig(), page=1, lastActive=false;
  const host=$('view-capacity');
  host.innerHTML='<div class="capacity-header"><h2>道具空间整理</h2><p class="muted">按容量筛选，确认名单和喂糖果规则后执行。每号开始前重新读取容量与余额。</p></div><div class="panel capacity-filters"><label><input id="capacity-full" type="checkbox" checked>道具已满</label><label><input id="capacity-percent-on" type="checkbox" checked>使用率达到 <input id="capacity-percent" type="number" min="1" max="100" value="95"> %</label><input id="capacity-query" type="search" placeholder="搜索账号"><button id="capacity-refresh" class="ghost">刷新快照</button></div><div class="capacity-selection"><span id="capacity-count"></span><button id="capacity-select" class="ghost">选择全部匹配</button><button id="capacity-clear" class="ghost">清空选择</button></div><div class="capacity-table-wrap"><table class="capacity-table"><thead><tr><th>选择</th><th>账号</th><th>道具占用</th><th>普通 / XL 糖果</th><th>快照时间</th></tr></thead><tbody id="capacity-rows"></tbody></table></div><div class="capacity-pager"><button id="capacity-prev" class="ghost">上一页</button><span id="capacity-page"></span><button id="capacity-next" class="ghost">下一页</button></div><section class="panel capacity-rules"><h3>喂糖果规则</h3><p id="capacity-rule-source" class="muted"></p><div class="capacity-rule-grid"><label>目标选择<select id="capacity-strategy"><option value="priority">仅固定名单</option><option value="priority_weighted">固定名单优先，其余按权重</option><option value="weighted">按权重随机</option><option value="highest">最高权重优先</option></select></label><label>优先图鉴编号<input id="capacity-preferred" placeholder="例如 150,384"></label><label>排除图鉴编号<input id="capacity-excluded"></label><label>最低 IV<input id="capacity-iv" type="number" min="0" max="100" value="0"></label><label><input id="capacity-capped" type="checkbox" checked>排除糖果已达上限的种类</label></div><div id="capacity-types" class="capacity-rule-grid"></div><details><summary>候选权重与高级设置</summary><div id="capacity-weights" class="capacity-rule-grid"></div><div class="capacity-rule-grid"><label>GL 排名前<input id="capacity-gl" type="number" min="1" max="4096"></label><label>UL 排名前<input id="capacity-ul" type="number" min="1" max="4096"></label></div></details></section><p id="capacity-message" role="status"></p><div class="capacity-actions"><button id="capacity-review">预览选中账号并确认</button><button id="capacity-stop" class="danger" hidden>停止容量整理</button></div><section class="panel"><h3>本次整理结果</h3><p id="capacity-state" class="muted">尚未启动</p><div id="capacity-results"></div></section>';
  for(const [key,title] of [['regular','普通 Rare Candy'],['xl','XL Rare Candy']]){
    const box=document.createElement('fieldset');box.innerHTML=`<legend>${title}</legend><label><input id="capacity-${key}-enabled" type="checkbox">启用</label><label>使用方式<select id="capacity-${key}-mode"><option value="fixed">固定数量</option><option value="percent">可用余额百分比</option><option value="excess">使用超出保留量的部分</option></select></label>`;
    for(const [field,label] of [['amount','数量 / 百分比'],['reserve','每号保留'],['accountCap','每号最多使用'],['budget','每批预算（本模式每批1号）']]){
      const l=document.createElement('label');l.textContent=label;const input=document.createElement('input');input.type='number';input.min='0';input.max='1000000';input.id=`capacity-${key}-${field}`;l.append(input);box.append(l);
    }$('capacity-types').append(box);
  }
  for(const [key,label] of CANDY_RULES){const l=document.createElement('label');l.textContent=label;const input=document.createElement('input');input.id=`capacity-weight-${key}`;input.type='number';input.min='0';input.max='10000';l.append(input);$('capacity-weights').append(l);}
  const message=text=>$('capacity-message').textContent=text;
  const filters=()=>({full:$('capacity-full').checked,thresholdEnabled:$('capacity-percent-on').checked,threshold:Number($('capacity-percent').value)});
  const candidates=()=>{const q=$('capacity-query').value.trim().toLowerCase();return capacityCandidates(getAccounts(),filters()).filter(a=>!q||[a.label,a.gameAccount,a.credentialId].some(v=>String(v).toLowerCase().includes(q)));};
  const render=()=>{try{
    const rows=candidates(),valid=new Set(rows.map(r=>String(r.credentialId)));for(const id of selected)if(!valid.has(id))selected.delete(id);
    page=Math.max(1,Math.min(page,Math.ceil(rows.length/50)||1));$('capacity-count').textContent=`${rows.length} 个匹配 · 已选 ${selected.size}`;
    $('capacity-page').textContent=`${page} / ${Math.ceil(rows.length/50)||1}`;$('capacity-prev').disabled=page===1;$('capacity-next').disabled=page*50>=rows.length;
    $('capacity-rows').replaceChildren();for(const row of rows.slice((page-1)*50,page*50)){
      const tr=document.createElement('tr'),choose=document.createElement('td'),check=document.createElement('input');check.type='checkbox';check.checked=selected.has(String(row.credentialId));check.setAttribute('aria-label',`选择 ${row.label || row.credentialId}`);check.onchange=()=>{check.checked?selected.add(String(row.credentialId)):selected.delete(String(row.credentialId));render();};choose.append(check);tr.append(choose);
      const name=document.createElement('td'),button=document.createElement('button');button.className='ghost';button.textContent=row.label||row.gameAccount||`CID ${row.credentialId}`;button.onclick=()=>showAccount(row.credentialId,1);name.append(button);tr.append(name);
      for(const text of [`${row.itemCount}/${row.maxItemStorage} · ${row.capacity.itemPercent.toFixed(1)}%`,`${row.rareCandy??0} / ${row.rareCandyXl??0}`,`${new Date(row.capturedAt).toLocaleString()}${row.capacity.stale?' · 数据较旧，执行前重查':''}`]){const td=document.createElement('td');td.textContent=text;tr.append(td);}$('capacity-rows').append(tr);
    }
    const full=getAccounts().filter(a=>capacityHealth(a).pokemonFull),alert=$('capacity-warning');alert.hidden=!full.length;
    $('capacity-warning-text').textContent=`${full.length} 个账号精灵仓库已满 · 查看账号。以最后一次快照为准。`;
  }catch(error){message(error.message);}};
  const applyConfig=value=>{config=normalizeCandyConfig(value);$('capacity-strategy').value=config.strategy;$('capacity-preferred').value=config.preferred.join(',');$('capacity-excluded').value=config.excluded.join(',');$('capacity-iv').value=config.minIv;$('capacity-gl').value=config.glRank;$('capacity-ul').value=config.ulRank;$('capacity-capped').checked=config.excludeCapped;
    for(const type of ['regular','xl'])for(const key of ['enabled','mode','amount','reserve','accountCap','budget']){const el=$(`capacity-${type}-${key}`);key==='enabled'?el.checked=config[type][key]:el.value=config[type][key];}for(const [key] of CANDY_RULES)$(`capacity-weight-${key}`).value=config.weights[key];};
  const collect=()=>({...config,strategy:$('capacity-strategy').value,preferred:$('capacity-preferred').value,excluded:$('capacity-excluded').value,minIv:Number($('capacity-iv').value),glRank:Number($('capacity-gl').value),ulRank:Number($('capacity-ul').value),excludeCapped:$('capacity-capped').checked,
    weights:Object.fromEntries(CANDY_RULES.map(([key])=>[key,Number($(`capacity-weight-${key}`).value)])),
    ...Object.fromEntries(['regular','xl'].map(type=>[type,Object.fromEntries(['enabled','mode','amount','reserve','accountCap','budget'].map(key=>[key,key==='enabled'?$(`capacity-${type}-${key}`).checked:key==='mode'?$(`capacity-${type}-${key}`).value:Number($(`capacity-${type}-${key}`).value)]))]))});
  for(const id of ['capacity-full','capacity-percent-on','capacity-percent','capacity-query'])$(id).oninput=()=>{page=1;render();};
  $('capacity-select').onclick=()=>{for(const a of candidates())selected.add(String(a.credentialId));render();};$('capacity-clear').onclick=()=>{selected.clear();render();};$('capacity-prev').onclick=()=>{page--;render();};$('capacity-next').onclick=()=>{page++;render();};$('capacity-refresh').onclick=async()=>{await refresh();render();};
  $('capacity-warning').onclick=()=>{document.querySelector('[data-view="accounts"]').click();$('capacity-filter').value='pokemon-limit';$('capacity-filter').dispatchEvent(new Event('input'));};
  $('capacity-review').onclick=async()=>{try{
    $('capacity-review').disabled=true;message('正在检查候选名单…');
    const response=await send({cmd:'inventoryCandyCapacityPreview',ids:[...selected],filters:filters(),config:collect()});if(!response.ok)throw Error(response.error);
    const p=response.data,dialog=document.createElement('dialog');dialog.className='capacity-confirm';
    const title=document.createElement('h2');title.textContent=`确认对 ${p.ids.length} 个账号喂糖果`;
    const summary=document.createElement('p');summary.textContent=['将实际上号并消耗糖果。按当前规则选择精灵，每批1个账号。',...['regular','xl'].filter(t=>p.config[t].enabled).map(t=>`${t==='regular'?'普通':'XL'}：每号最多 ${p.config[t].accountCap}，保留 ${p.config[t].reserve}`)].join(' ');
    const list=document.createElement('div');list.className='capacity-confirm-list';for(const account of p.accounts){const row=document.createElement('p');row.textContent=`${account.label||account.id} · 道具 ${account.usage.toFixed(1)}% · 糖果 ${account.rareCandy??0} / XL ${account.rareCandyXl??0}`;list.append(row);}
    const actions=document.createElement('div'),cancel=document.createElement('button'),confirm=document.createElement('button');actions.className='capacity-actions';cancel.textContent='取消';confirm.textContent='确认启动';cancel.className='ghost';actions.append(cancel,confirm);dialog.append(title,summary,list,actions);document.body.append(dialog);dialog.showModal();
    const close=()=>{dialog.close();dialog.remove();};cancel.onclick=close;dialog.oncancel=e=>{e.preventDefault();close();};confirm.onclick=async()=>{confirm.disabled=true;try{const r=await send({cmd:'inventoryCandyCapacityStart',token:p.token});if(!r.ok)throw Error(r.error);close();message('容量整理已启动；只处理确认名单。');await status();}catch(e){message(e.message);close();}};
    message('请检查名单和规则后确认。');
  }catch(e){message(e.message);}finally{$('capacity-review').disabled=false;}};
  $('capacity-stop').onclick=async()=>{const r=await send({cmd:'inventoryCandyCapacityStop'});message(r.ok?'已请求停止并收队':r.error);};
  async function status(){const r=await send({cmd:'inventoryCandyCapacityStatus'});if(!r.ok)return;const s=r.data;$('capacity-stop').hidden=!s.active;$('capacity-review').disabled=s.active;
    $('capacity-state').textContent=s.total?`${s.message} · 已处理 ${s.results.length}/${s.total}`:'尚未启动';$('capacity-results').replaceChildren();
    for(const item of s.results){const a=getAccounts().find(a=>Number(a.credentialId)===item.id),row=document.createElement('div');row.className=`capacity-result ${item.state}`;row.textContent=`${a?.label||item.id} · ${{success:'成功',skipped:'跳过',unknown:'结果未知，需核对',rejected:'服务端拒绝',preview:'预览'}[item.state]||item.state} · ${item.reason||(item.actions??[]).map(a=>`${a.itemId===1302?'XL':'普通'} ${a.count} 个`).join('，')}`;$('capacity-results').append(row);}
    if(lastActive&&!s.active){await refresh();render();}lastActive=s.active;
  }
  applyConfig(config);let edited=false;host.addEventListener('input',()=>{edited=true;});send({cmd:'inventoryCandyCapacityDefaults'}).then(r=>{if(r.ok){if(!edited)applyConfig(r.data.config);$('capacity-rule-source').textContent=r.data.source;}});
  void status();setInterval(()=>{if(!document.hidden)void status();},5000);
  return render;
}
