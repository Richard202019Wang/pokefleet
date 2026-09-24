import {MAX_TYPES,maxAttacks} from './max_reference.js';
import {evolutionTargets,evolutionCost,speciesLabel,trainingFormMatches} from './training_plan.js';
export function smartCandyOptions(raw={}){
 const n=(key,fallback,min,max)=>{const v=raw[key]==null?fallback:Number(raw[key]);if(!Number.isInteger(v)||v<min||v>max)throw Error('智能糖果：'+key+' 超出范围');return v;};
 const type=raw.type||'auto';
 if(!['auto','custom'].includes(type)&&!MAX_TYPES[type])throw Error('请选择有效输出属性');
 const types=type==='custom'?raw.types:type==='auto'?[]:[type];
 if(!Array.isArray(types)||types.some(t=>!Object.hasOwn(MAX_TYPES,t)))throw Error('请选择有效的输出属性列表');
 if(type==='custom'&&!types.length)throw Error('请至少选择一个输出属性，并确认优先顺序');
 return {type,types:[...new Set(types)],nonShiny:raw.nonShiny===true,maxType:['either','dynamax','gigantamax'].includes(raw.maxType)?raw.maxType:'either',targetLevel:n('targetLevel',40,1,50),quantity:n('quantity',1,1,3),minPercent:n('minPercent',75,0,100),overflow:raw.overflow!==false,continueTraining:raw.continueTraining===true,excluded:Array.isArray(raw.excluded)?raw.excluded.map(Number):[]};
}
const byIndividual=(a,b)=>(Number(b.mon.attackIv)||0)-(Number(a.mon.attackIv)||0)||(b.mon.cp||0)-(a.mon.cp||0)||a.mon.key.localeCompare(b.mon.key);
export function smartCandidates(catalog,reference,rows,raw){
 const cfg=smartCandyOptions(raw),all=[];
 for(const mon of rows){
  if(!(mon.dynamax===1||mon.gigantamax===1)||mon.shadow===1||cfg.nonShiny&&mon.shiny!==0||cfg.maxType==='gigantamax'&&mon.gigantamax!==1||cfg.maxType==='dynamax'&&mon.gigantamax===1)continue;
  if(!Number.isFinite(mon.level)||mon.level<1||mon.level>51||mon.level*2%1||!(mon.familyId>0)||Number(catalog.pokemon[mon.speciesId]?.family)!==mon.familyId||cfg.excluded.includes(mon.speciesId)||cfg.excluded.includes(mon.familyId))continue;
  const targets=[{dex:mon.speciesId,form:mon.form,path:[]},...evolutionTargets(catalog,mon)];
  for(const target of targets){if(cfg.excluded.includes(target.dex))continue;
   // A G-Max individual must retain its G-Max identity; no inferred G-Max evolution.
   if(mon.gigantamax===1&&target.dex!==mon.speciesId)continue;
   for(const attack of maxAttacks(reference,target.dex,target.form,mon.gigantamax===1,catalog)){
    if(cfg.type!=='auto'&&!cfg.types.includes(attack.type))continue;
    all.push({mon,target, ...attack,kind:mon.gigantamax===1?'gigantamax':'dynamax',familyId:mon.familyId,name:speciesLabel(catalog,target.dex,target.form)});
   }
  }
 }
 // Compare only verified compatible species; this is a model, not a release list.
 const best={};for(const m of Object.values(reference.mons)){if(!reference.compatible.includes(m.dex))continue;for(const g of [false,true])for(const a of maxAttacks(reference,m.dex,m.form,g,catalog))best[a.type]=Math.max(best[a.type]||0,a.score);}
 for(const c of all)c.percent=Math.min(100,c.score/(best[c.type]||c.score)*100);
 return all.filter(c=>c.percent>=cfg.minPercent).sort((a,b)=>b.score-a.score||byIndividual(a,b));
}
function upgradeNeed(catalog,level,target,purified){
 const u=catalog.upgrades;let candy=0,xl=0;
 for(let l=level;l<target;l+=.5){const i=Math.floor(l)-1;let c=0,x=0;
  if(l>=u.xlCandyMinPokemonLevel){x=Number(u.xlCandyCost[Math.floor(l)-u.xlCandyMinPokemonLevel]);}
  else c=Number(u.candyCost[i]);
  if(!Number.isFinite(c)||!Number.isFinite(x))throw Error('强化糖果费用资料不完整');
  const factor=purified?u.purifiedCandyMultiplier:1;candy+=Math.max(0,Math.round(c*factor));xl+=Math.max(0,Math.round(x*factor));
 }return {candy,xl};
}
function evolveNeed(catalog,c){let mon=c.mon,candy=0;for(const step of (c.target.path||[]).slice(1)){const rules=catalog.rules[`${mon.speciesId}:${mon.form||0}`]||catalog.rules[`${mon.speciesId}:0`];const b=rules?.branches.find(b=>b.dex===step.dex&&trainingFormMatches(catalog,b.dex,b.form,step.form));const cost=b?.requirements?.candyCost;if(!Number.isSafeInteger(cost)||cost<0)return null;candy+=mon.purified&&b.requirements.candyCostPurified!=null?b.requirements.candyCostPurified:cost;mon={...mon,speciesId:step.dex,form:step.form};}return candy;}
export function planSmartCandy({catalog,reference,rows,inventory,config,amounts}){
 const cfg=smartCandyOptions(config),candidates=smartCandidates(catalog,reference,rows,cfg),picked=[],used=new Set(),coverage={};
 const types=cfg.type==='auto'?Object.keys(MAX_TYPES):cfg.types;
 for(const type of types){const entries=candidates.filter(c=>c.type===type&&!used.has(c.mon.key)),ready=entries.filter(c=>c.target.dex===c.mon.speciesId&&Number(c.mon.level)>=cfg.targetLevel&&(c.kind==='gigantamax'||c.fastTargets.includes(c.mon.moveFast))).sort((a,b)=>b.score-a.score||byIndividual(a,b));coverage[type]=Math.min(cfg.quantity,new Set(ready.map(c=>c.mon.key)).size);
  const selected=[...ready,...entries].filter((c,i,a)=>a.findIndex(x=>x.mon.key===c.mon.key)===i).slice(0,cfg.quantity);
  for(const c of selected){if(used.has(c.mon.key))continue;const evo=evolveNeed(catalog,c);if(evo==null)continue;used.add(c.mon.key);picked.push({...c,need:{...upgradeNeed(catalog,c.mon.level,cfg.targetLevel,c.mon.purified),evolution:evo},coverage:coverage[type]});}
 }
 picked.sort((a,b)=>(cfg.type==='auto'?a.coverage-b.coverage||b.percent-a.percent:types.indexOf(a.type)-types.indexOf(b.type))||b.score-a.score||byIndividual(a,b));
 const inv=inventory?.data??inventory,candies=inv?.candy??inv?.candies,families=new Map(),skipped=[];
 if(cfg.type==='custom')for(const type of types)if(!picked.some(c=>c.type===type))skipped.push(`${MAX_TYPES[type]}系：没有符合条件且未被前序属性占用的精灵，继续下一属性`);
 for(const c of picked){const found=Array.isArray(candies)?candies.find(v=>Number(v.family_id??v.familyId)===c.familyId):null;
  if(!found||found.candy==null||(found.xl_candy??found.candy_xl)==null||!Number.isFinite(Number(found.candy))||!Number.isFinite(Number(found.xl_candy??found.candy_xl))){skipped.push(c.name+'：未读到同族糖果余额');continue;}
  let f=families.get(c.familyId);if(!f){f={familyId:c.familyId,speciesId:c.mon.speciesId,name:c.name,regular:0,xl:0,ownedRegular:Math.max(0,Number(found.candy)),ownedXl:Math.max(0,Number(found.xl_candy??found.candy_xl)),candidate:c,reason:`${MAX_TYPES[c.type]}系输出参考 ${c.percent.toFixed(1)}% · ${c.kind==='gigantamax'?'超极巨化':'极巨化'} · 目标 Lv.${cfg.targetLevel}`};families.set(c.familyId,f);}
  f.regular+=c.need.candy+c.need.evolution;f.xl+=c.need.xl;
 }
 const actions=[];
 for(const [type,itemId]of [['regular',1301],['xl',1302]]){let left=Math.max(0,Math.floor(amounts[type]||0));const list=[...families.values()];
  // Allocate by specimen priority before merging families: a later attribute
  // sharing the first family must not leapfrog a middle-priority family.
  const owned=new Map(list.map(f=>[f.familyId,f[type==='regular'?'ownedRegular':'ownedXl']]));
  for(const c of picked){const f=families.get(c.familyId);if(!f)continue;
   const need=type==='regular'?c.need.candy+c.need.evolution:c.need.xl;
   const balance=owned.get(c.familyId),covered=Math.min(balance,need);owned.set(c.familyId,balance-covered);
   const count=Math.min(left,need-covered);
   if(count){actions.push({type,itemId,count,speciesId:f.speciesId,familyId:f.familyId,name:f.name,outputTypes:[c.type],reason:`${MAX_TYPES[c.type]}系 · ${c.name} · 目标 Lv.${cfg.targetLevel} · 输出参考 ${c.percent.toFixed(1)}%`,planned:true});left-=count;}if(!left)break;
  }
  if(left&&cfg.overflow&&list.length){const f=list[0];actions.push({type,itemId,count:left,speciesId:f.speciesId,familyId:f.familyId,name:f.name,outputTypes:[f.candidate.type],reason:f.reason+' · 未来储备',reserve:true});left=0;}
 }
 // Aggregate at most one request for each family and item type.
 const merged=new Map();for(const a of actions){const k=a.itemId+':'+a.familyId;const old=merged.get(k);if(old){old.count+=a.count;old.outputTypes=[...new Set([...old.outputTypes,...a.outputTypes])];if(a.reserve)old.reason+='；含未来储备 '+a.count;else if(!old.reason.includes(a.reason))old.reason+='；'+a.reason;}else merged.set(k,{...a});}
 return {actions:[...merged.values()],candidates:picked,coverage,skipped,typeOrder:types,priorityLabel:cfg.type==='auto'?'自动补齐':types.map(t=>MAX_TYPES[t]).join(' → '),referenceVersion:reference.version,assumptions:reference.assumptions};
}
