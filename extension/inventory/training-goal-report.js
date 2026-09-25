import {preserveView} from './preserve-view.js';
import {speciesLabel} from '../lib/training_plan.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const btn=(label,fn)=>{const b=el('button','ghost',label);b.type='button';b.onclick=fn;return b;};
export function goalReportCSV(reports){
  const rows=[['账号 CID','目标','序号','结果','当前精灵','精灵 ID','当前等级','目标等级','原因','核对时间']];
  for(const r of reports){
    if(r.unknown)rows.push([r.credentialId,'','','未核对','','','','',r.error,'']);
    for(const s of r.slots||[])rows.push([r.credentialId,r.goals?.find(g=>g.id===s.goalId)?.label||s.goalId,s.ordinal,s.attained?'已达标':'未达标',s.current?.name||'',s.current?.instanceId||'',s.current?.level??'',s.targetLevel??'',s.reasons.map(x=>x.text).join('；'),new Date(r.capturedAt).toLocaleString()]);
  }
  // Quoted CSV fields alone do not prevent spreadsheet formula execution.
  return '\ufeff'+rows.map(row=>row.map(value=>'"'+String(value??'').replace(/^(?=\d{16,}$)/,"'").replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');
}
export function createGoalReportView({host,getCatalog,onRetry}){
  let canRetry=false,last='',reports=[],filter='all',query='',expanded=new Set(),limit=30;
  function render(next,options={}){const value=JSON.stringify([next,options.canRetry]);if(value===last)return;last=value;reports=next||[];canRetry=options.canRetry===true;draw();}
  function draw(){return preserveView(host,drawContent);}
  function drawContent(){
    host.replaceChildren();if(!reports.length)return;
    const cat=getCatalog(),missing=reports.filter(r=>r.unknown||r.missing>0),bar=el('div','training-actions');
    bar.append(el('h3','','每账号目标与缺口'),el('span','muted',`已核对 ${reports.filter(r=>!r.unknown).length} 个 · 未达标 / 待核对 ${missing.length} 个`));
    const filters=[['all','全部',()=>true],['attained','全部达标',r=>!r.unknown&&r.missing===0],['partial','部分达标',r=>!r.unknown&&r.attained>0&&r.missing>0],['missing','未达标',r=>!r.unknown&&r.missing>0],['unknown','待核对',r=>r.unknown]];
    for(const [key,label,predicate]of filters){const button=btn(`${label} ${reports.filter(predicate).length}`,()=>{filter=key;limit=30;draw();});button.dataset.goalFilter=key;button.setAttribute('aria-pressed',String(filter===key));bar.append(button);}
    bar.append(btn('导出目标报告 CSV',()=>{const url=URL.createObjectURL(new Blob([goalReportCSV(reports)],{type:'text/csv;charset=utf-8'})),a=el('a');a.href=url;a.download='PokeFleet-培养目标报告.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}));
    if(onRetry&&canRetry&&missing.length)bar.append(btn('仅重跑未达标账号',()=>onRetry(missing.map(r=>r.credentialId))));
    const search=el('input');search.type='search';search.placeholder='输入账号 CID 筛选';search.setAttribute('aria-label','筛选目标报告账号');search.value=query;search.onchange=()=>{query=search.value.trim();limit=30;draw();};bar.append(search);host.append(bar);
    host.append(el('p','muted','按最后一次成功读取的背包核对；等级按至少达到目标计算，同一精灵只占一个目标名额。材料缺口按每只列出，同账号余额共享；普通学习器命中所需次数无法保证。'));
    const filtered=reports.filter(filters.find(f=>f[0]===filter)[2]).filter(r=>!query||r.credentialId.includes(query));
    for(const r of filtered.slice(0,limit)){
      const card=el('details','training-goal-account');card.dataset.viewKey='goal-'+r.credentialId;card.open=expanded.has(r.credentialId);card.ontoggle=()=>{if(card.isConnected){if(card.open)expanded.add(r.credentialId);else expanded.delete(r.credentialId);}};
      const summary=el('summary');summary.append(el('strong','',`CID ${r.credentialId} · ${r.unknown?'无法核对':`达标 ${r.attained} / ${r.target} · 未达标 ${r.missing} 只`}`),el('small','muted',r.unknown?r.error:`${r.complete?'本账号已结束':'当前核对结果'} · ${new Date(r.capturedAt).toLocaleString()}`));card.append(summary);
      if(!r.unknown)card.append(el('p','muted training-goal-materials',`数量不足 ${r.slots.filter(s=>!s.current).length} 只 · 未到进化阶段 ${r.slots.filter(s=>s.current&&!s.evolutionReached).length} 只 · 等级不足 ${r.slots.filter(s=>s.evolutionReached&&s.targetLevel!=null&&s.current.level<s.targetLevel).length} 只 · 技能未达标 ${r.slots.filter(s=>s.reasons.some(x=>x.kind==='skill')).length} 只`));
      if(r.materialSummary?.length){const summary=el('p','muted training-goal-materials','剩余候选进化合计：'+r.materialSummary.map(m=>`道具 #${m.itemId} 还需 ${m.required}，现有 ${m.available}，缺 ${m.missing}`).join('；'));card.append(summary);}
      if(!r.unknown)for(const g of r.goals||[]){
        const group=el('section','training-goal-group');group.append(el('h4','',g.label),el('p','muted',`已达标 ${g.attained} / ${g.quantity}`));
        for(const s of r.slots.filter(s=>s.goalId===g.id)){
          const row=el('div','training-goal-slot');row.dataset.attained=String(s.attained);
          const mon=s.current,stage=mon?speciesLabel(cat,mon.speciesId,mon.form)+' · Lv.'+(mon.level??'?'):'无匹配精灵';
          row.append(el('strong','',`第 ${s.ordinal} 只 · ${s.attained?'已达标':s.evolutionReached?'已到目标阶段，尚未全部达标':'未到目标阶段'} · ${stage}`));
          if(mon)row.append(el('small','muted',`ID ${mon.instanceId} · ${s.trained?'本次已培养':'本次核对 / 未培养'}`));
          for(const reason of s.reasons)row.append(el('p','',reason.text));group.append(row);
        }
        card.append(group);
      }
      host.append(card);
    }
    if(!filtered.length)host.append(el('p','muted','没有符合筛选的账号。'));
    if(filtered.length>limit)host.append(btn('再显示 30 个账号',()=>{limit+=30;draw();}));
  }
  return {render};
}
