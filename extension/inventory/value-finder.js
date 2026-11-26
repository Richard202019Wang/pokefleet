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
let choices=[],presets={},report=null,live=new Map(),directory=new Set(),formIds={};
let page=1,matches=null,busy=false,ready=false,loading,opening,saveQueue=Promise.resolve();
const identity=id=>live.get(String(id))??{id:Number(id),username:'CID '+id,label:''};
async function refreshDirectory(){
  let rows;
  try{rows=await readDirectoryCredentials();}catch(e){directory=new Set();throw e;}
  live=new Map(rows.map(r=>[String(r.id),{id:Number(r.id),username:r.auth_username||'CID '+r.id,label:r.label||''}]));
  directory=activeDirectory(rows);
}
const actions=installValuePanel({list:$('list'),pager:$('pages'),identity,refreshDirectory:async()=>{await refreshDirectory();render();}});
for(const [k,name] of Object.entries(resources)){
  const l=el('label',name+' ≥ '),i=el('input');i.type='number';i.min=0;i.step=1;i.placeholder='不限';
  i.oninput=()=>change();inputs[k]=i;l.append(i);$('resources').append(l);
}
const minimum=()=>Object.fromEntries(Object.entries(inputs).map(([key,i])=>[key,i.value===''?null:Number(i.value)]));
const config=()=>({version:2,choices:structuredClone(choices),mode:$('mode').value,order:$('sort').value,minimum:minimum()});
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
  matches=null;page=1;drawChoices();render();
}
function drawChoices(){
  const host=$('groups');host.replaceChildren();
  for(const c of choices){
    const wrap=el('span');wrap.className='vf-choice';
    const b=el('button',(c.enabled?'✓ ':'＋ ')+c.rule.name);b.type='button';b.className='ghost';
    b.setAttribute('aria-pressed',String(c.enabled));
    b.onclick=()=>{c.enabled=!c.enabled;change(true);};wrap.append(b);
    if(!c.builtin){
      const remove=el('button','×');remove.type='button';remove.className='ghost';
      remove.setAttribute('aria-label','删除条件 '+c.rule.name);
      remove.onclick=()=>{choices=choices.filter(other=>other!==c);change(true);};wrap.append(remove);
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
function render(){
  const thresholds=Object.entries(minimum()).filter(([,v])=>v!=null);
  $('resources').parentElement.querySelector('summary').textContent=thresholds.length
    ?'培养资源门槛 · '+thresholds.map(([k,v])=>resources[k]+' ≥ '+v.toLocaleString()).join('，'):'培养资源门槛';
  const list=$('list'),pager=$('pages');list.replaceChildren();pager.replaceChildren();
  $('total').textContent='候选账号';
  const empty=message=>{actions.update([],[]);status(message);};
  if(!report)return empty('点击「更新仓库结果」读取已保存的仓库快照。');
  if(Object.values(inputs).some(i=>!i.validity.valid))return empty('资源门槛请填写非负整数，留空表示不限。');
  const enabled=choices.filter(c=>c.enabled).map(c=>c.rule);
  if(!matches){
    try{
      const evaluate=compilePicker(enabled,byName);
      matches=report.rows.map(r=>({...r,...(enabled.length?evaluate(r.traits):{groups:0,quantity:0,hits:[]})}));
    }catch(e){return empty(e.message);}
  }
  const all=$('mode').value==='all',order=$('sort').value,query=$('query').value.trim().toLowerCase(),min=minimum();
  const rows=matches.filter(r=>directory.has(r.id)&&(!enabled.length||(all?r.groups===enabled.length:r.groups>0))&&meetsResources(r,min)
    &&(!query||[r.id,r.label,identity(r.id).label,identity(r.id).username].some(s=>s.toLowerCase().includes(query))));
  rows.sort((a,b)=>(b[order]??-1)-(a[order]??-1)||b.quantity-a.quantity||a.label.localeCompare(b.label,'zh',{numeric:true})||Number(a.id)-Number(b.id));
  const pages=Math.max(1,Math.ceil(rows.length/pageSize));page=Math.min(page,pages);
  const slice=rows.slice((page-1)*pageSize,page*pageSize);
  $('total').textContent='候选账号 · '+rows.length;actions.update(rows,slice);
  const fmt=n=>n==null?'未读取':n.toLocaleString('zh-CN');
  for(const r of slice){
    const d=el('details'),s=el('summary'),account=identity(r.id),who=el('div'),why=el('div'),bag=el('div');
    who.append(el('strong',account.label||account.username),el('small',account.username+' · CID '+r.id));
    why.append(el('strong',r.hits.length?describeTrait(r.hits[0],byId):'仅按账号资源筛选'),el('small',r.groups+' 项条件 · '+r.quantity+' 只命中'));
    bag.className='vf-bag';bag.append(el('span','星尘 '+fmt(r.dust)),el('small','彩糖 '+fmt(r.candy)+' · XL '+fmt(r.xl)));
    s.append(who,why,bag);d.append(s);
    d.ontoggle=()=>{if(d.open&&d.children.length===1){
      const detail=el('div');detail.className='vf-detail';detail.append(el('small','仓库快照 '+new Date(r.stamp).toLocaleString()));
      for(const t of r.hits)detail.append(el('div',describeTrait(t,byId)));
      d.append(detail);
    }};
    const row=el('div');row.className='vf-account-row';row.append(actions.checkbox(r),d);list.append(row);
  }
  if(!rows.length)list.append(el('p','当前没有符合条件的账号。'));
  if(pages>1)pager.append(createPagination({page,pages,total:rows.length,label:'候选账号分页',onPage:n=>{page=n;render();}}));
  status('最近更新 '+new Date(report.at).toLocaleString()+' · 仅显示正常账号'+(report.failed?' · '+report.failed+' 个仓库读取失败':''));
}
async function scan(){
  if(busy||!ready)return;busy=true;$('controls').disabled=$('run').disabled=true;
  actions.reset();actions.update([],[]);$('list').replaceChildren();$('pages').replaceChildren();
  try{
    await refreshDirectory();
    const accounts=(await getAccounts()).filter(a=>directory.has(String(a.credentialId))&&snapshotEligible(a));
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
        rows.push({id,stamp:source.capturedAt,label:[source.label,source.gameAccount,source.playerName].filter(Boolean).join(' · '),...readResources(source),traits});
      }catch{failed++;}
    }
    const next={rows,at:Date.now(),failed};
    await setMeta('cultivation-picker-index-v1',next);report=next;matches=null;page=1;render();
  }catch(e){render();status('更新失败：'+e.message);}
  finally{busy=false;$('controls').disabled=$('run').disabled=false;}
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
$('mode').onchange=$('sort').onchange=()=>change();
$('query').oninput=()=>{page=1;render();};$('run').onclick=scan;
async function open(){
  if(busy||opening)return opening;
  opening=(async()=>{
    try{
      loading??=(async()=>{
        const json=path=>fetch(path).then(r=>r.json());
        const [catalog,identityMap,cfg,saved,index]=await Promise.all([json('catalogs/collection.json'),json('catalogs/identity.json'),
          getMeta('value-finder-current'),getMeta('value-finder-presets'),getMeta('cultivation-picker-index-v1')]);
        for(const s of catalog.species){byId.set(s.id,s.zh||s.en);for(const v of [s.id,s.zh,s.zhHant,s.en].filter(Boolean))byName.set(String(v).toLowerCase(),s.id);}
        formIds=identityMap.forms;presets=saved||{};report=index;presetOptions();apply(cfg);void actions.restore();
      })();
      await loading;await refreshDirectory();ready=true;$('controls').disabled=$('run').disabled=false;render();
    }catch(e){loading=null;ready=false;$('controls').disabled=$('run').disabled=true;directory=new Set();render();status(e.message);}
    finally{opening=null;}
  })();
  return opening;
}
document.querySelector('[data-view="scores"]').addEventListener('click',open);
const view=document.getElementById('view-scores');
new MutationObserver(()=>{if(!view.hidden)void open();}).observe(view,{attributes:true,attributeFilter:['hidden']});
if(!view.hidden)void open();
