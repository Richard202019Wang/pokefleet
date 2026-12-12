import {SHEET_LIMITS} from './training_limits.js';
import {formLabel,formRule} from './training_form.js';
import {TRAINING_DEFAULTS, trainingOptions, evolutionTargets, movePools, speciesLabel, moveLabel} from './training_plan.js';
import {normalizeTrainingGoals} from './training_goals.js';
import {parseBatchTargets} from './training_batch_targets.js';

export const modes={manual:'指定培养',candy:'只给糖',smart:'智能分糖',autoEvolve:'低耗进化'};
export const emptyRules=()=>({execution:'rotation',unattended:true,policy:'iv',maxType:'any',maxPriority:'none',shiny:'any',preferShundo:false,preferAdvanced:true,countExisting:true,skillParallel:true});
export const newTarget=(id=0)=>({id:Number(id),qty:1,form:null,regular:'',xl:'',regularReserve:0,xlReserve:0,options:trainingOptions({...TRAINING_DEFAULTS,partial:true,secondUnlockedOnly:true})});
export function candyRule(raw){
  const value=String(raw??'').trim();
  if(!value)return null;
  if(value==='全部')return {mode:'all'};
  if(/^\d+(\.\d+)?%$/.test(value)&&parseFloat(value)<=100)return {mode:'percent',amount:parseFloat(value)};
  if(/^\d+$/.test(value)&&Number.isSafeInteger(+value))return {mode:'fixed',amount:+value};
  throw Error('彩糖请填非负整数、0–100% 或「全部」');
}
const num=(n,min,label)=>{if(!Number.isSafeInteger(Number(n))||n===''||Number(n)<min)throw Error(label+'无效');return Number(n);};
export const hasTrainingAction=o=>!!o.changeForm||o.evolve!=='keep'||o.power!=='keep'||['fastTargets','chargedTargets','secondTargets'].some(k=>o[k].length);
export function migrateDraft(saved){
  if(saved?.sheetVersion===1)return structuredClone(saved);
  const d=saved||{},p=d.picker?.pokemon||{},rules={...emptyRules(),execution:d.draft?.execution||'rotation',unattended:d.draft?.unattended!==false,policy:p.policy||'iv',shiny:p.nonShinyOnly?'normal':'any',maxType:p.maxOnly?'either':'any',maxPriority:p.maxPriority||'none',preferShundo:!!p.preferShundo,preferAdvanced:p.preferAdvanced!==false,countExisting:d.quotaMode!==false,skillParallel:d.skillParallel!==false};
  const old=d.goalDrafts||[],batch=d.batchText?parseBatchTargets(d.batchText):[];
  const records=batch.length?batch.map(t=>({g:old.find(g=>g.selection.speciesId===t.speciesId),t})):old.map(g=>({g}));
  if(!records.length&&p.speciesId&&d.draft)records.push({g:{selection:p,options:d.draft}});
  const targets=records.map(({g,t})=>{
    const s=g?.selection||p,r={...newTarget(t?.speciesId||s.speciesId),qty:t?.quantity||s.perAccount||1,form:s.form??null,options:trainingOptions({...d.draft,...g?.options}),selection:{...s},maxType:g?.maxType};
    delete r.selection.accountIds;
    if(g?.skillsEnabled===false)for(const k of ['fastTargets','chargedTargets','secondTargets'])r.options[k]=[];
    for(const type of ['regular','xl']){
      r[type+'Reserve']=d.batchLimits?.[type]?.reserve??d.batchReserve??0;
      if(t&&g?.candyEnabled!==false&&((d.batchCandyType||(d.batchXL?'xl':'regular'))===type||d.batchCandyType==='both')){
        const rule=d.batchRules?.[type]?parseBatchTargets(d.batchRules[type]).find(x=>x.speciesId===t.speciesId):t;
        if(!rule)throw Error('旧方案缺少 #'+r.id+' 的彩糖规则');
        r[type]=String(rule.amount)+(rule.mode==='percent'?'%':'');
      }
    }
    return r;
  });
  const mode=d.mode||(d.candyOnly?'candy':d.smartMode?'smart':d.autoEvolveMode?'autoEvolve':'manual');
  return {sheetVersion:1,mode,targets,rules,concurrency:(mode==='smart'?d.smart?.concurrency:mode==='autoEvolve'?d.autoConcurrency||d.autoEvolveConcurrency:d.draft?.concurrency)||1,picker:d.picker,smart:d.smart,budgets:Object.fromEntries(['regular','xl'].map(k=>[k,d.batchLimits?.[k]?.budget??null])),useAll:!!d.batchUseAll};
}
const hasCandy = row => [row.regular,row.xl].some(raw => {
  try {
    const rule = candyRule(raw);
    return rule?.mode === 'all' || rule?.amount > 0;
  } catch { return false; } // compileTarget supplies the field error.
});
export function sheetUsage(rows,mode) {
  let goals=0,perAccount=0,pending=0;
  const issues=new Map();
  for (const [i,row] of rows.entries()) {
    const qty=Number(row.qty),errors=[];
    if (i>=SHEET_LIMITS.rows) errors.push('单个方案最多 '+SHEET_LIMITS.rows+' 行');
    if (!Number.isSafeInteger(qty)||qty<1||qty>SHEET_LIMITS.perAccount)
      errors.push('每号数量请填 1–'+SHEET_LIMITS.perAccount+' 的整数');
    if(mode==='manual'){
      const active=hasTrainingAction({...TRAINING_DEFAULTS,...row.options});
      // Two-column paste creates a draft with actions to be set later.
      // Reserve its training slots until it becomes a candy-only row.
      if(active||!hasCandy(row)){
        if(!active)pending++;
        goals++;
        if(Number.isSafeInteger(qty)&&qty>0)perAccount+=qty;
        if(goals>SHEET_LIMITS.goals)errors.push('培养目标最多 '+SHEET_LIMITS.goals+' 项');
        if(perAccount>SHEET_LIMITS.perAccount)errors.push('每号培养总数最多 '+SHEET_LIMITS.perAccount+' 只');
      }
    }
    if(errors.length)issues.set(i,errors.join('，'));
  }
  return {rows:rows.length,goals,perAccount,pending,issues};
}
export function inspectTargetPaste(text,catalog,{targets=[],mode='manual'}={}) {
  const rows=[],lineNumbers=[],issues=[];
  let count=0;
  for(const [i,line] of text.split(/\r?\n/).entries()){
    if(!line.trim())continue;
    count++;
    if(targets.length+count>SHEET_LIMITS.rows){
      if(count===Math.max(1,SHEET_LIMITS.rows-targets.length+1))
        issues.push({line:i+1,message:'单个方案最多 '+SHEET_LIMITS.rows+' 行，已有 '+targets.length+' 行'});
      continue;
    }
    try{
      const parts=line.split(/[,，\t]/).map(s=>s.trim()),[id,qty,regular='',xl='']=parts;
      if(parts.length<2||parts.length>4||!/^\d+$/.test(id)||!Object.hasOwn(catalog.pokemon,id))
        throw Error('请填写有效精灵编号和数量');
      candyRule(regular);candyRule(xl);
      rows.push({...newTarget(id),qty:num(qty,1,'每号数量'),regular,xl});
      lineNumbers.push(i+1);
    }catch(e){issues.push({line:i+1,message:e.message});}
  }
  const usage=sheetUsage([...targets,...rows],mode);
  for(const [i,message] of usage.issues){
    if(i<targets.length)issues.push({line:0,message:'原清单第 '+(i+1)+' 行，'+message});
    else issues.push({line:lineNumbers[i-targets.length],message});
  }
  issues.sort((a,b)=>a.line-b.line);
  return {rows,count,usage,issues};
}
export function parseTargets(text,catalog,state) {
  const {rows,count,issues}=inspectTargetPaste(text,catalog,state);
  if(!count)throw Error('请添加至少一行');
  const issue=issues[0];
  if(issue)throw Error((issue.line?'第 '+issue.line+' 行：':'')+issue.message);
  return rows;
}
export function targetPools(catalog,row){
  const o=row.options;
  const sources=row.form==null?[...new Set([0,...Object.keys(catalog.pokemon[row.id]?.forms||{}).map(Number)])]:[row.form];
  let mons=sources.map(form=>({speciesId:row.id,form}));
  if(o.evolve==='target')mons=[{speciesId:o.targetDex,form:o.targetForm}];
  if(o.evolve==='highest')mons=mons.flatMap(mon=>{const paths=evolutionTargets(catalog,mon);return paths.length?paths.map(t=>({speciesId:t.dex,form:t.form})):[mon];});
  const pools=mons.map(m=>movePools(catalog,m)).filter(Boolean);
  return Object.fromEntries(['fast','charged','eliteFast','eliteCharged'].map(k=>[k,[...new Set(pools.flatMap(p=>p[k]||[]))]]));
}
export function compileTarget(r,mode,rules,catalog){
  if(!catalog.pokemon[r.id])throw Error('未知精灵编号');
  const quantity=num(r.qty,1,'每号数量');
  const s={...r.selection,speciesId:r.id,perAccount:quantity,form:r.form,preferShundo:rules.preferShundo,preferAdvanced:rules.preferAdvanced,policy:rules.policy,maxPriority:rules.maxPriority};
  s.nonShinyOnly=rules.shiny==='normal'||!!r.selection?.nonShinyOnly;
  s.shinyOnly=rules.shiny==='shiny'||!!r.selection?.shinyOnly;
  if(s.nonShinyOnly&&s.shinyOnly)throw Error('本行闪光筛选和培养规则冲突');
  const rowType=r.maxType||(r.selection?.maxOnly?'either':'any');
  const exact=t=>['dynamax','gigantamax'].includes(t);
  if(exact(rowType)&&exact(rules.maxType)&&rowType!==rules.maxType)throw Error('本行极巨化类型和培养规则冲突');
  const maxType=exact(rowType)||rules.maxType==='any'?rowType:rules.maxType;
  s.maxOnly=maxType!=='any';
  const entry={speciesId:r.id,quantity,selection:s,maxType};
  for(const [key,name] of [['regular','普通彩糖'],['xl','XL 彩糖']]){
    try{entry[key]=candyRule(r[key]);}catch{throw Error(name+'请填颗数、0–100% 或「全部」');}
    entry[key+'Reserve']=num(r[key+'Reserve']??0,0,name+'保留量');
  }
  const o=trainingOptions({...r.options,attainableMax:true,countExisting:rules.countExisting,secondUnlockedOnly:true});
  if(mode!=='candy')formRule(o.changeForm,r.id);
  const train=mode!=='candy'&&hasTrainingAction(o);
  if(!train&&![entry.regular,entry.xl].some(rule=>rule&&(rule.mode==='all'||rule.amount>0)))throw Error(mode==='candy'
    ?'普通彩糖或 XL 彩糖至少填一项：正数、正百分比或「全部」。'
    :'请选择进化阶段、强化等级或目标技能，也可单独改变形态，也可以在「给糖」里填数量。');
  if(quantity>SHEET_LIMITS.perAccount)throw Error('每号数量请填 1–'+SHEET_LIMITS.perAccount+' 的整数');
  if(train&&o.evolve==='target'&&(!catalog.pokemon[o.targetDex]||Number(r.id)!==o.targetDex&&!evolutionTargets(catalog,{speciesId:r.id,form:r.form||0}).some(t=>t.dex===o.targetDex&&(!o.targetForm||t.form===o.targetForm))))throw Error('目标进化阶段不在所选精灵的进化链上，请修改「进化到」。');
  if(train&&['fastTargets','chargedTargets','secondTargets'].some(key=>o[key].length)){
    const pools=targetPools(catalog,r);
    for(const [key,k,elite] of [['fastTargets','fast','eliteFast'],['chargedTargets','charged','eliteCharged'],['secondTargets','charged','eliteCharged']]){
      const allowed=[...pools[k],...(o.elite?pools[elite]:[])];
      if(o[key].length&&!o[key].some(id=>allowed.includes(id)))throw Error('所选形态不能学习'+({fastTargets:'普通技能',chargedTargets:'第一蓄力',secondTargets:'第二蓄力'}[key])+'栏里的目标，请修改技能或形态。');
    }
  }
  return {entry,goal:train?{selection:s,quantity,maxType,options:o}:null};
}
export function compileSheet(state,accounts,catalog,smart){
  if(!accounts?.accountIds?.length)throw Object.assign(Error('请先选择账号并应用'),{field:'accounts'});
  const {mode,rules}=state,concurrency=Number(state.concurrency);
  if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Object.assign(Error('并发账号数请填大于 0 的整数'),{field:'concurrency'});
  const selection={...accounts,speciesId:state.targets[0]?.id||accounts.speciesId,policy:rules.policy,shinyOnly:rules.shiny==='shiny',nonShinyOnly:rules.shiny==='normal',preferAdvanced:rules.preferAdvanced,preferShundo:rules.preferShundo,maxOnly:rules.maxType!=='any',maxPriority:rules.maxPriority};
  const options=trainingOptions({...TRAINING_DEFAULTS,concurrency,execution:rules.execution,unattended:rules.unattended,partial:true,countExisting:rules.countExisting,skillParallel:rules.skillParallel});
  if(mode==='autoEvolve')return {selection:{...selection,autoEvolve:true,perAccount:1,policy:'iv'},options:{...options,evolve:'target',execution:'rotation'}};
  if(mode==='smart'){
    if(!smart?.regular.enabled&&!smart?.xl.enabled)throw Object.assign(Error('请在分糖预算中启用普通彩糖或 XL 彩糖'),{field:'smart'});
    return {selection:{...selection,nonShinyOnly:smart.smart.nonShiny,shinyOnly:false,maxOnly:true},options:{...options,execution:smart.smart.execution,unattended:smart.smart.unattended},smart};
  }
  if(!state.targets.length)throw Object.assign(Error('请先添加培养目标'),{field:'targets'});
  const {issues}=sheetUsage(state.targets,mode);
  for(const budget of Object.values(state.budgets||{}))if(budget!=null&&(!Number.isSafeInteger(budget)||budget<1||budget>1000000))throw Object.assign(Error('整批彩糖上限请填 1–1000000 或留空'),{field:'rules'});
  const entries=[],goals=[];
  for(const [i,r] of state.targets.entries()){
    try{
      if(issues.has(i))throw Error(issues.get(i));
      const {entry,goal}=compileTarget(r,mode,rules,catalog);
      entries.push(entry);if(goal)goals.push(goal);
    }catch(e){
      throw Object.assign(Error('第 '+(i+1)+' 行 #'+r.id+'：'+e.message),{rowIndex:i});
    }
  }
  const normalized=goals.length?normalizeTrainingGoals(goals,selection,options,catalog,SHEET_LIMITS.goals):[];
  // Only the outer selection carries the account list. A lane supplies its own
  // account IDs when normalizing goals, including after a desktop restart.
  for(const g of normalized)delete g.selection.accountIds;
  if(entries.some(e=>e.regular||e.xl)){
    const limits=Object.fromEntries(['regular','xl'].map(k=>[k,{enabled:entries.some(e=>e[k]),mode:'fixed',amount:1,reserve:0,accountCap:1000000,budget:state.budgets?.[k]??null}]));
    return {selection,options,smart:{...limits,smart:{continueTraining:!!normalized.length,batch:{entries,goals:normalized,useAll:state.useAll===true}}}};
  }
  return {selection,options,goals:normalized};
}
export function describeTarget(row,catalog,candyOnly=false){
  const o=row.options,items=[];
  for(const [k,label] of [['regular','普通彩糖'],['xl','XL 彩糖']])if(row[k])items.push(label+' '+row[k]+(+row[k+'Reserve']?'（留 '+row[k+'Reserve']+'）':''));
  if(!candyOnly){
    if(o.evolve!=='keep')items.push('进化至'+(o.evolve==='highest'?'最高阶段':speciesLabel(catalog,o.targetDex,o.targetForm).split(' · ')[0]));
    if(o.power!=='keep')items.push('强化至 '+(o.power==='max'?'最高可达':'Lv.'+o.targetLevel));
    for(const [k,label] of [['fastTargets','普通'],['chargedTargets','蓄力一'],['secondTargets','蓄力二']])if(o[k]?.length)items.push(label+' '+o[k].map(id=>moveLabel(catalog,id).split(' · ')[0]).join(' / '));
  }
  if(!candyOnly&&o.changeForm)items.push('最后变为'+formLabel(o,row.id));
  return items.join(' → ')||'待设置';
}
