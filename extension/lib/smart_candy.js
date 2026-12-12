import {SHEET_LIMITS} from './training_limits.js';
import {maxPriorityRank} from './training_selection.js';
import {parseBatchTargets,planBatchCandy} from './training_batch_targets.js';
import {MAX_TYPES,maxAttacks} from './max_reference.js';
import {evolutionTargets,speciesLabel,trainingFormMatches} from './training_plan.js';
export const DEFAULT_CANDY_FALLBACK=[890,888,889];
export function smartCandyOptions(raw={}){
 if(raw.batch?.entries){
  if(!Array.isArray(raw.batch.entries)||!raw.batch.entries.length||raw.batch.entries.length>SHEET_LIMITS.rows)throw Error('目标清单需为 1–'+SHEET_LIMITS.rows+' 行');
  for(const e of raw.batch.entries){
   if(!Number.isSafeInteger(e.speciesId)||e.speciesId<1||!e.selection)throw Error('精灵编号或筛选无效');
   for(const k of ['regular','xl']){
    const r=e[k],reserve=e[k+'Reserve'];
    if(!Number.isSafeInteger(reserve)||reserve<0||r&&!(r.mode==='all'||r.mode==='fixed'&&Number.isSafeInteger(r.amount)&&r.amount>=0||r.mode==='percent'&&Number.isFinite(r.amount)&&r.amount>=0&&r.amount<=100))throw Error('彩糖分配规则无效');
   }
  }
 }else if(raw.batch)parseBatchTargets(raw.batch.text);
 const n=(key,fallback,min,max)=>{const v=raw[key]==null?fallback:Number(raw[key]);if(!Number.isInteger(v)||v<min||v>max)throw Error('智能糖果：'+key+' 超出范围');return v;};
 const type=raw.type||'auto';
 if(!['auto','custom'].includes(type)&&!Object.hasOwn(MAX_TYPES,type))throw Error('请选择有效输出属性');
 const types=type==='custom'?raw.types:type==='auto'?[]:[type];
 if(!Array.isArray(types)||types.some(t=>!Object.hasOwn(MAX_TYPES,t)))throw Error('请选择有效的输出属性列表');
 if(type==='custom'&&!types.length)throw Error('请至少选择一个输出属性，并确认优先顺序');
 const fallback=Array.isArray(raw.fallbackSpecies)?raw.fallbackSpecies:String(raw.fallbackSpecies||'').trim().split(/[\s,，、;；>→]+/).filter(Boolean);
 if(fallback.some(v=>!/^\d+$/.test(String(v))||Number(v)<1||Number(v)>2000)||fallback.length>30)throw Error('清糖兜底请填有效图鉴编号，最多 30 个，按顺序用逗号分隔');
 return {...raw.batch?{batch:structuredClone(raw.batch)}:{},maxPriority:['gigantamax','dynamax'].includes(raw.maxPriority)?raw.maxPriority:'none',type,types:[...new Set(types)],nonShiny:raw.nonShiny===true,maxType:['either','dynamax','gigantamax'].includes(raw.maxType)?raw.maxType:'either',targetLevel:n('targetLevel',40,1,50),quantity:n('quantity',1,1,3),minPercent:n('minPercent',75,0,100),preferStronger:raw.preferStronger!==false,overflow:raw.overflow!==false,fallbackSpecies:[...new Set(fallback.map(Number))],clearTypes:['regular','xl'].filter(t=>raw.clearTypes?.includes(t)),continueTraining:raw.continueTraining===true,excluded:Array.isArray(raw.excluded)?raw.excluded.map(Number):[]};
}
const byIndividual=(a,b)=>(Number(b.mon.attackIv)||0)-(Number(a.mon.attackIv)||0)||(b.mon.cp||0)-(a.mon.cp||0)||a.mon.key.localeCompare(b.mon.key);
const bestReferenceCache=new WeakMap();
export function smartCandidates(catalog,reference,rows,raw,diagnostics={}, {requireFamily=true}={}){
 const cfg=smartCandyOptions(raw),all=[];diagnostics.filtered??={};
 const reject=reason=>diagnostics.filtered[reason]=(diagnostics.filtered[reason]||0)+1;
 for(const mon of rows){
  if(!(mon.dynamax===1||mon.gigantamax===1)){reject('不是极巨化 / 超极巨化');continue;}
  if(mon.shadow===1){reject('暗影');continue;}
  if(cfg.nonShiny&&mon.shiny!==0){reject('闪光或闪光状态未知');continue;}
  if(cfg.maxType==='gigantamax'&&mon.gigantamax!==1||cfg.maxType==='dynamax'&&mon.gigantamax===1){reject(cfg.maxType==='gigantamax'?'不是超极巨化':'不是普通极巨化');continue;}
  if(!Number.isFinite(mon.level)||mon.level<1||mon.level>51||mon.level*2%1||requireFamily&&(!(mon.familyId>0)||Number(catalog.pokemon[mon.speciesId]?.family)!==mon.familyId)){reject('等级或家族资料不完整');continue;}
  if(cfg.excluded.includes(mon.speciesId)||cfg.excluded.includes(mon.familyId)){reject('排除名单');continue;}
  const targets=[{dex:mon.speciesId,form:mon.form,path:[]},...evolutionTargets(catalog,mon)];let count=0;
  for(const target of targets){if(cfg.excluded.includes(target.dex))continue;
   if(mon.gigantamax===1&&target.dex!==mon.speciesId)continue;
   for(const attack of maxAttacks(reference,target.dex,target.form,mon.gigantamax===1,catalog)){
    if(cfg.type!=='auto'&&!cfg.types.includes(attack.type))continue;
    all.push({mon,target,...attack,kind:mon.gigantamax===1?'gigantamax':'dynamax',familyId:mon.familyId,name:speciesLabel(catalog,target.dex,target.form)});count++;
   }
  }
  if(!count)reject('所选输出属性无可用招式 / 形态资料');
 }
 let refs=bestReferenceCache.get(reference);if(!refs){refs=new WeakMap();bestReferenceCache.set(reference,refs);}let best=refs.get(catalog);if(!best){best={};for(const m of Object.values(reference.mons)){if(!reference.compatible.includes(m.dex))continue;for(const g of [false,true])for(const a of maxAttacks(reference,m.dex,m.form,g,catalog))best[a.type]=Math.max(best[a.type]||0,a.score);}refs.set(catalog,best);}
 for(const c of all)c.percent=Math.min(100,c.score/(best[c.type]||c.score)*100);
 diagnostics.belowThreshold=Object.fromEntries(Object.keys(MAX_TYPES).map(t=>[t,all.filter(c=>c.type===t&&c.percent<cfg.minPercent).length]));
 return all.filter(c=>c.percent>=cfg.minPercent).sort((a,b)=>maxPriorityRank(a.mon,cfg.maxPriority)-maxPriorityRank(b.mon,cfg.maxPriority)||b.score-a.score||byIndividual(a,b));
}
function upgradeNeed(catalog,level,target,purified){
 const u=catalog.upgrades;let candy=0,xl=0;
 for(let l=level;l<target;l+=.5){const i=Math.floor(l)-1;let c=0,x=0;
  if(l>=u.xlCandyMinPokemonLevel)x=Number(u.xlCandyCost[Math.floor(l)-u.xlCandyMinPokemonLevel]);else c=Number(u.candyCost[i]);
  if(!Number.isFinite(c)||!Number.isFinite(x))throw Error('强化糖果费用资料不完整');
  const factor=purified?u.purifiedCandyMultiplier:1;candy+=Math.max(0,Math.round(c*factor));xl+=Math.max(0,Math.round(x*factor));
 }return {candy,xl};
}
function evolveNeed(catalog,c){let mon=c.mon,candy=0;for(const step of (c.target.path||[]).slice(1)){const rules=catalog.rules[`${mon.speciesId}:${mon.form||0}`]||catalog.rules[`${mon.speciesId}:0`];const b=rules?.branches.find(b=>b.dex===step.dex&&trainingFormMatches(catalog,b.dex,b.form,step.form));const cost=b?.requirements?.candyCost;if(!Number.isSafeInteger(cost)||cost<0)return null;candy+=mon.purified&&b.requirements.candyCostPurified!=null?b.requirements.candyCostPurified:cost;mon={...mon,speciesId:step.dex,form:step.form};}return candy;}
const ready=(c,cfg)=>c.target.dex===c.mon.speciesId&&Number(c.mon.level)>=cfg.targetLevel&&(c.kind==='gigantamax'||c.fastTargets.includes(c.mon.moveFast));
const balanceNumber=v=>v!=null&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
export function planSmartCandy({catalog,reference,rows,inventory,config,amounts,limits={},fallbackRows=rows}){
 if(config.batch)return planBatchCandy({catalog,rows,inventory,batch:config.batch,limits});
 const cfg=smartCandyOptions(config),diagnostics={filtered:{},attributes:[],allocations:[],fallback:[],remaining:{},stock:{},stockAfterPlan:{}},candidates=smartCandidates(catalog,reference,rows,cfg,diagnostics),picked=[],used=new Set(),coverage={},skipped=[];
 const types=cfg.type==='auto'?Object.keys(MAX_TYPES):cfg.types;
 for(const type of types){
  const all=candidates.filter(c=>c.type===type),entries=all.filter(c=>!used.has(c.mon.key)),qualified=entries.filter(c=>ready(c,cfg));
  const ordered=(cfg.preferStronger?entries:[...qualified,...entries]).sort((a,b)=>maxPriorityRank(a.mon,cfg.maxPriority)-maxPriorityRank(b.mon,cfg.maxPriority));let count=0;
  for(const c of ordered){if(count>=cfg.quantity)break;if(used.has(c.mon.key))continue;const evo=evolveNeed(catalog,c);if(evo==null)continue;used.add(c.mon.key);picked.push({...c,need:{...upgradeNeed(catalog,c.mon.level,cfg.targetLevel,c.mon.purified),evolution:evo}});count++;}
  const selected=picked.filter(c=>c.type===type);coverage[type]=selected.filter(c=>ready(c,cfg)).length;for(const c of selected)c.coverage=coverage[type];
  const reason=count?`${count} 只入选，${coverage[type]} 只已达标`:all.length&&!entries.length?'合格个体已被前序属性占用':diagnostics.belowThreshold[type]?`低于 ${cfg.minPercent}% 参考门槛`:'筛选后没有该输出属性候选';
  diagnostics.attributes.push({type,candidates:new Set(all.map(c=>c.mon.key)).size,selected:count,ready:coverage[type],reason});
  if(!count&&cfg.type!=='auto')skipped.push(`${MAX_TYPES[type]}系：${reason}，继续下一属性`);
 }
 picked.sort((a,b)=>(cfg.type==='auto'?a.coverage-b.coverage||b.percent-a.percent:types.indexOf(a.type)-types.indexOf(b.type))||b.score-a.score||byIndividual(a,b));
 const inv=inventory?.data??inventory,candies=inv?.candy??inv?.candies;
 const familyBalance=id=>{const f=Array.isArray(candies)?candies.find(v=>Number(v.family_id??v.familyId)===id):null;return {regular:balanceNumber(f?.candy),xl:balanceNumber(f?.xl_candy??f?.candy_xl)};};
 const fallbackIds=cfg.fallbackSpecies.length?cfg.fallbackSpecies:DEFAULT_CANDY_FALLBACK;
 // A candy conversion does not cultivate the recipient. Max/shiny/output filters
 // do not apply to this explicitly requested destination list.
 const fallback=fallbackIds.map(dex=>{const mon=fallbackRows.find(r=>r.speciesId===dex&&r.familyId>0&&Number(catalog.pokemon[dex]?.family)===r.familyId);return {dex,mon,name:speciesLabel(catalog,dex,mon?.form||0)};});
 const actions=[];
 for(const [type,itemId]of [['regular',1301],['xl',1302]]){
  let left=Math.max(0,Math.floor(amounts[type]||0));const plannedAmount=left,stock=Array.isArray(inv?.items)?Number(inv.items.find(i=>Number(i.item_id??i.id)===itemId)?.count||0):null;diagnostics.stock[type]=stock;const owned=new Map();
  for(const c of picked){
   const have=familyBalance(c.familyId)[type],need=type==='regular'?c.need.candy+c.need.evolution:c.need.xl;
   if(!owned.has(c.familyId))owned.set(c.familyId,have);
   const available=owned.get(c.familyId),covered=available==null?null:Math.min(available,need),gap=covered==null?null:need-covered;
   if(covered!=null)owned.set(c.familyId,available-covered);
   const count=gap==null?0:Math.min(left,gap);
   const reason=gap==null?'未读到同族糖果余额':gap===0?'同族糖果已足够':count===0?(limits[type]?.enabled===false?'未启用此类彩糖':stock===0?'背包没有此类彩糖':'彩糖已分配给前序属性 / 预算或保留量限制'):count<gap?'彩糖不足，部分补足':'补足本项缺口';
   diagnostics.allocations.push({type,outputType:c.type,name:c.name,familyId:c.familyId,level:c.mon.level,targetLevel:cfg.targetLevel,owned:have,available,need,gap,count,reason});
   if(have==null)skipped.push(`${c.name}：${type==='xl'?'XL':'普通'}未读到同族糖果余额，继续下一属性`);
   if(count){actions.push({type,itemId,count,speciesId:c.mon.speciesId,instanceId:c.mon.instanceId,familyId:c.familyId,name:c.name,outputTypes:[c.type],reason:`${MAX_TYPES[c.type]}系 · ${c.name} · Lv.${c.mon.level} → 目标 Lv.${cfg.targetLevel} · 同族已有 ${have}，本项需 ${need}，缺 ${gap} · 输出参考 ${c.percent.toFixed(1)}%`,planned:true});left-=count;}
  }
  if(left&&(cfg.overflow||cfg.clearTypes.includes(type))){
   const eligible=[];
   for(const f of fallback){const have=f.mon?familyBalance(f.mon.familyId)[type]:null;const reason=!f.mon?'背包没有该精灵':have==null?'未读到该家族糖果余额':'可接收';diagnostics.fallback.push({type,speciesId:f.dex,name:f.name,reason});if(reason==='可接收')eligible.push({speciesId:f.dex,instanceId:f.mon.instanceId,key:f.mon.key,familyId:f.mon.familyId,name:f.name});}
   if(eligible.length){const f=eligible[0];actions.push({type,itemId,count:left,...f,outputTypes:[],reason:`清糖兜底 · ${f.name} · 目标缺口分配后剩余 ${left} 个；名单 ${fallbackIds.join(' → ')}`,reserve:true,fallbacks:eligible,fallbackIndex:0});left=0;}
   else skipped.push(`${type==='xl'?'XL':'普通'}彩糖剩余 ${left}：兜底名单 ${fallbackIds.join(' → ')} 均无可用对象 / 可靠余额`);
  }
  diagnostics.remaining[type]=left;diagnostics.stockAfterPlan[type]=stock==null?null:Math.max(0,stock-plannedAmount+left);
 }
 // Keep fallback requests after all gap requests. Do not merge a reserve into
 // an earlier family debit before other attributes receive their allocation.
 const merged=new Map(),reserves=[];for(const a of actions){if(a.reserve){reserves.push(a);continue;}const k=a.itemId+':'+a.familyId;const old=merged.get(k);if(old){old.count+=a.count;old.outputTypes=[...new Set([...old.outputTypes,...a.outputTypes])];if(!old.reason.includes(a.reason))old.reason+='；'+a.reason;}else merged.set(k,{...a});}
 return {actions:[...merged.values(),...reserves],candidates:picked,coverage,skipped,diagnostics,typeOrder:types,priorityLabel:cfg.type==='auto'?'自动补齐':types.map(t=>MAX_TYPES[t]).join(' → '),referenceVersion:reference.version,assumptions:reference.assumptions};
}


