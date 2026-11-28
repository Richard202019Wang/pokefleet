import {hasCostume} from './inventory_normalize.js';
// Pure planning: never sends a game request or changes an inventory.
export const TRAINING_DEFAULTS = Object.freeze({execution:'online',concurrency:1,unattended:false,evolve:'keep', targetDex:0, targetForm:0,
  power:'keep', targetLevel:40, partial:false, allowCandy:true, allowXL:false, useRareCandy:false, useRareXL:false, rareBudget:null, rareXLBudget:null, rareReserve:0, rareXLReserve:0, dustBudget:null, candyBudget:null, xlBudget:null,
  dustReserve:0, candyReserve:0, xlReserve:0, fastTargets:[], chargedTargets:[], secondTargets:[],
  maxFast:20, maxCharged:20, fastReserve:0, chargedReserve:0, elite:false,secondUnlockedOnly:false});
export const moveLabel = (catalog,id) => {
  const m=catalog.moves?.[id]; return m ? `${m.nameZh || m.name || m.nameEn} · ${m.nameEn || m.name} (#${id})` : `未知技能 #${id}`;
};
export const speciesLabel = (catalog,id,form=0) => {
  const p=catalog.pokemon?.[id]; const f=p?.forms?.[form];
  return `${p?.nameZh || p?.name || '#'+id}${p?.nameZh ? ' · '+p.name : ''}${f?.name && f.name!=='Normal' ? ' · '+f.name : ''}`;
};
export function trainingOptions(input={}) {
  const o={...TRAINING_DEFAULTS,...input};
  if (o.changeForm) {
    if (!Number.isSafeInteger(o.changeForm)) throw Error('目标形态编号无效');
    if (o.partnerMode && !['specified','unique'].includes(o.partnerMode)) throw Error('融合伙伴模式无效');
    for (const [cid,ids] of Object.entries(o.formPartners||{})) {
      if (!/^\d+$/.test(cid)||!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!/^[1-9]\d{0,19}$/.test(id))) throw Error('指定伙伴的账号或精灵实例编号无效');
    }
  }
  o.concurrency=Number(o.concurrency);if(!Number.isSafeInteger(o.concurrency)||o.concurrency<1)throw Error('并发账号数必须为正整数');
  if(!['online','rotation'].includes(o.execution))throw Error('请选择在线培养或账号轮换');
  if (!['keep','target','highest'].includes(o.evolve) || !['keep','level','max'].includes(o.power)) throw Error('培养方式无效');
  for (const k of ['rareBudget','rareXLBudget','rareReserve','rareXLReserve','dustBudget','candyBudget','xlBudget','dustReserve','candyReserve','xlReserve','maxFast','maxCharged','fastReserve','chargedReserve','targetDex','targetForm']) {
    if (k.endsWith('Budget') && (o[k]===null || o[k]==='')) { o[k]=null; continue; }
    const n=Number(o[k]); if (!Number.isSafeInteger(n) || n<0 || n>1e10) throw Error(`${k} 必须是非负整数`); o[k]=n;
  }
  for (const k of ['fastTargets','chargedTargets','secondTargets']) {
    if (!Array.isArray(o[k]) || o[k].length>50 || o[k].some(n=>!Number.isInteger(n)||n<=0)) throw Error('请选择有效的目标技能');
    o[k]=[...new Set(o[k])];
  }
  o.targetLevel=Number(o.targetLevel);
  if (o.power==='level' && (!Number.isFinite(o.targetLevel) || o.targetLevel<1 || o.targetLevel>100 || o.targetLevel*2%1)) throw Error('目标等级需为 0.5 的倍数');
  if(o.maxFast>1000||o.maxCharged>1000)throw Error('单只精灵每类学习器最多设置 1000 个');
  for(const k of ['unattended','partial','allowCandy','allowXL','useRareCandy','useRareXL','elite','secondUnlockedOnly'])o[k]=o[k]===true;
  return o;
}
export function movePools(catalog,row) {
  const p=catalog.pokemon?.[row.speciesId], form=Number(row.form)||Number(p?.default_form_id)||0, f=p?.forms?.[form]??{};
  if (!p || form && !p.forms?.[form] && form!==Number(p.default_form_id)) return null;
  return {fast:f.quick_moves??p.quick_moves??[], charged:f.charged_moves??p.charged_moves??[],
    eliteFast:f.elite_quick_moves??p.elite_quick_moves??[], eliteCharged:f.elite_charged_moves??p.elite_charged_moves??[]};
}
export function evolutionBranches(catalog,row) {
  const all=(catalog.branches?.[row.speciesId]??[]).map(b=>({...b,source_form:Number(b.source_form)||0,target_dex_id:Number(b.target_dex_id),target_form:Number(b.target_form)||0})), p=catalog.pokemon?.[row.speciesId];
  const form=Number(row.form)||Number(p?.default_form_id)||0, exact=all.filter(b=>b.source_form===form);
  const normal=!form||form===Number(p?.default_form_id);
  const available=exact.length?exact:normal?all.filter(b=>!b.source_form):[];
  // Some live metadata omits a priced edge while still listing the full form chain.
  // Keep that target selectable; only verified Game Master costs may fill the edge.
  const declared=p?.forms?.[form]?.evolutions??(normal?p?.evolutions:[])??[];
  for(const edge of declared){
    const dex=Number(edge.pokemon),targetForm=Number(edge.form)||0;
    if(!dex||dex===Number(row.speciesId)||available.some(b=>b.target_dex_id===dex&&b.target_form===targetForm))continue;
    const rules=catalog.rules?.[`${row.speciesId}:${form}`]??(normal?catalog.rules?.[`${row.speciesId}:0`]:null);
    const rule=rules?.branches?.find(r=>Number(r.dex)===dex&&(!targetForm||!r.form||Number(r.form)===targetForm));
    const r=rule?.requirements;
    available.push({source_form:form,target_dex_id:dex,target_form:targetForm,candy_cost:r?.candyCost,
      metadata_missing:!r||!!(r.evolutionItemRequirement&&!Number(r.evolutionItemRequirement))||!!(r.lureItemRequirement&&!Number(r.lureItemRequirement)),item_required:Number(r?.evolutionItemRequirement)||0,
      must_be_buddy:r?.mustBeBuddy,buddy_distance_km:r?.kmBuddyDistance,only_daytime:r?.onlyDaytime,only_nighttime:r?.onlyNighttime,
      quest_template_id:r?.questDisplay?.join?.(',')||r?.questTemplateId,lure_required:r?.lureItemRequirement,
      gender_required:r?.genderRequirement==='MALE'?1:r?.genderRequirement==='FEMALE'?2:0});
  }
  return available.filter((b,i,a)=>a.findIndex(x=>x.target_dex_id===b.target_dex_id&&x.target_form===b.target_form)===i);
}
function ruleFor(catalog,row,b) {
  const form=Number(row.form)||catalog.pokemon?.[row.speciesId]?.default_form_id||0;
  const rules=catalog.rules?.[`${row.speciesId}:${form}`]??catalog.rules?.[`${row.speciesId}:0`];
  return rules?.branches?.find(r=>r.dex===b.target_dex_id && (!b.target_form || !r.form || r.form===b.target_form))?.requirements??{};
}
export function evolutionBlock(catalog,row,b) {
  const r=ruleFor(catalog,row,b);
  if(b.metadata_missing)return '此进化路线缺少完整费用或条件，请更新资料后预览';
  if (hasCostume(row)) return '装扮精灵的进化资格尚未核实，请在 LPM 中确认';
  if (row.tempEvoActive) return '精灵仍处于临时进化形态';
  if (b.is_random || r.evolutionLikelihoodWeight || [133,265].includes(row.speciesId) && !b.quest_template_id && !b.item_required && !b.lure_required)
    return '此分支可能随机进化，不能保证得到指定目标';
  const conditions=[['quest_template_id','进化任务'],['lure_required','诱饵模块'],['must_be_buddy','伙伴关系'],['buddy_distance_km','伙伴距离'],['only_daytime','白天'],['only_nighttime','夜晚']];
  const pending=conditions.filter(([k])=>b[k]).map(([,label])=>label);
  for(const [k,label] of [['onlyFullMoon','满月'],['onlyDuskPeriod','黄昏'],['onlyUpsideDown','设备朝向'],['evolutionMoveRequirement','进化所需技能']])if(r[k])pending.push(label);
  if(pending.length)return `尚未核实${pending.join('、')}条件，请先在 LPM 完成或手动进化`;
  if(b.gender_required && Number(row.gender)!==b.gender_required)return '性别不符合此进化分支，或尚未读到性别';
  return '';
}
const stageCache=new WeakMap();
export function evolutionStage(catalog,row) {
  if(!stageCache.has(catalog)){
    const parents=new Map();
    for(const [id,branches] of Object.entries(catalog.branches??{}))for(const b of branches){
      const dex=Number(b.target_dex_id);if(dex===Number(id))continue;
      if(!parents.has(dex))parents.set(dex,new Set());parents.get(dex).add(Number(id));
    }
    stageCache.set(catalog,parents);
  }
  const parents=stageCache.get(catalog);
  function depth(id,seen=new Set()){
    if(seen.has(id))return 0;const before=[...(parents.get(id)??[])];
    return before.length?1+Math.max(...before.map(p=>depth(p,new Set(seen).add(id)))):1;
  }
  return depth(Number(row.speciesId));
}
export function evolutionTargets(catalog,row,depth=0,seen=new Set(),route=[]) {
  if(depth>=4 || seen.has(row.speciesId+':'+row.form))return [];
  seen=new Set(seen).add(row.speciesId+':'+row.form);
  return evolutionBranches(catalog,row).flatMap(b=>{
    const next={...row,speciesId:b.target_dex_id,form:b.target_form||0};
    const path=[...route,{dex:row.speciesId,form:row.form}],stage=evolutionStage(catalog,next);
    return [{dex:next.speciesId,form:next.form,stage,path:[...path,{dex:next.speciesId,form:next.form}],label:`第 ${stage} 阶段 · ${speciesLabel(catalog,next.speciesId,next.form)}`,block:evolutionBlock(catalog,row,b)},...evolutionTargets(catalog,next,depth+1,seen,path)];
  }).filter((v,i,a)=>a.findIndex(w=>w.dex===v.dex&&w.form===v.form)===i);
}
export const trainingFormMatches=(catalog,dex,actual,expected)=>!Number(expected)||(Number(actual)||Number(catalog?.pokemon?.[dex]?.default_form_id)||0)===Number(expected);
export const evolutionGoalReached=(catalog,row,options)=>options.evolve==='keep'||(options.evolve==='target'
  ?Number(row.speciesId)===Number(options.targetDex)&&trainingFormMatches(catalog,row.speciesId,row.form,options.targetForm)
  :evolutionBranches(catalog,row).length===0);
function findPath(catalog,row,dex,form,depth=0) {
  if(row.speciesId===dex && trainingFormMatches(catalog,dex,row.form,form))return [];
  if(depth>=4)return null;
  for(const b of evolutionBranches(catalog,row)){
    const rest=findPath(catalog,{...row,speciesId:b.target_dex_id,form:b.target_form||0},dex,form,depth+1);
    if(rest)return [b,...rest];
  }
  return null;
}
const costZero=()=>({dust:0,candy:0,xl:0,items:{}});
export function canSpend(cost,resources,options,spent=costZero()) {
  for(const k of ['dust','candy','xl']){
    if(!(cost[k]>0))continue;
    if(!Number.isFinite(resources[k]))return `未读到${{dust:'星尘',candy:'糖果',xl:'XL 糖果'}[k]}余额`;
    if(k==='candy'&&options.allowCandy===false)return '未开启使用同族糖果';
    if(k==='xl'&&!options.allowXL)return '未开启使用 XL 糖果';
    if(resources[k]-cost[k]<options[k+'Reserve'])return `${{dust:'星尘',candy:'糖果',xl:'XL 糖果'}[k]}不足或会低于保留量`;
    if(options[k+'Budget']!=null && (spent[k]||0)+cost[k]>options[k+'Budget'])return `${{dust:'星尘',candy:'糖果',xl:'XL 糖果'}[k]}超出本只精灵预算`;
  }
  for(const [id,n] of Object.entries(cost.items??{}))if((resources.items?.[id]??0)<n)return `进化道具 #${id} 不足，需要 ${n} 个`;
  return '';
}
export function addCost(a,b) {return {dust:(a.dust||0)+(b.dust||0),candy:(a.candy||0)+(b.candy||0),xl:(a.xl||0)+(b.xl||0),items:Object.fromEntries([...new Set([...Object.keys(a.items??{}),...Object.keys(b.items??{})])].map(k=>[k,(a.items?.[k]||0)+(b.items?.[k]||0)]))};}
export function subtractCost(resources,cost) {return {...resources,dust:Number.isFinite(resources.dust)?resources.dust-cost.dust:null,candy:Number.isFinite(resources.candy)?resources.candy-cost.candy:null,xl:Number.isFinite(resources.xl)?resources.xl-cost.xl:null,items:Object.fromEntries([...new Set([...Object.keys(resources.items??{}),...Object.keys(cost.items??{})])].map(k=>[k,(resources.items?.[k]||0)-(cost.items?.[k]||0)]))};}
export function evolutionCost(catalog,row,b) {
  const r=ruleFor(catalog,row,b);
  const base=Number(b.candy_cost);
  if(!Number.isInteger(base)||base<0)throw Error('缺少可靠的进化糖果费用');
  return {dust:0,candy:row.purified&&r.candyCostPurified!=null?r.candyCostPurified:base,xl:0,
    items:b.item_required?{[b.item_required]:b.item_count||1}:{}};
}
export function selectPower(catalog,row,resources,options,table,spent=costZero(),limit=null) {
  const max=Math.min(catalog.upgrades.maxNormalUpgradeLevel,Number(resources.playerLevel)+catalog.upgrades.allowedLevelsAbovePlayer);
  if(!Number.isFinite(row.level)||!Number.isFinite(max))throw Error('缺少精灵或训练师等级，无法确定强化上限');
  const requested=limit??(options.power==='max'?max:options.targetLevel), target=Math.min(requested,max);
  if(target<=row.level)return {level:row.level,upgrades:0,cost:costZero(),reason:requested>max?'已达到训练师或游戏强化上限':''};
  if(!Array.isArray(table)||!table.length)throw Error('LPM 没有返回强化费用预览，未消耗资源');
  let picked={level:row.level,upgrades:0,cost:costZero(),reason:''}, previous=costZero(), lastN=0;
  for(const entry of table){
    const n=Number(entry.number_of_upgrades),cost={dust:Number(entry.total_stardust_cost),candy:Number(entry.total_candy_cost),xl:Number(entry.total_xl_candy_cost??0),items:{}};
    if(!Number.isInteger(n)||n!==lastN+1||['dust','candy','xl'].some(k=>!Number.isSafeInteger(cost[k])||cost[k]<previous[k]))throw Error('强化费用表不完整或不递增，请重新读取');
    lastN=n;previous=cost;
    // LPM rounds pokemon_level. One upgrade is exactly half a level.
    const level=row.level+n/2;
    if(level>target)break;
    if(cost.xl && resources.playerLevel<catalog.upgrades.xlCandyMinPlayerLevel){picked.reason='训练师等级未满足 XL 糖果要求';break;}
    const reason=canSpend(cost,resources,options,spent);
    if(reason){picked.reason=reason;break;}
    picked={level,upgrades:n,cost,cp:Number(entry.pokemon_cp)||null,reason:''};
  }
  if(picked.level<requested&&!picked.reason)picked.reason=requested>max?'受训练师或游戏强化上限限制':'已达到服务端提供的强化上限';
  return picked;
}
export function tmStep(catalog,row,options,used={fast:0,charged:0},items={}) {
  if(!['fastTargets','chargedTargets','secondTargets'].some(k=>options[k].length))return null;
  const pool=movePools(catalog,row);if(!pool)throw Error('当前形态的技能表不完整，不能自动使用学习器');
  for(const [slot,targets,current,normal,elite,key] of [
    ['fast',options.fastTargets,row.moveFast,pool.fast,pool.eliteFast,'fast'],
    ['charged',options.chargedTargets,row.moveCharged1,pool.charged,pool.eliteCharged,'charged'],
    ['second',options.secondTargets,row.moveCharged2,pool.charged,pool.eliteCharged,'charged']]){
    if(!targets.length||targets.includes(Number(current)))continue;
    if(slot==='second'&&!Number(row.moveCharged2))throw Error('第二蓄力技能尚未解锁，不会自动花资源解锁');
    const other=slot==='second'?row.moveCharged1:slot==='charged'?row.moveCharged2:null;
    const allowed=[...normal,...(options.elite?elite:[])];
    const valid=targets.filter(id=>allowed.includes(id)&&id!==Number(other));
    if(!valid.length)throw Error(`目标${key==='fast'?'普通':'蓄力'}技能不在此形态的${options.elite?'可用':'普通学习器'}技能池中，或已被另一槽占用`);
    if(key==='charged'&&catalog.moves?.[current]?.proto==='FRUSTRATION')throw Error('迁怒移除受活动限制，当前不能自动确认资格，请先在 LPM 中处理');
    const max=key==='fast'?options.maxFast:options.maxCharged, reserve=key==='fast'?options.fastReserve:options.chargedReserve;
    const itemId=(key==='fast'?1201:1202)+(options.elite?2:0);
    if(used[key]>=max)throw Error(`${key==='fast'?'普通':'蓄力'}学习器已达到本只精灵使用上限 ${max}`);
    if((items[itemId]??0)<=reserve)throw Error(`学习器 #${itemId} 不足或已达到保留量`);
    return {kind:'tm',slot,key,itemId,targetMove:options.elite?valid[0]:null,targets:valid,cost:{...costZero(),items:{[itemId]:1}}};
  }
  return null;
}
export function candyResources(resources,options,spent=costZero()) {
  const out=structuredClone(resources);
  for(const [kind,item,enabled,budget,reserve,allow] of [
    ['candy',1301,'useRareCandy','rareBudget','rareReserve','allowCandy'],
    ['xl',1302,'useRareXL','rareXLBudget','rareXLReserve','allowXL']]){
    if(!options[enabled]||options[allow]===false||!Number.isFinite(out[kind]))continue;
    const available=Math.max(0,(out.items?.[item]??0)-options[reserve]);
    const remaining=options[budget]==null?available:Math.max(0,options[budget]-(spent.items?.[item]??0));
    out[kind]+=Math.min(available,remaining);
  }
  return out;
}
export function candyConversion(cost,resources,options,spent=costZero()) {
  const virtual=candyResources(resources,options,spent);
  for(const [resource,itemId] of [['candy',1301],['xl',1302]]){
    if(!(cost[resource]>0))continue;
    const count=Math.max(0,cost[resource]+options[resource+'Reserve']-resources[resource]);
    if(count && Number.isSafeInteger(count) && virtual[resource]-resources[resource]>=count)
      return {kind:'candy',resource,itemId,count,cost:{...costZero(),items:{[itemId]:count}}};
  }
  return null;
}
export function planPokemon(catalog,row,resources,input,table=[]) {
  const options=trainingOptions(input), original={...row};if(options.secondUnlockedOnly&&!Number(row.moveCharged2))options.secondTargets=[];let current={...row}, pool=candyResources(resources,options),cost=costZero(),path=[],reason='';
  if(options.evolve==='target'){
    path=findPath(catalog,row,options.targetDex,options.targetForm);
    if(!path)throw Error('指定进化目标不在这只精灵的进化链上');
  }else if(options.evolve==='highest'){
    let virtual={...row};
    for(let depth=0;depth<4;depth++){
      const branches=evolutionBranches(catalog,virtual);if(!branches.length)break;
      if(branches.length>1)throw Error('有多个进化分支，请改为指定进化阶段');
      const b=branches[0];path.push(b);virtual={...virtual,speciesId:b.target_dex_id,form:b.target_form||0};
    }
  }
  const approved=[];
  for(const b of path){
    const blocked=evolutionBlock(catalog,current,b); const nextCost=evolutionCost(catalog,current,b);
    reason=blocked||canSpend(nextCost,pool,options,cost);
    if(reason){if(!options.partial&&options.evolve!=='highest')throw Error(reason);break;}
    cost=addCost(cost,nextCost);pool=subtractCost(pool,nextCost);approved.push(b);current={...current,speciesId:b.target_dex_id,form:b.target_form||0};
  }
  const evolutionComplete=evolutionGoalReached(catalog,current,options);
  if(!evolutionComplete)reason=[reason,'未到目标进化阶段，不执行强化和技能'].filter(Boolean).join('；');
  let power={level:row.level,upgrades:0,cost:costZero()};
  if(options.power!=='keep'&&evolutionComplete){
    power=selectPower(catalog,row,pool,options,table,cost);
    if(options.power==='level'&&power.level<options.targetLevel&&!options.partial)throw Error(power.reason||'资源不足以达到指定等级');
    cost=addCost(cost,power.cost);pool=subtractCost(pool,power.cost);
    reason=[reason,power.reason].filter(Boolean).join('；');
  }
  const conversions={candy:0,xl:0};
  for(const [kind,item] of [['candy',1301],['xl',1302]]){
    if(cost[kind]>0){conversions[kind]=Math.max(0,cost[kind]+options[kind+'Reserve']-resources[kind]);
      if(conversions[kind]){cost.items[item]=conversions[kind];pool.items[item]=(pool.items[item]??0)-conversions[kind];}}
  }
  // Validate every requested slot before any irreversible evolution or power-up.
  if(approved.length)current={...current,moveFast:null,moveCharged1:null,moveCharged2:current.moveCharged2?-1:null};
  const tmReservations={};
  for(const slot of ['fastTargets','chargedTargets','secondTargets']){
    if(!evolutionComplete)break;
    if(!options[slot].length)continue;
    const only={...options,fastTargets:[],chargedTargets:[],secondTargets:[],[slot]:options[slot]};
    const step=tmStep(catalog,current,only,{fast:0,charged:0},pool.items);
    if(step){const max=step.key==='fast'?options.maxFast:options.maxCharged,reserve=step.key==='fast'?options.fastReserve:options.chargedReserve;
      tmReservations[step.itemId]=Math.min(Math.max(0,(pool.items[step.itemId]??0)-reserve),options.elite?(tmReservations[step.itemId]||0)+1:max);
    }
  }
  if(options.secondTargets.length && options.chargedTargets.length && options.secondTargets.length===1 && options.chargedTargets.length===1 && options.secondTargets[0]===options.chargedTargets[0])throw Error('两个蓄力槽不能选择同一个技能');
  return {key:row.key,credentialId:String(row.credentialId),instanceId:row.instanceId,name:row.name,
    original,options,path:approved,evolutionComplete,target:{speciesId:current.speciesId,form:current.form,level:power.level},
    cost,conversions,tmReservations,reason,power,resources,metadataVersion:catalog.version};
}
