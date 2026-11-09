// Explicit per-account allocations. Never multiply a species allocation by quantity.
export function parseBatchTargets(text) {
  const seen=new Set();let percent=0;
  const rows=String(text).split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map((line,i)=>{
    const parts=line.split(/[,，\s]+/),[dex,quantity,amount]=parts;
    const fail=()=>{throw Error(`第 ${i+1} 行：请填写精灵编号、数量、颗数或百分比`);};
    if(parts.length!==3||!/^\d+$/.test(dex)||!Number.isSafeInteger(+dex)||+dex<1||!/^\d+$/.test(quantity)||!Number.isSafeInteger(+quantity)||+quantity<1||!/^\d+(?:\.\d+)?%?$/.test(amount))fail();
    if(seen.has(+dex))throw Error(`第 ${i+1} 行：编号 ${dex} 重复，请合并`);seen.add(+dex);
    const ratio=amount.endsWith('%'),value=parseFloat(amount);
    if(!Number.isFinite(value)||value<0||(!ratio&&!Number.isSafeInteger(value)))fail();
    if(ratio)percent+=value;
    return {speciesId:+dex,quantity:+quantity,mode:ratio?'percent':'fixed',amount:value};
  });
  if(!rows.length)throw Error('请至少添加一个目标');
  if(percent>100)throw Error('百分比合计不能超过 100%');
  return rows;
}
export function allocateBatchCandy(targets,stock,reserve=0) {
  if(!Number.isSafeInteger(stock)||stock<0||!Number.isSafeInteger(reserve)||reserve<0)throw Error('糖果库存或保留量无效');
  const available=Math.max(0,stock-reserve),fixed=targets.filter(r=>r.mode==='fixed').reduce((s,r)=>s+r.amount,0);
  if(!Number.isSafeInteger(fixed))throw Error('固定分配总额超出有效范围');
  let remaining=available;
  const percentPool=Math.max(0,available-fixed);
  return targets.map(r=>{
    const requested=r.mode==='fixed'?r.amount:Math.floor(percentPool*r.amount/100);
    const count=Math.min(remaining,requested);remaining-=count;
    return {...r,count};
  });
}

export function planBatchCandy({catalog,rows,inventory,batch,limits}) {
  const targets=parseBatchTargets(batch.text),stockBefore={},actions=[],skipped=[],allocations=[],remaining={},stockAfterPlan={};
  const inv=inventory?.data??inventory;
  for(const [type,itemId] of [['regular',1301],['xl',1302]]) {
    const stock=Number(inv.items?.find(i=>Number(i.item_id??i.id)===itemId)?.count||0);
    stockBefore[type]=stock;stockAfterPlan[type]=stock;remaining[type]=0;
    if(!limits[type].enabled)continue;
    let assigned;
    try { assigned=allocateBatchCandy(targets,stock,limits[type].reserve); }
    catch(e){skipped.push(e.message);continue;}
    for(const t of assigned){
      if(!catalog.pokemon[t.speciesId])throw Error(`未知精灵编号 ${t.speciesId}`);
      if(!t.count)continue;
      const mon=rows.find(r=>r.speciesId===t.speciesId&&r.familyId>0&&r.familyId===Number(catalog.pokemon[t.speciesId].family));
      if(!mon){skipped.push(`#${t.speciesId}：没有可接收糖果的精灵，保留 ${t.count} 颗`);continue;}
      const name=mon.name||`#${t.speciesId}`;
      actions.push({type,itemId,count:t.count,speciesId:t.speciesId,instanceId:mon.instanceId,familyId:mon.familyId,name,reserve:true,reason:'按种类总额分配；不乘以精灵数量'});
      allocations.push({type,name,count:t.count,need:t.count,reason:'批量指定'});stockAfterPlan[type]-=t.count;
    }
  }
  return {actions,candidates:[],explicitGoals:batch.goals||[],skipped,diagnostics:{stock:stockBefore,filtered:{},attributes:[],fallback:[],allocations,remaining,stockAfterPlan},typeOrder:[],priorityLabel:'批量指定',referenceVersion:'explicit-v1'};
}

