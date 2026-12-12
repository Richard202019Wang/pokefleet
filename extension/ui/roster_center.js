import {accountSearchKey} from '../lib/account_search.js';
import {createRotationAccountPicker} from './rotation_account_picker.js';
import {MAX_TYPES} from '../lib/max_reference.js';
import {createFollowupWorkspace} from './followup_workspace.js';
import {createPagination} from './pagination.js';
const node=(tag,text,cls='')=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;n.className=cls;return n;};
const field=(label,input)=>{if(input.matches('input,select,textarea'))input.setAttribute('aria-label',label);const n=node('label',null,'roster-field');n.append(node('span',label),input);return n;};
const select=options=>{const n=node('select');for(const [v,t]of options)n.append(new Option(t,v));return n;};
const input=(value,type='text')=>{const n=node('input');n.type=type;n.value=value;return n;};
const time=t=>t?new Date(t).toLocaleString():'未知';
async function call(cmd,args={}){const r=await chrome.runtime.sendMessage({cmd,...args});if(!r?.ok)throw Error(r?.error||'后台无响应');return r.data;}
function download(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=node('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);}

export function createRosterCenter(host,{initialTab='power',groupId='default',runId=null,focus=null,onTraining=null,onSelect=null}={}){
 host.classList.add('roster-center');
 if(initialTab==='followup')return createFollowupWorkspace(host,{groupId,runId,focus,onSelect});

 if(!document.head.querySelector('link[data-power-gap]')){
  const style=document.createElement('link');
  style.dataset.powerGap='';style.rel='stylesheet';style.href=new URL('./power-gap.css',import.meta.url).href;document.head.append(style);
 }
 host.classList.add('power-gap');host.closest('dialog')?.classList.add('power-gap-dialog');
 const power=node('section',null,'pg-workspace'),status=node('p','','roster-status pg-status');
 host.append(power);status.setAttribute('role','status');status.hidden=true;
 let data={power:[],accounts:[]},directory=new Map(),powerId='',analysis=null,powerDirty=false,revision=0,busy=false,hydrated=false;
 const picked=new Set(),opened=new Map(),pages=new Map(),commands=[];
 function feedback(message,error=false){status.hidden=!message;status.textContent=message;status.dataset.error=String(error);}
 function action(label,fn,cls='',enabled=()=>true){
  const b=node('button',label,'btn pg-button '+cls);b.type='button';commands.push([b,enabled]);
  b.onclick=async()=>{if(busy||!enabled())return;busy=true;updateCommands();
   try{await fn();}catch(e){feedback(e.message||String(e),true);}finally{busy=false;updateCommands();}
  };
  return b;
 }
 function updateCommands(){for(const [b,enabled]of commands)b.disabled=busy||!enabled();}
 function fold(label,cls){
  const box=node('details',null,cls),summary=node('summary',label);
  box.append(summary);return box;
 }
 const toolbar=node('header',null,'pg-heading'),title=node('div');
 title.append(node('h2','属性战力缺口'),node('p','查看每种属性缺几只，哪些账号有精灵可继续培养。'));
 const scan=action('分析缺口',analyze,'pg-primary',()=>hydrated);
 toolbar.append(title,scan);power.append(toolbar,status);

 const criteria=fold('检查条件','pg-criteria'),criteriaSummary=criteria.firstChild,
       brief=node('span',null,'pg-brief'),editHint=node('span','调整','pg-edit');
 criteriaSummary.append(brief,editHint);
 const body=node('div',null,'pg-condition-body');criteria.append(body);
 const saved=select([['','新建动态名单']]),name=input('属性战力未达标');
 const preset=select([['','选择智能培养预设']]);
 const kind=select([['either','极巨化或超极巨化'],['dynamax','仅极巨化'],['gigantamax','仅超极巨化']]);
 const level=input(50,'number'),quantity=input(1,'number'),percent=input(0,'number');
 level.min=1;level.max=50;quantity.min=1;quantity.max=3;percent.min=0;percent.max=100;
 for(const n of [level,quantity,percent])n.required=true;
 const match=select([['missing','有明确缺口'],['candidate','有可培养候选']]),nonShiny=input('','checkbox'),unknown=input('','checkbox');
 const types=node('div',null,'pg-types');
 for(const [key,label] of Object.entries(MAX_TYPES)){
  const check=input('','checkbox');check.value=key;check.checked=['ground','fire','ghost','steel','grass','rock','fighting','flying','fairy'].includes(key);
  const wrap=node('label',null,'pg-check');wrap.append(check,node('span',label));types.append(wrap);
 }
 const form=node('div',null,'pg-grid');form.append(field('极巨化类型',kind),field('目标等级',level),field('每属性至少（只）',quantity),field('最低参考输出（%）',percent));
 const checks=node('div',null,'pg-checks');
 const checkbox=(label,c)=>{const l=node('label',null,'pg-check');l.append(c,node('span',label));return l;};
 checks.append(checkbox('只看非闪光',nonShiny));
 const picker=createRotationAccountPicker({load:async()=>{
  const current=await call('rosterAccountSelection');
  for(const c of current.credentials)directory.set(String(c.id),{...directory.get(String(c.id)),credentialId:String(c.id),label:c.label,gameAccount:c.auth_username});
  return current;
 },onChange:()=>{invalidate();saveDraft();}});
 const scope=fold('账号范围','pg-scope');scope.append(picker.host);
 body.append(form,checks,node('h3','检查哪些属性'),types,scope,field('从培养预设载入条件',preset));
 power.append(criteria);

 const result=node('section',null,'pg-results'),resultHead=node('header',null,'pg-result-head'),
       resultTitle=node('h3','分析结果'),resultMeta=node('span',null,'pg-muted');
 resultHead.append(resultTitle,resultMeta);
 const empty=node('div',null,'pg-empty'),emptyTitle=node('strong','还没有分析结果'),emptyHelp=node('p','点击「分析缺口」，使用当前条件检查已保存的仓库快照。');
 empty.append(emptyTitle,emptyHelp);
 const filters=node('div',null,'pg-filters'),powerFilter=select([['missing','所有未达标'],['candidate','有可培养候选'],['absent','无可培养候选'],['unknown','资料不足'],['ready','已达标'],['selected','按名单入选规则'],['all','全部状态']]),
       typeFilter=select([['','全部属性'],...Object.entries(MAX_TYPES)]),search=input('','search');
 search.placeholder='搜索名称或登录账号';powerFilter.value='missing';
 filters.append(field('状态',powerFilter),field('属性',typeFilter),field('查找账号',search));
 const rowsHost=node('div',null,'pg-rows'),operations=node('div',null,'pg-operations'),selectInfo=node('strong'),selectionText=()=>{selectInfo.textContent='已勾选 '+picked.size+' 个账号';};
 const tools=fold('更多操作','pg-tools'),toolBody=node('div',null,'pg-tool-body');tools.append(toolBody);
 const ruleInfo=fold('分析依据','pg-rule-info'),assumptions=node('p');ruleInfo.append(assumptions);
 result.append(resultHead,filters,empty,rowsHost,operations,ruleInfo);power.append(result);

 const lists=fold('动态名单','pg-lists');
 lists.firstChild.append(node('span','保存条件，下次使用时重新选号','pg-brief'));
 const listBody=node('div',null,'pg-condition-body'),listFields=node('div',null,'pg-grid'),listFlags=node('div',null,'pg-checks'),listButtons=node('div',null,'pg-list-buttons');
 listFields.append(field('已保存的动态名单',saved),field('名单名称',name),field('入选规则',match));listFlags.append(checkbox('资料不足也入选',unknown));
 listBody.append(listFields,listFlags,listButtons);lists.append(listBody);power.append(lists);
 const typeList=()=>[...types.querySelectorAll('input:checked')].map(c=>c.value);
 function updateSummary(){
  const s=picker.settings(),scopeText=s.mode==='range'?'第 '+s.from+'–'+s.to+' 号':s.mode==='selected'?'已勾选 '+s.selectedIds.length+' 个号':s.mode==='names'?'指定名称名单':'全部非保留账号';
  const parts=[typeList().length+' 种属性','Lv.'+(level.value||'—'),'每属性 '+(quantity.value||'—')+' 只',kind.selectedOptions[0]?.textContent||'未选形态',scopeText];
  if(nonShiny.checked)parts.push('仅非闪光');if(Number(percent.value)>0)parts.push('输出 ≥ '+percent.value+'%');
  brief.textContent=parts.join(' · ');
 }
 function ruleFields(){return {maxType:kind.value,targetLevel:Number(level.value),quantity:Number(quantity.value),minPercent:Number(percent.value),nonShiny:nonShiny.checked,includeUnknown:unknown.checked,match:match.value,types:typeList(),picker:picker.settings()};}
 function readRule(){
  if([level,quantity,percent].some(n=>!n.checkValidity())){criteria.open=true;throw Error('请填写有效的等级（1–50）、数量（1–3）和输出比例（0–100）。');}
  const rule=ruleFields();if(!rule.types.length){criteria.open=true;throw Error('至少选择一种需要检查的属性。');}
  try{return {...rule,...picker.read()};}catch(e){criteria.open=true;scope.open=true;throw e;}
 }
 function setRule(r={}){
  kind.value=r.maxType||'either';level.value=r.targetLevel||50;quantity.value=r.quantity||1;percent.value=r.minPercent??0;
  nonShiny.checked=!!r.nonShiny;unknown.checked=!!r.includeUnknown;match.value=r.match||'missing';
  picker.set(r.picker||(r.accountNames!=null?{mode:'names',text:r.accountNames.join('\n')}:r.accountIds!=null?{mode:'selected',selectedIds:r.accountIds}:{mode:'all'}));
  const active=new Set(r.types?.length?r.types:Object.keys(MAX_TYPES));for(const c of types.querySelectorAll('input'))c.checked=active.has(c.value);
 }
 function invalidate(){
  revision++;analysis=null;powerDirty=true;picked.clear();pages.clear();updateSummary();feedback('');
  emptyTitle.textContent='检查条件已变更';emptyHelp.textContent='点击「分析缺口」，查看这组条件下的最新结果。';renderPower();
 }
 for(const n of [form,types,checks,match,unknown])n.addEventListener('input',()=>{invalidate();saveDraft();});
 name.oninput=()=>{powerDirty=true;updateCommands();saveDraft();};
 const accountName=(id,fallback='')=>{const a=directory.get(String(id)),label=a?.label||fallback,user=a?.gameAccount;return label&&label!==String(id)?label+(user&&user!==label?'（'+user+'）':''):user||'名称未记录';};
 async function copyNames(ids){
  const names=ids.map(id=>{const a=directory.get(String(id));return a?.gameAccount||a?.label;});
  if(names.some(n=>!n))throw Error('部分账号缺少名称，请先刷新账号列表');
  await navigator.clipboard.writeText(names.join('\n'));feedback('已复制 '+names.length+' 个账号名称。');
 }
 const stateMatches=t=>powerFilter.value==='all'||powerFilter.value==='selected'&&(t.state===(analysis.rule.match==='candidate'?'candidate':'missing')||t.state==='candidate'||analysis.rule.includeUnknown&&t.state==='unknown')||powerFilter.value==='missing'&&['missing','candidate'].includes(t.state)||powerFilter.value==='absent'&&t.state==='missing'||powerFilter.value===t.state;
 let visibleIds=[];
 function renderSelection(){
  for(const c of rowsHost.querySelectorAll('input[data-cid]'))c.checked=picked.has(c.dataset.cid);
  selectionText();updateCommands();
 }
 function rowCard(r,t){
  const card=node('article',null,'roster-card pg-record'),check=input('','checkbox'),id=String(r.credentialId);
  card.dataset.pfCid=id;
  check.dataset.cid=id;check.checked=picked.has(id);check.disabled=r.protected;
  check.onchange=()=>{check.checked?picked.add(id):picked.delete(id);renderSelection();};
  const head=node('div',null,'pg-record-head');
  head.append(checkbox(accountName(id,r.label)+(r.protected?' · 保留账号':''),check),node('span','快照 '+time(r.capturedAt),'pg-time'));
  const line=node('div',null,'pg-type-detail');
  const count=t.state==='unknown'?'已确认 '+t.ready+'/'+analysis.rule.quantity+' · 缺口 0–'+(t.missingMax??analysis.rule.quantity)+' 只':'达标 '+t.ready+'/'+analysis.rule.quantity+(t.missing?' · '+(t.uncertainCount?'至少缺 '+t.missingMin:'缺 '+t.missing)+' 只':'');
  line.append(node('strong',count),node('span',t.reason));
  if(t.candidates.length){
   const candidates=fold('候选精灵 '+t.candidates.length+' 只','pg-candidates');
   candidates.ontoggle=()=>{if(candidates.open&&candidates.childElementCount===1){
    for(const c of t.candidates)candidates.append(node('p',c.name+' · '+(c.kind==='gigantamax'?'CJJH':'JJH')+' · Lv.'+(c.level??'?')+' · 输出参考 '+c.percent+'% · '+(c.needs.join('、')||'已达到本属性要求')));
   }};line.append(candidates);
  }
  if(t.dataIssues?.length&&t.state!=='unknown'){const details=fold('查看缺失资料','pg-candidates');for(const issue of t.dataIssues)details.append(node('p',issue));line.append(details);}
  card.append(head,line);return card;
 }
 function renderPower(){
  rowsHost.replaceChildren();visibleIds=[];
  for(const part of [filters,operations,ruleInfo])part.hidden=!analysis;
  empty.hidden=!!analysis;resultMeta.textContent='';selectionText();
  if(!analysis){updateCommands();return;}
  const selectedTypes=analysis.rule.types.filter(t=>!typeFilter.value||t===typeFilter.value);
  const groups=new Map(selectedTypes.map(key=>[key,{rows:[],missing:0,ready:0,unknown:0}]));
  const term=accountSearchKey(search.value);let matchCount=0;
  for(const r of analysis.rows){
   if(term&&!accountSearchKey((r.label||'')+' '+(r.gameAccount||'')).includes(term))continue;
   let visible=false;
   for(const t of r.types){
    const g=groups.get(t.type);if(!g)continue;
    g[t.state==='candidate'?'missing':t.state]++;
    if(stateMatches(t)){g.rows.push([r,t]);visible=true;}
   }
   if(visible){matchCount++;if(!r.protected)visibleIds.push(String(r.credentialId));}
  }
  resultMeta.textContent='已分析 '+analysis.rows.length+' 个账号 · 当前匹配 '+matchCount+' 个';
  assumptions.textContent='参考资料 '+analysis.referenceVersion+' · '+(analysis.assumptions||'')+' 达标按等级、输出属性及比例判断；极巨招式等级需另行核对。';
  if(!matchCount){
   empty.hidden=false;emptyTitle.textContent=analysis.rows.length?'当前筛选没有匹配账号':'本次范围内没有可分析的账号';
   emptyHelp.textContent=analysis.rows.length?'可以切换状态查看资料不足或已达标账号，或调整搜索条件。':'展开检查条件，调整账号范围后重新分析。';
  }
  let first=true;
  for(const [type,g]of groups){
   if(!g.rows.length)continue;
   const group=fold('','roster-attribute pg-group');group.dataset.type=type;
   group.firstChild.append(node('strong',MAX_TYPES[type]),node('span',g.rows.length+' 个账号','pg-count'),node('small','未达标 '+g.missing+' · 资料不足 '+g.unknown+' · 已达标 '+g.ready,'pg-states'));
   group.open=opened.get(type)??first;first=false;
   const groupBody=node('div',null,'pg-group-body');group.append(groupBody);
   function drawGroup(){
    groupBody.replaceChildren();
    const pageCount=Math.max(1,Math.ceil(g.rows.length/20)),page=Math.min(pages.get(type)||1,pageCount);
    const groupOps=node('div',null,'pg-group-actions');
    const eligible=g.rows.filter(([r])=>!r.protected).map(([r])=>String(r.credentialId));
    groupOps.append(groupAction('勾选此属性筛选账号',()=>{for(const id of eligible)picked.add(id);renderSelection();},!eligible.length),
     groupAction('复制此属性账号',()=>copyNames(eligible),!eligible.length),groupAction('保存此属性动态名单',async()=>{
      const item=await call('rosterSavePower',{name:MAX_TYPES[type]+' · '+name.value,rule:{...readRule(),types:[type]}});await refreshLists();feedback('已保存「'+item.name+'」。');
     }));
    groupBody.append(groupOps);
    for(const [r,t] of g.rows.slice((page-1)*20,page*20))groupBody.append(rowCard(r,t));
    if(pageCount>1){const pager=createPagination({label:MAX_TYPES[type]+'属性账号分页',onPage:p=>{pages.set(type,p);drawGroup();}});pager.update({page,pages:pageCount,total:g.rows.length});groupOps.after(pager);}
   }
   group.ontoggle=()=>{if(!group.isConnected)return;opened.set(type,group.open);if(group.open&&!groupBody.childElementCount)drawGroup();};
   if(group.open)drawGroup();rowsHost.append(group);
  }
  updateCommands();
 }
 async function analyze(){
  const rule=readRule(),start=revision;feedback('正在读取本地仓库快照…');
  const value=await call('rosterAnalyze',{rule});
  if(revision!==start){feedback('分析期间条件已变更，请重新分析。');return;}
  analysis=value;picked.clear();for(const id of value.ids)picked.add(String(id));pages.clear();renderPower();
  feedback('分析完成 · '+time(analysis.generatedAt));
 }
 function groupAction(label,fn,disabled=false){
  const b=node('button',label,'btn pg-button');b.type='button';b.disabled=disabled;
  b.onclick=async()=>{if(busy)return;busy=true;updateCommands();b.disabled=true;try{await fn();}catch(e){feedback(e.message,true);}finally{busy=false;b.disabled=disabled;updateCommands();}};
  return b;
 }
 async function saveList(asNew){
  const rule=readRule(),r=revision,draftName=name.value;
  const item=await call('rosterSavePower',{...(powerId&&!asNew?{id:powerId}:{}),name:draftName,rule});
  powerId=item.id;powerDirty=r!==revision||name.value!==draftName;await refreshLists();saveDraft();feedback('已保存「'+item.name+'」。');
 }
 listButtons.append(action('保存动态名单',()=>saveList(false),'',()=>hydrated),action('另存为新名单',()=>saveList(true),'',()=>hydrated&&!!powerId),
  action('用此动态名单培养',async()=>{
   if(onTraining)await onTraining(powerId);else{await chrome.storage.local.set({pokefleet_roster_handoff:{powerId}});await chrome.tabs.create({url:chrome.runtime.getURL('inventory/dashboard.html#training')});}
   feedback('已带入培养选号，检查培养设置后即可启动。');
  },'',()=>!!powerId&&!powerDirty),action('删除此动态名单',async()=>{
   const label=data.power.find(item=>item.id===powerId)?.name||'所选动态名单';
   if(!window.confirm('确定删除「'+label+'」？删除后无法恢复这份动态名单，仓库快照和账号将保留。'))return;
   await call('rosterRemove',{kind:'power',id:powerId});powerId='';powerDirty=true;await refreshLists();saveDraft();feedback('动态名单已删除。');
  },'pg-danger',()=>!!powerId));
 const pickAll=action('勾选当前筛选账号',()=>{for(const id of visibleIds)picked.add(id);renderSelection();},'',()=>visibleIds.some(id=>!picked.has(id)));
 const clear=action('清空勾选',()=>{picked.clear();renderSelection();},'',()=>!!picked.size);
 operations.append(selectInfo,pickAll,clear,tools);
 toolBody.append(action('复制勾选账号',()=>copyNames([...picked]),'',()=>!!picked.size),
  action('导出分析',()=>download('PokeFleet-战力缺口.json',{generatedAt:analysis.generatedAt,referenceVersion:analysis.referenceVersion,attributes:analysis.rule.types.map(type=>({attribute:MAX_TYPES[type],accounts:analysis.rows.map(r=>{
   const t=r.types.find(item=>item.type===type);return {name:accountName(r.credentialId,r.label),capturedAt:r.capturedAt,protected:r.protected,...t,candidates:t.candidates.map(({key,...c})=>c)};
  })}))}),'',()=>!!analysis),
  action('刷新勾选账号的仓库',async()=>{feedback('正在轮换读取所选账号的库存…');await call('trainingReadAccounts',{accountIds:[...picked],execution:'rotation'});await analyze();},'',()=>!!picked.size));
 saved.onchange=()=>{powerId=saved.value;const item=data.power.find(l=>l.id===powerId);if(item){name.value=item.name;setRule(item.rule);}invalidate();powerDirty=false;updateCommands();saveDraft();};
 function filterChanged(){pages.clear();renderPower();saveDraft();}
 powerFilter.onchange=typeFilter.onchange=filterChanged;
 search.oninput=e=>{if(!e.isComposing)filterChanged();};
 search.oncompositionend=filterChanged;
 async function refreshLists(){data=await call('rosterLists');for(const a of data.accounts||[])directory.set(String(a.credentialId),a);saved.replaceChildren(new Option('新建动态名单',''),...data.power.map(l=>new Option(l.name,l.id)));saved.value=powerId;}
 const draftKey='pokefleet_power_form_v1:'+groupId;let lastDraft='',writes=Promise.resolve();
 function saveDraft(){
  if(!hydrated)return;
  const draft={powerId,name:name.value,rule:ruleFields(),powerDirty,filter:powerFilter.value,type:typeFilter.value,search:search.value};
  const json=JSON.stringify(draft);if(json===lastDraft)return;lastDraft=json;
  writes=writes.catch(()=>{}).then(()=>chrome.storage.local.set({[draftKey]:draft})).catch(e=>{if(lastDraft===json)lastDraft='';feedback('设置保存失败：'+e.message,true);});
 }
 let smart=[];
 preset.onchange=()=>{const p=smart.find(p=>p.id===preset.value);if(p){setRule({...p.smart,accountIds:p.picker?.pokemon?.accountIds??null});invalidate();saveDraft();}preset.value='';};
 async function hydrate(){
  power.inert=true;feedback('正在载入账号范围和名单…');
  try{
   await refreshLists();await picker.refresh();
   const store=await chrome.storage.local.get([draftKey,'pokefleet_training_presets_v1']),draft=store[draftKey];
   if(draft){
    powerId=data.power.some(x=>x.id===draft.powerId)?draft.powerId:'';
    name.value=draft.name||'属性战力未达标';setRule(draft.rule);saved.value=powerId;powerDirty=!!draft.powerDirty;
    powerFilter.value=draft.filter||'missing';typeFilter.value=draft.type||'';search.value=draft.search||'';
    if(!powerFilter.value)powerFilter.value='missing';
   }
   smart=(store.pokefleet_training_presets_v1||[]).filter(p=>p.smartMode&&p.smart);
   preset.replaceChildren(new Option('选择智能培养预设',''),...smart.map(p=>new Option(p.name,p.id)));
   hydrated=true;feedback('');retry.hidden=true;updateSummary();renderPower();
  }catch(e){retry.hidden=false;feedback('无法载入检查条件：'+e.message,true);throw e;}
  finally{power.inert=false;updateCommands();}
 }
 const retry=action('重新载入',hydrate);retry.hidden=true;status.after(retry);
 criteria.ontoggle=()=>{editHint.textContent=criteria.open?'收起':'调整';};
 updateSummary();renderPower();
 const ready=hydrate();ready.catch(()=>{});return {ready,refresh:refreshLists};
}
export function openRosterDialog(options={}){const d=node('dialog',null,'roster-dialog'),close=node('button','关闭','btn roster-close');close.onclick=()=>d.close();const host=node('div');d.append(close,host);document.body.append(d);d.onclose=()=>d.remove();createRosterCenter(host,options);d.showModal();return d;}
