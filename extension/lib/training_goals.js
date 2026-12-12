import {SHEET_LIMITS} from './training_limits.js';
import {formRule,formLabel,currentForm} from './training_form.js';
import {trainingOptions,evolutionGoalReached,evolutionBranches,evolutionTargets,evolutionBlock,evolutionCost,addCost,candyResources,moveLabel,speciesLabel} from './training_plan.js';
import {shinyPerfectRank,maxPriorityRank,trainingSelection,selectTrainingPokemon,trainingGoalReached} from './training_selection.js';

const zero=()=>({dust:0,candy:0,xl:0,items:{}});
export const maxTypeMatches=(row,type='any')=>type==='any'||type==='either'&&(Number(row.dynamax)===1||Number(row.gigantamax)===1)||type==='dynamax'&&Number(row.dynamax)===1&&Number(row.gigantamax)!==1||type==='gigantamax'&&Number(row.gigantamax)===1;
export function normalizeTrainingGoals(inputs,selection,common,catalog,maxGoals=20){
  if(!Array.isArray(inputs)||!inputs.length||inputs.length>maxGoals)throw Error(`每账号目标清单需要 1–${maxGoals} 项`);
  const result=inputs.map((g,i)=>{
    const s=trainingSelection({...selection,...g.selection,accountIds:selection.accountIds,policy:g.selection?.policy==='all'?'attack':g.selection?.policy||selection.policy});
    s.shinyOnly=!!(selection.shinyOnly||s.shinyOnly);s.nonShinyOnly=!!(selection.nonShinyOnly||s.nonShinyOnly);s.maxOnly=!!(selection.maxOnly||s.maxOnly);
    const o=trainingOptions({...common,...g.options,execution:common.execution,unattended:common.unattended,partial:true});
    formRule(o.changeForm,s.speciesId);
    if(g.skillsEnabled===false)for(const k of ['fastTargets','chargedTargets','secondTargets'])o[k]=[];
    let maxType=g.maxType||(s.maxOnly?'either':'any');if(s.maxOnly&&maxType==='any')maxType='either';
    if(!['any','either','dynamax','gigantamax'].includes(maxType))throw Error('极巨化类型无效');
    if(!catalog.pokemon?.[s.speciesId]||o.evolve==='target'&&!catalog.pokemon?.[o.targetDex])throw Error('目标精灵不在当前资料中');
    if(o.evolve==='target'&&s.speciesId!==o.targetDex&&!evolutionTargets(catalog,{speciesId:s.speciesId,form:s.form||0}).some(t=>t.dex===o.targetDex&&(!o.targetForm||t.form===o.targetForm)))throw Error('目标进化阶段不在所选精灵的进化链上');
    return {id:'goal-'+(i+1),selection:s,options:o,skillsEnabled:g.skillsEnabled!==false,maxType,quantity:s.perAccount,...Array.isArray(g.candidateKeys)?{candidateKeys:[...new Set(g.candidateKeys.map(String))]}:{}};
  });
  if(result.reduce((n,g)=>n+g.quantity,0)>SHEET_LIMITS.perAccount)throw Error('每账号目标数量合计最多 '+SHEET_LIMITS.perAccount+' 只');
  return result;
}
export function requestedGoalLevel(catalog,options,playerLevel){
  if(options.power==='keep')return null;
  // Maximum is an actual level goal; resource switches never lower the goal.
  return options.power==='level'?Number(options.targetLevel):Math.min(options.attainableMax&&!options.allowXL?40:Infinity,Number(catalog.upgrades.maxNormalUpgradeLevel),Number(playerLevel)+Number(catalog.upgrades.allowedLevelsAbovePlayer));
}
export function goalReached(catalog,row,goal,playerLevel){
  const level=requestedGoalLevel(catalog,goal.options,playerLevel);
  return maxTypeMatches(row,goal.maxType)&&trainingGoalReached(catalog,row,{...goal.options,...level===null?{}:{power:'level',targetLevel:level}},playerLevel);
}
export function goalCandidates(catalog,rows,goal,history=[]){
  const s=goal.selection,excluded=new Set(s.excludedKeys);
  const pinned=goal.candidateKeys&&new Set([...goal.candidateKeys,...history.filter(r=>r.goalId===goal.id).flatMap(r=>[r.current?.key,...(r.aliases||[])])]);
  const list=selectTrainingPokemon(rows,{...s,policy:'all',preferAdvanced:true,catalog,goal:goal.options,includeFinal:true}).chosen.filter(r=>!excluded.has(r.key)&&(!pinned||pinned.has(r.key))&&maxTypeMatches(r,goal.maxType));
  if(!s.preferAdvanced){const value=(r,k)=>Number.isFinite(r[k])?r[k]:-1,key=s.policy==='cp'?'cp':s.policy==='iv'?'iv':'attackIv';list.sort((a,b)=>(s.preferShundo?shinyPerfectRank(a)-shinyPerfectRank(b):0)||maxPriorityRank(a,s.maxPriority||'none')-maxPriorityRank(b,s.maxPriority||'none')||value(b,key)-value(a,key)||value(b,'cp')-value(a,'cp')||a.key.localeCompare(b.key));}
  return list;
}
export function goalSlots(catalog,goals,playerLevel){
  return goals.flatMap(g=>Array.from({length:g.quantity},(_,i)=>({id:g.id+':'+(i+1),goal:g,ordinal:i+1}))).sort((a,b)=>(requestedGoalLevel(catalog,b.goal.options,playerLevel)||0)-(requestedGoalLevel(catalog,a.goal.options,playerLevel)||0)||Number(b.goal.maxType!=='any'&&b.goal.maxType!=='either')-Number(a.goal.maxType!=='any'&&a.goal.maxType!=='either')||a.goal.id.localeCompare(b.goal.id)||a.ordinal-b.ordinal);
}
export function allocateGoalSlots(catalog,rows,goals,playerLevel,history=[]){
  const slots=goalSlots(catalog,goals,playerLevel),byKey=new Map(rows.map(r=>[r.key,r])),used=new Set(),lists=new Map(goals.map(g=>[g.id,goalCandidates(catalog,rows,g,history)]));
  // A partially trained specimen occupies one slot. Never train excess copies
  // simply because its final level or random TM target was unaffordable.
  for(const slot of slots){
    const record=history.find(r=>r.goalSlot===slot.id&&r.goalOccupied),mon=record&&byKey.get(record.current?.key||record.key);
    const changedHere=mon&&record?.formConfirmed&&record.formConfirmed===slot.goal.options.changeForm&&Number(mon.speciesId)===slot.goal.selection.speciesId&&currentForm(mon)===record.formConfirmed;
    if(mon&&!used.has(mon.key)&&(changedHere||lists.get(slot.goal.id).some(r=>r.key===mon.key))){slot.mon=mon;slot.record=record;slot.fixed=true;used.add(mon.key);}
  }
  const owners=new Map(),assigned=new Map();
  const eligibleByGoal=new Map(goals.map(goal=>[goal.id,lists.get(goal.id).filter(mon=>goal.options.countExisting!==false&&!used.has(mon.key)&&goalReached(catalog,mon,goal,playerLevel))]));
  function match(slot,seen=new Set()){
    const eligible=eligibleByGoal.get(slot.goal.id);
    for(const mon of eligible){if(seen.has(mon.key))continue;seen.add(mon.key);const previous=owners.get(mon.key);if(!previous||match(previous,seen)){owners.set(mon.key,slot);assigned.set(slot.id,mon);return true;}}
    return false;
  }
  for(const slot of slots)if(!slot.mon)match(slot);
  for(const slot of slots)if(!slot.mon&&assigned.has(slot.id)){slot.mon=assigned.get(slot.id);used.add(slot.mon.key);}
  return {slots,used,lists};
}
export function assignGoalCandidates(slots,lists){
  const owners=new Map(),assigned=new Map();
  function match(slot,seen=new Set()){
    const free=(lists.get(slot.id)||[]).find(mon=>!seen.has(mon.key)&&!owners.has(mon.key));
    if(free){owners.set(free.key,slot);assigned.set(slot.id,free);return true;}
    for(const mon of lists.get(slot.id)||[]){
      if(seen.has(mon.key))continue;seen.add(mon.key);
      const previous=owners.get(mon.key);
      if(!previous||match(previous,seen)){owners.set(mon.key,slot);assigned.set(slot.id,mon);return true;}
    }
    return false;
  }
  // Match scarce eligibility first, then preserve the user's ranking wherever
  // it does not leave another requested type without its only candidate.
  for(const slot of [...slots].sort((a,b)=>(lists.get(a.id)?.length||0)-(lists.get(b.id)?.length||0)))match(slot);
  return assigned;
}
export function costDeficits(cost,resources,options,spent=zero()){
  const pool=candyResources(resources,options,spent),out=[];
  for(const [key,label] of [['dust','星尘'],['candy','同族糖果'],['xl','XL 糖果']]){
    const required=cost[key]||0;if(!required)continue;
    if(!Number.isFinite(pool[key])){out.push({kind:key,unknown:true,text:'未读到'+label+'余额'});continue;}
    const available=Math.max(0,pool[key]-(options[key+'Reserve']||0)),missing=Math.max(0,required-available);
    if(missing)out.push({kind:key,required,available,missing,text:`${label}缺 ${missing}（还需 ${required}，可用 ${available}）`});
    if(key==='candy'&&!options.allowCandy||key==='xl'&&!options.allowXL)out.push({kind:'setting',text:`未允许使用${label}`});
    if(options[key+'Budget']!=null&&required+(spent[key]||0)>options[key+'Budget'])out.push({kind:'budget',text:`${label}超出本只剩余预算 ${Math.max(0,options[key+'Budget']-(spent[key]||0))}`});
  }
  for(const [id,n] of Object.entries(cost.items||{})){const have=resources.items?.[id]||0;if(have<n)out.push({kind:'item',itemId:Number(id),required:n,available:have,missing:n-have,text:`进化道具 #${id} 缺 ${n-have} 个（还需 ${n}，现有 ${have}）`});}
  return out;
}
export function evolutionRequirement(catalog,mon,options,resources,spent=zero()){
  let current={...mon},cost=zero(),reasons=[],seen=new Set();
  for(let n=0;!evolutionGoalReached(catalog,current,options)&&n<4;n++){
    const branches=evolutionBranches(catalog,current),target=options.evolve==='target'?evolutionTargets(catalog,current).find(t=>t.dex===options.targetDex&&(!options.targetForm||t.form===options.targetForm)):null;
    const edge=options.evolve==='target'?branches.find(b=>b.target_dex_id===target?.path[1]?.dex&&(!target.path[1].form||b.target_form===target.path[1].form)):branches.length===1?branches[0]:null;
    if(!edge){reasons.push({kind:'evolution',text:branches.length>1?'进化有多个分支，请指定目标阶段':'没有可确认的目标进化路线'});break;}
    const id=current.speciesId+':'+current.form;if(seen.has(id))break;seen.add(id);
    const block=evolutionBlock(catalog,current,edge);if(block)reasons.push({kind:'condition',text:block});
    try{cost=addCost(cost,evolutionCost(catalog,current,edge));}catch(e){reasons.push({kind:'metadata',text:e.message});break;}
    current={...current,speciesId:edge.target_dex_id,form:edge.target_form||0};
  }
  return {cost,reasons:[...reasons,...costDeficits(cost,resources,options,spent)]};
}
export function goalDescription(catalog,goal){
  const o=goal.options,kind={any:'不限极巨化类型',either:'极巨化或超极巨化',dynamax:'仅极巨化',gigantamax:'仅超极巨化'}[goal.maxType];
  const target=o.evolve==='target'?speciesLabel(catalog,o.targetDex,o.targetForm):speciesLabel(catalog,goal.selection.speciesId,goal.selection.form)+(o.evolve==='highest'?' → 最高进化阶段':' · 当前阶段');
  return `${target}${o.changeForm?' → '+formLabel(o,goal.selection.speciesId):''} · ${kind}${goal.selection.nonShinyOnly?' · 非闪光':''} · ${o.power==='keep'?'不强化':o.power==='max'?'最高等级':'Lv.'+o.targetLevel} · ${goal.skillsEnabled===false?'洗技能关闭':['fastTargets','chargedTargets','secondTargets'].filter(k=>o[k]?.length).map(k=>({fastTargets:'普通',chargedTargets:'蓄力1',secondTargets:'蓄力2'}[k])+': '+o[k].map(id=>moveLabel(catalog,id)).join('/')).join('；')||'技能保持不变'} × ${goal.quantity}`;
}
export function describeGoalSlot(catalog,slot,mon,resources,playerLevel,record=null){
  const goal=slot.goal,o=goal.options,level=requestedGoalLevel(catalog,o,playerLevel),reasons=[],evolved=!!mon&&evolutionGoalReached(catalog,mon,o);
  if(!mon)reasons.push({kind:'quantity',missing:1,text:'匹配精灵数量不足，缺 1 只；未选中其他精灵替代'});
  else if(!evolved){reasons.push(...evolutionRequirement(catalog,mon,o,resources,record?.spent).reasons,{kind:'evolution',text:'未到目标进化阶段，不强化、不洗技能'});}
  else {
    if(level!==null&&!(mon.level>=level)){
      reasons.push({kind:'level',text:`目标 Lv.${level}，当前 Lv.${mon.level??'未知'}`});
      if(record?.powerRemainingCost)reasons.push(...costDeficits(record.powerRemainingCost,resources,o,record.spent));
      if(record?.power?.reason||record?.reason)reasons.push({kind:'power',text:record.power?.reason||record.reason});
      if(!record?.powerRemainingCost&&!record?.reason)reasons.push({kind:'power',text:'尚未读取该最终形态的强化费用，无法确认还差多少资源'});
    }
    for(const [key,field,label] of [['fastTargets','moveFast','Fast'],['chargedTargets','moveCharged1','Charge 1'],['secondTargets','moveCharged2','Charge 2']]){
      if(!o[key].length||o[key].includes(Number(mon[field]))||key==='secondTargets'&&o.secondUnlockedOnly&&!Number(mon[field]))continue;
      const item=(key==='fastTargets'?1201:1202)+(o.elite?2:0),reserve=key==='fastTargets'?o.fastReserve:o.chargedReserve,have=resources.items?.[item]||0;
      let why=record?.skillIssues?.[key]||(have<=reserve?`学习器 #${item} 不足或已达到保留量`:'本次未完成此技能步骤');
      reasons.push({kind:'skill',slot:key,current:mon[field],targets:o[key],itemId:item,available:have,text:`${label} 当前 ${moveLabel(catalog,mon[field])}，目标 ${o[key].map(id=>moveLabel(catalog,id)).join(' 或 ')}；${why}${o.elite?'':'；普通学习器随机，所需次数无法保证'}`});
    }
  }
  if(record?.lastRejected)reasons.push({kind:'rejected',text:record.message});
  if(mon&&o.changeForm&&currentForm(mon)!==o.changeForm)reasons.push({kind:'form',text:record?.formIssue||'待改变形态：'+formLabel(o,goal.selection.speciesId)});
  const attained=!!mon&&(record?.formConfirmed===o.changeForm&&!!o.changeForm&&currentForm(mon)===o.changeForm||goalReached(catalog,mon,goal,playerLevel));
  return {id:slot.id,goalId:goal.id,ordinal:slot.ordinal,attained,evolutionReached:evolved,targetLevel:level,current:mon?{key:mon.key,instanceId:mon.instanceId,speciesId:mon.speciesId,form:mon.form,name:mon.name,level:mon.level,cp:mon.cp,moveFast:mon.moveFast,moveCharged1:mon.moveCharged1,moveCharged2:mon.moveCharged2,dynamax:mon.dynamax,gigantamax:mon.gigantamax}:null,trained:!!record?.confirmedActions,reasons:attained?[]:reasons};
}

