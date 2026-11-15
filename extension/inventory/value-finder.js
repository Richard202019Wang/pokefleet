import {getMeta,setMeta,getAccounts,getAccountSnapshot} from '../lib/inventory_db.js';
import {createPagination} from '../ui/pagination.js';
import {shape,forms,hasCard} from './account-score.js';
import {defaultGroups,prepareGroups,matchGroups,accepts,readDirectory} from './value-groups.js';

const $=id=>document.getElementById(id);
const el=(tag,text)=>{const n=document.createElement(tag); if(text!=null)n.textContent=text;return n;};
const blank=()=>({name:'',form:'',card:false,shiny:false,pool:'any',species:'',min:1});
let groups=structuredClone(defaultGroups), cache=null, directory=new Set(), page=1, presets={}, ready=false,busy=false;
const byName=new Map(), byId=new Map();
const status=text=>{$('vf-status').textContent=text;};
function readConfig(){return {groups,mode:$('vf-mode').value,order:$('vf-sort').value};}
function button(text,fn){const b=el('button',text);b.type='button';b.onclick=fn;return b;}
function drawGroups(){
  const host=$('vf-groups');host.replaceChildren();
  groups.forEach((g,i)=>{
    if(i)host.append(el('small',$('vf-mode').value==='all'?'并且':'或者'));
    const card=el('fieldset');card.className='vf-card';
    const legend=el('legend','条件组 '+(i+1));card.append(legend);
    function field(title,input,key){
      const label=el('label',title);label.append(input);card.append(label);
      if(input.type==='checkbox')input.checked=g[key];else input.value=g[key];
      input.oninput=()=>{g[key]=input.type==='checkbox'?input.checked:key==='min'?Number(input.value):input.value;
        if(key==='pool')drawGroups(); render();};
    }
    function select(title,key,choices){
      const input=el('select');for(const [value,name] of choices)input.add(new Option(name,value));field(title,input,key);
    }
    field('组名',el('input'),'name');
    select('形态','form',[['','任意形态'],['dmax','极巨化'],['gmax','超极巨化'],['normal','普通']]);
    for(const [key,title] of [['card','有背景'],['shiny','闪光']]){const input=el('input');input.type='checkbox';field(title,input,key);}
    select('精灵范围','pool',[['any','所有物种'],['legendary','传说宝可梦'],['list','自选名单']]);
    if(g.pool==='list'){const input=el('input');input.placeholder='耿鬼, 150, 384';field('名称或编号（逗号分隔）',input,'species');}
    const n=el('input');n.type='number';n.min=1;field('至少几只',n,'min');
    card.append(button('复制组',()=>{groups.splice(i+1,0,{...g});drawGroups();render();}));
    const remove=button('删除组',()=>{groups.splice(i,1);drawGroups();render();});remove.disabled=groups.length===1;card.append(remove);host.append(card);
  });
}
function summary(p){
  return [forms[shape(p)],byId.get(Number(p.speciesId))||p.name||'#'+p.speciesId,hasCard(p)?'背景':'',p.shiny?'闪光':'',p.level?'Lv.'+p.level:''].filter(Boolean).join(' ');
}
function render(){
  const list=$('vf-list'),pager=$('vf-pages');list.replaceChildren();pager.replaceChildren();
  if(busy)return;
  if(!cache || cache.key!==JSON.stringify(groups)){status('点击「更新结果」按当前条件评估仓库快照');return;}
  const query=$('vf-query').value.trim().toLowerCase();
  const rows=cache.rows.filter(r=>directory.has(r.id)&&r.label.toLowerCase().includes(query)&&accepts(r.counts,$('vf-mode').value));
  const rank=r=>$('vf-sort').value==='groups'?r.counts.filter(Boolean).length:r.counts[Number($('vf-sort').value)]||0;
  rows.sort((a,b)=>rank(b)-rank(a)||a.label.localeCompare(b.label));
  const pages=Math.max(1,Math.ceil(rows.length/25));page=Math.min(page,pages);
  status(rows.length+' 个匹配账号 · 上次更新 '+new Date(cache.at).toLocaleString()+(cache.failed?' · '+cache.failed+' 个快照读取失败':''));
  for(const r of rows.slice((page-1)*25,page*25)){
    const d=el('details');d.className='collection-change';const s=el('summary');s.append(el('strong',r.label));
    s.append(el('span',r.counts.map((v,i)=>v?(groups[i].name||'第 '+(i+1)+' 组')+' ×'+v:'').filter(Boolean).join(' · ')));
    s.append(el('small',r.examples.filter(Boolean).slice(0,2).join(' ｜ ')));d.append(s);
    d.ontoggle=()=>{if(d.open&&d.children.length===1)r.details.forEach((lines,i)=>{if(lines.length)d.append(el('p',(groups[i].name||'组 '+(i+1))+'：'+lines.join('、')));});};list.append(d);
  }
  pager.append(createPagination({page,pages,total:rows.length,label:'价值账号分页',onPage:n=>{page=n;render();}}));
}
function orderOptions(order=$('vf-sort').value){
  const select=$('vf-sort');select.replaceChildren(new Option('命中组数最多','groups'));
  groups.forEach((g,i)=>select.add(new Option((g.name||'第 '+(i+1)+' 组')+' 数量最多',String(i))));
  select.value=[...select.options].some(o=>o.value===order)?order:'groups';
}
async function scan(){
  if(busy||!ready)return;
  try{
    const rules=prepareGroups(groups,byName),key=JSON.stringify(groups);
    busy=true;$('vf-controls').disabled=true;status('读取账号状态…');directory=await readDirectory();
    const accounts=(await getAccounts()).filter(a=>directory.has(String(a.credentialId)));
    const old=new Map((cache?.key===key?cache.rows:[]).map(r=>[r.id,r]));const rows=[];let failed=0;
    for(const [i,a] of accounts.entries()){
      const id=String(a.credentialId),label=[a.label,a.gameAccount,a.playerName,'CID '+id].filter((x,i,all)=>x&&all.indexOf(x)===i).join(' · ');
      const saved=old.get(id);
      if(saved&&a.capturedAt&&saved.stamp===a.capturedAt){rows.push({...saved,label});continue;}
      if(i%20===0)status('读取仓库 '+(i+1)+' / '+accounts.length);
      try{
        const snap=await getAccountSnapshot(a.credentialId);if(!Array.isArray(snap?.pokemon))throw Error();
        const hits=matchGroups(snap.pokemon,rules),details=hits.map(h=>h.map(summary));
        rows.push({id,label,stamp:a.capturedAt,counts:hits.map(h=>h.length),examples:details.map(h=>h[0]),details});
      }catch{failed++;}
    }
    const next={key,rows,at:Date.now(),failed};await setMeta('value-finder-report',next);cache=next;page=1;
    await setMeta('value-finder-current',readConfig());busy=false;render();
  }catch(e){status(e.message);}finally{busy=false;$('vf-controls').disabled=false;}
}
function apply(config){
  groups=structuredClone(config?.groups||defaultGroups);$('vf-mode').value=config?.mode||'any';drawGroups();orderOptions(config?.order);page=1;render();
}
function presetOptions(){const s=$('vf-presets');s.replaceChildren(new Option('选择常用筛选',''));Object.keys(presets).forEach(k=>s.add(new Option(k,k)));}
$('vf-add').onclick=()=>{groups.push(blank());drawGroups();orderOptions();render();};
$('vf-groups').addEventListener('click',()=>orderOptions());
$('vf-groups').addEventListener('change',()=>orderOptions());
$('vf-mode').onchange=()=>{page=1;drawGroups();render();};
$('vf-sort').onchange=$('vf-query').oninput=()=>{page=1;render();};
$('vf-run').onclick=scan;
$('vf-save').onclick=async()=>{try{
  prepareGroups(groups,byName);const name=$('vf-name').value.trim();if(!name)throw Error('请先填写筛选名称');
  const next={...presets,[name]:structuredClone(readConfig())};await setMeta('value-finder-presets',next);presets=next;presetOptions();$('vf-presets').value=name;status('已保存「'+name+'」');
}catch(e){status(e.message);}};
$('vf-presets').onchange=()=>{const name=$('vf-presets').value;if(name){$('vf-name').value=name;apply(presets[name]);}};
let loading;
async function open(){
  if(busy)return;
  try{if(!ready){
    loading??=(async()=>{const [catalog,current,saved,report]=await Promise.all([fetch('catalogs/collection.json').then(r=>r.json()),getMeta('value-finder-current'),getMeta('value-finder-presets'),getMeta('value-finder-report')]);
      for(const s of catalog.species){byId.set(s.id,s.zh||s.en);for(const v of [s.id,s.zh,s.zhHant,s.en].filter(Boolean))byName.set(String(v).toLowerCase(),s.id);}
      presets=saved||{};cache=report;presetOptions();apply(current);ready=true;})();
    await loading;
  }directory=await readDirectory();$('vf-controls').disabled=false;render();}
  catch(e){loading=null;directory=new Set();render();status(e.message);}
}
document.querySelector('[data-view="scores"]').addEventListener('click',open);
new MutationObserver(()=>{if(!$('view-scores').hidden)void open();}).observe($('view-scores'),{attributes:true,attributeFilter:['hidden']});
if(!$('view-scores').hidden)void open();
