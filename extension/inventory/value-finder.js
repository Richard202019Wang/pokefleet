import {cidListsButton} from '../ui/cid-lists.js';
import '../ui/search-input.js';
import {accountSearchKey} from '../lib/account_search.js';
import {scoreOrder} from './account-order.js';
import {belowScore,qualifies} from './selection-review.js';
import {shinyDetail} from './shiny-detail.js';
import {speciesModes} from './category-species.js';
import {installMatchSummary} from './match-summary.js';
import {rosterDirectory,diagnoseRoster} from './value-roster.js';
import {installRosterImport} from './value-roster-import.js';
import {installValuePanel} from './value-batch-panel.js';
import {INVENTORY_CLEAR_KEY,getMeta,setMeta,getAccounts,getAccountSnapshot,savePickerScan,getPickerBackgroundBoxes,mergePickerBackgroundIds} from '../lib/inventory_db.js';
import {needsBackgroundIndex} from '../lib/picker_background.js';
import {createPagination} from '../ui/pagination.js';
import {defaultGroups,prepareGroups,activeDirectory,readDirectoryCredentials} from './value-groups.js';
import {shortcuts,resources,indexPokemon,compilePicker,describeTrait,readResources,meetsResources,snapshotEligible} from './cultivation-picker.js';

const $=id=>document.getElementById('vf-'+id);
const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const status=text=>{$('status').textContent=text;};
const byName=new Map(), byId=new Map();
const inputs={}, pageSize=25;
let choices=[],presets={},report=null,catalogDirectory=rosterDirectory([],new Set()),inventory=new Map(),directory=new Set(),formIds={};
let pinned=new Set(),source='rank',bucket='all';
let page=1,matches=null,busy=false,ready=false,loading,opening,saveQueue=Promise.resolve();
const scoreText=n=>Number(n.toFixed(3)).toString();
const identity=id=>catalogDirectory.byId.get(String(id));
// Desktop workspaces have separate origins. Commit the checked CIDs before navigation.
const selectionKey='value-finder-checked-cids-v1';
const pinJournal='value-finder-pending-pins-v1';
function readIds(key){
  const raw=localStorage.getItem(key);
  if(raw===null)return null;
  const ids=JSON.parse(raw);
  if(!Array.isArray(ids))throw Error('账号名单格式错误');
  return ids.map(String);
}
let factsLoaded=false;
async function refreshDirectory(refreshFacts=false){
  try{
    const [rows,accounts]=await Promise.all([readDirectoryCredentials(),refreshFacts||!factsLoaded?getAccounts():null]);
    if(accounts){inventory=new Map(accounts.map(a=>[String(a.credentialId),a]));factsLoaded=true;matches=null;}
    directory=activeDirectory(rows);
    for(const a of inventory.values())if(!snapshotEligible(a))directory.delete(String(a.credentialId));
    catalogDirectory=rosterDirectory(rows,directory);actions.restoreSelection(readIds(selectionKey)??[],directory);
  }catch(e){directory=new Set();catalogDirectory=rosterDirectory([],directory);actions.restoreSelection([],directory);throw e;}
}
let selectedIds=new Set();
const scoreBar=el('div'),limitLabel=el('label','已选账号 · 分数低于 '),limit=el('input'),scoreNote=el('small');
scoreBar.hidden=true;limit.type='number';limit.min='0';limit.step='any';limit.placeholder='输入分数';limit.style.width='8em';
limit.value=localStorage.getItem('vf-selected-score-limit')??'';
limit.oninput=()=>{if(limit.validity.valid)localStorage.setItem('vf-selected-score-limit',limit.value);page=1;render();};
limitLabel.append(limit);scoreBar.append(limitLabel,scoreNote);$('list').before(scoreBar);
scoreBar.before(cidListsButton({label:'保存已选账号为名单',getIds:()=>selectedIds}));
const matchSummary=installMatchSummary({before:$('list'),speciesName:dex=>byId.get(dex)||'#'+dex,
  identity,fillBackgroundIds,capture:ids=>document.dispatchEvent(new CustomEvent('pf-prepare-capture',{detail:ids})),saveSpeciesRule(choice,filter){
    if(!choices.includes(choice))return;
    choice.rule={...choice.rule,speciesFilter:filter};change(true);
  },shinyFor:row=>shinyDetail(row,byId),reviewSelected:()=>{navigate('selected');limit.focus();},select:ids=>actions.include(ids,true)});
const actions=installValuePanel({list:$('list'),pager:$('pages'),identity,onPin:setPinned,onSelection:selectionChanged,inspectSelection:()=>matchSummary.showSelected()});
function selectionChanged(ids,persist){
  selectedIds=new Set(ids);
  if(persist){
    try{localStorage.setItem(selectionKey,JSON.stringify([...ids]));}
    catch(e){status('本次勾选未能保存：'+e.message);}
  }
  matchSummary.selection(ids);
  if(!ready)return;
  if(source==='selected'||source==='pin')render();
  else{
    const tab=$('tabs').querySelector('[data-source="selected"]');
    if(tab)tab.textContent='已选账号 '+ids.size;
  }
}
let clearSerial=0;
function resetClearedWarehouse(){
  clearSerial++;report=null;matches=null;factsLoaded=false;inventory=new Map();page=1;
  actions.restoreSelection([],directory);
  if(ready)render();
}
window.addEventListener(INVENTORY_CLEAR_KEY,resetClearedWarehouse);
window.addEventListener('storage',event=>{
  if(event.key===INVENTORY_CLEAR_KEY){resetClearedWarehouse();return;}
  if(event.key===selectionKey&&ready)actions.restoreSelection(readIds(selectionKey)??[],directory);
  if(event.key===pinJournal&&event.newValue!==null&&ready){
    pinned=new Set(JSON.parse(event.newValue).map(String));render();
  }
});
for(const [k,name] of Object.entries(resources)){
  const l=el('label',name+' ≥ '),i=el('input');i.type='number';i.min=0;i.step=1;i.placeholder='不限';
  i.oninput=()=>change();inputs[k]=i;l.append(i);$('resources').append(l);
}
const minimum=()=>Object.fromEntries(Object.entries(inputs).map(([key,i])=>[key,i.value===''?null:Number(i.value)]));
const config=()=>({version:2,choices:structuredClone(choices),mode:$('mode').value,order:$('sort').value,listOrder:$('list-order').value,minimum:minimum(),include:$('include').checked,threshold:Number($('threshold').value)||3});
function remember(){
  const next=config();
  saveQueue=saveQueue.catch(()=>{}).then(()=>setMeta('value-finder-current',next)).catch(e=>status('保存筛选失败：'+e.message));
}
function change(rulesChanged=false){
  if(rulesChanged){matches=null;drawChoices();}
  page=1;render();
  if(ready) {
    remember();
    if (rulesChanged && choices.some(c=>c.enabled && c.rule.size) && report?.rows.some(r=>!r.sizeIndexed)) void scan();
  }
}
function sameRule(a,b){
  return (a.size||'')===(b.size||'') && ['form','shiny','card','pool','species','min'].every(k=>a[k]===b[k]);
}
function apply(cfg,fromPreset=false){
  if(cfg?.version===2 && Array.isArray(cfg.choices))choices=structuredClone(cfg.choices);
  else{
    const old=cfg?.groups;
    const useDefault=!old||(!fromPreset&&JSON.stringify(old)===JSON.stringify(defaultGroups));
    choices=shortcuts.map(rule=>({rule,enabled:(useDefault ? rule.pool!=='ultra' : old.some(g=>sameRule(g,rule))),builtin:true}));
    if(!useDefault)for(const rule of old)if(!choices.some(c=>sameRule(c.rule,rule)))choices.push({rule,enabled:true});
  }
  for (const c of choices) {
    if (c.builtin && c.rule.name==='背景闪神' && c.rule.pool==='legendary') c.rule={...shortcuts[0]};
  }
  const ultra=shortcuts.find(rule=>rule.pool==='ultra');
  if (!choices.some(c=>sameRule(c.rule,ultra))) choices.push({rule:ultra,enabled:false,builtin:true});
  // Older saved lists had priority positions but no numeric weights.
  const legacyOrder=choices.filter(c=>c.enabled && c.scored!==false);
  for (const c of choices) {
    if (Number.isInteger(c.weight) && c.weight>=1 && c.weight<=10) continue;
    const place=cfg?legacyOrder.indexOf(c):-1;
    const defaults=[8,6,10,6,6];
    const builtin=shortcuts.findIndex(rule=>sameRule(rule,c.rule));
    c.weight=place>=0?Math.max(1,10-2*place):(defaults[builtin]??5);
  }
  $('list-order').value=cfg?.listOrder==='ordinal'?'ordinal':'score';
  $('mode').value=cfg?.mode==='all'?'all':'any';
  $('sort').value=[...$('sort').options].some(o=>o.value===cfg?.order)?cfg.order:'groups';
  for(const [key,i] of Object.entries(inputs))i.value=cfg?.minimum?.[key]??'';
  $('include').checked=cfg?.include===true;$('threshold').value=cfg?.threshold||3;
  matches=null;page=1;drawChoices();render();
}
function drawChoices(){
  const host=$('groups');host.replaceChildren();
  for(const c of choices){
    const wrap=el('div'),title=el('label');wrap.className='vf-rule-row';
    function checkbox(label,value,fn){const input=el('input');input.type='checkbox';input.checked=value;input.setAttribute('aria-label',c.rule.name+' '+label);
      input.onchange=()=>{fn(input.checked);change(true);};return input;}
    title.append(checkbox('启用',c.enabled,v=>{c.enabled=v;}),el('span',c.rule.name));
    if(!c.builtin){
      const remove=el('button','×');remove.type='button';remove.className='ghost';remove.setAttribute('aria-label','删除 '+c.rule.name);
      remove.onclick=()=>{choices=choices.filter(other=>other!==c);change(true);};title.append(remove);
    }
    const required=checkbox('必须满足',c.required===true,v=>{c.required=v;});
    const score=checkbox('计入排名',c.scored!==false,v=>{c.scored=v;});
    required.disabled=score.disabled=!c.enabled;wrap.append(title,required,score);
    if(c.enabled && c.scored!==false){
      const controls=el('div'),caption=el('span','每种首只 '+c.weight+' 分'),scale=el('div');
      controls.className='vf-weight';scale.className='vf-scale';
      scale.setAttribute('role','group');scale.setAttribute('aria-label',c.rule.name+' 每种首只分数');
      for(let n=1;n<=10;n++){
        const button=el('button',String(n));button.type='button';
        button.setAttribute('aria-label',c.rule.name+' '+n+' 分');
        button.setAttribute('aria-pressed',String(n===c.weight));
        button.onclick=()=>{
          if(c.weight===n)return;
          c.weight=n;caption.textContent='每种首只 '+n+' 分';
          for(const child of scale.children)child.setAttribute('aria-pressed',String(child===button));
          matches=null;change();
        };
        scale.append(button);
      }
      controls.append(caption,scale);wrap.append(controls);
    }
    if(c.rule.speciesFilter){
      const current=c.rule.speciesFilter, note=el('div');
      note.className='vf-rule-species';
      note.append(el('span',speciesModes[current.mode]+' · '+(current.variants?current.variants.map(k=>{const [id,bg]=k.split('/id:');return (byId.get(Number(id))||'#'+id)+' 背景 #'+bg;}):current.ids.map(id=>byId.get(id)||'#'+id)).join('、')));
      const reset=el('button','清除本类物种限制');reset.type='button';
      reset.onclick=()=>{const {speciesFilter,...rest}=c.rule;c.rule=rest;change(true);};
      note.append(reset);wrap.append(note);
    }
    host.append(wrap);
  }
}
$('pool').onchange=()=>{$('species-field').hidden=$('pool').value!=='list';};
$('rule-form').onsubmit=ev=>{
  ev.preventDefault();
  try{
    const pool=$('pool').value,species=pool==='list'?$('species').value.trim():'';
    const size=$('size').value;
    const form=$('shape').value,card=$('card').checked,shiny=$('shiny').checked,min=Number($('min').value);
    const name=$('rule-name').value.trim()||[pool==='list'?species:pool==='legendary'?'传说':pool==='ultra'?'究极异兽':pool==='legendaryOrUltra'?'传说或究极异兽':pool==='birds'?'伽勒尔三鸟':'',
      form?$('shape').selectedOptions[0].text:'',card?'背景':'',shiny?'闪光':'',size?$('size').selectedOptions[0].text:'',min>1?'≥'+min+'只':''].filter(Boolean).join(' · ')||'任意精灵';
    const rule={name,form,card,shiny,pool,species,min,size};
    prepareGroups([rule],byName);
    const existing=choices.find(c=>sameRule(c.rule,rule));
    if(existing)existing.enabled=true;else choices.push({rule,enabled:true,weight:5});
    $('custom').open=false;$('rule-error').textContent='';change(true);
  }catch(e){$('rule-error').textContent=e.message;}
};
function navButton(host,title,on,fn){
  const b=el('button',title);b.type='button';b.className='ghost';b.setAttribute('aria-pressed',String(on));b.onclick=fn;host.append(b);return b;
}
function navigate(next){
  source=next;bucket='all';page=1;$('query').value='';render();
}
const importList=installRosterImport({host:$('import-panel'),getDirectory:()=>catalogDirectory,onApply:(ids,mark,keep)=>{
  actions.include(ids,keep);if(mark)setPinned(ids,true);navigate(mark?'pin':'dir');
}});
$('import').onclick=async()=>{
  if(busy||!ready)return;
  const trigger=$('import');trigger.disabled=true;
  try{await refreshDirectory();render();importList();}
  catch(e){render();status(e.message);}
  finally{trigger.disabled=busy||!ready;}
};
function persistPins(){
  const next=[...pinned],snapshot=JSON.stringify(next);
  // Keep the intent even if this page closes before IndexedDB commits.
  localStorage.setItem(pinJournal,snapshot);
  saveQueue=saveQueue.catch(()=>{}).then(async()=>{
    if(localStorage.getItem(pinJournal)!==snapshot)return;
    await setMeta('value-finder-pinned-cids',next);
    if(localStorage.getItem(pinJournal)===snapshot)localStorage.removeItem(pinJournal);
  }).catch(e=>status('指定名单保存失败：'+e.message));
}
function setPinned(ids,on){
  for(const id of ids){if(on)pinned.add(String(id));else pinned.delete(String(id));}
  try{persistPins();render();}catch(e){status('指定名单保存失败：'+e.message);}
}
function render(){
  const list=$('list'),pager=$('pages');list.replaceChildren();pager.replaceChildren();
  if(!ready&&!catalogDirectory.rows.length){matchSummary.update([],[],new Map());actions.update([],[]);status('读取 LPM 账号列表…');return;}
  const thresholds=Object.entries(minimum()).filter(([,v])=>v!=null);
  $('resources').parentElement.querySelector('summary').textContent=thresholds.length?'培养资源 · '+thresholds.map(([k,v])=>resources[k]+' ≥ '+v.toLocaleString()).join('，'):'培养资源门槛';
  const active=choices.filter(c=>c.enabled);
  if(!matches){
    const evaluate=compilePicker(active.map(c=>c.rule),byName,active.map(c=>c.scored!==false),active.map(c=>c.weight));
    matches=new Map((report?.rows||[]).map(r=>{
      const meta=inventory.get(r.id);
      const complete=r.complete??(meta?.capturedAt===r.stamp?meta?.pokemonComplete:false);
      const row=evaluate(r.traits,complete===true,{...r,sizeIndexed:r.sizeIndexed===true,complete:complete===true});
      row.complete = row.complete && row.ruleComplete.every(Boolean);
      return [r.id,Object.assign(row,diagnoseRoster(row,active))];
    }));
  }
  const unknown=diagnoseRoster(null,active);
  const allRows=catalogDirectory.rows.filter(c=>c.eligible).map(c=>matches.get(c.id)??{id:c.id,...unknown,groups:0,quantity:0,hits:[]});
  const byCid=new Map(allRows.map(r=>[r.id,r])),specified=[...pinned].map(id=>byCid.get(id)).filter(Boolean);
  const all=$('mode').value==='all',order=$('sort').value,min=minimum(),valid=Object.values(inputs).every(i=>i.validity.valid);
  const eligibleForRank=r=>valid&&qualifies(r,active,all,meetsResources(r,min));
  const ranked=allRows.filter(r=>eligibleForRank(r)&&($('include').checked||!pinned.has(r.id)));
  const picked=allRows.filter(r=>selectedIds.has(r.id));
  scoreBar.hidden=source!=='selected';
  const low=picked.filter(r=>belowScore(r,limit.valueAsNumber));
  const uncertain=picked.filter(r=>!r.complete).length;
  const review=limit.validity.badInput||!limit.validity.valid?[]:limit.value===''?picked:low;
  if(source==='selected')scoreNote.textContent=limit.validity.valid?'　显示 '+review.length+' / 已选 '+picked.length+' 个 · 快照未读取或不完整 '+uncertain+' 个':'　请输入非负分数';
  const byScore=scoreOrder(identity,order);
  ranked.sort(byScore);
  const ranks=new Map(ranked.map((r,i)=>[r.id,i+1]));
  const tabs=$('tabs');tabs.replaceChildren();
  for(const [key,title,arr] of [['rank','候选排行',ranked],['pin','指定名单',specified],['dir','全部账号',allRows],['selected','已选账号',picked]])
    navButton(tabs,title+' '+arr.length,source===key,()=>navigate(key)).dataset.source=key;
  const filterBar=$('diagnostics');filterBar.replaceChildren();filterBar.hidden=source!=='pin';
  const filters={all:['全部',()=>true],unpicked:['本次未勾选',r=>!selectedIds.has(r.id)],outside:['未通过当前筛选',r=>r.complete&&!eligibleForRank(r)],must:['缺必选',r=>r.requiredMissing.length>0],low:['缺项较多',r=>r.missing.length>=Number($('threshold').value||3)],zero:['零命中',r=>r.zero],unknown:['未读取 / 不完整',r=>!r.complete]};
  if(source==='pin')for(const [key,[title,pred]] of Object.entries(filters)){
    navButton(filterBar,title+' '+specified.filter(pred).length,bucket===key,()=>{bucket=key;page=1;render();});
  }
  if(source==='pin'){
    const clear=el('button','清空指定名单（'+pinned.size+'）');
    clear.type='button';clear.className='ghost';clear.disabled=!pinned.size;
    clear.onclick=()=>{setPinned([...pinned],false);};
    filterBar.append(clear);
  }
  const query=accountSearchKey($('query').value);
  const ordinal=query.match(/^#?(\d+)$/),cid=query.match(/^cid\s*[:：]?\s*(\d+)$/i);
  const rows=(source==='rank'?ranked:source==='pin'?specified.filter(filters[bucket][1]):source==='selected'?review:allRows).filter(r=>{
    if(!query)return true;const c=identity(r.id);
    if(ordinal)return c.ordinal===Number(ordinal[1]);if(cid)return r.id===String(Number(cid[1]));
    return [c.label,c.username].some(v=>accountSearchKey(v).includes(query));
  });
  const sortByScore=$('list-order').value==='score';
  if(!sortByScore)rows.sort((a,b)=>identity(a.id).ordinal-identity(b.id).ordinal);
  else if(source!=='rank')rows.sort(byScore);
  const pages=Math.max(1,Math.ceil(rows.length/pageSize));page=Math.min(page,pages);
  const slice=rows.slice((page-1)*pageSize,page*pageSize);
  $('total').textContent=({rank:'候选排行',pin:'指定名单',dir:'全部账号',selected:'已选账号'})[source]+' · '+rows.length;
  $('order-label').hidden=!sortByScore;actions.update(rows,slice,{pinned,ranked:true});
  matchSummary.update(active.map(c=>c.rule.name),source==='rank'?rows:ranked,byCid,byScore,active);
  const fmt=n=>n==null?'未读取':n.toLocaleString('zh-CN');
  for(const r of slice){
    const c=identity(r.id),row=el('div'),who=el('label'),name=el('span'),evidence=el('div'),bag=el('div'),details=el('details'),summary=el('summary','明细');
    row.dataset.pfCid=r.id;
    row.className='vf-result';who.className='vf-identity';name.append(el('strong',c.label||c.username),el('small','#'+c.ordinal+' · '+c.username+' · CID '+r.id));
    who.append(actions.checkbox(r),name);
    const badge=source==='rank'?'第 '+ranks.get(r.id)+' 名':!r.satisfied?'仓库未读取':r.zero?'零命中':r.requiredMissing.length?'缺必选':r.requiredUnknown.length?'必选项待核对':!r.complete?'快照不完整':'已读取';
    const tag=el('b',badge);tag.className='vf-badge';evidence.append(tag);
    if(r.satisfied)evidence.append(el('strong',scoreText(r.collectionScore)+' 分 · '+r.rankSpecies+' 种 / '+r.rankQuantity+' 只'),el('small','排行命中 '+r.points+'/'+r.total+' · 全部指标 '+r.groups+'/'+active.length));
    if(r.requiredMissing.length)evidence.append(el('small','缺 '+r.requiredMissing.join('、')));
    else if(r.missing.length>=Number($('threshold').value||3))evidence.append(el('small','缺 '+r.missing.length+' 项 · '+r.missing.slice(0,2).join('、')+(r.missing.length>2?' 等':'')));
    else if(r.hits.length)evidence.append(el('small',describeTrait(r.hits[0],byId)));
    bag.className='vf-bag';bag.append(el('span','星尘 '+fmt(r.dust)),el('small','彩糖 '+fmt(r.candy)+' · XL '+fmt(r.xl)));
    details.append(summary);details.ontoggle=()=>{if(details.open&&details.children.length===1){
      const info=el('div');info.className='vf-detail';
      const shiny=shinyDetail(r,byId);
      const section=el('section');section.className='vf-shiny-detail';
      section.append(el('strong','仓库闪光'),el('small',shiny.title));
      if(shiny.entries.length){
        const list=el('ul');
        for(const entry of shiny.entries)list.append(el('li',entry));
        section.append(list);
      }
      info.append(section);
      if(r.satisfied){
        for(const part of r.breakdown){
          const name=byId.get(part.dex)||'#'+part.dex;
          const rule=active[part.rule].rule.name;
          info.append(el('div',rule+' · '+name+' ×'+part.count+' · 首只 '+part.base+' 分 · 合计 '+scoreText(part.points)+' 分'));
        }
        info.append(el('small','快照 '+new Date(r.stamp).toLocaleString()));for(const t of r.hits)info.append(el('div',describeTrait(t,byId)));}
      if(r.missing.length)info.append(el('div','未达指标　'+r.missing.join('、')));
      if(r.unknown.length)info.append(el('div','待确认　'+r.unknown.join('、')));
      details.append(info);
    }};
    row.append(who,evidence,bag,details);list.append(row);
  }
  if(!rows.length)list.append(el('p',source==='pin'&&!specified.length?'导入名单并勾选「同时加入指定名单」，或从已选账号加入。':source==='rank'&&!report?'点击「更新仓库结果」读取已有快照。':'当前没有匹配账号。'));
  if(pages>1)pager.append(createPagination({page,pages,total:rows.length,label:'账号分页',onPage:n=>{page=n;render();}}));
  status(!valid&&source==='rank'?'资源门槛请填写非负整数。':(report?'仓库更新于 '+new Date(report.at).toLocaleString():'尚未更新仓库结果')+' · 轮换序号按完整账号列表计算'+(active.some(c=>c.rule.size)&&report?.rows.some(r=>!r.sizeIndexed)?' · 旧排名缺少体型，点「更新仓库结果」读取本地快照':'')+(report?.failed?' · '+report.failed+' 个快照读取失败':''));
}
async function fillBackgroundIds(ids){
  const beforeFill=clearSerial;
  if(busy)throw Error('仓库结果正在更新，请稍后重试。');
  const requested=new Set(Array.from(ids,String));
  const rows=(report?.rows??[]).filter(row=>requested.has(row.id)&&needsBackgroundIndex(row.traits));
  if(!rows.length)return {updated:0,unavailable:0};
  busy=true;
  $('run').disabled=true;
  try{
    const updates=[];
    for(let i=0;i<rows.length;i+=8){
      const boxes=await getPickerBackgroundBoxes(rows.slice(i,i+8));
      for(const {id,stamp,pokemon} of boxes)updates.push({id,stamp,traits:indexPokemon(pokemon,formIds,false)});
    }
    const result=await mergePickerBackgroundIds(updates);
    if(beforeFill!==clearSerial)return {updated:0,unavailable:rows.length};
    report=result.report;
    matches=null;
    render();
    const resolved=new Set((report?.rows??[]).filter(row=>!needsBackgroundIndex(row.traits)).map(row=>row.id));
    return {updated:result.updated,unavailable:rows.filter(row=>!resolved.has(row.id)).length};
  }finally{
    busy=false;
    $('run').disabled=!ready;
  }
}

async function scan(){
  if(busy||!ready)return;const scanStartedAt=Date.now(),beforeScan=clearSerial;busy=true;$('controls').disabled=$('run').disabled=true;
  $('import').disabled=true;$('import-panel').hidden=true;actions.update([],[]);$('list').replaceChildren();$('pages').replaceChildren();
  try{
    const clearEpoch=await getMeta(INVENTORY_CLEAR_KEY);
    await refreshDirectory(true);
    const accounts=[...inventory.values()].filter(a=>directory.has(String(a.credentialId))&&snapshotEligible(a));
    const needsSize=choices.some(c=>c.enabled && c.rule.size);
    const old=new Map((report?.rows||[]).map(r=>[r.id,r])),rows=[];let failed=0;
    for(let i=0;i<accounts.length;i++){
      const a=accounts[i],id=String(a.credentialId),saved=old.get(id);
      if(i%25===0){status('读取仓库 '+(i+1)+' / '+accounts.length);await new Promise(resolve=>setTimeout(resolve,0));}
      try{
        let traits=saved?.traits,source=a,sizeIndexed=saved?.sizeIndexed===true;
        if(!traits||(needsSize&&!sizeIndexed)||!a.capturedAt||saved.stamp!==a.capturedAt){
          const snap=await getAccountSnapshot(id);if(!snap||!snapshotEligible(snap.account))continue;
          traits=indexPokemon(snap.pokemon,formIds);source=snap.account;sizeIndexed=true;
        }
        rows.push({id,sizeIndexed,complete:source.pokemonComplete===true,stamp:source.capturedAt,label:[source.label,source.gameAccount,source.playerName].filter(Boolean).join(' · '),...readResources(source),traits});
      }catch{failed++;}
    }
    const next={rows,at:Date.now(),failed};
    const result=await savePickerScan(next,scanStartedAt,clearEpoch);
    if(beforeScan===clearSerial)report=result;
    matches=null;page=1;render();
  }catch(e){render();status('更新失败：'+e.message);}
  finally{busy=false;$('controls').disabled=$('import').disabled=$('run').disabled=false;}
}
function presetOptions(){
  const s=$('presets');s.replaceChildren(new Option('选择常用筛选',''));
  Object.keys(presets).forEach(n=>s.add(new Option(n,n)));
}
$('save').onclick=async()=>{
  try{
    const name=$('name').value.trim();if(!name)throw Error('请填写筛选名称');
    if(Object.values(inputs).some(i=>!i.validity.valid))throw Error('请检查资源门槛');
    const next={...presets,[name]:config()};await setMeta('value-finder-presets',next);
    presets=next;presetOptions();$('presets').value=name;status('已保存「'+name+'」');
  }catch(e){status(e.message);}
};
$('presets').onchange=()=>{const name=$('presets').value;if(name){$('name').value=name;apply(presets[name],true);remember();}};
$('list-order').onchange=$('mode').onchange=$('sort').onchange=$('include').onchange=()=>change();
$('threshold').onchange=()=>{if(!$('threshold').value||!$('threshold').validity.valid)$('threshold').value=3;change();};
$('query').oninput=()=>{page=1;render();};$('run').onclick=scan;
async function open(){
  if(busy||opening)return opening;
  opening=(async()=>{
    try{
      loading??=(async()=>{
        const beforeLoad=clearSerial;
        const json=path=>fetch(path).then(r=>r.json());
        const [catalog,identityMap,cfg,saved,index,pins]=await Promise.all([json('catalogs/collection.json'),json('catalogs/identity.json'),
          getMeta('value-finder-current'),getMeta('value-finder-presets'),getMeta('cultivation-picker-index-v1'),getMeta('value-finder-pinned-cids')]);
        for(const s of catalog.species){byId.set(s.id,s.zh||s.en);for(const v of [s.id,s.zh,s.zhHant,s.en].filter(Boolean))byName.set(String(v).toLowerCase(),s.id);}
        const pending=readIds(pinJournal);
        pinned=new Set(pending??(pins??[]).map(String));
        if(pending!==null)persistPins();
        formIds=identityMap.forms;presets=saved||{};report=beforeLoad===clearSerial?index:null;presetOptions();apply(cfg);void actions.restore();
      })();
      await loading;
      const marker=await getMeta('warehouse-rank-published');
      const changed=!!marker && marker.at>(report?.at??0);
      if(changed){report=await getMeta('cultivation-picker-index-v1');matches=null;page=1;}
      await refreshDirectory(changed);ready=true;$('import').disabled=$('controls').disabled=$('run').disabled=false;render();
    }catch(e){loading=null;ready=false;$('import').disabled=$('controls').disabled=$('run').disabled=true;directory=new Set();catalogDirectory=rosterDirectory([],directory);actions.restoreSelection([],directory);render();status(e.message);}
    finally{opening=null;}
  })();
  return opening;
}
document.querySelector('[data-view="scores"]').addEventListener('click',open);
const view=document.getElementById('view-scores');
new MutationObserver(()=>{if(!view.hidden)void open();}).observe(view,{attributes:true,attributeFilter:['hidden']});
if(!view.hidden)void open();

globalThis.chrome?.runtime?.onMessage?.addListener(message=>{
  if(message?.evt==='inventoryOnlyProgress' && message.progress?.rankReady && report?.inventoryRunId!==message.progress.id && !view.hidden)void open();
});
