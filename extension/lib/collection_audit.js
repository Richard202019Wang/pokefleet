import {extractCollectionData,statDelta} from './collection_data.js';
import {inventoryItemCounts} from './inventory_normalize.js';
import {getMeta,saveAuditRecord} from './inventory_db.js';
export const AUDIT_SETTINGS_KEY='pokefleet_collection_audit_v1';
let queue=Promise.resolve();
export function createCollectionAuditor({api,storage,interrupt=()=>{},emit=()=>{}}){
  return async function capture(fleet,id,stage,{skipReason=null,shouldCancel=()=>false}={}){
    const cfg=(await storage.get(AUDIT_SETTINGS_KEY))[AUDIT_SETTINGS_KEY];
    if(!cfg?.enabled||fleet.cfg?.inventoryOnly||fleet.cfg?.capacityCandy||fleet.cfg?.capacityCleanup)return;
    const job=async()=>{
      const key=`${fleet.id}:${fleet.batchNo}:${id}`,prior=await getMeta('audit:'+key);
      if(stage==='after'&&!prior)return;
      if(stage==='before'&&prior||stage==='after'&&prior?.afterAttempted)return;
      const row=prior??{key,credentialId:String(id),fleetId:fleet.id,batchNo:fleet.batchNo,at:Date.now(),status:'waiting',before:null,after:null};
      if(stage==='before'&&Object.keys(fleet.batch?.taskIntents??{}).some(k=>Number(fleet.batch.taskIntents[k]?.cid)===Number(id)))skipReason='任务已开始或处于恢复中，无法补采任务前数据';
      if(shouldCancel())skipReason='任务停止或抢断，未继续读取对账数据';
      if(skipReason){row[stage+'Error']=skipReason;row.status='incomplete';if(stage==='after')row.afterAttempted=true;await saveAuditRecord(key,row);emit({evt:'inventoryCaptured',credentialId:id});return;}
      interrupt();const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);const cancelTimer=setInterval(()=>{if(shouldCancel())controller.abort();},100);
      try{
        const options={backgroundRead:true,noAuthRetry:true,signal:controller.signal,timeoutMs:4000};
        const player=await api.getPlayer(id,options),inventory=await api.syncInventory(id,options);
        let state=null;try{state=await api.gameState(id,options);}catch{}
        if(controller.signal.aborted)throw Error('对账读取超时');
        const data=extractCollectionData({player,inventory,state,capturedAt:Date.now()});
        row[stage]={at:Date.now(),stats:data.stats,items:inventoryItemCounts(inventory)};
        row[stage+'Error']=Object.keys(data.stats).length?null:'上游未返回统计字段';
      }catch(error){row[stage+'Error']=controller.signal.aborted?(shouldCancel()?'任务停止或抢断，已取消对账读取':'对账读取超时'):String(error.message??error).slice(0,200);}
      finally{clearInterval(cancelTimer);clearTimeout(timer);}
      row.at=Date.now();
      if(stage==='after'){
        row.afterAttempted=true;row.reported=String(fleet.message??'').slice(0,250);
        row.stats=statDelta(row.before,row.after);row.items={};
        if(row.before&&row.after)for(const k of new Set([...Object.keys(row.before.items),...Object.keys(row.after.items)])){
          const a=Number(row.before.items[k]??0),b=Number(row.after.items[k]??0);if(a!==b)row.items[k]={before:a,after:b,delta:b-a};
        }
        row.status=row.before&&row.after&&!row.beforeError&&!row.afterError?'complete':'incomplete';
      }
      await saveAuditRecord(key,row);emit({evt:'inventoryCaptured',credentialId:id});
    };
    const result=queue.then(job);queue=result.catch(()=>{});return result;
  };
}
