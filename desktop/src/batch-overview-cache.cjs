'use strict';
const prefixes={training:['pokefleet_training_v1','pokefleet_training_session_v1','pokefleet_training_background_cleanup_v1'],
  rename:['pokefleet_trainer_rename_v1','pokefleet_rename_session_v1'],purchase:['pokefleet_shop_purchase_v1'],heal:['pokefleet_health_rotation_v1'],
  dailyNames:['pokefleet_daily_names_job_v1','pokefleet_daily_name_sessions_v1'],
  dailyGifts:['pokefleet_daily_gifts_v1','pokefleet_daily_gift_sessions_v1'],
  daily:['pokefleet_daily_interaction_v1','pokefleet_daily_session_v1']};

// Keep only the compact summaries. Keys are invalidated after committed writes;
// concurrent readers share an in-flight call, and a late reply cannot clear
// an intervening commit. Each engine incarnation gets its own cache.
function createBatchOverviewCache(load){
 const entries=new WeakMap();
 function state(engine){
   if(!entries.has(engine))entries.set(engine,{versions:new Map(),rows:new Map(),inFlight:null});
   return entries.get(engine);
 }
 function invalidate(engine,keys){
   const entry=engine&&entries.get(engine);if(!entry)return;
   for(const [kind,starts] of Object.entries(prefixes))if(keys.some(key=>typeof key==='string'&&starts.some(prefix=>key.startsWith(prefix))))
     entry.versions.set(kind,(entry.versions.get(kind)||0)+1);
 }
 async function read(profile,engine){
   if(!engine?.ready)return {activities:[],activityError:'后台尚未就绪，暂时无法读取批次进度'};
   const entry=state(engine);
   if(entry.inFlight)return entry.inFlight;
   entry.inFlight=(async()=>{
     const changed=Object.keys(prefixes).filter(kind=>{
       const item=entry.rows.get(kind);
       // Wait-for-slot and in-flight state can change without a durable debit.
       return !item||item.version!==(entry.versions.get(kind)||0)||(['purchase','heal'].includes(kind)&&item.rows.some(r=>r.active));
     });
     if(changed.length){
       const versions=new Map(entry.versions);
       // A failed refresh must not count stale rows as live work.
       for(const kind of changed)entry.rows.delete(kind);
       try{
         const result=await load(profile,changed);
         const errors=[];
         for(const kind of changed){
           if(Array.isArray(result?.[kind]))entry.rows.set(kind,{version:versions.get(kind)||0,rows:result[kind]});
           else errors.push(result?.errors?.[kind]||'批次摘要不完整');
         }
         if(errors.length)throw Error(errors.join('；'));
       }catch(e){return {activities:[...entry.rows.values()].flatMap(v=>v.rows),activityError:'批次进度未更新：'+e.message};}
     }
     return {activities:Object.keys(prefixes).flatMap(k=>entry.rows.get(k)?.rows||[])};
   })();
   try{return await entry.inFlight;}finally{entry.inFlight=null;}
 }
 return {read,invalidate};
}
module.exports={createBatchOverviewCache};
