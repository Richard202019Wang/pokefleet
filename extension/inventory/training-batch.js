import {selectRotationAccounts,rotationSelectionFromSaved} from '../lib/account_selection.js';
import {speciesLabel} from '../lib/training_plan.js';
import {selectTrainingPokemon} from '../lib/training_selection.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const btn=(label,fn)=>{const b=el('button','ghost',label);b.type='button';b.onclick=fn;return b;};
const field=(label,input)=>{const n=el('label','training-field');n.append(el('span','',label),input);return n;};
const select=(name,options)=>{const n=el('select');n.name=name;for(const [value,label]of options){const o=el('option','',label);o.value=value;n.append(o);}return n;};
export function installTrainingPicker({host,catalog,getAccounts,getSnapshot,getSelection,onChange}) {
  const excluded=new Set();let snapshots=[],generation=0,loadedIds=[],matched=[],chosen=[],accountData=null,goal={};
  const section=el('section','training-section training-picker');section.append(el('h3','','1. 选择账号与精灵'));
  const pool=select('trainingAccountPool',[['range','序号范围'],['all','全部非保留账号'],['names','名称名单'],['selected','沿用轮换勾选账号']]);
  const order=select('trainingAccountOrder',[['forward','正序'],['reverse','倒序']]);
  const from=el('input'),to=el('input');for(const n of [from,to]){n.type='number';n.min=1;n.step=1;}from.value=1;to.value=20;from.name='trainingAccountFrom';to.name='trainingAccountTo';
  const range=el('div','training-grid');range.append(field('起始序号',from),field('结束序号',to));
  const names=el('textarea');names.name='trainingAccountNames';names.rows=4;names.placeholder='每行一个游戏账号名或 LPM 标签';
  const nameField=select('trainingAccountNameField',[['auto','账号名或 LPM 标签'],['auth_username','游戏账号名'],['label','LPM 标签']]);
  const skip=el('input');skip.type='checkbox';const skipLabel=el('label','training-toggle');skipLabel.append(skip,el('span','','跳过未找到或有冲突的名称'));
  const nameBox=el('div');nameBox.append(field('名称名单',names),field('匹配字段',nameField),skipLabel);
  const accountGrid=el('div','training-grid');accountGrid.append(field('账号池（与上线轮换一致）',pool),field('执行顺序',order));
  const count=el('p','muted','正在读取完整 LPM 账号列表…'),actions=el('div','training-actions');
  const apply=btn('读取所选账号精灵',()=>void load());apply.disabled=true;
  actions.append(apply,btn('沿用轮换选号设置',()=>{if(!accountData)return;applySaved();invalidate();void load();}),btn('刷新账号列表',()=>void refresh()));
  function settings(){return {mode:pool.value,from:Number(from.value),to:Number(to.value),text:names.value,field:nameField.value,skipMissing:skip.checked,order:order.value,selectedIds:rotationSelectionFromSaved(accountData?.saved).selectedIds};}
  function applySaved(){const v=rotationSelectionFromSaved(accountData?.saved);pool.value=v.mode;order.value=v.order;from.value=v.from;to.value=v.to;names.value=v.text;nameField.value=v.field;skip.checked=v.skipMissing;}
  function renderAccounts(){
    range.hidden=pool.value!=='range';nameBox.hidden=pool.value!=='names';
    if(!accountData)return;
    try{const selected=selectRotationAccounts(settings(),accountData.credentials,accountData.protectedIds),first=selected[0],last=selected.at(-1);count.textContent=`完整列表 ${accountData.credentials.length} 个 · 已选 ${selected.length} 个 · 从 #${first.ordinal} ${first.label||first.auth_username} 到 #${last.ordinal} ${last.label||last.auth_username}。序号包含保留账号，执行时跳过保留账号。`;}
    catch(e){count.textContent=e.message;}
  }
  function invalidate(){generation++;snapshots=[];matched=[];chosen=[];loadedIds=[];candidates.replaceChildren();onChange([]);status.textContent='选号已变化，请读取所选账号精灵。';renderAccounts();}
  async function refresh(){invalidate();accountData=null;apply.disabled=true;count.textContent='正在读取完整 LPM 账号列表…';try{accountData=await getSelection();renderAccounts();apply.disabled=false;}catch(e){count.textContent='读取账号失败：'+e.message;}}
  const speciesSearch=el('input');speciesSearch.type='search';speciesSearch.placeholder='搜索精灵名称 / 图鉴编号';speciesSearch.setAttribute('aria-label','搜索培养精灵');
  const species=select('batchSpecies',[['','先选择账号']]);species.setAttribute('aria-label','培养精灵种类');
  const form=select('batchForm',[['all','全部形态']]);form.setAttribute('aria-label','培养精灵形态');
  const policy=select('batchPolicy',[['attack','每个账号：攻击 IV 最高，同攻击按 CP 排序'],['iv','每个账号：最高 IV 优先'],['cp','每个账号：最高 CP 优先'],['all','每个账号：全部匹配精灵']]);
  const limit=el('input');limit.type='number';limit.min=1;limit.max=100;limit.step=1;limit.value=1;limit.name='batchPerAccount';
  const advanced=el('input');advanced.type='checkbox';advanced.name='preferAdvanced';const advancedLabel=el('label','training-toggle');advancedLabel.append(advanced,el('span','','优先使用已有较高进化阶段（例如先用第二阶段进化到第三阶段）'));
  const grid=el('div','training-grid');grid.append(field('精灵名称 / 图鉴编号',speciesSearch),field('要培养的精灵',species),field('形态筛选',form),field('同种精灵的选择方式',policy),field('每个账号培养几只',limit));
  const status=el('p','muted'),candidates=el('div','training-candidates');status.setAttribute('role','status');
  section.append(accountGrid,range,nameBox,count,actions,grid,advancedLabel,el('p','muted','开启阶段优先后，先选下方进化目标；同阶段再按所选攻击 IV / CP 规则排序。'),status,candidates);host.append(section);
  function fillSpecies(){
    const old=species.value,counts=new Map();for(const s of snapshots)for(const r of s?.pokemon??[])counts.set(r.speciesId,(counts.get(r.speciesId)||0)+1);
    species.replaceChildren();
    for(const [id,n]of [...counts].sort((a,b)=>a[0]-b[0])){const o=el('option','',`#${id} ${speciesLabel(catalog,id)} · ${n} 只`);o.value=id;species.append(o);}
    if([...species.options].some(o=>o.value===old))species.value=old;
    if(!species.options.length){const o=el('option','','所选账号没有可用精灵快照');o.value='';species.append(o);}
    fillForms();filterSpecies();
  }
  function fillForms(){
    const old=form.value,forms=new Set(snapshots.flatMap(s=>s?.pokemon??[]).filter(r=>Number(r.speciesId)===Number(species.value)).map(r=>Number(r.form)||0));
    form.replaceChildren();const all=el('option','','全部形态');all.value='all';form.append(all);
    for(const id of forms){const o=el('option','',speciesLabel(catalog,species.value,id));o.value=id;form.append(o);}
    form.value=[...form.options].some(o=>o.value===old)?old:'all';
  }
  function filterSpecies(){const q=speciesSearch.value.trim().toLowerCase();for(const o of species.options)o.hidden=!o.textContent.toLowerCase().includes(q);}
  async function load(){
    if(!accountData)return;let selected;try{selected=selectRotationAccounts(settings(),accountData.credentials,accountData.protectedIds);}catch(e){invalidate();status.textContent=e.message;return;}
    const serial=++generation;loadedIds=selected.map(c=>String(c.id));snapshots=[];matched=[];chosen=[];candidates.replaceChildren();onChange([]);status.textContent='正在读取本地仓库快照…';
    try{
      const next=await Promise.all(loadedIds.map(id=>getSnapshot(id)));if(serial!==generation)return;
      snapshots=next;excluded.clear();fillSpecies();recompute();
    }catch(e){if(serial===generation)status.textContent='读取失败：'+e.message;}
  }
  function recompute(){
    limit.disabled=policy.value==='all';
    const all=snapshots.flatMap(s=>s?.pokemon??[]),result=selectTrainingPokemon(all,{speciesId:Number(species.value),form:form.value==='all'?null:Number(form.value),policy:policy.value,perAccount:Number(limit.value),preferAdvanced:advanced.checked,catalog,goal});
    matched=result.matched;chosen=result.chosen;renderCandidates();publish();
  }
  function publish(){
    const rows=chosen.filter(r=>!excluded.has(r.key)),hit=new Set(matched.map(r=>String(r.credentialId))),noMatch=loadedIds.filter(id=>!hit.has(id));
    status.textContent=`匹配 ${matched.length} 只，已选 ${rows.length} 只 / ${new Set(rows.map(r=>r.credentialId)).size} 个账号。${noMatch.length?'无匹配精灵或未采集：CID '+noMatch.join('、')+'。':''}${rows.length>100?'每批最多 100 只，请减少账号或单号数量。':''}`;
    onChange(rows.length>100?[]:rows);
  }
  function renderCandidates(){
    candidates.replaceChildren();if(!chosen.length)return;
    const head=el('div','training-actions');head.append(el('strong','','本批具体精灵'),btn('恢复勾选',()=>{excluded.clear();renderCandidates();publish();}));candidates.append(head);
    for(const r of chosen){
      const label=el('label','training-candidate'),input=el('input');input.type='checkbox';input.checked=!excluded.has(r.key);input.dataset.trainingKey=r.key;
      input.onchange=()=>{input.checked?excluded.delete(r.key):excluded.add(r.key);publish();};
      const info=el('span');info.append(el('strong','',`CID ${r.credentialId} · ${r.nickname||speciesLabel(catalog,r.speciesId,r.form)}`),el('small','muted',`Lv.${r.level??'?'} · CP ${r.cp??'?'} · 攻击 IV ${r.attackIv??'?'} · IV ${r.iv==null?'?':Number(r.iv).toFixed(1)+'%'} · ID …${String(r.instanceId).slice(-8)}`));label.append(input,info);candidates.append(label);
    }
  }
  for(const input of [pool,order,from,to,names,nameField,skip])input.onchange=invalidate;
  for(const input of [from,to,names])input.oninput=invalidate;speciesSearch.oninput=filterSpecies;
  species.onchange=()=>{goal={};excluded.clear();fillForms();recompute();};for(const input of [form,policy,limit,advanced])input.onchange=()=>{excluded.clear();recompute();};
  range.hidden=false;nameBox.hidden=true;void refresh();
  return {refresh:renderAccounts,setGoal:next=>{if(JSON.stringify(goal)===JSON.stringify(next))return;goal=next;if(advanced.checked){excluded.clear();recompute();}},updateCatalog:next=>{catalog=next;fillSpecies();recompute();}};
}
