import {assertPokemonInstance,TASK_TERMINAL_STATUSES} from './api.js';
import {normalizeInventorySnapshot} from './inventory_normalize.js';

export const ADVENTURE_TASK='adventure_effect',ADVENTURE_KEY='pokefleet_adventure_tasks_v1',ADVENTURE_CONFIG='pokefleet_adventure_config_v1';
export const EFFECTS=[[1,'时光咆哮 · Roar of Time'],[2,'亚空裂斩 · Spacial Rend'],[3,'流星闪冲 · Sunsteel Strike'],[4,'暗影之光 · Moongeist Beam'],[5,'冰冻伏特 · Freeze Shock'],[6,'极寒冷焰 · Ice Burn'],[7,'巨兽斩 · Behemoth Blade'],[8,'巨兽弹 · Behemoth Bash'],[9,'极巨炮 · Dynamax Cannon']];
export function adventureConfig(value){
 if(!value||typeof value!=='object')throw Error('请先配置冒险效果，并保存为预设或默认配置');
 const bonus_type=Number(value.bonus_type),mode=value.mode||'once',times=Number(value.times??1);
 if(!Number.isInteger(bonus_type)||bonus_type<1||bonus_type>100||!['once','times','auto'].includes(mode)||!Number.isInteger(times)||times<1||times>100)throw Error('冒险效果配置无效：次数需为 1–100');
 return {bonus_type,mode,times:mode==='times'?times:1};
}
export function effectPokemon(raw,setting,cid){
 const exact=new Set();const visit=(x,n=0)=>{if(!x||typeof x!=='object'||n>12)return;for(const key of ['id','pokemon_uid','pokemonUid','unique_id','uniqueId','pokemon_id_long','pokemon_id','pokemonId'])if(typeof x[key]==='string')exact.add(x[key]);for(const v of Object.values(x))if(v&&typeof v==='object')visit(v,n+1);};visit(raw);
 const mons=normalizeInventorySnapshot({credential:{id:cid},pokemon:raw}).pokemon;
 const match=v=>Number(v?.move_id??v?.id??v)===Number(setting.move_id)||String(v?.name??v)===setting.move_name;
 for(const mon of mons){
  // The observed request uses move_type=2 for the first charged move. Other
  // slots are deliberately not guessed: a wrong slot can spend resources.
  if(!match(mon.moveCharged1)||!exact.has(mon.instanceId))continue;
  try{assertPokemonInstance(mon.instanceId);}catch{continue;}
  return {pokemon_id:mon.instanceId,move_type:2};
 }
 return null;
}
const terminal=t=>TASK_TERMINAL_STATUSES.has(t.status);
// Local task records bridge the recorded game endpoints into the existing
// rotation/task lifecycle. No invented automation runner type is sent to LPM.
export function installAdventureTasks(api,storage,{now=Date.now,allow=async()=>{}}={}){
 let writes=Promise.resolve();const active=new Map(),stopping=new Set();
 const read=async()=>(await storage.get(ADVENTURE_KEY))[ADVENTURE_KEY]||[];
 const mutate=fn=>{const p=writes.catch(()=>{}).then(async()=>{const rows=await read(),r=await fn(rows);await storage.set({[ADVENTURE_KEY]:rows});return r;});writes=p;return p;};
 const patch=(id,update)=>mutate(rows=>{const t=rows.find(t=>t.id===id);if(!t)throw Error('冒险效果记录不存在');Object.assign(t,update,{updated_at:now()});return structuredClone(t);});
 const base=Object.fromEntries(['createTask','listTasks','listConfigs','stopTask','pauseTask','resumeTask','deactivate'].map(k=>[k,api[k].bind(api)]));
 const check=async id=>{await allow();if(stopping.has(id))throw Error('已停止开启冒险效果');};
 async function create(cid,config){
  await allow();config=adventureConfig(config??(await storage.get(ADVENTURE_CONFIG))[ADVENTURE_CONFIG]);
  const t=await mutate(rows=>{if(rows.some(t=>Number(t.credential_id)===Number(cid)&&(!terminal(t)||t.reviewActivation)))throw Error('此账号冒险效果仍在运行或待核对，请先停止并清理');const t={id:'pf-effect-'+crypto.randomUUID(),credential_id:Number(cid),type:ADVENTURE_TASK,task_type:ADVENTURE_TASK,config,status:'pending',phase:'reading',created_at:now()};rows.push(t);return structuredClone(t);});
  const work=run(t);active.set(t.id,work);try{return await work;}finally{active.delete(t.id);}
 }
 async function run(t){
  let submitted=false;
  try{
   await check(t.id);const state=await api.getAdventureEffect(t.credential_id);await check(t.id);
   if(!Array.isArray(state?.settings))throw Error('冒险效果设置读取不完整');
   const setting=state.settings.find(s=>Number(s.bonus_type)===t.config.bonus_type);
   if(!setting||setting.enabled!==true)return patch(t.id,{status:'completed',outcome:'skipped',message:'该效果当前不可用，已跳过'});
   if(state.active!=null&&(!Number.isFinite(Number(state.active.expires_at_ms))||Number(state.active.expires_at_ms)>now())||state.auto?.enabled===true)return patch(t.id,{status:'completed',outcome:'skipped',message:'已有冒险效果或自动开启设置，保留现状并跳过'});
   const pokemon=effectPokemon(await api.syncPokemon(t.credential_id,{noAuthRetry:true,timeoutMs:20000}),setting,t.credential_id);await check(t.id);
   if(!pokemon)return patch(t.id,{status:'completed',outcome:'skipped',message:'没有已确认可用的对应精灵及第一蓄力招式，已跳过'});
   t=await patch(t.id,{...pokemon,phase:'activating',message:'开启结果待核对'});await check(t.id);submitted=true;
   const result=await api.activateAdventureEffect(t.credential_id,pokemon);
   if(Number(result?.bonus_type)!==t.config.bonus_type||!Number.isFinite(Number(result.expires_at_ms)))throw Error('开启回复缺少效果或结束时间，待核对');
   t=await patch(t.id,{phase:'activated',expires_at_ms:Number(result.expires_at_ms),message:'已开启 '+(result.bonus_name||setting.bonus_name),activationConfirmed:true});
   if(t.config.mode==='once'||t.config.mode==='times'&&t.config.times===1)return patch(t.id,{status:'completed',outcome:'activated'});
   await check(t.id);
   // Video: total=3 => one activation + auto max_activations=2.
   const body={bonus_type:t.config.bonus_type,pokemon_id:t.pokemon_id,move_type:t.move_type,enabled:true,...(t.config.mode==='times'?{max_activations:t.config.times-1}:{})};
   t=await patch(t.id,{phase:'auto-pending',autoOwned:true,message:'自动开启设置待核对'});await check(t.id);
   const resultAuto=await api.setAdventureAuto(t.credential_id,body);
   if(resultAuto?.enabled!==true||Number(resultAuto.bonus_type)!==t.config.bonus_type)throw Error('自动开启回复未确认，需停止后核对');
   return patch(t.id,{phase:'auto',status:'running',outcome:'activated',message:t.config.mode==='auto'?'持续开启中；任务停止时关闭自动开启':`共开启 ${t.config.times} 次；已开启一次，其余由 LPM 续开`,finishAfter:t.config.mode==='times'?t.expires_at_ms+Number(setting.duration_ms)*(t.config.times-1):null});
  }catch(e){
   // A definite game rejection is a skip. Unknown writes remain nonterminal,
   // blocking another activation until stop/cleanup, never replayed here.
   const definite=e.code&&![0,408,429,500,502,503,504].includes(Number(e.status))&&!e.transport;
   const row=await patch(t.id,{status:!submitted||definite&&!t.autoOwned?'completed':'paused',outcome:!submitted||definite&&!t.autoOwned?'skipped':'review',message:e.message,phase:!submitted?'skipped':'review'});
   if(!submitted&&e.noSession)throw e;return row;
  }
 }
 async function stop(id){
  stopping.add(id);if(active.has(id))await active.get(id).catch(()=>{});
  const t=(await read()).find(t=>t.id===id);if(!t||terminal(t))return t;
  if(t.autoOwned){
   await patch(id,{phase:'stopping',status:'paused',message:'正在关闭自动开启'});
   try{const r=await api.setAdventureAuto(t.credential_id,{bonus_type:t.config.bonus_type,pokemon_id:t.pokemon_id,move_type:t.move_type,enabled:false});if(r?.enabled!==false)throw Error('关闭回复未明确确认，请重试清理');}
   catch(e){await patch(id,{message:'关闭自动开启待核对：'+e.message});throw e;}
  }
  return patch(id,{status:'stopped',phase:'stopped',message:t.activationConfirmed?'自动开启已停止；已生效的效果按剩余时间自然结束':'已停止；上次开启结果仍需在 LPM 核对',reviewActivation:t.outcome==='review'&&!t.activationConfirmed});
 }
 api.createTask=(cid,type,config,options)=>type===ADVENTURE_TASK?create(cid,config):base.createTask(cid,type,config,options);
 api.listTasks=async options=>{const rows=await base.listTasks(options);if(!Array.isArray(rows))return rows;return [...rows,...await read()];};
 api.listConfigs=async cid=>{const rows=await base.listConfigs(cid);const config=(await storage.get(ADVENTURE_CONFIG))[ADVENTURE_CONFIG];return Array.isArray(rows)&&config?[...rows.filter(r=>r.task_type!==ADVENTURE_TASK),{task_type:ADVENTURE_TASK,config}]:rows;};
 api.stopTask=(id,options)=>String(id).startsWith('pf-effect-')?stop(id):base.stopTask(id,options);
 api.pauseTask=id=>String(id).startsWith('pf-effect-')?stop(id):base.pauseTask(id);
 api.resumeTask=id=>{if(String(id).startsWith('pf-effect-'))throw Error('冒险效果暂停会关闭续开；请重新派发，先前消耗不会重放');return base.resumeTask(id);};
 api.deactivate=async(cid,options)=>{for(const t of await read())if(Number(t.credential_id)===Number(cid)&&!terminal(t))await stop(t.id);return base.deactivate(cid,options);};
 return {read,saveConfig:async value=>{const config=adventureConfig(value);await storage.set({[ADVENTURE_CONFIG]:config});return config;},config:async()=>(await storage.get(ADVENTURE_CONFIG))[ADVENTURE_CONFIG]||null,
  inFlight:()=>active.size>0,stopAll:async()=>{const results=await Promise.allSettled((await read()).filter(t=>!terminal(t)).map(t=>stop(t.id)));const failures=results.filter(r=>r.status==='rejected');if(failures.length)throw Error(failures.map(r=>r.reason.message).join('；'));},
  recover:async()=>{await mutate(rows=>{for(const t of rows)if(!terminal(t)){if(t.phase==='activating')t.outcome='review';t.status='paused';t.message='程序恢复后保留冒险效果记录，正在清理；不会重复开启';}});for(const t of await read())if(!terminal(t))await stop(t.id).catch(()=>{});},
  acknowledge:async({ids})=>mutate(rows=>{for(const t of rows)if(ids?.includes(t.id)&&terminal(t))delete t.reviewActivation;})};
}
