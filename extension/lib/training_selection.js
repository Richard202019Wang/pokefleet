import {evolutionTargets,evolutionBranches} from './training_plan.js';
// Candidate ranking is local; execution checks the selected instance again.
export function selectTrainingPokemon(rows,{speciesId,form=null,policy='iv',perAccount=1,preferAdvanced=false,catalog,goal={}}={}) {
  let target=goal.evolve==='target'?{dex:Number(goal.targetDex),form:Number(goal.targetForm)||0}:null;
  const anchors=[...new Map(rows.filter(r=>Number(r.speciesId)===Number(speciesId)&&(form===null||Number(r.form||0)===Number(form))).map(r=>[r.form,r])).values()];
  if(!anchors.length)anchors.push({speciesId:Number(speciesId),form:form??0});
  if(preferAdvanced&&catalog&&goal.evolve==='highest'){
    let current={...anchors[0]};for(let i=0;i<4;i++){const branches=evolutionBranches(catalog,current);if(branches.length!==1)break;current={...current,speciesId:branches[0].target_dex_id,form:branches[0].target_form};}
    target={dex:current.speciesId,form:current.form||0};
  }
  const routes=catalog&&target?anchors.flatMap(r=>evolutionTargets(catalog,r).filter(t=>t.dex===target.dex&&(!target.form||t.form===target.form)).flatMap(t=>t.path.slice(0,-1))):[];
  const distance=new Map();
  const matched=rows.filter(r=>{
    const base=Number(r.speciesId)===Number(speciesId)&&(form===null||Number(r.form||0)===Number(form));
    if(!preferAdvanced||!catalog||!target||!routes.length)return base;
    const onRoute=routes.some(p=>p.dex===Number(r.speciesId)&&(!p.form||p.form===Number(r.form)));
    if(!onRoute)return false;
    const route=evolutionTargets(catalog,r).find(t=>t.dex===target.dex&&(!target.form||t.form===target.form));
    if(!route)return false;distance.set(r.key,route.path.length);return true;
  });
  const byAccount=new Map();for(const row of matched){const cid=String(row.credentialId);if(!byAccount.has(cid))byAccount.set(cid,[]);byAccount.get(cid).push(row);}
  const value=(r,k)=>Number.isFinite(r[k])?r[k]:-1,chosen=[];
  for(const list of byAccount.values()){
    list.sort((a,b)=>(preferAdvanced?(distance.get(a.key)||0)-(distance.get(b.key)||0):0)||value(b,policy==='attack'?'attackIv':policy==='cp'?'cp':'iv')-value(a,policy==='attack'?'attackIv':policy==='cp'?'cp':'iv')||value(b,'cp')-value(a,'cp')||String(a.key).localeCompare(String(b.key)));
    chosen.push(...(policy==='all'?list:list.slice(0,Math.max(1,Math.trunc(perAccount)||1))));
  }
  return {matched,chosen};
}
