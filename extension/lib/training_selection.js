// Deterministic, snapshot-only selection. Execution rechecks these exact instance IDs.
export function selectTrainingPokemon(rows,{speciesId,form=null,policy='iv',perAccount=1}={}) {
  const matched=rows.filter(r=>Number(r.speciesId)===Number(speciesId)&&(form===null||Number(r.form||0)===Number(form)));
  const byAccount=new Map();for(const row of matched){const cid=String(row.credentialId);if(!byAccount.has(cid))byAccount.set(cid,[]);byAccount.get(cid).push(row);}
  const value=(r,k)=>Number.isFinite(r[k])?r[k]:-1;
  const chosen=[];
  for(const list of byAccount.values()){
    list.sort((a,b)=>(policy==='cp'?value(b,'cp')-value(a,'cp'):value(b,'iv')-value(a,'iv'))||value(b,'cp')-value(a,'cp')||String(a.key).localeCompare(String(b.key)));
    chosen.push(...(policy==='all'?list:list.slice(0,Math.max(1,Math.trunc(perAccount)||1))));
  }
  return {matched,chosen};
}
