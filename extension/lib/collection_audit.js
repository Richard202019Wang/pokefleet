import {extractCollectionData,statDelta} from './collection_data.js';
import {completeInventoryItemCounts,inventoryResponseChecks} from './inventory_normalize.js';
import {getMeta,saveAuditRecord} from './inventory_db.js';
export const AUDIT_SETTINGS_KEY='pokefleet_collection_audit_v1';
let queue=Promise.resolve();

function stageError(stage) {
  return [stage.statsError, stage.itemsError].filter(Boolean).join('；') || null;
}

// Historical audits normalized a missing item list to {}. Even when a stored
// delta looks plausible, those journals cannot establish an absent item as zero.
export function auditItemEvidence(row) {
  const ready = row.before?.itemsVerified === true && row.after?.itemsVerified === true;
  if (ready) return {ready, changes:row.items ?? {}, reason:''};
  const reasons = [];
  for (const [stage, label] of [['before','任务前'],['after','任务后']]) {
    const point=row[stage];
    if (point?.itemsVerified === true) continue;
    if (!point && stage === 'after' && row.status === 'waiting') continue;
    reasons.push(label+'：'+(point?.itemsError || (!point ? row[stage+'Error'] || '未采集' : '旧记录未校验道具清单')));
  }
  return {ready, changes:{}, reason:reasons.length?'道具变化未知 · '+reasons.join('；'):''};
}

async function readPoint(api,id,options) {
  const failures={};
  async function read(method) {
    try { options.signal.throwIfAborted(); return await api[method](id,{...options,validateResponse:inventoryResponseChecks[method]}); }
    catch (error) { failures[method]=String(error.message??error).slice(0,160);return null; }
  }
  const player=await read('getPlayer'), inventory=await read('syncInventory'), state=await read('gameState');
  const at=Date.now(), {stats}=extractCollectionData({player,inventory,state,capturedAt:at});
  const point={at,stats};
  if (!Object.keys(stats).length) point.statsError='统计未取得'+(failures.getPlayer?'：'+failures.getPlayer:'');
  try {
    if (failures.syncInventory) throw Error(failures.syncInventory);
    point.items=completeInventoryItemCounts(inventory);point.itemsVerified=true;
  } catch(error) {
    point.itemsVerified=false;point.itemsError='道具清单未取得：'+String(error.message??error).slice(0,160);
  }
  return point;
}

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
        row[stage]=await readPoint(api,id,options);
        row[stage+'Error']=stageError(row[stage]);
      }catch(error){row[stage+'Error']=String(error.message??error).slice(0,200);}
      finally{clearInterval(cancelTimer);clearTimeout(timer);}
      row.at=Date.now();
      if(stage==='after'){
        row.afterAttempted=true;row.reported=String(fleet.message??'').slice(0,250);
        row.stats=statDelta(row.before,row.after);
        if(auditItemEvidence(row).ready){
          row.items={};
          for(const k of new Set([...Object.keys(row.before.items),...Object.keys(row.after.items)])){
            const a=row.before.items[k]??0,b=row.after.items[k]??0;
            if(a!==b)row.items[k]={before:a,after:b,delta:b-a};
          }
        }
        row.status=row.before&&row.after&&row.items&&!row.beforeError&&!row.afterError&&Object.keys(row.stats).length?'complete':'incomplete';
      }
      await saveAuditRecord(key,row);emit({evt:'inventoryCaptured',credentialId:id});
    };
    const result=queue.then(job);queue=result.catch(()=>{});return result;
  };
}
