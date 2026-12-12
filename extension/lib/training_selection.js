import {SHEET_LIMITS} from './training_limits.js';
import {formRule,currentForm} from './training_form.js';
import {evolutionTargets,evolutionBranches} from './training_plan.js';
export const isMaxTrainingPokemon=row=>Number(row.dynamax)===1||Number(row.gigantamax)===1;
export const maxPriorityRank=(row,priority)=>priority==='none'?0:priority==='gigantamax'?(Number(row.gigantamax)===1?0:Number(row.dynamax)===1?1:2):(Number(row.gigantamax)===1?1:Number(row.dynamax)===1?0:2);
export const shinyPerfectRank = row => Number(row.shiny) === 1 && Number(row.iv) === 100 ? 0 : 1;
// Candidate ranking is local; execution checks the selected instance again.
export function selectTrainingPokemon(rows,{speciesId,form=null,policy='iv',perAccount=1,preferShundo=false,preferAdvanced=false,shinyOnly=false,nonShinyOnly=false,maxOnly=false,maxPriority='none',catalog,goal={},includeFinal=false}={}) {
  let target=goal.evolve==='target'?{dex:Number(goal.targetDex),form:Number(goal.targetForm)||0}:null;
  const anchors=[...new Map(rows.filter(r=>Number(r.speciesId)===Number(speciesId)&&(form===null||Number(r.form||0)===Number(form))).map(r=>[r.form,r])).values()];
  if(!anchors.length)anchors.push({speciesId:Number(speciesId),form:form??0});
  if(preferAdvanced&&catalog&&goal.evolve==='highest'){
    let current={...anchors[0]};for(let i=0;i<4;i++){const branches=evolutionBranches(catalog,current);if(branches.length!==1)break;current={...current,speciesId:branches[0].target_dex_id,form:branches[0].target_form};}
    target={dex:current.speciesId,form:current.form||0};
  }
  const canonical=(dex,form)=>Number(form)||Number(catalog?.pokemon?.[dex]?.default_form_id)||0;
  const routes=catalog&&target?anchors.flatMap(r=>evolutionTargets(catalog,r).filter(t=>t.dex===target.dex&&(!target.form||t.form===target.form)).flatMap(t=>includeFinal?t.path:t.path.slice(0,-1))):[];
  const distance=new Map();
  const rule=formRule(goal.changeForm,speciesId);
  const matched=rows.filter(r=>{
    if(rule && (Number(r.speciesId)!==rule.dex || (currentForm(r)!=null&&currentForm(r)!==rule.target&&!rule.sources.includes(currentForm(r)))))return false;
    if(shinyOnly&&Number(r.shiny)!==1)return false;
    if(nonShinyOnly&&r.shiny!==0&&r.shiny!==false)return false;
    if(maxOnly&&!isMaxTrainingPokemon(r))return false;
    const base=Number(r.speciesId)===Number(speciesId)&&(form===null||Number(r.form||0)===Number(form));
    if(!preferAdvanced||!catalog||!target||!routes.length)return base;
    const onRoute=routes.some(p=>p.dex===Number(r.speciesId)&&(!p.form||canonical(p.dex,p.form)===canonical(r.speciesId,r.form)));
    if(!onRoute)return false;
    if(Number(r.speciesId)===target.dex&&(!target.form||canonical(r.speciesId,r.form)===canonical(target.dex,target.form))){distance.set(r.key,1);return true;}
    const route=evolutionTargets(catalog,r).find(t=>t.dex===target.dex&&(!target.form||t.form===target.form));
    if(!route)return false;distance.set(r.key,route.path.length);return true;
  });
  const byAccount=new Map();for(const row of matched){const cid=String(row.credentialId);if(!byAccount.has(cid))byAccount.set(cid,[]);byAccount.get(cid).push(row);}
  const value=(r,k)=>Number.isFinite(r[k])?r[k]:-1,chosen=[];
  for(const list of byAccount.values()){
    list.sort((a,b)=>(preferShundo?shinyPerfectRank(a)-shinyPerfectRank(b):0)||maxPriorityRank(a,maxPriority)-maxPriorityRank(b,maxPriority)||(preferAdvanced?(distance.get(a.key)||0)-(distance.get(b.key)||0):0)||value(b,policy==='attack'?'attackIv':policy==='cp'?'cp':'iv')-value(a,policy==='attack'?'attackIv':policy==='cp'?'cp':'iv')||value(b,'cp')-value(a,'cp')||String(a.key).localeCompare(String(b.key)));
    chosen.push(...(policy==='all'?list:list.slice(0,Math.max(1,Math.trunc(perAccount)||1))));
  }
  return {matched,chosen};
}

export function trainingSelection(input){
 if(!input||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>20000)throw Error('请选择有效的账号范围');
 const accountIds=[...new Set(input.accountIds.map(String))];
 if(accountIds.some(id=>!Number.isSafeInteger(Number(id))||Number(id)<=0))throw Error('账号编号无效');
 const speciesId=Number(input.speciesId),perAccount=Number(input.perAccount),form=input.form==null?null:Number(input.form);
 if(!Number.isInteger(speciesId)||speciesId<=0||!Number.isInteger(perAccount)||perAccount<1||perAccount>SHEET_LIMITS.perAccount||form!==null&&(!Number.isInteger(form)||form<0))throw Error('精灵种类、形态或每号数量无效');
 if(!['iv','attack','cp','all'].includes(input.policy))throw Error('培养排序无效');
 return {autoEvolve:input.autoEvolve===true,accountIds,speciesId,form,perAccount,policy:input.policy,preferShundo:input.preferShundo===true,preferAdvanced:input.preferAdvanced===true,shinyOnly:input.shinyOnly===true,nonShinyOnly:input.nonShinyOnly===true,maxOnly:input.maxOnly===true,maxPriority:['gigantamax','dynamax'].includes(input.maxPriority)?input.maxPriority:'none',excludedKeys:Array.isArray(input.excludedKeys)?input.excludedKeys.map(String):[]};
}
export function trainingGoalReached(catalog,row,options,playerLevel=null){
 if(options.changeForm&&currentForm(row)!==options.changeForm)return false;
 if(options.evolve==='target'&&(Number(row.speciesId)!==Number(options.targetDex)||options.targetForm&&(Number(row.form)||Number(catalog.pokemon?.[row.speciesId]?.default_form_id))!==Number(options.targetForm)))return false;
 if(options.evolve==='highest'&&evolutionBranches(catalog,row).length)return false;
 if(options.power!=='keep'){
  let level=options.power==='level'?Number(options.targetLevel):Math.min(Number(catalog.upgrades.maxNormalUpgradeLevel),playerLevel==null?Infinity:Number(playerLevel)+Number(catalog.upgrades.allowedLevelsAbovePlayer));
  if(options.power==='max'&&!options.allowXL)level=Math.min(level,40);
  if(!Number.isFinite(row.level)||row.level<level)return false;
 }
 return [['fastTargets','moveFast'],['chargedTargets','moveCharged1'],['secondTargets','moveCharged2']].every(([k,field])=>!options[k]?.length||k==='secondTargets'&&options.secondUnlockedOnly&&!Number(row[field])||options[k].includes(Number(row[field])));
}
export function rankedTrainingCandidates(rows,selection,catalog,options,playerLevel=null,attempted=[]){
 const excluded=new Set([...(selection.excludedKeys||[]),...attempted]);
 const result=selectTrainingPokemon(rows,{...selection,perAccount:100000,catalog,goal:options,includeFinal:true});
 return result.chosen.filter(r=>!excluded.has(r.key)&&!trainingGoalReached(catalog,r,options,playerLevel));
}

