import {createPagination} from '../ui/pagination.js';
import {cidListsButton} from '../ui/cid-lists.js';
import {lookupRotationAccounts,rotationSearchIndex,selectRotationAccounts,rotationSelectionFromSaved} from '../lib/account_selection.js';
import {speciesLabel} from '../lib/training_plan.js';
import {selectTrainingPokemon,rankedTrainingCandidates} from '../lib/training_selection.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const btn=(label,fn)=>{const b=el('button','ghost',label);b.type='button';b.onclick=fn;return b;};
const field=(label,input)=>{const n=el('label','training-field');n.append(el('span','',label),input);return n;};
const select=(name,options)=>{const n=el('select');n.name=name;for(const [value,label]of options){const o=el('option','',label);o.value=value;n.append(o);}return n;};
export function installTrainingPicker({host,catalog,getAccounts,getSnapshot,getSelection,readLive,cancelLive,compact=false,resolveDynamic,listDynamic,onChange}) {
  const excluded=new Set();let snapshots=[],generation=0,loadedIds=[],matched=[],chosen=[],accountData=null,goal={},loading=false,readGeneration=0,selectedIds=null,previewEnabled=false,computeGeneration=0,page=0;
  let activeRead=null;
  function cancelRefresh(){if(activeRead&&cancelLive)void cancelLive(activeRead).catch(e=>{status.textContent=e.message;});activeRead=null;}
  const yieldUI=()=>new Promise(resolve=>setTimeout(resolve,0));
  const section=el('section','training-section training-picker');section.append(el('h3','','1. 选择账号与精灵'));
  const pool=select('trainingAccountPool',[['dynamic','动态战力名单'],['range','序号范围'],['all','全部非保留账号'],['names','名称名单'],['selected','按已选 CID 名单']]);
  pool.value='range';
  const dynamic=select('trainingDynamicList',[['','选择动态名单']]);
  async function refreshDynamic(){const old=dynamic.value;const data=await listDynamic();dynamic.replaceChildren(new Option('选择动态名单',''),...data.power.map(l=>new Option(l.name,l.id)));dynamic.value=old;}
  const dynamicBox=field('动态名单（每次开始重新检查仓库）',dynamic);dynamicBox.hidden=true;
  const order=select('trainingAccountOrder',[['forward','正序'],['reverse','倒序']]);
  const from=el('input'),to=el('input');for(const n of [from,to]){n.type='number';n.min=1;n.step=1;}from.value=1;to.value=20;from.name='trainingAccountFrom';to.name='trainingAccountTo';
  const range=el('div','training-grid');range.append(field('起始序号',from),field('结束序号',to));
  const names=el('textarea');names.name='trainingAccountNames';names.rows=4;names.placeholder='每行一个游戏账号名或 LPM 标签';
  const nameField=select('trainingAccountNameField',[['auto','账号名或 LPM 标签'],['auth_username','游戏账号名'],['label','LPM 标签']]);
  const skip=el('input');skip.type='checkbox';const skipLabel=el('label','training-toggle');skipLabel.append(skip,el('span','','跳过未找到或有冲突的名称'));
  const nameBox=el('div');nameBox.append(field('名称名单',names),field('匹配字段',nameField),skipLabel);
  const accountGrid=el('div','training-grid');accountGrid.append(field('账号池（与上线轮换一致）',pool),field('执行顺序',order));
  const count=el('p','muted','正在读取完整 LPM 账号列表…'),actions=el('div','training-actions');
  const apply=btn('应用选号（执行时读取最新库存）',()=>void load(false));apply.disabled=true;
  const reload=btn('重新读取最新库存',()=>void load(true));reload.disabled=true;
  const previewButton=btn('预览本地候选',()=>void load(false,true));previewButton.disabled=true;
  const cancel=btn('取消预览',()=>{cancelRefresh();generation++;computeGeneration++;loading=false;previewEnabled=false;snapshots=[];matched=[];chosen=[];candidates.replaceChildren();apply.disabled=reload.disabled=previewButton.disabled=!accountData;cancel.hidden=true;publish();});cancel.hidden=true;
  actions.append(apply,previewButton,cancel,reload,btn('沿用轮换选号设置',()=>{if(!accountData)return;applySaved();invalidate();void load(false);}),btn('刷新账号列表',()=>void refresh()));
  actions.append(cidListsButton({apply:async ids=>{await ready;selectedIds=ids;pool.value='selected';dynamic.value='';invalidate();await load(false);}}));
  function settings(){return {mode:pool.value,dynamicPowerListId:dynamic.value,from:Number(from.value),to:Number(to.value),text:names.value,field:nameField.value,skipMissing:skip.checked,order:order.value,selectedIds:selectedIds??rotationSelectionFromSaved(accountData?.saved).selectedIds};}
  function applySaved(){const v=rotationSelectionFromSaved(accountData?.saved);selectedIds=v.selectedIds;pool.value=v.mode;dynamic.value=v.dynamicPowerListId||'';order.value=v.order;from.value=v.from;to.value=v.to;names.value=v.text;nameField.value=v.field;skip.checked=v.skipMissing;}
  const lookup=el('input');lookup.type='search';lookup.name='trainingAccountSearch';lookup.placeholder='名称 / #序号 / CID 13025';lookup.setAttribute('aria-label','搜索培养账号');
  const hits=el('div','training-account-hits'),lookupBox=el('div','training-section');lookupBox.append(field('查账号（与轮换相同）',lookup),hits);
  let cachedDirectory=null,searchIndex=[],found=[],hitPage=1;
  const hitNav=createPagination({label:'培养账号搜索分页',onPage:p=>{hitPage=p;drawHits();}});
  function showHits(){const directory=accountData?.credentials;
    if(directory!==cachedDirectory){cachedDirectory=directory;searchIndex=directory?rotationSearchIndex(directory):[];}
    found=directory&&lookup.value.trim()?lookupRotationAccounts(directory,lookup.value,searchIndex):[];hitPage=1;drawHits();
  }
  function drawHits(){hits.replaceChildren();if(!lookup.value.trim())return;
    hitNav.update({page:hitPage,pages:Math.ceil(found.length/30),total:found.length});hits.append(hitNav);
    for(const c of found.slice((hitPage-1)*30,hitPage*30)){const line=el('div','training-actions');line.append(el('span','',`#${c.ordinal} · ${c.label||c.auth_username} · CID ${c.id}`));
      for(const [text,which]of [['设为起始',from],['设为结束',to]])line.append(btn(text,()=>{pool.value='range';which.value=c.ordinal;invalidate();}));
      line.append(btn('只选此号',()=>{pool.value='range';from.value=to.value=c.ordinal;invalidate();void load(false);}));hits.append(line);}
  }
  lookup.oninput=showHits;
  function renderAccounts(){
    range.hidden=pool.value!=='range';nameBox.hidden=pool.value!=='names';dynamicBox.hidden=pool.value!=='dynamic';
    if(pool.value==='dynamic'){count.textContent='应用选号或开始培养时，按该名单规则重新分析已保存的仓库资料。';return;}
    if(!accountData)return;showHits();
    try{const selected=selectRotationAccounts(settings(),accountData.credentials,accountData.protectedIds),first=selected[0],last=selected.at(-1);count.textContent=`完整列表 ${accountData.credentials.length} 个 · 已选 ${selected.length} 个 · 从 #${first.ordinal} ${first.label||first.auth_username} 到 #${last.ordinal} ${last.label||last.auth_username}。序号包含保留账号，执行时跳过保留账号。`;}
    catch(e){count.textContent=e.message;}
  }
  function invalidate(){cancelRefresh();generation++;computeGeneration++;previewEnabled=false;cancel.hidden=true;loading=false;apply.disabled=reload.disabled=previewButton.disabled=!accountData;snapshots=[];matched=[];chosen=[];loadedIds=[];candidates.replaceChildren();onChange([],{selection:null,anchor:null});status.textContent='选号已变化，请应用选号。';renderAccounts();}
  async function refresh(){const serial=++readGeneration;invalidate();accountData=null;apply.disabled=reload.disabled=previewButton.disabled=true;count.textContent='正在读取完整 LPM 账号列表…';try{const data=await getSelection();if(serial!==readGeneration)return;accountData=data;renderAccounts();apply.disabled=reload.disabled=previewButton.disabled=false;}catch(e){if(serial===readGeneration)count.textContent='读取账号失败：'+e.message;}}
  const speciesSearch=el('input');speciesSearch.type='search';speciesSearch.placeholder='搜索精灵名称 / 图鉴编号';speciesSearch.setAttribute('aria-label','搜索培养精灵');
  const species=select('batchSpecies',[['','先选择账号']]);species.setAttribute('aria-label','培养精灵种类');
  const form=select('batchForm',[['all','全部形态']]);form.setAttribute('aria-label','培养精灵形态');
  const policy=select('batchPolicy',[['attack','每个账号：攻击 IV 最高，同攻击按 CP 排序'],['iv','每个账号：最高 IV 优先'],['cp','每个账号：最高 CP 优先'],['all','每个账号：全部匹配精灵']]);
  const limit=el('input');limit.type='number';limit.min=1;limit.max=100;limit.step=1;limit.value=1;limit.name='batchPerAccount';
  const advanced=el('input');advanced.type='checkbox';advanced.name='preferAdvanced';const advancedLabel=el('label','training-toggle');advancedLabel.append(advanced,el('span','','优先使用已有较高进化阶段（例如先用第二阶段进化到第三阶段）'));
  const shundo=el('input');shundo.type='checkbox';shundo.name='preferShundo';
  const shundoLabel=el('label','training-toggle');shundoLabel.append(shundo,el('span','','优先培养百闪（闪光且 IV 100%，遵守形态和非闪筛选）'));
  const nonShiny=el('input');nonShiny.type='checkbox';nonShiny.name='nonShinyOnly';const nonShinyLabel=el('label','training-toggle');nonShinyLabel.append(nonShiny,el('span','','仅培养非闪光精灵'));
  const maxOnly=el('input');maxOnly.type='checkbox';maxOnly.name='maxOnly';const maxLabel=el('label','training-toggle');maxLabel.append(maxOnly,el('span','','仅培养极巨化或超极巨化精灵'));
  const maxPriority=select('maxPriority',[['none','不区分，按原排序'],['gigantamax','超极巨化 → 极巨化 → 普通'],['dynamax','极巨化 → 超极巨化 → 普通']]);
  const grid=el('div','training-grid');grid.append(field('精灵名称 / 图鉴编号',speciesSearch),field('要培养的精灵',species),field('形态筛选',form),field('极巨化类型优先顺序',maxPriority),field('同种精灵的选择方式',policy),field('每个账号培养几只（自动补选）',limit));
  const status=el('p','muted'),candidates=el('div','training-candidates');status.setAttribute('role','status');
  section.append(accountGrid,dynamicBox,range,nameBox,lookupBox,count,actions,grid,shundoLabel,nonShinyLabel,maxLabel,advancedLabel,el('p','muted','账号上线后按规则重新选择；不存在、已达标或不适用时补选下一只。阶段优先按目标进化链选择，再按攻击 IV / CP 排序。'),status,candidates);
  if(compact){
    const extra=el('details','sheet-disclosure'),tools=el('div','training-actions');
    extra.append(el('summary','','手动检查仓库'),el('p','muted','这里的精灵筛选只用于查看候选。培养时以目标清单和最终预览为准。'));
    const help=advancedLabel.nextElementSibling;
    tools.append(previewButton,reload,cancel);
    extra.append(grid,shundoLabel,nonShinyLabel,maxLabel,advancedLabel,help,tools,candidates);
    section.append(extra);
  }
  host.append(section);
  function fillSpecies(){
    const old=species.value,counts=new Map();for(const snap of snapshots)for(const r of snap?.pokemon??[])counts.set(Number(r.speciesId),(counts.get(Number(r.speciesId))||0)+1);
    species.replaceChildren();
    const ids=[...new Set([...counts.keys(),...Object.keys(catalog.pokemon||{}).map(Number)])].sort((a,b)=>Number(counts.has(b))-Number(counts.has(a))||a-b);
    for(const id of ids){const option=el('option','',`#${id} ${speciesLabel(catalog,id)}${counts.has(id)?' · 本地 '+counts.get(id)+' 只':''}`);option.value=id;species.append(option);}
    if([...species.options].some(o=>o.value===old))species.value=old;
    fillForms();filterSpecies();
  }
  function fillForms(){
    const old=form.value,forms=new Set(Object.keys(catalog.pokemon?.[species.value]?.forms||{}).map(Number));
    form.replaceChildren();const all=el('option','','全部形态');all.value='all';form.append(all);
    for(const id of forms){const o=el('option','',speciesLabel(catalog,species.value,id));o.value=id;form.append(o);}
    form.value=[...form.options].some(o=>o.value===old)?old:'all';
  }
  function filterSpecies(){const q=speciesSearch.value.trim().toLowerCase();for(const o of species.options)o.hidden=!o.textContent.toLowerCase().includes(q);}
  function rule(){return {accountIds:loadedIds,dynamicPowerListId:pool.value==='dynamic'?dynamic.value:null,speciesId:Number(species.value),form:form.value==='all'?null:Number(form.value),policy:policy.value,perAccount:Number(limit.value),preferShundo:shundo.checked,preferAdvanced:advanced.checked,nonShinyOnly:nonShiny.checked,maxOnly:maxOnly.checked,maxPriority:maxPriority.value,excludedKeys:[...excluded]};}
  function anchor(){return {speciesId:Number(species.value),form:form.value==='all'?Number(catalog.pokemon?.[species.value]?.default_form_id)||0:Number(form.value),name:speciesLabel(catalog,species.value),credentialId:loadedIds[0]};}
  async function load(live=false,preview=false){
    if(!accountData)return;
    const serial=++generation;
    let selected;
    try{
      if(pool.value==='dynamic'){
        if(!dynamic.value)throw Error('请选择动态名单');
        status.textContent='正在核对动态名单…';
        const resolved=await resolveDynamic(dynamic.value);
        if(serial!==generation)return;
        const ids=new Set(resolved.ids.map(String)),protectedIds=new Set(accountData.protectedIds.map(String));
        selected=accountData.credentials.filter(c=>ids.has(String(c.id))&&!protectedIds.has(String(c.id)));
        if(!selected.length)throw Error('动态名单当前没有符合条件的账号');
      }else selected=selectRotationAccounts(settings(),accountData.credentials,accountData.protectedIds);
    }catch(e){if(serial!==generation)return;invalidate();status.textContent=e.message;return;}
    computeGeneration++;loadedIds=selected.map(c=>String(c.id));snapshots=[];matched=[];chosen=[];excluded.clear();page=0;candidates.replaceChildren();
    previewEnabled=live||preview;loading=false;fillSpecies();publish();
    if(!previewEnabled)return;
    loading=true;cancel.hidden=false;apply.disabled=reload.disabled=previewButton.disabled=true;
    try{
      status.textContent=live?'正在读取最新背包…':'正在预览本地候选 0 / '+loadedIds.length;
      await yieldUI();
      if(serial!==generation)return;
      if(live)activeRead=crypto.randomUUID();
      const report=live?await readLive({id:activeRead,accountIds:loadedIds,execution:goal.execution||'rotation'}):null;
      if(serial!==generation)return;
      const failed=new Set((report?.accounts||[]).filter(a=>a.error).map(a=>String(a.credentialId)));
      const next=[];let errors=failed.size;
      for(let i=0;i<loadedIds.length;i+=8){
        if(serial!==generation)return;
        const batch=await Promise.all(loadedIds.slice(i,i+8).map(async id=>{if(failed.has(id))return null;try{return await getSnapshot(id);}catch{errors++;return null;}}));
        if(serial!==generation)return;next.push(...batch);
        status.textContent=`正在预览本地候选 ${Math.min(i+8,loadedIds.length)} / ${loadedIds.length}`;
        await yieldUI();
      }
      snapshots=next;loading=false;await recompute();
      if(serial===generation&&errors)status.textContent+=` · ${errors} 个账号读取失败，执行时会重新检查`;
    }catch(e){if(serial===generation){loading=false;previewEnabled=false;snapshots=[];matched=[];chosen=[];publish();status.textContent+=' · 预览失败：'+e.message;}}
    finally{if(serial===generation){activeRead=null;loading=false;cancel.hidden=true;apply.disabled=reload.disabled=previewButton.disabled=false;}}
  }
  async function refreshLocal(){
    // Finishing a job must never implicitly scan the entire account pool.
    generation++;computeGeneration++;loading=false;previewEnabled=false;snapshots=[];matched=[];chosen=[];candidates.replaceChildren();cancel.hidden=true;apply.disabled=reload.disabled=previewButton.disabled=!accountData;publish();
  }

  async function recompute(){
    const serial=++computeGeneration,loadSerial=generation;limit.disabled=policy.value==='all';page=0;
    if(!previewEnabled||!snapshots.length){matched=[];chosen=[];renderCandidates();publish();return;}
    const selection=rule(),byId=new Map(snapshots.filter(Boolean).map(s=>[String(s.account?.credentialId),s]));
    const hasGoal=goal.changeForm||goal.evolve&&goal.evolve!=='keep'||goal.power&&goal.power!=='keep'||['fastTargets','chargedTargets','secondTargets'].some(k=>goal[k]?.length);
    const ranked=[],picked=[];cancel.hidden=false;
    try{
      for(let i=0;i<loadedIds.length;i++){
        if(serial!==computeGeneration||loadSerial!==generation)return;
        const snap=byId.get(loadedIds[i]),accountRows=snap?.pokemon||[];
        const list=hasGoal?rankedTrainingCandidates(accountRows,selection,catalog,goal,snap?.account?.level):selectTrainingPokemon(accountRows,{...selection,perAccount:100000,catalog,goal}).chosen.filter(r=>!excluded.has(r.key));
        for(const r of list)ranked.push(r);
        for(const r of (policy.value==='all'?list:list.slice(0,Math.max(1,Number(limit.value)||1))))picked.push(r);
        if(i%8===0){status.textContent=`正在筛选本地候选 ${i+1} / ${loadedIds.length}`;await yieldUI();}
      }
      if(serial!==computeGeneration||loadSerial!==generation)return;
      matched=ranked;chosen=picked;renderCandidates();publish();
    }catch(e){if(serial===computeGeneration)status.textContent='预览失败：'+e.message;}
    finally{if(serial===computeGeneration)cancel.hidden=true;}
  }
  function publish(){
    if(!previewEnabled){status.textContent=`已应用 ${loadedIds.length} 个账号；未读取仓库。请选择培养目标，开始后逐账号读取最新背包。`;onChange([],{selection:loadedIds.length&&Number(species.value)>0?rule():null,anchor:Number(species.value)>0?anchor():null});return;}
    const rows=chosen,hit=new Set(matched.map(r=>String(r.credentialId))),noMatch=loadedIds.filter(id=>!hit.has(id));
    const stamps=snapshots.filter(Boolean).map(s=>s.capturedAt).filter(Boolean),oldest=stamps.length?new Date(Math.min(...stamps)).toLocaleString():'尚无快照';
    status.textContent=`本地候选 ${matched.length} 只，优先 ${rows.length} 只。快照：${oldest}。执行时按最新背包重新选择并自动补选。${noMatch.length?'本地暂无待培养精灵：CID '+noMatch.slice(0,20).join('、')+'；仍会在线检查。':''}`;
    onChange(rows,{selection:loadedIds.length&&Number(species.value)>0?rule():null,anchor:Number(species.value)>0?anchor():null});
  }
  function renderCandidates(){
    candidates.replaceChildren();if(!chosen.length)return;
    const head=el('div','training-actions');head.append(el('strong','','当前优先候选（执行时自动补选）'),btn('恢复勾选',()=>{excluded.clear();recompute();}));candidates.append(head);
    const pages=Math.ceil(chosen.length/50);page=Math.min(page,Math.max(0,pages-1));
    const prev=btn('上一页',()=>{page--;renderCandidates();}),next=btn('下一页',()=>{page++;renderCandidates();});prev.disabled=page===0;next.disabled=page>=pages-1;head.append(prev,el('span','',`${page+1} / ${pages} 页 · 共 ${chosen.length} 只`),next);
    for(const r of chosen.slice(page*50,page*50+50)){
      const label=el('label','training-candidate'),input=el('input');input.type='checkbox';input.checked=!excluded.has(r.key);input.dataset.trainingKey=r.key;
      input.onchange=()=>{input.checked?excluded.delete(r.key):excluded.add(r.key);recompute();};
      const info=el('span');info.append(el('strong','',`CID ${r.credentialId} · ${r.nickname||speciesLabel(catalog,r.speciesId,r.form)}`),el('small','muted',`${r.shiny?'闪光':'非闪光'}${r.gigantamax?' · 超极巨化':r.dynamax?' · 极巨化':''} · Lv.${r.level??'?'} · CP ${r.cp??'?'} · 攻击 IV ${r.attackIv??'?'} · IV ${r.iv==null?'?':Number(r.iv).toFixed(1)+'%'} · ID …${String(r.instanceId).slice(-8)}`));label.append(input,info);candidates.append(label);
    }
  }
  for(const input of [pool,dynamic,order,from,to,names,nameField,skip])input.onchange=invalidate;
  for(const input of [from,to,names])input.oninput=invalidate;speciesSearch.oninput=filterSpecies;
  species.onchange=()=>{excluded.clear();fillForms();recompute();};for(const input of [form,policy,limit,advanced,shundo,nonShiny,maxOnly,maxPriority])input.onchange=()=>{excluded.clear();recompute();};
  range.hidden=false;nameBox.hidden=true;const ready=Promise.all([refresh(),refreshDynamic()]);
  return {useDynamic:async id=>{await ready;await refreshDynamic();dynamic.value=id;pool.value='dynamic';invalidate();await load(false);},setSmartMode:enabled=>{for(const n of [grid,shundoLabel,nonShinyLabel,maxLabel,advancedLabel,candidates])n.hidden=enabled;},getSettings:()=>({accounts:settings(),pokemon:rule()}),setSettings:async value=>{await ready;const v=value.accounts||{};selectedIds=v.selectedIds||[];pool.value=v.mode||'range';await refreshDynamic();dynamic.value=v.dynamicPowerListId||'';order.value=v.order||'forward';from.value=v.from||1;to.value=v.to||20;names.value=v.text||'';nameField.value=v.field||'auto';skip.checked=!!v.skipMissing;invalidate();await load(false);const p=value.pokemon;if(p){species.value=String(p.speciesId);fillForms();form.value=p.form==null?'all':String(p.form);policy.value=p.policy||'attack';limit.value=p.perAccount||1;shundo.checked=!!p.preferShundo;advanced.checked=!!p.preferAdvanced;nonShiny.checked=!!p.nonShinyOnly;maxOnly.checked=!!p.maxOnly;maxPriority.value=p.maxPriority||'none';excluded.clear();recompute();}},setPokemonSelection:s=>{species.value=String(s.speciesId);fillForms();form.value=s.form==null?'all':String(s.form);policy.value=s.policy;limit.value=s.perAccount;shundo.checked=!!s.preferShundo;advanced.checked=s.preferAdvanced;nonShiny.checked=s.nonShinyOnly;maxOnly.checked=s.maxOnly;maxPriority.value=s.maxPriority||'none';excluded.clear();recompute();},refresh:renderAccounts,refreshLocal,getRule:()=>rule(),setGoal:next=>{if(JSON.stringify(goal)===JSON.stringify(next))return;goal=next;recompute();},updateCatalog:next=>{catalog=next;fillSpecies();recompute();}};
}

