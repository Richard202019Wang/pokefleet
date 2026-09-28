import {MAX_TYPES,maxAttacks} from './max_reference.js';
import {smartCandidates,smartCandyOptions} from './smart_candy.js';
import {speciesLabel,trainingFormMatches} from './training_plan.js';

export const POWER_LIST_KEY='pokefleet_power_lists_v1';
export function powerRule(raw={}) {
 const config=smartCandyOptions({...raw,type:'custom',types:raw.types?.length?raw.types:Object.keys(MAX_TYPES)});
 const accountIds=raw.accountIds==null?null:[...new Set(raw.accountIds.map(String))];
 if(accountIds?.some(id=>!/^\d+$/.test(id)||!Number.isSafeInteger(Number(id))||Number(id)<=0))throw Error('账号范围需要有效的 CID');
 const accountNames=raw.accountNames==null?null:[...new Set(raw.accountNames.map(n=>String(n).trim()).filter(Boolean))];
 const picker=raw.picker&&typeof raw.picker==='object'?{mode:raw.picker.mode,from:raw.picker.from,to:raw.picker.to,text:String(raw.picker.text||''),field:raw.picker.field,skipMissing:raw.picker.skipMissing===true,selectedIds:accountIds??[],order:raw.picker.order}:null;
 return {...config,accountIds,accountNames,picker,match:raw.match==='candidate'?'candidate':'missing',includeUnknown:raw.includeUnknown===true};
}
const traitsKnown=m=>m.maxTraitsKnown===true||m.breadMode!=null||m.dynamax===1||m.gigantamax===1;
const distinct=rows=>{const seen=new Set();return rows.filter(c=>{if(seen.has(c.mon.key))return false;seen.add(c.mon.key);return true;});};
const validLevel=m=>Number.isFinite(m.level)&&m.level>=1&&m.level<=51&&m.level*2%1===0;
const currentForm=(catalog,c)=>c.target.dex===c.mon.speciesId&&trainingFormMatches(catalog,c.target.dex,c.target.form,c.mon.form);
export function analyzePowerSnapshot(snapshot,raw,catalog,reference,{credentialId,label}={}) {
 const rule=powerRule(raw),a=snapshot?.account;
 const base={credentialId:String(credentialId??a?.credentialId),label:label||a?.label||a?.gameAccount||String(credentialId),capturedAt:a?.capturedAt??null};
 if(!a||!Array.isArray(snapshot.pokemon))return {...base,status:'unknown',types:rule.types.map(type=>({type,state:'unknown',ready:0,missing:null,candidates:[],reason:'没有完整仓库快照'}))};
 // Family is a static species property, not evidence of current battle readiness.
 // Enrich copies only; never alter the stored warehouse or cultivation inputs.
 const rows=snapshot.pokemon.map((m,i)=>({...m,key:m.key||`snapshot:${i}`,familyId:Number(catalog.pokemon[m.speciesId]?.family)||m.familyId}));
 const byKey=new Map(rows.map(m=>[m.key,m])),diagnostics={};
 const candidates=smartCandidates(catalog,reference,rows.map(m=>validLevel(m)?m:{...m,level:rule.targetLevel}),rule,diagnostics,{requireFamily:false}).map(c=>({...c,mon:byKey.get(c.mon.key)}));
 const uncertainties=Object.fromEntries(rule.types.map(t=>[t,new Map()]));
 const add=(type,m,reasons)=>{if(!uncertainties[type])return;uncertainties[type].set(m.key,{name:speciesLabel(catalog,m.speciesId,m.form),fields:[...new Set(reasons)]});};
 for(const m of rows){
  if(m.shadow===1||rule.nonShiny&&m.shiny===1||rule.excluded.includes(m.speciesId)||rule.excluded.includes(m.familyId))continue;
  const known=traitsKnown(m),isMax=m.dynamax===1||m.gigantamax===1;
  if(known&&!isMax)continue;
  // An unmarked species that cannot Dynamax cannot conceal a ready Max attacker.
  if(!known&&reference.compatible?.length&&!reference.compatible.includes(m.speciesId))continue;
  const levelKnown=validLevel(m);
  if(levelKnown&&m.level<rule.targetLevel)continue;
  const variants=known?[m.gigantamax===1]:[false,true];
  for(const gmax of variants){
   if(rule.maxType==='gigantamax'&&!gmax||rule.maxType==='dynamax'&&gmax)continue;
   const reasons=[...(!known?['极巨化标记']:[]),...(!levelKnown?['等级']:[]),...(rule.nonShiny&&m.shiny==null?['闪光状态']:[])];
   const attacks=maxAttacks(reference,m.speciesId,m.form,gmax,catalog);
   if(!attacks.length){
    // Unknown Gmax is only a possibility for a species with a Gmax reference.
    if(!known&&gmax)continue;
    const moveType=catalog.moves[Number(m.moveFast)]?.type?.toLowerCase();
    for(const type of !gmax&&moveType?[moveType]:rule.types)add(type,m,[...reasons,'该形态的输出招式参考']);
    continue;
   }
   const moveKnown=gmax||Number(m.moveFast)>0;
   if(!moveKnown)reasons.push('当前 Fast 技能');
   if(!reasons.length)continue;
   const hypothetical={...m,dynamax:gmax?0:1,gigantamax:gmax?1:0,level:levelKnown?m.level:rule.targetLevel,shiny:m.shiny??0};
   const possible=smartCandidates(catalog,reference,[hypothetical],rule,{}, {requireFamily:false});
   for(const c of possible)if(currentForm(catalog,c)&&(gmax||!moveKnown||c.fastTargets.includes(Number(m.moveFast))))add(c.type,m,reasons);
  }
 }
 const incomplete=a.pokemonIndexed!=null&&Number(a.pokemonIndexed)!==rows.length;
 const types=rule.types.map(type=>{
  const list=candidates.filter(c=>c.type===type),ready=[...new Map(list.filter(c=>currentForm(catalog,c)&&validLevel(c.mon)&&c.mon.level>=rule.targetLevel&&
   (c.kind==='gigantamax'||c.fastTargets.includes(Number(c.mon.moveFast)))).map(c=>[c.mon.key,c])).values()];
  const details=distinct(list).slice(0,12).map(c=>({key:c.mon.key,name:c.name,level:c.mon.level,kind:c.kind,percent:Math.round(c.percent*10)/10,
   needs:[...(!currentForm(catalog,c)?['进化']:[]),...(!validLevel(c.mon)?['等级未读取，需刷新仓库']:c.mon.level<rule.targetLevel?['强化']:[]),...(c.kind!=='gigantamax'&&!c.fastTargets.includes(Number(c.mon.moveFast))?['调整 Fast 技能']:[])]}));
  const issues=[...uncertainties[type].values()],gap=Math.max(0,rule.quantity-ready.length);
  const missingMin=incomplete?0:Math.max(0,gap-issues.length);
  const state=!gap?'ready':gap&&missingMin===0&&(issues.length||incomplete)?'unknown':list.length?'candidate':'missing';
  const dataIssues=[...(incomplete?['快照数量不一致，请重新读取仓库']:[]),...issues.slice(0,8).map(i=>i.name+'：缺少'+i.fields.join('、'))];
  const uncertain=!!gap&&(incomplete||issues.length>0);
  return {type,state,ready:ready.length,missing:state==='unknown'?null:gap,missingMin,missingMax:gap,uncertainCount:issues.length,dataIssues,candidates:details,
   reason:state==='ready'?'已达标':state==='unknown'?dataIssues.join('；'): (list.length?'有候选可继续培养':diagnostics.belowThreshold?.[type]?'现有候选低于输出参考门槛':'没有符合条件的候选，需要获取')+(uncertain?'；另有资料不完整，至少缺 '+missingMin+' 只':'')};
 });
 return {...base,status:types.every(t=>t.state==='ready')?'ready':types.some(t=>t.state==='unknown')?'unknown':'missing',types};
}
export function powerListMatches(row,raw) {
 const rule=powerRule(raw);
 return row.types.some(t=>rule.match==='candidate'?t.state==='candidate':['missing','candidate'].includes(t.state))||rule.includeUnknown&&row.types.some(t=>t.state==='unknown');
}
export function resolvePowerAccountNames(names,accounts){
 const aliases=new Map();for(const a of accounts)for(const v of [a.label,a.gameAccount,a.auth_username]){const key=String(v??'').trim().toLocaleLowerCase();if(!key)continue;if(!aliases.has(key))aliases.set(key,new Set());aliases.get(key).add(String(a.credentialId));}
 const ids=[];for(const name of names){const found=aliases.get(String(name).trim().toLocaleLowerCase());if(!found?.size)throw Error('未找到账号或 LPM 名称「'+name+'」，请检查完整名称或先刷新账号列表');if(found.size!==1)throw Error('名称「'+name+'」对应多个账号，请改填唯一的账号名');ids.push([...found][0]);}return [...new Set(ids)];
}
export async function evaluatePowerList({rule,catalog,reference,accounts,getSnapshot,protectedIds=[]}) {
 rule=powerRule(rule);const protectedSet=new Set(protectedIds.map(String));
 const byId=new Map(accounts.map(a=>[String(a.credentialId),a]));
 const ids=rule.accountNames!=null?resolvePowerAccountNames(rule.accountNames,accounts):rule.accountIds??[...byId.keys()],rows=[];
 for(const id of ids){const a=byId.get(id),row=analyzePowerSnapshot(await getSnapshot(id),rule,catalog,reference,{credentialId:id,label:a?.label||a?.gameAccount});row.gameAccount=a?.gameAccount||a?.auth_username||'';row.protected=protectedSet.has(id);row.selected=!row.protected&&powerListMatches(row,rule);rows.push(row);}
 return {rule,rows,ids:rows.filter(r=>r.selected).map(r=>r.credentialId),generatedAt:Date.now(),referenceVersion:reference.version,assumptions:reference.assumptions};
}
