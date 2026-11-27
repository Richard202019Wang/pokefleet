import {maxTypeMatches} from './training_goals.js';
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
export function allocateBatchCandy(targets,stock,reserve=0,useAll=false) {
  if(!Number.isSafeInteger(stock)||stock<0||!Number.isSafeInteger(reserve)||reserve<0)throw Error('糖果库存或保留量无效');
  const available=Math.max(0,stock-reserve),fixed=targets.filter(r=>r.mode==='fixed').reduce((s,r)=>s+r.amount,0);
  if(!Number.isSafeInteger(fixed))throw Error('固定分配总额超出有效范围');
  let remaining=available;
  const percentPool=Math.max(0,available-fixed);
  const assigned=targets.map(r=>{
    const requested=r.mode==='fixed'?r.amount:Math.floor(percentPool*r.amount/100);
    const count=Math.min(remaining,requested);remaining-=count;
    return {...r,count};
  });
  if(useAll&&assigned.length)assigned[0].count+=remaining;
  return assigned;
}

export function planBatchCandy({catalog,rows,inventory,batch,limits}) {
  if(Array.isArray(batch.entries))return planSheetCandy({catalog,rows,inventory,batch,limits});
  const canonical=parseBatchTargets(batch.text),stockBefore={},actions=[],skipped=[],allocations=[],remaining={},stockAfterPlan={};
  const inv=inventory?.data??inventory;
  const recipient=t=>rows.find(r=>{const g=batch.goals?.find(g=>g.selection.speciesId===t.speciesId);return r.speciesId===t.speciesId&&r.familyId>0&&r.familyId===Number(catalog.pokemon[t.speciesId]?.family)&&(!g||(!g.selection.nonShinyOnly||r.shiny===0||r.shiny===false)&&(!g.selection.maxOnly||Number(r.dynamax)===1||Number(r.gigantamax)===1)&&maxTypeMatches(r,g.maxType||'any'));});
  for(const [type,itemId] of [['regular',1301],['xl',1302]]) {
    const stock=Number(inv.items?.find(i=>Number(i.item_id??i.id)===itemId)?.count||0);
    stockBefore[type]=stock;stockAfterPlan[type]=stock;remaining[type]=0;
    if(!limits[type].enabled)continue;
    let assigned;const rules=batch.rules?.[type]?parseBatchTargets(batch.rules[type]):canonical;
    if(rules.length!==canonical.length||canonical.some(t=>!rules.some(r=>r.speciesId===t.speciesId&&r.quantity===t.quantity)))throw Error('独立糖果规则必须包含同一目标清单与数量');
    const targets=canonical.map(t=>rules.find(r=>r.speciesId===t.speciesId)).filter(t=>!batch.disabledSpecies?.includes(t.speciesId));
    const reserve=Number(limits[type].reserve||0),available=Math.min(Math.max(0,stock-reserve),limits[type].budget??Infinity,limits[type].accountCap??Infinity);
    try { assigned=allocateBatchCandy(targets,available,0); }
    catch(e){skipped.push(e.message);continue;}
    for(const t of assigned){
      if(!catalog.pokemon[t.speciesId])throw Error(`未知精灵编号 ${t.speciesId}`);
      if(!t.count)continue;
      const mon=recipient(t);
      if(!mon){skipped.push(`#${t.speciesId}：没有可接收糖果的精灵，${batch.useAll?'尝试分配给其他目标':`保留 ${t.count} 颗`}`);continue;}
      const name=mon.name||`#${t.speciesId}`;
      actions.push({type,itemId,count:t.count,speciesId:t.speciesId,instanceId:mon.instanceId,familyId:mon.familyId,name,reserve:true,reason:'按种类总额分配；不乘以精灵数量'});
      allocations.push({type,name,speciesId:t.speciesId,count:t.count,need:t.count,reason:'批量指定'});stockAfterPlan[type]-=t.count;
    }
    if(batch.useAll){
      const surplus=Math.max(0,available-(stock-stockAfterPlan[type]));
      const first=targets.map(recipient).find(Boolean);
      if(surplus&&first){
        const existing=actions.find(a=>a.type===type&&a.speciesId===first.speciesId),name=first.name||`#${first.speciesId}`;
        if(existing){existing.count+=surplus;existing.reason+='；包含剩余可用糖果';const allocation=allocations.find(a=>a.type===type&&a.speciesId===first.speciesId);allocation.count+=surplus;allocation.need+=surplus;allocation.reason='批量指定 + 用完剩余';}
        else{actions.push({type,itemId,count:surplus,speciesId:first.speciesId,instanceId:first.instanceId,familyId:first.familyId,name,reserve:true,reason:'剩余可用糖果补给首个可接收目标'});allocations.push({type,name,speciesId:first.speciesId,count:surplus,need:surplus,reason:'用完剩余'});}
        stockAfterPlan[type]-=surplus;
      }else if(surplus){skipped.push(`${type==='xl'?'XL':'普通'}：没有可接收目标，保留 ${surplus} 颗可用糖果`);}
      remaining[type]=Math.max(0,available-(stock-stockAfterPlan[type]));
    }
  }
  return {actions,candidates:[],explicitGoals:batch.goals||[],skipped,diagnostics:{stock:stockBefore,filtered:{},attributes:[],fallback:[],allocations,remaining,stockAfterPlan},typeOrder:[],priorityLabel:'批量指定',referenceVersion:'explicit-v1'};
}

// Sheet targets can repeat a species, e.g. two forms with different move goals.
// Allocate against a single account balance in displayed order, independently for each candy.
function planSheetCandy({catalog,rows,inventory,batch,limits}){
  const inv=inventory?.data??inventory;
  const actions=[],allocations=[],skipped=[],remaining={},stock={},stockAfterPlan={};
  const recipients=batch.entries.map(entry=>rows.find(mon=>{
    const s=entry.selection;
    return mon.speciesId===entry.speciesId&&Number(mon.familyId)>0&&Number(mon.familyId)===Number(catalog.pokemon[entry.speciesId]?.family)&&
      (s.form==null||Number(mon.form)===Number(s.form))&&(!s.nonShinyOnly||Number(mon.shiny)===0)&&
      (!s.shinyOnly||Number(mon.shiny)===1)&&maxTypeMatches(mon,entry.maxType)&&!s.excludedKeys?.includes(mon.key);
  }));
  for(const [type,itemId] of [['regular',1301],['xl',1302]]){
    const limit=limits[type];
    const balance=Number(inv.items?.find(x=>Number(x.item_id??x.id)===itemId)?.count??0);
    if(!Number.isSafeInteger(balance)||balance<0)throw Error('彩糖库存无效');
    stock[type]=stockAfterPlan[type]=balance;remaining[type]=0;
    if(!limit.enabled)continue;
    let budget=Math.min(limit.budget??Infinity,limit.accountCap??Infinity);
    const add=(i,count)=>{
      const entry=batch.entries[i],mon=recipients[i],minReserve=entry[type+'Reserve']||0;
      if(!count)return;
      actions.push({type,itemId,count,minReserve,speciesId:mon.speciesId,instanceId:mon.instanceId,familyId:mon.familyId,name:mon.name||'#'+mon.speciesId,selection:entry.selection,maxType:entry.maxType,reserve:true,reason:'目标 '+(i+1)+' · 按清单分配'});
      allocations.push({type,name:mon.name||'#'+mon.speciesId,speciesId:mon.speciesId,count,need:count,reason:'目标 '+(i+1)});
      stockAfterPlan[type]-=count;budget-=count;
    };
    let first=-1;
    for(const [i,entry] of batch.entries.entries()){
      const rule=entry[type];if(!rule)continue;
      if(!recipients[i]){skipped.push('#'+entry.speciesId+' 没有符合条件的给糖对象');continue;}
      if(first<0)first=i;
      const reserve=Math.max(limit.reserve||0,entry[type+'Reserve']||0);
      const available=Math.max(0,Math.min(budget,stockAfterPlan[type]-reserve));
      const wanted=rule.mode==='all'?available:rule.mode==='percent'?Math.floor(Math.max(0,balance-reserve)*rule.amount/100):rule.amount;
      add(i,Math.min(available,wanted));
    }
    if(batch.useAll&&first>=0)add(first,Math.max(0,Math.min(budget,stockAfterPlan[type]-Math.max(limit.reserve||0,batch.entries[first][type+'Reserve']||0))));
  }
  return {actions,explicitGoals:batch.goals||[],candidates:[],skipped,diagnostics:{stock,filtered:{},attributes:[],fallback:[],allocations,remaining,stockAfterPlan},typeOrder:[],priorityLabel:'按清单顺序',referenceVersion:'sheet-v1'};
}
