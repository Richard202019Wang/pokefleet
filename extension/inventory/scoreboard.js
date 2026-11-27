import '../ui/search-input.js';
import {accountSearchKey} from '../lib/account_search.js';
import {getAccounts,getAccountSnapshot,getMeta,setMeta} from '../lib/inventory_db.js';
import {createPagination} from '../ui/pagination.js';
import {defaults,evaluate,forms,hasCard,shape} from './account-score.js';

import {activeDirectory,readDirectoryCredentials} from './value-groups.js';
let eligible = new Set();
const $=id=>document.getElementById(id);
const make=(tag,text)=>{const node=document.createElement(tag); if(text!=null) node.textContent=text; return node;};
const pageSize=20, settingsKey='account-score-v1';
let settings, rows=[], page=1, revision=0, initialized=false, names=new Map();
const categories={any:'不限',bg:'背景闪',shiny:'闪光'};
const controls=[
  ['group','计分表',{collection:'收藏',battle:'极巨战力'}],
  ['dex','图鉴编号'],['form','形态',{'':'不限',normal:'普通',dmax:'极巨',gmax:'超极巨'}],
  ['kind','收藏条件',categories],['card','背卡编号'],['level','最低等级'],['move','招式编号'],
  ['points','分值'],['bonus','计分方式',{'':'基础分',yes:'叠加加分'}],
];

function addRule(rule={group:'collection',points:1}) {
  const line=make('div'); line.className='collection-controls';
  for (const [key,label,options] of controls) {
    const field=make('label',label); field.className='collection-field';
    const input=make(options?'select':'input'); input.name=key;
    if (options) for(const [value,title] of Object.entries(options)) input.add(new Option(title,value));
    if(!options){input.type='number';input.min=key==='points'?'0':'1';input.step=key==='points'||key==='level'?'any':'1';input.style.width='7em';}
    if (key==='points') input.required=true;
    if (key==='bonus') input.value=rule.bonus?'yes':'';
    else if(rule[key]!=null) input.value=rule[key];
    field.append(input);line.append(field);
  }
  const remove=make('button','删除');remove.type='button';remove.onclick=()=>line.remove();line.append(remove);
  $('score-rules').append(line);
}

function describe(r){
  return [r.dex && '#'+r.dex,forms[r.form],categories[r.kind]!=='不限'&&categories[r.kind],
    r.card && '背卡 '+r.card,r.level && 'Lv≥'+r.level,r.move && '招式 '+r.move]
    .filter(Boolean).join(' · ') || (r.group==='battle'?'极巨／超极巨':'任意精灵');
}

function detailName(hit) {
  const {p,form}=hit;
  const species=names.get(Number(p.speciesId))||p.name||'#'+p.speciesId;
  return [forms[form]+species,hasCard(p)?(p.shiny?'背景闪':'背景')+(p.locationCardId?' #'+p.locationCardId:''):p.shiny?'闪光':'',
    'Lv '+(p.level??'未知'), 'CP '+(p.cp??'未知')].filter(Boolean).join(' · ');
}

function render(){
  const key=$('score-order').value, query=accountSearchKey($('score-search').value);
  const filtered=rows.filter(r=>accountSearchKey([r.label,r.searchAliases].join(' ')).includes(query)).sort((a,b)=>(b[key]??-Infinity)-(a[key]??-Infinity)||a.label.localeCompare(b.label));
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize));page=Math.min(page,pages);
  const list=$('score-list');list.replaceChildren();
  for(const row of filtered.slice((page-1)*pageSize,page*pageSize)){
    const d=make('details');d.className='collection-change';
    const summary=make('summary');summary.append(make('strong',row.label),make('span',row.error?'未知':'收藏 '+row.collection+'　战力 '+row.battle+'　综合 '+row.total));
    if(row.highlight) summary.append(make('small',row.highlight));
    d.append(summary);list.append(d);
    d.ontoggle=()=>{
      if(!d.open||d.children.length>1)return;
      const body=make('div');d.append(body);
      body.append(make('p',row.error||('快照 '+(row.at?new Date(row.at).toLocaleString():'时间未知')+
        (row.unknown?' · '+row.unknown+' 只形态未知，未计入战力':''))));
      if(!row.details?.length){body.append(make('p','没有可显示的命中明细'));return;}
      const lines=make('div'),pager=make('div');body.append(lines,pager);
      function detailsPage(n){
        lines.replaceChildren(...row.details.slice((n-1)*20,n*20).map(s=>make('p',s)));
        pager.replaceChildren(createPagination({page:n,pages:Math.ceil(row.details.length/20),total:row.details.length,onPage:detailsPage,label:'精灵明细分页'}));
      }
      detailsPage(1);
    };
  }
  if(!filtered.length)list.append(make('p','没有匹配的账号快照'));
  $('score-pages').replaceChildren(createPagination({page,pages,total:filtered.length,onPage:n=>{page=n;render();},label:'账号评估分页'}));
}

const resultKey='account-score-result-v1';
let report=null;
let namesByCid=new Map();
function useDirectory(credentials){
  eligible=activeDirectory(credentials);
  namesByCid=new Map(credentials.map(c=>[String(c.id),[c.label,c.auth_username].filter(Boolean).join(' · ')]));
}
function showReport(){
  rows=(report?.rows??[]).filter(row=>eligible.has(String(row.cid??row.label.match(/CID (\d+)$/)?.[1]))).map(row=>{
    const cid=String(row.cid??row.label.match(/CID (\d+)$/)?.[1]);
    const name=namesByCid.get(cid);return name?{...row,label:name+' · CID '+cid,searchAliases:row.label}:row;
  });page=1;render();
  $('score-status').textContent=report
    ? '上次评估 '+new Date(report.at).toLocaleString()+' · '+rows.length+' 个账号 · 跳过异常快照 '+report.excluded+' 个 · 已移出账号 '+report.missing+' 个'+
      (JSON.stringify(report.config)!==JSON.stringify(settings)?' · 规则已更改，点「重新评估」应用':'')
    : '尚无评估结果，点「重新评估」开始';
}
async function scan(){
  const token=++revision,config=settings;const result=[];
  try{
    $('score-refresh').disabled=true;
    const reply=await new Promise(resolve=>chrome.runtime.sendMessage({cmd:'getState'},r=>resolve(chrome.runtime.lastError?null:r)));
    if(!reply?.ok||!reply.data?.loggedIn||!Array.isArray(reply.data.credentials))throw Error('无法核对当前账号状态，请登录 LPM 后重试');
    const directory=new Map(reply.data.credentials.map(c=>[String(c.id),c]));
    useDirectory(reply.data.credentials);
    let excluded=0,missing=0;
    const accounts=(await getAccounts()).filter(a=>{
      const credential=directory.get(String(a.credentialId));
      if(!credential){missing++;return false;}
      if(credential.account_status&&!/^(active|ok|normal|good)$/i.test(credential.account_status)){excluded++;return false;}
      return true;
    });
    for(const [index,a] of accounts.entries()){
      if(token!==revision)return;
      $('score-status').textContent='读取快照 '+(index+1)+' / '+accounts.length;
      const label=[a.label,a.gameAccount,a.playerName].filter((s,i,all)=>s&&all.indexOf(s)===i).join(' · ')+' · CID '+a.credentialId;
      try{
        const snap=await getAccountSnapshot(a.credentialId);
        if(!snap)throw Error('缺少仓库快照');
        const s=evaluate(snap.pokemon,config);
        const details=s.hits.map(h=>detailName(h)+' ｜ '+(h.group==='battle'?'战力':'收藏')+' +'+h.score+' ｜ '+h.applied.map(r=>describe(r)+' +'+r.points).join('，'));
        const featured=[...s.hits].sort((a,b)=>b.score-a.score);
        const highlight=featured.length ? detailName(featured[0]) : '';
        result.push({cid:String(a.credentialId),label,highlight,collection:s.collection,battle:s.battle,total:Number((config.cw*s.collection+config.bw*s.battle).toFixed(2)),
          at:snap.capturedAt,details,unknown:snap.pokemon.filter(p=>shape(p)==='unknown').length});
      }catch(error){result.push({cid:String(a.credentialId),label,error:'读取失败：'+error.message});}
    }
    if(token!==revision)return;
    const next={rows:result,excluded,missing,config,at:Date.now()};
    await setMeta(resultKey,next);report=next;showReport();
  }catch(error){if(token===revision)$('score-status').textContent='评估未完成：'+error.message;}
  finally{$('score-refresh').disabled=false;}
}

$('score-add').onclick=()=>addRule();
$('score-form').onsubmit=async event=>{
  event.preventDefault();
  const rules=Array.from($('score-rules').children,line=>{
    const r=Object.fromEntries(Array.from(line.querySelectorAll('[name]'),e=>[e.name,e.value]));
    r.points=Number(r.points);r.bonus=r.bonus==='yes';return r;
  });
  const next={rules,top:Number($('score-top').value),cw:Number($('score-cw').value),bw:Number($('score-bw').value)};
  try{await setMeta(settingsKey,next);settings=next;showReport();}
  catch(error){$('score-status').textContent='保存失败：'+error.message;}
};
$('score-refresh').onclick=()=>{if(settings)void scan();};
for(const id of ['score-search','score-order'])$(id).oninput=()=>{page=1;render();};
document.querySelector('[data-view="scores"]').addEventListener('click',async()=>{
  try {useDirectory(await readDirectoryCredentials());}catch(error){eligible=new Set();showReport();$('score-status').textContent=error.message;return;}
  if(initialized){showReport();return;}initialized=true;
  try{
    settings=await getMeta(settingsKey)??defaults;
    const catalog=await fetch('catalogs/collection.json').then(r=>r.json()).catch(()=>({}));
    names=new Map((catalog.species??[]).map(s=>[s.id,s.zh||s.en]));
    $('score-rules').replaceChildren();settings.rules.forEach(addRule);
    for(const [id,key] of [['score-top','top'],['score-cw','cw'],['score-bw','bw']])$(id).value=settings[key];
    report=await getMeta(resultKey);showReport();
  }catch(error){initialized=false;$('score-status').textContent=error.message;}
});
