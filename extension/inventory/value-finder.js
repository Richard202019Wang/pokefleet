import {rosterDirectory,diagnoseRoster,comparePriority} from './value-roster.js';
import {installRosterImport} from './value-roster-import.js';
import {installValuePanel} from './value-batch-panel.js';
import {getMeta,setMeta,getAccounts,getAccountSnapshot} from '../lib/inventory_db.js';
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
const identity=id=>catalogDirectory.byId.get(String(id));
let factsLoaded=false;
async function refreshDirectory(refreshFacts=false){
  try{
    const [rows,accounts]=await Promise.all([readDirectoryCredentials(),refreshFacts||!factsLoaded?getAccounts():null]);
    if(accounts){inventory=new Map(accounts.map(a=>[String(a.credentialId),a]));factsLoaded=true;matches=null;}
    directory=activeDirectory(rows);
    for(const a of inventory.values())if(!snapshotEligible(a))directory.delete(String(a.credentialId));
    catalogDirectory=rosterDirectory(rows,directory);actions.retain(directory);
  }catch(e){directory=new Set();catalogDirectory=rosterDirectory([],directory);actions.retain(directory);throw e;}
}
const actions=installValuePanel({list:$('list'),pager:$('pages'),identity,onPin:setPinned,refreshDirectory:async()=>{await refreshDirectory();render();}});
for(const [k,name] of Object.entries(resources)){
  const l=el('label',name+' ≥ '),i=el('input');i.type='number';i.min=0;i.step=1;i.placeholder='不限';
  i.oninput=()=>change();inputs[k]=i;l.append(i);$('resources').append(l);
}
const minimum=()=>Object.fromEntries(Object.entries(inputs).map(([key,i])=>[key,i.value===''?null:Number(i.value)]));
const config=()=>({version:2,choices:structuredClone(choices),mode:$('mode').value,order:$('sort').value,minimum:minimum(),include:$('include').checked,threshold:Number($('threshold').value)||3});
function remember(){
  const next=config();
  saveQueue=saveQueue.catch(()=>{}).then(()=>setMeta('value-finder-current',next)).catch(e=>status('保存筛选失败：'+e.message));
}
function change(rulesChanged=false){
  if(rulesChanged){matches=null;drawChoices();}
  page=1;render();
  if(ready)remember();
}
function sameRule(a,b){
  return ['form','shiny','card','pool','species','min'].every(k=>a[k]===b[k]);
}
function apply(cfg,fromPreset=false){
  if(cfg?.version===2 && Array.isArray(cfg.choices))choices=structuredClone(cfg.choices);
  else{
    const old=cfg?.groups;
    const useDefault=!old||(!fromPreset&&JSON.stringify(old)===JSON.stringify(defaultGroups));
    choices=shortcuts.map(rule=>({rule,enabled:useDefault||old.some(g=>sameRule(g,rule)),builtin:true}));
    if(!useDefault)for(const rule of old)if(!choices.some(c=>sameRule(c.rule,rule)))choices.push({rule,enabled:true});
  }
  $('mode').value=cfg?.mode==='all'?'all':'any';
  $('sort').value=[...$('sort').options].some(o=>o.value===cfg?.order)?cfg.order:'groups';
  for(const [key,i] of Object.entries(inputs))i.value=cfg?.minimum?.[key]??'';
  $('include').checked=cfg?.include===true;$('threshold').value=cfg?.threshold||3;
  matches=null;page=1;drawChoices();render();
}
function drawChoices(){
  const host=$('groups');host.replaceChildren();
  const rankedRules=choices.filter(c=>c.enabled && c.scored!==false);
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
    required.disabled=score.disabled=!c.enabled;wrap.append(title,required,score);const priority=rankedRules.indexOf(c);
    if(priority>=0){
      const controls=el('div');controls.className='vf-priority';
      controls.append(el('span','第 '+(priority+1)+' 优先'));
      for(const [step,label] of [[-1,'上移'],[1,'下移']]){
        const other=rankedRules[priority+step],button=el('button',label);
        button.type='button';button.className='ghost';button.disabled=!other;
        button.setAttribute('aria-label',label+' '+c.rule.name);
        button.onclick=()=>{
          const here=choices.indexOf(c),there=choices.indexOf(other);
          [choices[here],choices[there]]=[other,c];
          change(true);
          const moved=[...host.querySelectorAll('button')].find(b=>!b.disabled && b.getAttribute('aria-label')===label+' '+c.rule.name);
          (moved??host.querySelectorAll('.vf-rule-row')[there].querySelector('input')).focus();
        };
        controls.append(button);
      }
      wrap.append(controls);
    }
    host.append(wrap);
  }
}
$('pool').onchange=()=>{$('species-field').hidden=$('pool').value!=='list';};
$('rule-form').onsubmit=ev=>{
  ev.preventDefault();
  try{
    const pool=$('pool').value,species=pool==='list'?$('species').value.trim():'';
    const form=$('shape').value,card=$('card').checked,shiny=$('shiny').checked,min=Number($('min').value);
    const name=$('rule-name').value.trim()||[pool==='list'?species:pool==='legendary'?'传说':pool==='birds'?'伽勒尔三鸟':'',
      form?$('shape').selectedOptions[0].text:'',card?'背景':'',shiny?'闪光':'',min>1?'≥'+min+'只':''].filter(Boolean).join(' · ')||'任意精灵';
    const rule={name,form,card,shiny,pool,species,min};
    prepareGroups([rule],byName);
    const existing=choices.find(c=>sameRule(c.rule,rule));
    if(existing)existing.enabled=true;else choices.push({rule,enabled:true});
    $('custom').open=false;$('rule-error').textContent='';change(true);
  }catch(e){$('rule-error').textContent=e.message;}
};
function navButton(host,title,on,fn){
  const b=el('button',title);b.type='button';b.className='ghost';b.setAttribute('aria-pressed',String(on));b.onclick=fn;host.append(b);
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
function setPinned(ids,on){
  for(const id of ids){if(on)pinned.add(String(id));else pinned.delete(String(id));}
  const next=[...pinned];saveQueue=saveQueue.catch(()=>{}).then(()=>setMeta('value-finder-pinned-cids',next)).catch(e=>status(e.message));render();
}
function render(){
  const list=$('list'),pager=$('pages');list.replaceChildren();pager.replaceChildren();
  if(!ready&&!catalogDirectory.rows.length){actions.update([],[]);status('读取 LPM 账号列表…');return;}
  const thresholds=Object.entries(minimum()).filter(([,v])=>v!=null);
  $('resources').parentElement.querySelector('summary').textContent=thresholds.length?'培养资源 · '+thresholds.map(([k,v])=>resources[k]+' ≥ '+v.toLocaleString()).join('，'):'培养资源门槛';
  const active=choices.filter(c=>c.enabled);
  if(!matches){
    const evaluate=compilePicker(active.map(c=>c.rule),byName,active.map(c=>c.scored!==false));
    matches=new Map((report?.rows||[]).map(r=>{
      const meta=inventory.get(r.id);
      const complete=r.complete??(meta?.capturedAt===r.stamp?meta?.pokemonComplete:false);
      const row={...r,...evaluate(r.traits),complete:complete===true};
      return [r.id,{...row,...diagnoseRoster(row,active)}];
    }));
  }
  const unknown=diagnoseRoster(null,active);
  const allRows=catalogDirectory.rows.filter(c=>c.eligible).map(c=>matches.get(c.id)??{id:c.id,...unknown,groups:0,quantity:0,hits:[]});
  const byCid=new Map(allRows.map(r=>[r.id,r])),specified=[...pinned].map(id=>byCid.get(id)).filter(Boolean);
  const all=$('mode').value==='all',order=$('sort').value,min=minimum(),valid=Object.values(inputs).every(i=>i.validity.valid);
  const ranked=valid?allRows.filter(r=>r.satisfied&&($('include').checked||!pinned.has(r.id))&&!r.requiredMissing.length&&!r.requiredUnknown.length&&
    (!active.length||(all?r.groups===active.length:r.groups>0))&&meetsResources(r,min)):[];
  const value=r=>order==='groups'?r.points:order==='quantity'?r.rankQuantity:(r[order]??-1);
  const priorityIndices=active.flatMap((c,i)=>c.scored!==false?[i]:[]);
  ranked.sort((a,b)=>comparePriority(a.satisfied,b.satisfied,priorityIndices)||value(b)-value(a)||b.points-a.points||identity(a.id).ordinal-identity(b.id).ordinal);
  const ranks=new Map(ranked.map((r,i)=>[r.id,i+1]));
  const tabs=$('tabs');tabs.replaceChildren();
  for(const [key,title,arr] of [['rank','候选排行',ranked],['pin','指定名单',specified],['dir','全部账号',allRows]])
    navButton(tabs,title+' '+arr.length,source===key,()=>navigate(key));
  const filterBar=$('diagnostics');filterBar.replaceChildren();filterBar.hidden=source!=='pin';
  const filters={all:['全部',()=>true],must:['缺必选',r=>r.requiredMissing.length>0],low:['缺项较多',r=>r.missing.length>=Number($('threshold').value||3)],zero:['零命中',r=>r.zero],unknown:['未读取 / 不完整',r=>!r.complete]};
  if(source==='pin')for(const [key,[title,pred]] of Object.entries(filters)){
    navButton(filterBar,title+' '+specified.filter(pred).length,bucket===key,()=>{bucket=key;page=1;render();});
  }
  const query=$('query').value.trim().toLowerCase();
  const ordinal=query.match(/^#?(\d+)$/),cid=query.match(/^cid\s*[:：]?\s*(\d+)$/i);
  const rows=(source==='rank'?ranked:source==='pin'?specified.filter(filters[bucket][1]):allRows).filter(r=>{
    if(!query)return true;const c=identity(r.id);
    if(ordinal)return c.ordinal===Number(ordinal[1]);if(cid)return r.id===String(Number(cid[1]));
    return [c.label,c.username].some(v=>v.toLowerCase().includes(query));
  });
  const pages=Math.max(1,Math.ceil(rows.length/pageSize));page=Math.min(page,pages);
  const slice=rows.slice((page-1)*pageSize,page*pageSize);
  $('total').textContent=({rank:'候选排行',pin:'指定名单',dir:'全部账号'})[source]+' · '+rows.length;
  $('order-label').hidden=source!=='rank';actions.update(rows,slice,{pinned,ranked:source==='rank'});
  const fmt=n=>n==null?'未读取':n.toLocaleString('zh-CN');
  for(const r of slice){
    const c=identity(r.id),row=el('div'),who=el('label'),name=el('span'),evidence=el('div'),bag=el('div'),details=el('details'),summary=el('summary','明细');
    row.className='vf-result';who.className='vf-identity';name.append(el('strong',c.label||c.username),el('small','#'+c.ordinal+' · '+c.username+' · CID '+r.id));
    who.append(actions.checkbox(r),name);
    const badge=source==='rank'?'第 '+ranks.get(r.id)+' 名':!r.satisfied?'仓库未读取':r.zero?'零命中':r.requiredMissing.length?'缺必选':r.requiredUnknown.length?'必选项待核对':!r.complete?'快照不完整':'已读取';
    const tag=el('b',badge);tag.className='vf-badge';evidence.append(tag);
    if(r.satisfied)evidence.append(el('small','排行命中 '+r.points+'/'+r.total+' · 全部指标 '+r.groups+'/'+active.length));
    if(r.requiredMissing.length)evidence.append(el('small','缺 '+r.requiredMissing.join('、')));
    else if(r.missing.length>=Number($('threshold').value||3))evidence.append(el('small','缺 '+r.missing.length+' 项 · '+r.missing.slice(0,2).join('、')+(r.missing.length>2?' 等':'')));
    else if(r.hits.length)evidence.append(el('small',describeTrait(r.hits[0],byId)));
    bag.className='vf-bag';bag.append(el('span','星尘 '+fmt(r.dust)),el('small','彩糖 '+fmt(r.candy)+' · XL '+fmt(r.xl)));
    details.append(summary);details.ontoggle=()=>{if(details.open&&details.children.length===1){
      const info=el('div');info.className='vf-detail';
      if(r.satisfied){info.append(el('small','快照 '+new Date(r.stamp).toLocaleString()));for(const t of r.hits)info.append(el('div',describeTrait(t,byId)));}
      if(r.missing.length)info.append(el('div','未达指标　'+r.missing.join('、')));
      if(r.unknown.length)info.append(el('div','待确认　'+r.unknown.join('、')));
      details.append(info);
    }};
    row.append(who,evidence,bag,details);list.append(row);
  }
  if(!rows.length)list.append(el('p',source==='pin'&&!specified.length?'导入名单并勾选「同时加入指定名单」，或从已选账号加入。':source==='rank'&&!report?'点击「更新仓库结果」读取已有快照。':'当前没有匹配账号。'));
  if(pages>1)pager.append(createPagination({page,pages,total:rows.length,label:'账号分页',onPage:n=>{page=n;render();}}));
  status(!valid&&source==='rank'?'资源门槛请填写非负整数。':(report?'仓库更新于 '+new Date(report.at).toLocaleString():'尚未更新仓库结果')+' · 轮换序号按完整账号列表计算'+(report?.failed?' · '+report.failed+' 个快照读取失败':''));
}
async function scan(){
  if(busy||!ready)return;busy=true;$('controls').disabled=$('run').disabled=true;
  $('import').disabled=true;$('import-panel').hidden=true;actions.update([],[]);$('list').replaceChildren();$('pages').replaceChildren();
  try{
    await refreshDirectory(true);
    const accounts=[...inventory.values()].filter(a=>directory.has(String(a.credentialId))&&snapshotEligible(a));
    const old=new Map((report?.rows||[]).map(r=>[r.id,r])),rows=[];let failed=0;
    for(let i=0;i<accounts.length;i++){
      const a=accounts[i],id=String(a.credentialId),saved=old.get(id);
      if(i%25===0){status('读取仓库 '+(i+1)+' / '+accounts.length);await new Promise(resolve=>setTimeout(resolve,0));}
      try{
        let traits=saved?.traits,source=a;
        if(!traits||!a.capturedAt||saved.stamp!==a.capturedAt){
          const snap=await getAccountSnapshot(id);if(!snap||!snapshotEligible(snap.account))continue;
          traits=indexPokemon(snap.pokemon,formIds);source=snap.account;
        }
        rows.push({id,complete:source.pokemonComplete===true,stamp:source.capturedAt,label:[source.label,source.gameAccount,source.playerName].filter(Boolean).join(' · '),...readResources(source),traits});
      }catch{failed++;}
    }
    const next={rows,at:Date.now(),failed};
    await setMeta('cultivation-picker-index-v1',next);report=next;matches=null;page=1;render();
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
$('mode').onchange=$('sort').onchange=$('include').onchange=()=>change();
$('threshold').onchange=()=>{if(!$('threshold').value||!$('threshold').validity.valid)$('threshold').value=3;change();};
$('query').oninput=()=>{page=1;render();};$('run').onclick=scan;
async function open(){
  if(busy||opening)return opening;
  opening=(async()=>{
    try{
      loading??=(async()=>{
        const json=path=>fetch(path).then(r=>r.json());
        const [catalog,identityMap,cfg,saved,index,pins]=await Promise.all([json('catalogs/collection.json'),json('catalogs/identity.json'),
          getMeta('value-finder-current'),getMeta('value-finder-presets'),getMeta('cultivation-picker-index-v1'),getMeta('value-finder-pinned-cids')]);
        for(const s of catalog.species){byId.set(s.id,s.zh||s.en);for(const v of [s.id,s.zh,s.zhHant,s.en].filter(Boolean))byName.set(String(v).toLowerCase(),s.id);}
        pinned=new Set((pins??[]).map(String));formIds=identityMap.forms;presets=saved||{};report=index;presetOptions();apply(cfg);void actions.restore();
      })();
      await loading;await refreshDirectory();ready=true;$('import').disabled=$('controls').disabled=$('run').disabled=false;render();
    }catch(e){loading=null;ready=false;$('import').disabled=$('controls').disabled=$('run').disabled=true;directory=new Set();render();status(e.message);}
    finally{opening=null;}
  })();
  return opening;
}
document.querySelector('[data-view="scores"]').addEventListener('click',open);
const view=document.getElementById('view-scores');
new MutationObserver(()=>{if(!view.hidden)void open();}).observe(view,{attributes:true,attributeFilter:['hidden']});
if(!view.hidden)void open();
