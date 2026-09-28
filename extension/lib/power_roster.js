import {MAX_TYPES,maxAttacks} from './max_reference.js';
import {smartCandidates,smartCandyOptions} from './smart_candy.js';
import {trainingFormMatches} from './training_plan.js';

export const POWER_LIST_KEY='pokefleet_power_lists_v1';
export function powerRule(raw={}) {
 const config=smartCandyOptions({...raw,type:'custom',types:raw.types?.length?raw.types:Object.keys(MAX_TYPES)});
 const accountIds=raw.accountIds==null?null:[...new Set(raw.accountIds.map(String))];
 if(accountIds?.some(id=>!/^\d+$/.test(id)||!Number.isSafeInteger(Number(id))||Number(id)<=0))throw Error('账号范围需要有效的 CID');
 const accountNames=raw.accountNames==null?null:[...new Set(raw.accountNames.map(n=>String(n).trim()).filter(Boolean))];
 return {...config,accountIds,accountNames,match:raw.match==='candidate'?'candidate':'missing',includeUnknown:raw.includeUnknown===true};
}
const traitsKnown=m=>m.maxTraitsKnown===true||m.breadMode!=null||m.dynamax===1||m.gigantamax===1;
const distinct=rows=>{const seen=new Set();return rows.filter(c=>{if(seen.has(c.mon.key))return false;seen.add(c.mon.key);return true;});};
const currentForm=(catalog,c)=>c.target.dex===c.mon.speciesId&&trainingFormMatches(catalog,c.target.dex,c.target.form,c.mon.form);
export function analyzePowerSnapshot(snapshot,raw,catalog,reference,{credentialId,label}={}) {
 const rule=powerRule(raw),a=snapshot?.account;
 const base={credentialId:String(credentialId??a?.credentialId),label:label||a?.label||a?.gameAccount||String(credentialId),capturedAt:a?.capturedAt??null};
 if(!a||!Array.isArray(snapshot.pokemon))return {...base,status:'unknown',types:rule.types.map(type=>({type,state:'unknown',ready:0,missing:null,candidates:[],reason:'没有完整仓库快照'}))};
 const rows=snapshot.pokemon,diagnostics={},candidates=smartCandidates(catalog,reference,rows,rule,diagnostics);
 // Counts describe the existing output move, not every move the species could learn.
 // An individual may be a candidate for several types; it is not ready for both.
 const unknown=rows.some(m=>!traitsKnown(m)||(m.dynamax===1||m.gigantamax===1)&&
  ((rule.nonShiny&&m.shiny==null)||!Number.isFinite(m.level)||!(m.familyId>0)||
   !maxAttacks(reference,m.speciesId,m.form,m.gigantamax===1,catalog).length||
   m.gigantamax!==1&&!Number(m.moveFast)));
 const incomplete=a.pokemonIndexed!=null&&Number(a.pokemonIndexed)!==rows.length;
 const types=rule.types.map(type=>{
  const list=candidates.filter(c=>c.type===type),ready=[...new Map(list.filter(c=>currentForm(catalog,c)&&c.mon.level>=rule.targetLevel&&
   (c.kind==='gigantamax'||c.fastTargets.includes(Number(c.mon.moveFast)))).map(c=>[c.mon.key,c])).values()];
  const details=distinct(list).slice(0,12).map(c=>({key:c.mon.key,name:c.name,level:c.mon.level,kind:c.kind,percent:Math.round(c.percent*10)/10,
   needs:[...(!currentForm(catalog,c)?['进化']:[]),...(c.mon.level<rule.targetLevel?['强化']:[]),...(c.kind!=='gigantamax'&&!c.fastTargets.includes(Number(c.mon.moveFast))?['调整 Fast 技能']:[])]}));
  const missing=Math.max(0,rule.quantity-ready.length),state=!missing?'ready':unknown||incomplete?'unknown':list.length?'candidate':'missing';
  return {type,state,ready:ready.length,missing:state==='unknown'?null:missing,candidates:details,
   reason:state==='ready'?'已达标':state==='unknown'?'快照字段不完整，不能确认缺口':list.length?'有候选可继续培养':diagnostics.belowThreshold?.[type]?'现有候选低于输出参考门槛':'没有符合条件的候选，需要获取'};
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
