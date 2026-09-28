import {POWER_LIST_KEY,powerRule,evaluatePowerList,resolvePowerAccountNames} from './power_roster.js';
import {FOLLOWUP_KEY,createFollowupList,followupSummary,buildFollowupRun,updateFollowupLists} from './followup_lists.js';
export function createRosterService({storage,getAccounts,getSnapshot,protectedIds,loadCatalog,loadReference,groups,start}){
 let powerQueue=Promise.resolve(),starting=false;
 const powerUpdate=fn=>{const task=powerQueue.catch(()=>{}).then(async()=>{const rows=(await storage.get(POWER_LIST_KEY))[POWER_LIST_KEY]??[];const result=fn(rows);await storage.set({[POWER_LIST_KEY]:rows});return result;});powerQueue=task;return task;};
 const resolve=async({id,rule}={})=>{
  if(id){const list=((await storage.get(POWER_LIST_KEY))[POWER_LIST_KEY]??[]).find(l=>l.id===id);if(!list)throw Error('动态名单不存在');rule=list.rule;}
  return evaluatePowerList({rule,catalog:await loadCatalog(),reference:await loadReference(),accounts:await getAccounts(),getSnapshot,protectedIds:[...await protectedIds()]});
 };
 return {
  async list(){const data=await storage.get([POWER_LIST_KEY,FOLLOWUP_KEY]);return {accounts:(await getAccounts()).map(a=>({credentialId:String(a.credentialId),label:a.label,gameAccount:a.gameAccount||a.auth_username})),power:data[POWER_LIST_KEY]??[],followup:(data[FOLLOWUP_KEY]??[]).map(followupSummary)};},
  resolve,
  async savePower({id,name,rule}){if(!String(name??'').trim())throw Error('请填写名单名称');rule=powerRule(rule);if(rule.accountNames!=null)resolvePowerAccountNames(rule.accountNames,await getAccounts());return powerUpdate(rows=>{let item=rows.find(r=>r.id===id);if(!item){if(rows.length>=100)throw Error('最多保存 100 份动态名单');item={id:crypto.randomUUID()};rows.push(item);}Object.assign(item,{name:String(name).trim().slice(0,100),rule,updatedAt:Date.now()});return item;});},
  async remove({kind,id}){if(kind==='power')return powerUpdate(rows=>{const n=rows.findIndex(l=>l.id===id);if(n>=0)rows.splice(n,1);});return updateFollowupLists(storage,rows=>{const n=rows.findIndex(l=>l.id===id);if(n>=0)rows.splice(n,1);});},
  async create({groupId='default',runId,...args}){await groups.ready;const engine=groups.instance(groupId),reports=await engine.getRunReports(),report=[reports.current,...reports.history].find(r=>r?.runId===runId);if(!report)throw Error('运行记录已过期，请刷新');
   const plan=await engine.getReplayPlan(runId);const list=createFollowupList(report,{...args,groupId,plan});return updateFollowupLists(storage,rows=>{if(rows.length>=100)throw Error('最多保存 100 份补跑名单');rows.unshift(list);return followupSummary(list);});},
  async detail({id}){const list=((await storage.get(FOLLOWUP_KEY))[FOLLOWUP_KEY]??[]).find(l=>l.id===id);if(!list)throw Error('补跑名单不存在');const {plan,...data}=list;return {...data,...followupSummary(list)};},
  async preview({id,cids}){const list=((await storage.get(FOLLOWUP_KEY))[FOLLOWUP_KEY]??[]).find(l=>l.id===id);const cfg=buildFollowupRun(list,cids);return {accounts:new Set(cfg._followup.maps.map(m=>m.cid)).size,items:cfg._followup.maps.length,pages:cfg.symbiosis.pages.map(p=>({name:p.name,ids:p.cfg.poolIds,taskTypes:p.cfg.taskTypes,anchors:p.cfg.anchorIds,soakMs:p.cfg.soakMs})),groupId:list.groupId};},
  async start({id,cids}){if(starting)throw Error('补跑正在启动，请稍候');starting=true;try{const list=((await storage.get(FOLLOWUP_KEY))[FOLLOWUP_KEY]??[]).find(l=>l.id===id);return await start({groupId:list?.groupId??'default',cfg:buildFollowupRun(list,cids)});}finally{starting=false;}},
 };
}
