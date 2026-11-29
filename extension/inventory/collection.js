import {trainingPage} from '../lib/collection_training_index.js';
import {accountSearchKey} from '../lib/account_search.js';
import { createPagination } from "../ui/pagination.js";
import {buildTargets,currentTargetStatus,historyTargetStatus,historicalTargetWithStock,targetUnknownReason} from '../lib/collection_catalog.js';
import {diagnosticReason,DIAGNOSTIC_PREFIX} from '../lib/collection_diagnostic.js';
import {loadVariantCatalog,refreshVariantCatalog} from './collection-catalog-store.js';
import {ensureTrainingSummaries,getMetaValues,getAccountSnapshot,getAuditRecords,getMeta,setMeta} from '../lib/inventory_db.js';
import {stockChanged,keepChange,CATEGORY_LABELS,STAT_LABELS,pokemonCategory,summarizeStock,dexStatus,csvText} from '../lib/collection_data.js';
import {AUDIT_SETTINGS_KEY,auditItemEvidence} from '../lib/collection_audit.js';

const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const n=v=>v==null?'未提供':Number(v).toLocaleString(undefined,{maximumFractionDigits:1});
const time=v=>v?new Date(v).toLocaleString():'未采集';
const label=a=>a?.label||a?.gameAccount||`CID ${a?.credentialId??'?'}`;
const button=(text,fn,cls='ghost')=>{const e=el('button',cls,text);e.type='button';e.addEventListener('click',fn);return e;};
function select(id,options){const e=el('select');e.id=id;for(const [v,t] of options)e.add(new Option(t,v));return e;}
function input(id,placeholder,type='search'){const e=el('input');e.id=id;e.type=type;e.placeholder=placeholder;e.setAttribute('aria-label',placeholder);return e;}
function download(name,rows){const url=URL.createObjectURL(new Blob([csvText(rows)],{type:'text/csv;charset=utf-8'}));const a=el('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function table(headers,rows){const wrap=el('div','collection-table-wrap'),t=el('table','collection-table'),thead=el('thead'),tr=el('tr');for(const h of headers)tr.append(el('th',null,h));thead.append(tr);t.append(thead);const body=el('tbody');for(const row of rows){const r=el('tr');for(const item of row){const c=el('td');if(item instanceof Node)c.append(item);else c.textContent=String(item??'—');r.append(c);}body.append(r);}t.append(body);wrap.append(t);return wrap;}
function note(text,kind=''){return el('p','collection-note '+kind,text);}
function empty(text){return el('div','collection-empty',text);}
function field(labelText,control){const l=el('label','collection-field');l.append(el('span',null,labelText),control);return l;}
const tabs=[['dex','图鉴检查'],['overview','账号统计'],['changes','收藏变化'],['audits','任务对账'],['medals','奖牌目标'],['training','培养检查'],['diagnostics','采集诊断']];
const categories=[...Object.entries(CATEGORY_LABELS),['form','地区 / 其他形态']];
const DEFAULT_STATS=['numPokemonCaptured','experience','level'];

export function installCollection({onPendingUpdate=()=>{},getAccounts,showAccount,showPokemon,send,toast,openFinder}){
 const root=document.getElementById('view-collection');let tab='dex',records={},loadedSignature='',catalog=null,catalogError=null,sequence=0,exportRows=[],page=1;
 const snapshots=new Map(), recordStamps=new Map(), legacyCounts=new Map();
 let namesFor=null, powerupCosts=null, exportTraining=null;let mounted=false;let nameMap=new Map();let variantCatalog=null;let accountRequested=null;let scopeInitialized=false;
 const heading=el('div','collection-heading');const title=el('div');title.append(el('span','collection-eyebrow','POKEFLEET · COLLECTION'),el('h2',null,'图鉴与统计'),note('当前 LPM 空间 · 历史登记与实际持有，分开核对。'));
 heading.append(title,button('更新在线账号',async()=>{const r=await send({cmd:'captureOnlineInventory'});toast(r.ok?'已请求更新在线账号':r.error);},'collection-primary'));root.append(heading);
 const nav=el('div','collection-tabs');nav.setAttribute('role','tablist');for(const [id,text] of tabs){const b=button(text,()=>{tab=id;page=1;void render();});b.dataset.collectionTab=id;b.setAttribute('role','tab');nav.append(b);}root.append(nav);
 const tools=el('div','collection-toolbar');const scope=select('collection-account',[['','全部仓库账号']]);scope.setAttribute('aria-label','图鉴与统计账号范围');const query=input('collection-query','精灵中文 / 英文 / 编号 / 装扮 / 背景名称');const refresh=button('重新核对',()=>{loadedSignature='';snapshots.clear();legacyCounts.clear();recordStamps.clear();void render();});const csv=button('导出当前结果',async()=>{
   const seq=sequence;csv.disabled=true;
   try { const rows=exportTraining?await exportTraining():exportRows;
     if(seq===sequence && rows)download(`PokeFleet-${tab}-${new Date().toISOString().slice(0,10)}.csv`,rows);
   }catch(e){toast('导出失败：'+e.message);}finally{if(seq===sequence)csv.disabled=false;}
 });const accountQuery=input('collection-account-query','搜索账号名称或 CID');accountQuery.addEventListener('input',()=>{loadedSignature='';page=1;void render();});tools.append(field('查找账号',accountQuery),field('当前账号',scope),field('精灵与收藏搜索',query),refresh,csv);root.append(tools);
 const filters=el('div','collection-controls'),status=note(''),content=el('div','collection-content');status.setAttribute('role','status');root.append(filters,status,content);
 const controls={mode:select('collection-dex-mode',[['current','现有仓库'],['history','历史图鉴']]),category:select('collection-category',categories),state:select('collection-dex-state',[['all','全部状态'],['owned','已登记 / 已持有'],['missing','缺少'],['unknown','无法确认']]),targets:input('collection-targets','可选：目标编号，例如 150,384','text'),sort:select('collection-sort',[['level','等级 · 从高到低'],['shiny','持有闪光 · 从多到少'],['capturedAt','最近采集优先']]),level:select('collection-target-level',[['40','40 级'],['50','50 级']])};
 for(const control of [scope,query,...Object.values(controls)])control.addEventListener('input',()=>{page=1;void render();});
 async function load(seq) {
   const currentTab = tab;
   if (currentTab === 'dex' && !variantCatalog) variantCatalog=await loadVariantCatalog();
   if (['dex','changes','training'].includes(currentTab) && !catalog) {
     try { catalog=await getMeta('collection-catalog-v1')??await (await fetch('catalogs/collection.json')).json(); }
     catch(e){catalogError=e.message;}
   }
   if(seq!==sequence)return [];
   if(namesFor!==catalog){namesFor=catalog;nameMap=new Map((catalog?.species??[]).map(r=>[r.id,r]));}
   const accounts=getAccounts(), q=accountSearchKey(accountQuery.value);
   const signature=accounts.map(a=>[a.credentialId,a.label,a.gameAccount,a.playerName].join(':')).join('|')+'|'+q;
   const listed=q ? accounts.filter(a=>accountMatch(a,q)) : accounts;
   if(signature!==loadedSignature){
     loadedSignature=signature;const selected=accountRequested??scope.value;
     const options=document.createDocumentFragment();options.append(new Option('全部仓库账号',''));
     for(const a of listed)options.append(new Option(`${label(a)} · CID ${a.credentialId}`,a.credentialId));
     scope.replaceChildren(options);scope.value=selected;
     if(!scope.value&&(!scopeInitialized||scope.options.length===2)&&scope.options.length>1)scope.selectedIndex=1;
     scopeInitialized=true;accountRequested=null;
   }
   const scoped=scope.value?listed.filter(a=>String(a.credentialId)===scope.value):listed;
   if(['dex','overview','changes','medals'].includes(currentTab)){
     const stale=scoped.filter(a=>recordStamps.get(String(a.credentialId))!==String(a.capturedAt));
     for(let i=0;i<stale.length;i+=64){
       if(seq!==sequence||root.hidden)return [];
       const group=stale.slice(i,i+64), values=await getMetaValues(group.map(a=>'collection:'+a.credentialId));
       if(seq!==sequence)return [];
       group.forEach((a,k)=>{records[a.credentialId]=values[k];recordStamps.set(String(a.credentialId),String(a.capturedAt));});
     }
   }
   return scoped;
 }
 const named=id=>{const r=nameMap.get(Number(id));return r?`${r.zh||r.en} · ${r.en}`:`#${id}`;};
 function matchSpecies(id,q){if(!q)return true;const r=nameMap.get(Number(id));return [String(id),r?.zh,r?.zhHant,r?.en].some(v=>accountSearchKey(v).includes(q));}
 const accountMatch=(a,q)=>[a.label,a.gameAccount,a.playerName,a.credentialId].some(v=>accountSearchKey(v).includes(q));
 async function stock(a){const key=`${a.credentialId}:${a.capturedAt}`;if(!snapshots.has(key)){const s=await getAccountSnapshot(a.credentialId);snapshots.set(key,s);if(snapshots.size>40)snapshots.delete(snapshots.keys().next().value);}return snapshots.get(key);}
 function accountButton(a){const b=button(label(a),()=>showAccount(a.credentialId,1),'collection-link');b.title=`${a.gameAccount||''} · CID ${a.credentialId}`;return b;}
 function metric(value,labelText){const d=el('div','collection-metric');d.append(el('strong',null,value),el('span',null,labelText));return d;}
 function pager(total){const pages=Math.max(1,Math.ceil(total/60));page=Math.min(page,pages);return createPagination({page,pages,total,label:'图鉴与统计分页',className:'pager warehouse-result-nav',onPage:next=>{page=next;return render();}});}
 function slice(rows){page=Math.min(page,Math.max(1,Math.ceil(rows.length/60)));return rows.slice((page-1)*60,page*60);}
 function indexStock(rows){const map=new Map();for(const p of rows){if(!map.has(p.speciesId))map.set(p.speciesId,[]);map.get(p.speciesId).push(p);}return map;}
 async function renderDex(accounts,seq){
   filters.append(field('查看方式',controls.mode),field('收藏分类',controls.category),field('结果状态',controls.state),field('指定目标',controls.targets));
   if(!catalog){content.append(empty('图鉴目录读取失败：'+catalogError));return;}
   const category=controls.category.value,mode=controls.mode.value,q=query.value.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g,'').trim().toLowerCase();
   const tokens=controls.targets.value.trim().split(/[\s,，;；]+/).filter(Boolean),targetIds=tokens.map(x=>Number(x.replace(/^#/,'')));
   if(targetIds.some(n=>!Number.isSafeInteger(n)||n<1||n>10000)){content.append(empty('目标编号格式不正确，请用逗号或换行分隔正整数。'));return;}
   let targets=buildTargets(catalog,[...(variantCatalog?.leek??[]),...(variantCatalog?.backgrounds??[])],category);
   if(targetIds.length)targets=targets.filter(t=>targetIds.includes(t.speciesId));
   if(q)targets=targets.filter(t=>matchSpecies(t.speciesId,q)||String(t.label??'').toLowerCase().includes(q));
   const contexts=[];for(const a of accounts){if(seq!==sequence)return;const rec=records[a.credentialId];if(mode==='current'){try{const snap=await stock(a);contexts.push({a,stock:indexStock(snap?.pokemon??[]),complete:!!snap&&snap.account.pokemonComplete!==false&&snap.account.pokemonCount===snap.pokemon.length,at:a.capturedAt});}catch{contexts.push({a,stock:new Map(),complete:false});}}
     else {let snap=null;try{snap=await stock(a);}catch{}contexts.push({a,stock:indexStock(snap?.pokemon??[]),dex:new Map((rec?.data?.pokedex?.entries??[]).map(r=>[r.speciesId,r])),complete:false,at:rec?.data?.pokedex?.at??snap?.account?.capturedAt});}}
   if(seq!==sequence)return;
   if(!['all','shiny','costume','form','background','gigantamax','perfect','lucky','xxs','xxl'].includes(category)){
     const observed=new Set();for(const x of contexts){if(mode==='current'){for(const [id,rows] of x.stock)if(rows.some(p=>pokemonCategory(p,category)))observed.add(id);}else for(const [id,e] of x.dex)if(e.categories?.[category]===true)observed.add(id);}
     targets=[...observed].filter(id=>(!targetIds.length||targetIds.includes(id))&&(!q||matchSpecies(id,q))).map(id=>({id:'observed:'+category+':'+id,speciesId:id,mapping:'exact',trait:category,category,label:CATEGORY_LABELS[category],source:'账号已持有记录；此分类暂不判断完整缺失',image:`https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`}));
   }
   const all=targets.map(t=>{const results=contexts.map(x=>({...x,result:mode==='current'?currentTargetStatus(t,x.stock.get(t.speciesId)??[],x.complete):historicalTargetWithStock(t,x.dex.get(t.speciesId),x.stock.get(t.speciesId)??[])}));return {t,results,count:mode==='current'?contexts.reduce((sum,x)=>sum+(x.stock.get(t.speciesId)??[]).filter(p=>currentTargetStatus(t,[p],true)===true).length,0):null,state:results.some(x=>x.result===true)?'owned':!results.length||results.some(x=>x.result==null)?'unknown':'missing'};});
   const output=all.filter(r=>controls.state.value==='all'||controls.state.value===r.state),hero=el('div','collection-metrics');hero.append(metric(n(all.filter(r=>r.state==='owned').length),mode==='current'?'当前持有项目':'历史确认拥有项目'),metric(n(all.filter(r=>r.state==='missing').length),'目录内确认缺少'),metric(n(all.filter(r=>r.state==='unknown').length),'待核对项目'));content.append(hero);
   if(accounts.length===1){const a=accounts[0],banner=el('div','collection-account-banner');banner.append(el('strong',null,label(a)),note(`CID ${a.credentialId} · 库存采集 ${time(a.capturedAt)}`),button('更新这个账号',()=>captureAccount(a.credentialId),'collection-primary'),button('查看采集诊断',()=>{tab='diagnostics';void render();}));content.prepend(banner);}
   else content.prepend(note('选择一个账号可查看它自己的缺失清单；全部账号模式下，任一账号拥有即算已持有。'));
   content.append(note(mode==='history'?'优先核对历史登记；保存的库存也可证明曾经拥有，并标注“库存证明”。形态、装扮、背景的独立列表不能证明任意组合。':'后台采集照常保存；点击“更新显示”载入最新库存并重新对照。背景按精灵种类＋背景判断，不限制形态、装扮或闪光；采集失败保留旧快照。'));
   const coverage=el('details','collection-coverage');coverage.append(el('summary',null,`目录范围与更新时间 · ${targets.length} 个对照项目`),note('物种：PoGoAPI；形态与装扮：LeekDuck 已开放闪光清单；背景组合：PoGoTrades 社区目录。装扮清单并未覆盖所有仅开放普通版本的装扮，背景目录也不保证完整。'),note(`不会用你已拥有的精灵生成目标目录。无法映射到游戏编号的项目单列待核对。形态目录：${time(variantCatalog?.leekUpdatedAt)||''}；背景目录：${time(variantCatalog?.backgroundsUpdatedAt)||''}；随包目录：${variantCatalog?.updatedAt}。`),note('目录每 10 分钟可自动检查更新，也可以手动立即更新。更新失败时继续使用上次成功版本。'));
   if(variantCatalog?.mappingSummary){const m=variantCatalog.mappingSummary;content.append(note(`背景编号对应：${m.matched} / ${m.total} 种已对应 · ${m.pending} 种待核对。更新对应后直接使用保存的库存重算。`));if(m.errors?.length)content.append(note(m.errors.join('；'),'warning'));}
   if(variantCatalog?.errors?.length)coverage.append(note(variantCatalog.errors.join('；'),'warning'));content.append(note('当前按已收录目录核对，尚未覆盖全部装扮与背景；待核对和目录未覆盖都不算已收齐。','warning'),coverage);
   if(!['all','shiny','costume','form','background','gigantamax','perfect','lucky','xxs','xxl'].includes(category))content.append(note('此分类暂缺经过核实的独立开放目录，不能据空结果判断已经收齐。','warning'));
   exportRows=[['账号范围','查看方式','图鉴编号','精灵','具体项目','状态','来源','图片','背景图片','库存时间'],...output.map(r=>[accounts.map(a=>a.credentialId).join(';'),mode,r.t.speciesId,named(r.t.speciesId),r.t.label??'',r.state==='owned'?'已拥有':r.state==='missing'?'缺少':'待核对',r.t.source,r.t.image,r.t.backgroundImage??'',contexts.map(x=>time(x.at)).join(';')])];
   if(!accounts.length)content.append(empty('没有符合条件的仓库账号。先采集该账号，或清空账号搜索。'));
   else if(!output.length)content.append(empty(all.length?'当前筛选没有结果；请查看上方待核对数量，这不等于已经收齐。':'此范围暂没有可核对的独立目录项目，不能判断是否收齐。'));
   else{const grid=el('div','collection-gallery');for(const row of slice(output)){const t=row.t,card=el('article','collection-target '+row.state),art=el('div','collection-target-art');
     if(t.backgroundImage)art.append(targetImage(t.backgroundImage,t.label+'背景','collection-bg'));
     art.append(targetImage(t.image,named(t.speciesId)+(t.label?' · '+t.label:''),'collection-mon'));const info=el('div','collection-target-info');info.append(el('span','collection-badge '+row.state,row.state==='owned'?(mode==='history'?(row.results.some(x=>historyTargetStatus(t,x.dex?.get(t.speciesId),false)===true)?'历史已登记':'已拥有 · 库存证明'):`当前持有 ${row.count} 只`):row.state==='missing'?'缺少':'待核对'),el('h3',null,named(t.speciesId)),note(`#${t.speciesId}${t.shiny?' · 闪光':''}${t.label?' · '+t.label:''}`),button('查看对照依据',()=>targetDetails(row,mode)));if(row.state==='unknown')info.append(note(targetUnknownReason(t,row.results.flatMap(x=>x.stock?.get(t.speciesId)??[]),mode,row.results.every(x=>x.complete)),'warning'));card.append(art,info);grid.append(card);}content.append(pager(output.length),grid);}
   const times=contexts.map(x=>x.at).filter(Boolean);status.textContent=`${accounts.length} 个账号 · ${output.length} 个筛选结果 · ${times.length?'最近采集 '+time(Math.max(...times)):'尚无有效采集'} · 待核对不算缺少`;
   const actions=el('div','collection-footer');actions.append(button('立即更新对照目录',()=>refreshCatalog()),note('图片按具体形态或背景显示；加载失败会明确提示。'));content.append(actions);
 }
 function targetImage(url,alt,cls){const image=el('img',cls);image.alt=alt;image.loading='lazy';image.referrerPolicy='no-referrer';image.src=url;image.addEventListener('error',()=>{image.hidden=true;const text=el('span','collection-image-error '+cls+'-error',cls==='collection-bg'?'背景图片加载失败':'精灵图片加载失败');image.after(text);},{once:true});return image;}
 function targetDetails(row,mode){const d=el('dialog','collection-dialog'),shell=el('div','collection-dialog-shell'),head=el('header'),body=el('div','collection-dialog-body'),foot=el('footer');head.append(el('h3',null,named(row.t.speciesId)),button('关闭',()=>d.close()));body.append(note((row.t.label||'物种')+(row.t.shiny?' · 闪光':'')+' · 来源 '+row.t.source));for(const x of row.results){const c=el('article','collection-detail-account');c.append(accountButton(x.a),note(`CID ${x.a.credentialId} · ${time(x.at)}`),el('strong',null,x.result===true?'已拥有':x.result===false?'缺少':targetUnknownReason(row.t,x.stock?.get(row.t.speciesId)??[],mode,x.complete)));if(x.stock){const matches=(x.stock.get(row.t.speciesId)??[]).filter(p=>currentTargetStatus(row.t,[p],true)===true);c.append(note(`保存的库存中匹配 ${matches.length} 只 · 库存采集 ${time(x.a.capturedAt)}`));for(const p of matches.slice(0,12))c.append(button(`${p.name||named(p.speciesId)} · 形态 ${p.form??'未提供'} · ${p.shiny?'闪光':'非闪光'} · 背景 ${p.locationCardId??'未提供'}`,()=>{d.close();showPokemon({...p,account:x.a});}));}body.append(c);}if(row.t.category==='background'){body.append(note(`游戏背景编号：${row.t.backgroundId??'待确认'} · 对应依据：${({ 'identical-image':'原图内容完全一致','reviewed-image':'已逐图复核','resized-image':'缩放原图匹配（已检查候选差距）','bundled-mapping':'内置对应','inventory-observation':'游戏库存实物核对' })[row.t.mappingEvidence?.method]??'待匹配'}`));if(row.t.mappingEvidence?.basis)body.append(note(row.t.mappingEvidence.basis));if(row.t.mappingStatus==='conflict')body.append(note(targetUnknownReason(row.t,[],mode,false),'warning'));for(const id of row.t.mappingCandidates??[]){const card=el('figure','collection-mapping-candidate'),img=el('img');img.src=`https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/${id}.png`;img.alt=`候选背景 #${id}`;img.width=180;img.height=180;card.append(img,el('figcaption',null,`候选 #${id}，未计为已拥有`));body.append(card);}}foot.append(button('查看现有精灵',()=>{d.close();openFinder(row.t.speciesId,row.t.category);}));shell.append(head,body,foot);d.append(shell);root.append(d);d.addEventListener('close',()=>d.remove());d.showModal();}
 async function captureAccount(id){const r=await send({cmd:'captureOnlineInventory',ids:[Number(id)]});toast(r.ok?(r.data?.queued?'已加入采集队列；完成后点击“更新显示”重新对照':'此账号暂未加入采集，请检查是否在线或采集是否暂停'):r.error);}
 function dexDetails(row,cat,mode,perAccount){
   const d=el('dialog','collection-dialog');const shell=el('div','collection-dialog-shell'),head=el('header');head.append(el('h3',null,`${named(row.id)} · ${CATEGORY_LABELS[cat]}`),button('关闭',()=>d.close()));const body=el('div','collection-dialog-body');
   for(const x of perAccount){const e=x.entries.get(row.id);const yes=mode==='history'?dexStatus(e,x.complete,cat):e?true:x.complete?false:null;const card=el('article','collection-detail-account');card.append(accountButton(x.a),note(`CID ${x.a.credentialId} · ${x.a.gameAccount||'账号名未提供'} · ${time(x.at)}`),el('strong',null,yes?'已登记 / 持有':yes===false?'缺少':'无法确认'));
     if(records[x.a.credentialId]?.data?.error)card.append(note('最近读取提示：'+records[x.a.credentialId].data.error,'warning'));
     if(mode==='history'&&e){card.append(note(`历史捕获 ${n(e.caught)} · 历史遭遇 ${n(e.seen)}`));for(const [k,l] of [['forms','已登记形态'],['shinyForms','已登记闪光形态'],['costumes','已登记服装'],['backgrounds','已登记背卡'],['genders','已登记性别']])if(e[k]?.length)card.append(note(`${l}：${e[k].join('、')}`));card.append(note('形态、服装与背卡分别展示；独立列表不能证明任意组合都曾拥有。'));}
     if(mode==='current'&&e){card.append(note(`本次仓库 ${e.count} 只`));for(const p of e.pokemon)card.append(button(`${p.name} · IV ${n(p.iv)} · CP ${n(p.cp)}${p.form?' · 形态 '+p.form:''}${p.costume&&p.costume!=='0'?' · 服装 '+p.costume:''}${p.locationCardId?' · 背卡 '+p.locationCardId:''}`,()=>{d.close();showPokemon({...p,account:x.a});}));}
     body.append(card);
   }
   shell.append(head,body,el('footer'));shell.lastChild.append(button('在跨账号搜索中查看现有精灵',()=>{d.close();openFinder(row.id,cat);}));d.append(shell);root.append(d);d.addEventListener('close',()=>d.remove());d.addEventListener('click',e=>{if(e.target===d)d.close();});d.showModal();
 }
 async function refreshCatalog(){
   status.textContent='正在更新对照目录…';try{variantCatalog=await refreshVariantCatalog(true,{onProgress:({done,total,failed})=>{status.textContent=`正在核对背景原图 ${done} / ${total}${failed?' · 暂未读到 '+failed+' 张':''}；后台采集继续运行`;}});
     const get=async name=>{const r=await fetch('https://pogoapi.net/api/v1/'+name,{signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('目录服务暂不可用');const j=await r.json();if(!j||typeof j!=='object'||Array.isArray(j)||Object.keys(j).length<100)throw Error('目录格式不正确');return j;};
     const [released,shiny]=await Promise.all([get('released_pokemon.json'),get('shiny_pokemon.json')]);const names=new Map(catalog.species.map(r=>[r.id,r]));const species=Object.entries(released).map(([id,r])=>{const n=Number(id);if(!Number.isSafeInteger(n)||n<1||n>10000||typeof r.name!=='string')throw Error('目录包含无效记录');return {...names.get(n),id:n,en:r.name,released:true,shinyReleased:Object.hasOwn(shiny,id)};});
     const next={...catalog,species,updatedAt:new Date().toISOString().slice(0,10)};await setMeta('collection-catalog-v1',next);catalog=next;toast('开放目录已更新');await render();
   }catch(e){await render();status.textContent='对照目录更新未完成，已保留可用目录：'+e.message;}
 }
 async function renderOverview(accounts){
   filters.append(field('排序',controls.sort));let rows=[...accounts];const key=controls.sort.value;
   const value=a=>key==='capturedAt'?a.capturedAt:key==='shiny'?records[a.credentialId]?.summary?.shiny:records[a.credentialId]?.data?.stats?.[key]?.value??(key==='level'?a.level:null);
   rows.sort((a,b)=>(value(b)??-1)-(value(a)??-1));
   const hero=el('div','collection-metrics');hero.append(metric(rows.length,'仓库账号'),metric(rows.reduce((n,a)=>n+(records[a.credentialId]?.summary?.total??0),0),'当前持有精灵'),metric(rows.filter(a=>records[a.credentialId]?.data?.pokedex?.source).length,'已读取历史图鉴'));content.append(hero);
   const headers=['账号',...DEFAULT_STATS.map(k=>STAT_LABELS[k]),'持有闪光 / 背卡','最近采集','采集诊断'];exportRows=[['账号','CID',...DEFAULT_STATS.flatMap(k=>[STAT_LABELS[k],STAT_LABELS[k]+'读取时间',STAT_LABELS[k]+'来源']),'持有闪光 / 背卡','最近采集']];
   for (const a of rows){const rec=records[a.credentialId];exportRows.push([label(a),a.credentialId,...DEFAULT_STATS.flatMap(k=>{const v=rec?.data?.stats?.[k];return [v?.value??'',v?time(v.at):'',v?.source??''];}),rec?.summary?`${rec.summary.shiny} / ${rec.summary.background}`:'',time(a.capturedAt)]);}
   const tr=slice(rows).map(a=>{const rec=records[a.credentialId];const statCells=DEFAULT_STATS.map(k=>{const v=rec?.data?.stats?.[k],d=el('span',v?'':'muted',v?n(v.value):'未读到 · 查看诊断');d.title=v?`${time(v.at)} · ${v.source}${v.at<rec.capturedAt?' · 保留的旧统计，最新采集未返回此项':''}`:('本次没有可显示的统计值，请打开采集诊断定位原因');return d;});return [accountButton(a),...statCells,rec?.summary?`${n(rec.summary.shiny)} / ${n(rec.summary.background)}`:'待采集',time(a.capturedAt),button('查看诊断',()=>{scope.value=String(a.credentialId);tab='diagnostics';void render();})];});
   content.append(pager(rows.length),tr.length?table(headers,tr):empty('还没有符合条件的账号。'));status.textContent='悬停统计值可查看读取时间与来源；离线账号展示已保存快照。';
 }
 function deltaTable(stats){return table(['统计','之前','之后','变化'],Object.entries(stats??{}).filter(([k])=>Object.hasOwn(STAT_LABELS,k)).map(([k,v])=>[STAT_LABELS[k]??k,n(v.before),n(v.after),v.reset?'数值回退，待核对':`${v.delta>0?'+':''}${n(v.delta)}`]));}
 const onlyPokemon=input('changes-only-pokemon','','checkbox');
 onlyPokemon.setAttribute('aria-label','只看精灵变化');
 onlyPokemon.onchange=()=>{page=1;void render();};
 async function renderChanges(accounts){
   filters.append(field('只看精灵变化',onlyPokemon));
   const q=accountSearchKey(query.value);const events=[];for(const a of accounts){for(const change of records[a.credentialId]?.changes??[]){if(!keepChange(change)||onlyPokemon.checked&&!stockChanged(change))continue;if(q&&!accountMatch(a,q)&&![...change.added,...change.removed,...(change.updated??[])].some(p=>matchSpecies(p.speciesId,q)))continue;events.push({a,...change});}}
   events.sort((a,b)=>b.at-a.at);content.append(note('从安装本版本并采集后开始记录；每个账号保留最近 30 条变化，重复采集不占名额。首次采集建立基线，不把整个仓库当作新增。'));
   exportRows=[['账号','CID','采集时间','上次时间','新增数量','本次未见数量','更新数量','状态'],...events.map(e=>[label(e.a),e.a.credentialId,time(e.at),time(e.from),e.addedCount,e.removedCount,e.updatedCount??0,e.baseline?'建立基线':e.stockReliable?'已比较':'无法完整比较'])];
   for(const e of slice(events)){const d=el('details','collection-change');const summary=el('summary');summary.append(el('strong',null,label(e.a)),el('span',null,time(e.at)),el('span','collection-badge',e.baseline?'建立基线':e.stockReliable===false?'完整性不足':`新增 ${e.addedCount} · 本次未见 ${e.removedCount} · 已更新 ${e.updatedCount??0}`));d.append(summary);
     if(e.stockReliable===false)d.append(note('缺少唯一精灵 ID 或仓库数据不完整，未生成精灵新增／消失结论。','warning'));
     for(const [k,l] of [['added','新增'],['removed','本次未见'],['updated','已更新']])if(e[k]?.length)d.append(table([l,'IV','形态 / 服装 / 背卡'],e[k].map(p=>[named(p.speciesId),n(p.iv),[p.form,p.costume,p.locationCardId].map(x=>x??'—').join(' / ')])));
     if(e.truncated)d.append(note('变动较多，此处保存前 200 只的详情，数量为全部变动总数。'));
     if(Object.keys(e.stats??{}).length)d.append(deltaTable(e.stats));
     if(Object.keys(e.items??{}).length)d.append(table(['道具 ID','之前','之后','净变化'],Object.entries(e.items).map(([id,v])=>[id,n(v.before),n(v.after),`${v.delta>0?'+':''}${v.delta}`])));
     d.append(accountButton(e.a));content.append(d);
   }if(!events.length)content.append(empty(onlyPokemon.checked?'当前范围暂无精灵变化。':'当前范围暂无变化记录。'));else content.prepend(pager(events.length));status.textContent=`${events.length} 条记录 · “本次未见”不推断转移、交换或删除原因`;
 }
 async function renderAudits(accounts,seq){
   const cfg=(await chrome.storage.local.get(AUDIT_SETTINGS_KEY))[AUDIT_SETTINGS_KEY]??{};if(seq!==sequence)return;const checkbox=input('collection-audit-enabled','','checkbox');checkbox.checked=!!cfg.enabled;const l=el('label','collection-toggle');l.append(checkbox,el('span',null,'自动记录任务前后数据'));filters.append(l);
   checkbox.addEventListener('change',async()=>{await chrome.storage.local.set({[AUDIT_SETTINGS_KEY]:{...cfg,enabled:checkbox.checked}});toast(checkbox.checked?'已启用，下次任务派发前开始对账':'已关闭自动对账');});
   content.append(note('开启后，在批次任务派发前和任务停止后分别读取统计与道具。每个账号每次读取最多 12 秒；失败不阻止任务。手动停止或抢断时优先收队，明确记录结束值未采集。'));
   const byId=new Map(accounts.map(a=>[String(a.credentialId),a])),q=accountSearchKey(query.value);const allAudits=await getAuditRecords();if(seq!==sequence)return;const audits=allAudits.filter(r=>byId.has(r.credentialId)&&(!q||accountMatch(byId.get(r.credentialId),q)));
   exportRows=[['账号','CID','任务','批次','状态','开始读取','结束读取','字段','之前','之后','变化','原因']];
   const auditView=row=>{
     const items=auditItemEvidence(row);
     const state=row.status==='complete'&&!items.ready?'incomplete':row.status;
     const statsErrors=[['before','任务前'],['after','任务后']].flatMap(([stage,label])=>{
       const point=row[stage], error=point?.itemsVerified!==undefined?point.statsError:row[stage+'Error'];
       return error?[label+'：'+error]:[];
     });
     if(row.after&&row.before&&!Object.keys(row.stats??{}).length&&!statsErrors.length)statsErrors.push('两次读取没有可比较的统计字段');
     return {items,state,statsError:statsErrors.join('；')};
   };
   for(const row of audits){
     const {items,state,statsError}=auditView(row);
     const base=[label(byId.get(row.credentialId)),row.credentialId,row.fleetId,row.batchNo,state,time(row.before?.at),time(row.after?.at)];
     const changes=Object.entries(row.stats??{}).filter(([k])=>Object.hasOwn(STAT_LABELS,k));
     if(!changes.length)exportRows.push([...base,'账号统计','','','',statsError]);
     for(const [k,v] of changes)exportRows.push([...base,STAT_LABELS[k],v.before,v.after,v.reset?'数值回退':v.delta,statsError]);
     if(items.ready){
       for(const [id,v] of Object.entries(items.changes))exportRows.push([...base,'道具 '+id,v.before,v.after,v.delta,'']);
       if(!Object.keys(items.changes).length)exportRows.push([...base,'道具清单','','','','无道具数量变化']);
     }else if(items.reason)exportRows.push([...base,'道具清单','','','',items.reason]);
   }
   for(const row of slice(audits)){
     const {items,state,statsError}=auditView(row);
     const d=el('details','collection-change'),s=el('summary');
     s.append(el('strong',null,label(byId.get(row.credentialId))),el('span',null,`第 ${row.batchNo} 批 · ${time(row.at)}`),
       el('span','collection-badge',state==='complete'?'已对账':state==='waiting'?'等待结束':'数据不完整'));
     d.append(s,note(`任务前 ${time(row.before?.at)} → 任务后 ${time(row.after?.at)}`));
     if(statsError)d.append(note(statsError,'warning'));
     if(row.reported)d.append(note('程序批次状态：'+row.reported));
     d.append(deltaTable(row.stats));
     if(items.ready){
       const rows=Object.entries(items.changes).map(([id,v])=>[id,v.before,v.after,v.delta]);
       d.append(rows.length?table(['道具 ID','之前','之后','净变化'],rows):note('道具数量无变化'));
     }else if(items.reason)d.append(note(items.reason,'warning'));
     content.append(d);
   }
   if(!audits.length)content.append(empty('尚无任务对账记录。开启后从下一次任务开始，不会用旧缓存补造任务前数据。'));else content.prepend(pager(audits.length));status.textContent='对账记录账号在读取区间内的变化；其他同时发生的操作也可能计入，不能单凭差值归因。';
 }
 async function renderMedals(accounts,seq){
   const goals=await getMeta('collection-medal-goals')??{};if(seq!==sequence)return;const q=accountSearchKey(query.value),rows=[];
   for(const a of accounts)for(const m of records[a.credentialId]?.data?.medals??[]){if(q&&!m.name.toLowerCase().includes(q)&&!accountMatch(a,q))continue;const target=goals[m.id]??m.target;rows.push({a,m,target,remaining:target>0?Math.max(0,target-m.value):m.rank>=4?0:null});}
   rows.sort((a,b)=>(a.remaining??Infinity)-(b.remaining??Infinity));exportRows=[['账号','CID','奖牌','当前','目标','还差'],...rows.map(r=>[label(r.a),r.a.credentialId,r.m.name,r.m.value,r.target,r.remaining])];
   const rendered=slice(rows).map(r=>{const target=input('','目标','number');target.min='1';target.step='1';target.value=r.target>0?r.target:'';target.setAttribute('aria-label',r.m.name+'目标');const save=button('保存',async()=>{const value=Number(target.value);if(!Number.isSafeInteger(value)||value<1){toast('目标需为正整数');return;}await setMeta('collection-medal-goals',{...goals,[r.m.id]:value});await render();});const group=el('div','collection-inline');group.append(target,save);return [accountButton(r.a),r.m.name,n(r.m.value),group,r.remaining==null?'目标未提供':r.remaining===0?'已达目标':n(r.remaining)];});
   content.append(note('默认使用 LPM 返回的下一等级目标，也可以保存自己的目标；按还差数量排序。自定目标不冒充游戏白金要求。'));
   content.append(rows.length?table(['账号','奖牌','当前进度','目标','还差'],rendered):empty('上游尚未返回奖牌记录。更新在线账号后重新核对。'));if(rows.length)content.prepend(pager(rows.length));status.textContent='同一种奖牌共用你的目标，方便比较不同账号。';
 }
 function trainingCard(r,target) {
   const card=el('article','collection-training');const top=el('div','collection-training-top');top.append(button(named(r.p.speciesId),()=>showPokemon({...r.p,account:r.a}),'collection-link'),el('span','collection-badge',r.p.gigantamax?'超级巨化':'极巨化'),accountButton(r.a));card.append(top,note(`IV ${n(r.p.iv)} · 等级 ${n(r.p.level)} → ${target} · CP ${n(r.p.cp)}`),note(`普通招式：${r.p.moveFast??'未提供'} / ${r.p.moveCharged1??'未提供'} / ${r.p.moveCharged2??'未提供'}`));
     card.append(note(r.p.breadMoves?.length?'极巨招式：'+r.p.breadMoves.map(m=>`${m.move??'未标明'} · 等级 ${n(m.level)}${m.level!=null&&m.level<3?'（未满级）':''}`).join('；'):'极巨招式等级未提供，无法判断是否满级。'));
     if(r.cost)card.append(table(['资源','需要','当前记录','还差'],[['星尘',r.cost.dust,n(r.dust),r.dust==null?'无法确认':n(Math.max(0,r.cost.dust-r.dust))],['普通糖果',r.cost.candy,n(r.candy),r.candy==null?'无法确认':n(Math.max(0,r.cost.candy-r.candy))],['XL 糖果',r.cost.xl,n(r.xl),r.xl==null?'无法确认':n(Math.max(0,r.cost.xl-r.xl))]]));else card.append(note(r.why,'warning'));return card;
 }
 async function renderTraining(accounts,seq){
   filters.append(field('强化目标',controls.level));
   const list=el('div'), footer=el('div','warehouse-result-nav');
   content.append(note('只检查当前仓库中的极巨化／超级巨化精灵；强化成本按普通基础成本计算。'),footer,list);
   const current=()=>seq===sequence&&!root.hidden&&!document.hidden;
   const costs=powerupCosts??=await (await fetch('catalogs/powerup.json')).json();
   const q=accountSearchKey(query.value),target=Number(controls.level.value);
   const matchAccount=a=>!q||accountMatch(a,q), matchDex=id=>!q||matchSpecies(id,q);
   const countsFor=a=>a.trainingSpeciesCounts??(legacyCounts.get(String(a.credentialId))?.stamp===a.capturedAt?legacyCounts.get(String(a.credentialId)).counts:null);
   const missing=accounts.filter(a=>!countsFor(a));
   const costsByLevel=new Map();
   function inspect(a,p,resources){
     const level=Number(p.level);
     let why=null,cost=null;
     if(!p.level||!Number.isFinite(level)||level<1||level>51||level*2%1)why='等级未提供或无法识别';
     else if(p.shadow||p.purified||p.lucky)why='特殊强化成本待上游价格确认';
     else{
       if(!costsByLevel.has(level)){
         let value={dust:0,candy:0,xl:0};
         for(let v=level;v<target;v+=0.5){const c=costs[String(v)];if(!c){value=null;break;}
           value.dust+=c.stardust_to_upgrade;value.candy+=c.candy_to_upgrade;value.xl+=c.xl_candy_to_upgrade;}
         costsByLevel.set(level,value);
       }
       cost=costsByLevel.get(level);if(!cost)why='此等级成本未收录';
     }
     return {a,p,cost,why,candy:p.candy??resources?.candy?.[p.familyId]?.candy??null,
       xl:p.candyXl??resources?.candy?.[p.familyId]?.xl??null,dust:resources?.stats?.stardust?.value??null};
   }
   async function details({account:a,all,from,to}){
     const snap=await stock(a);
     if(!snap||snap.account.capturedAt!==a.capturedAt){
       onPendingUpdate();throw Error('账号快照已变化，请点击「更新显示」后重试');
     }
     const pokemon=snap.pokemon.filter(p=>(p.dynamax||p.gigantamax)&&(all||matchDex(p.speciesId)));
     return pokemon.slice(from,to).map(p=>inspect(a,p,snap.collectionRecord?.data));
   }
   let painted='';
   async function draw(scanned,complete){
     if(!current())return;
     const info=trainingPage(accounts,countsFor,matchAccount,matchDex,page);
     const key=JSON.stringify(info.groups.map(g=>[g.account.credentialId,g.from,g.to]));
     if(key!==painted){
       const cards=document.createDocumentFragment();
       for(let i=0;i<info.groups.length;i+=8){
         const groups=await Promise.all(info.groups.slice(i,i+8).map(details));
         if(!current())return;
         for(const rows of groups)for(const row of rows)cards.append(trainingCard(row,target));
       }
       list.replaceChildren(cards);painted=key;
     }
     status.textContent=complete?`${accounts.length} 个账号 · 共 ${info.total} 只匹配`
       :`正在建立旧快照摘要 · 已核对 ${scanned}/${accounts.length} 个账号`;
     if(complete){
       page=info.page;footer.replaceChildren(info.total?pager(info.total):empty('当前范围没有采集到符合条件的精灵。'));
       if(info.total)exportTraining=async()=>{
         const rows=[['账号','CID','精灵','唯一 ID','IV','等级','目标等级','星尘需求','糖果需求','XL 需求','说明']];
         for(const a of accounts){
           if(!current())return null;
           const all=matchAccount(a);
           if(!Object.keys(countsFor(a)??{}).some(id=>all||matchDex(Number(id))))continue;
           for(const r of await details({account:a,all,from:0,to:Infinity}))rows.push([label(a),a.credentialId,named(r.p.speciesId),r.p.instanceId,r.p.iv,r.p.level,target,r.cost?.dust,r.cost?.candy,r.cost?.xl,r.why??'普通强化基础成本']);
         }
         return rows;
       };
     }
   }
   let shown=false;
   if(!missing.length){await draw(accounts.length,true);return;}
   if(missing.length<accounts.length){
     await draw(accounts.length-missing.length,false);
     shown=list.childElementCount>=60;
   }else status.textContent='正在为旧仓库建立培养摘要…';
   for(let i=0;i<missing.length;i+=12){
     if(!current())return;
     const group=missing.slice(i,i+12),batch=await ensureTrainingSummaries(group.map(a=>a.credentialId));
     if(!current())return;
     for(let k=0;k<batch.length;k++){
       if(batch[k].stamp!==group[k].capturedAt){onPendingUpdate();throw Error('仓库已更新，请点击「更新显示」');}
       legacyCounts.set(batch[k].id,batch[k]);
     }
     const scanned=accounts.length-missing.length+i+group.length;
     if(!shown && batch.some((row,k)=>Object.keys(row.counts).some(id=>matchAccount(group[k])||matchDex(Number(id))))){
       await draw(scanned,false);shown=list.childElementCount>=60;
     }else status.textContent=`正在建立旧快照摘要 · 已核对 ${scanned}/${accounts.length} 个账号`;
   }
   await draw(accounts.length,true);
 }
 async function renderDiagnostics(accounts,seq){
   content.append(note('诊断记录最近一次库存采集的读取步骤和耗时。不会导出密码、令牌或原始响应。失败时也保留诊断。'));
   exportRows=[];const visible=slice(accounts), diagnostics=await getMetaValues(visible.map(a=>DIAGNOSTIC_PREFIX+a.credentialId));
   if(seq!==sequence||root.hidden)return;
   for(const [index,a] of visible.entries()){const d=diagnostics[index];const card=el('article','collection-training');card.append(accountButton(a),note(`CID ${a.credentialId} · ${time(d?.finishedAt)}`),el('strong',null,diagnosticReason(d)));
     const actions=el('div','collection-footer');actions.append(button('重新采集这个账号',()=>captureAccount(a.credentialId)));
     if(d){actions.append(button('导出脱敏诊断',()=>{const blob=new Blob([JSON.stringify(d,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=`PokeFleet-0.3.32-CID-${d.credentialId}-diagnostic.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}));card.append(table(['读取步骤','结果','耗时'],(d.steps??[]).map(s=>[({listCredentials:'账号列表',getPlayer:'玩家资料',syncPokemon:'精灵库存',syncInventory:'道具库存',gameState:'账号状态'})[s.name]??s.name,({ok:'成功',failed:'读取失败',timeout:'超时',cancelled:'已中止'})[s.status]??s.status,`${s.durationMs} ms${s.httpStatus?' · HTTP '+s.httpStatus:''}`])));
     }card.append(actions);content.append(card);}
   if(!accounts.length)content.append(empty('先选择已采集的账号。'));else content.prepend(pager(accounts.length));
   status.textContent=`${accounts.length} 个账号 · 显示本页 ${visible.length} 个诊断`;
 }
 async function render(){
   if(root.hidden)return;mounted=true;const seq=++sequence;content.replaceChildren();filters.replaceChildren();exportRows=[];exportTraining=null;status.textContent='正在读取本地仓库…';csv.disabled=true;
   for(const b of nav.children){b.classList.toggle('active',b.dataset.collectionTab===tab);b.setAttribute('aria-selected',String(b.dataset.collectionTab===tab));}
   try{const accounts=await load(seq);if(seq!==sequence)return;
     const fn={dex:renderDex,overview:renderOverview,changes:renderChanges,audits:renderAudits,medals:renderMedals,training:renderTraining,diagnostics:renderDiagnostics}[tab];await fn(accounts,seq);if(seq===sequence)csv.disabled=!exportRows.length&&!exportTraining;
   }catch(e){if(seq!==sequence)return;content.replaceChildren(empty('读取失败：'+e.message));status.textContent='本地数据未修改。点击重新核对可重试。';}
 }
 let catalogCheck=null;
 function checkCatalog(){
  if(catalogCheck)return catalogCheck;
  catalogCheck=refreshVariantCatalog().then(v=>{if(variantCatalog&&v!==variantCatalog&&(JSON.stringify(v.leek)!==JSON.stringify(variantCatalog.leek)||JSON.stringify(v.backgrounds)!==JSON.stringify(variantCatalog.backgrounds)))onPendingUpdate();}).catch(()=>{}).finally(()=>{catalogCheck=null;});return catalogCheck;
 }
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!root.hidden&&tab==='training')void render();});
 const navButton=document.querySelector('[data-view="collection"]');navButton.addEventListener('click',()=>{void render();void checkCatalog();});
 return {openAccount:async id=>{accountRequested=String(id);accountQuery.value='';query.value='';controls.targets.value='';controls.mode.value='current';controls.state.value='missing';controls.category.value='all';tab='dex';page=1;loadedSignature='';navButton.click();},refresh:async()=>{if(variantCatalog)variantCatalog=await loadVariantCatalog();if(mounted&&!root.hidden)await render();},render};
}
