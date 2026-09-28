import {replacePresetConfig} from './preset_replace.js';
export const relayClosed=(f,now=Date.now())=>!!f?.relay&&now>=f.relay.endAt;
export const relayNoAdmission=(f,now=Date.now())=>!!f?.relay&&now>=f.relay.admitUntil;
export function relayRemaining(f){
 if(f.state==='done')return [];
 if(f.refill)return [...new Set([...(f.refill.relayPending??[]),...f.refill.pending,...f.refill.retry,...Object.values(f.refill.active??{}).filter(j=>!j.loginSent&&!j.intent).map(j=>j.cid)])];
 const b=f.batch??{},after=b.selectionAfter?.cursor??f.cursor??0;
 return [...new Set([...(f.relay?.returnIds??[]),...(b.selectionAfter?.deferred??f.deferred??[]),...(f.cfg.poolIds??[]).slice(after)])];
}
export function relayCoordinate(config,coordinates){return !coordinates||config==null?config:replacePresetConfig(config,{coordinates:{...coordinates,area:'all'}}).config;}
export function relayTaskConfig(cfg){
 const next=structuredClone(cfg);delete next.accountSelection;delete next.dynamicPowerListId;delete next.symbiosis;
 next.accountOrder='forward';next.strictPoolIds=true;next.loops=1;
 if(next.relayCoordinates&&next.coordEnabled){next.coordPoints=[{...next.relayCoordinates,name:next.relayCoordinates.name||'接力地区'}];next.coordMode='fixed';next.coordCursor=0;}
 return next;
}
export const RELAY_RECEIPTS='pokefleet_relay_receipts_v1';
let receiptQueue=Promise.resolve();
export function recordRelayReceipt(storage,f,report){
 if(!f.relay||!(f.state==='done'||f.state==='stopped'&&f.teardownDone))return Promise.resolve();
 const receipt={token:f.relay.token,planId:f.relay.planId,runId:f.id,state:f.state,hold:!!f.relay.held,preempted:f.preempted??null,remaining:relayRemaining(f),refillState:f.refill?{attempts:f.refill.attempts,retryCounts:f.refill.retryCounts,cancelledRetries:f.refill.cancelledRetries}:null,report,plan:{pages:[{name:f.relay.pageName||'接力任务',cfg:structuredClone(f.cfg)}]}};
 const work=receiptQueue.catch(()=>{}).then(async()=>{const rows=(await storage.get(RELAY_RECEIPTS))[RELAY_RECEIPTS]??[];await storage.set({[RELAY_RECEIPTS]:[receipt,...rows.filter(r=>r.token!==receipt.token)].slice(0,10)});});receiptQueue=work;return work;
}
