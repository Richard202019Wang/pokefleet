import {checkPlan} from './plan_checks.js';
import {runtimeReason,timingReport} from './run_timing.js';
import {safeText} from './run_insights.js';
const key=(name,group)=>group==='default'?name:name+'_group_'+group;
function projectJobs(data){return Object.values(data.pokefleet_jobs??{}).filter(j=>['running','waiting','paused','error'].includes(j.state)).map(j=>({id:j.id,kind:safeText(j.kind),state:j.state,done:j.done??0,total:j.total??0,message:safeText(j.message)}));}
export function overviewKeys(catalog = []) {
 const keys = ['pokefleet_fleet','pokefleet_groups_v1','pokefleet_validation_context_v1','pokefleet_presets','pokefleet_preset_pages_v1','pokefleet_reservations_v2','pokefleet_jobs'];
 for (const group of catalog?.length ? catalog : [{id:'default'}]) {
  const fleet = key('pokefleet_fleet',group.id);
  keys.push(fleet,fleet+'_timing_history',key('pokefleet_fleet_form',group.id),key('pokefleet_symbiosis_pages_v1',group.id));
 }
 return [...new Set(keys)];
}
export function projectWorkspace(data,{id,name,identity,ready},now=Date.now()){
 const catalog=data.pokefleet_groups_v1??[],groups=catalog.length?catalog:[{id:'default',name:'默认组',slots:null}];
 const context=data.pokefleet_validation_context_v1,contextFresh=context?.at>now-300000&&!context.error;
 const presets=Object.values(data.pokefleet_presets??{});
 const rows=groups.map(g=>{const f=data[key('pokefleet_fleet',g.id)]??null,form=data[key('pokefleet_fleet_form',g.id)],sym=data[key('pokefleet_symbiosis_pages_v1',g.id)];
 const pages=sym?.enabled&&sym.pages?.length?sym.pages.map(p=>({...p,snapshot:p.id===sym.activeId&&form?form:p.snapshot})):[{id:sym?.activeId??null,name:sym?.pages?.find(p=>p.id===sym.activeId)?.name??'当前配置',snapshot:form}];
 const issues=pages.flatMap((p,index)=>{const pageRef=p.snapshot?.['fleet-preset-page'];const presetPage=Array.isArray(data.pokefleet_preset_pages_v1)?data.pokefleet_preset_pages_v1.find(x=>x.id===pageRef):null;const available=pageRef?(presetPage?.presets?Object.values(presetPage.presets):undefined):presets;return checkPlan(p.snapshot,{pageId:p.id,pageName:`${sym?.enabled?'第 '+(index+1)+' 页 · ':''}${p.name}`,credentials:contextFresh?context.credentials:undefined,protectedIds:context?.protectedIds??[],presets:available,slots:g.slots??context?.maxSessions}).map(r=>({...r,groupId:g.id,profileId:id}));});
 const timing=timingReport(f,data[key('pokefleet_fleet',g.id)+'_timing_history']??[],now),runtime=runtimeReason(f,now);
 return {id:g.id,name:safeText(g.name),slots:g.slots,runtime,timing,runId:f?.id??null,pageName:safeText(f?.symbiosis?.pages?.[f.symbiosis?.pageIndex??0]?.name??''),pageIndex:f?.symbiosis?(f.symbiosis.pageIndex??0)+1:null,pageCount:f?.symbiosis?.pages?.length??1,issues,configured:!!form,configPageCount:pages.length,errors:issues.filter(r=>r.severity==='error').length,warnings:issues.filter(r=>r.severity==='warning').length};});
 // Old default work may still be cleaning up after fixed groups were created.
 if(catalog.length&&!catalog.some(g=>g.id==='default')&&data.pokefleet_fleet&&data.pokefleet_fleet.state!=='done'&&!(data.pokefleet_fleet.state==='stopped'&&data.pokefleet_fleet.teardownDone))rows.unshift({id:'default',name:'默认组 · 旧任务',runtime:runtimeReason(data.pokefleet_fleet,now),timing:timingReport(data.pokefleet_fleet,[],now),issues:[],errors:0,warnings:0,configured:false});
 const queue=data.pokefleet_reservations_v2??{items:[]},pending=queue.items.filter(r=>r.enabled&&r.status==='pending');const active=queue.items.find(r=>['preempting','launching','running'].includes(r.status));
 const jobs=projectJobs(data);
 return {id,name:safeText(name),identity:safeText(identity),ready:!!ready,groups:rows,errors:rows.reduce((n,g)=>n+g.errors,0),warnings:rows.reduce((n,g)=>n+g.warnings,0),jobs,accountReadAt:context?.at??null,accountReadError:context?.error?safeText(context.error):null,
 queue:{paused:!!queue.paused,reason:safeText(queue.pauseReason||''),pending:pending.length,active:active?{name:safeText(active.name),status:active.status}:null,next:pending[0]?{name:safeText(pending[0].name),mode:pending[0].mode,at:pending[0].at}:null},updatedAt:now};
}

// A normal run-page refresh needs neither other groups' jobs nor draft checks.
export function runOverviewKeys(groupId){
 const fleet=key('pokefleet_fleet',groupId);
 return [fleet,fleet+'_timing_history','pokefleet_jobs'];
}
export function projectCurrentRun(data,{id,name,identity,ready},groupId,now=Date.now()){
 const [fleetKey,historyKey]=runOverviewKeys(groupId),fleet=data[fleetKey];
 const runtime=runtimeReason(fleet,now),timing=timingReport(fleet,data[historyKey]||[],now);
 return {id,name:safeText(name),identity:safeText(identity),ready,
   groups:[{id:groupId,name:safeText(fleet?.group?.name||groupId),runId:fleet?.id||null,runtime,timing}],
   jobs:projectJobs(data)};
}
