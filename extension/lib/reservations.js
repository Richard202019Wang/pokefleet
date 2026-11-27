import {applyVersionToFrozenRoster} from './scheme_versions.js';
import {prepareReservationAccounts} from './reservation_accounts.js';
export const RESERVATION_KEY='pokefleet_reservations_v2';
export const RESERVATION_ALARM='pokefleet_reservations';
export const settled=f=>!f||f.state==='done'||f.state==='stopped'&&f.teardownDone===true;
const terminal=new Set(['done','failed','cancelled','skipped','interrupted']);
const copy=v=>structuredClone(v);
export class Reservations {
 constructor(io){this.io=io;this.chain=Promise.resolve();this.pauseRequested=false;this.pauseEpoch=0;}
 serial(fn){const p=this.chain.then(fn);this.chain=p.catch(()=>{});return p;}
 async read(){return copy((await this.io.storage.get(RESERVATION_KEY))[RESERVATION_KEY]??{items:[],paused:false});}
 async write(state){await this.io.storage.set({[RESERVATION_KEY]:state});await this.io.wake?.();}
 async initialize(){return this.serial(async()=>{if((await this.io.storage.get(RESERVATION_KEY))[RESERVATION_KEY])return;
  const old=await this.io.storage.get(['pokefleet_schedules_v1','pokefleet_schedule_pending_v1']);const state={items:[],paused:false};
  const pending=old.pokefleet_schedule_pending_v1??[],ids=new Set(pending.map(x=>x.id));
  for(const raw of [...pending,...(old.pokefleet_schedules_v1??[]).filter(s=>s.enabled&&!ids.has(s.id))]){
   try{const scheme=await this.io.scheme(raw.schemeId);const item=this.record({...raw,mode:ids.has(raw.id)?'after':'time',preempt:raw.preempt===true},scheme);state.items.push(item);}catch(e){state.items.push({...raw,status:'failed',enabled:false,message:'旧预约迁移失败：'+e.message});}
  }
  await this.write(state);
 });}
 record(item,scheme){
  if(!scheme?.snapshot?._resolvedCfg||scheme.cfgError)throw Error('请先保存一份配置完整的方案，再创建预约');
  const mode=item.mode==='after'?'after':'time',at=Number(item.at);
  if(mode==='time'&&!Number.isFinite(at))throw Error('预约时间无效');
  return {id:item.id||crypto.randomUUID(),name:String(item.name||scheme.name).trim().slice(0,120),schemeId:scheme.id,schemeName:scheme.name,schemeRevision:scheme.revision||1,cfg:copy(scheme.snapshot._resolvedCfg),mode,at:mode==='time'?at:null,
   repeat:mode==='time'&&['daily','weekly'].includes(item.repeat)?item.repeat:'none',preempt:mode==='time'&&item.preempt===true,
   missed:['skip','expire'].includes(item.missed)?item.missed:'run',expiryMs:Math.max(6000,Math.min(86400000,Number(item.expiryMs)||3600000)),
   enabled:item.enabled!==false,status:'pending',createdAt:Date.now(),snapshotAt:Date.now(),message:''};
 }
 async list(){
  const s=await this.read(),now=this.io.now?.()??Date.now();let queueState='idle',reason='尚无启用的预约';
  if(s.paused||this.pauseRequested){queueState='paused';reason=s.pauseReason||'预约队列已暂停';}
  else {
   const active=s.items.find(r=>['running','launching','preempting'].includes(r.status));
   if(active){queueState=active.status==='preempting'?'cleanup':'running';reason=active.status==='preempting'?(active.message||'正在收队'):'正在执行「'+active.name+'」';}
   else if(s.items.some(r=>r.enabled&&r.status==='pending')){
    const due=s.items.some(r=>r.enabled&&r.status==='pending'&&(r.mode==='after'||r.at<=now));
    if(due){const rows=await this.io.fleets();const busy=await this.io.jobsBusy();if(s.items.some(r=>r.enabled&&r.status==='pending'&&r.preempt&&r.at<=now)&&rows.some(x=>!settled(x.fleet))){queueState='cleanup';reason='预约已到点，即将停止旧轮换补位并收队';}else if(busy){queueState='waiting';reason=typeof busy==='string'?busy:'等待独立作业或仓库采集结束';}else if(rows.some(x=>!settled(x.fleet))){queueState=rows.some(x=>x.fleet?.state==='stopped'&&!settled(x.fleet))?'cleanup':'waiting';reason=queueState==='cleanup'?'等待当前任务收队确认':'等待全部工作组和共生页结束';}else{queueState='scheduled';reason='预约已就绪，即将由后台启动';}}
    else {queueState='scheduled';reason='按预约时间自动执行';}
   }
  }
  return {...s,queueState,reason,items:s.items.map(({cfg,...r})=>({...r,nextAt:r.mode==='time'&&!terminal.has(r.status)?r.at:null,snapshotSummary:{frozen:!!cfg?.reservationOrdinals,pages:cfg?.symbiosis?.pages?.length||1,accounts:cfg?.poolIds?.length||null,tasks:cfg?.taskTypes??[]}}))};
 }
 async save(item){const epoch=this.pauseEpoch;return this.serial(async()=>{
  const s=await this.read(),old=s.items.find(r=>r.id===item.id);if(old&&['running','launching','preempting'].includes(old.status))throw Error('此预约已开始执行，不能编辑');
  if(s.items.length>=500&&!old)throw Error('预约最多保留500项，请先删除旧记录');
  const reuse=old?.schemeId===item.schemeId&&old.cfg;
  const scheme=reuse?{id:old.schemeId,name:old.schemeName,revision:old.schemeRevision,snapshot:{_resolvedCfg:old.cfg}}:await this.io.scheme(item.schemeId);
  const rec=this.record(item,scheme);
  if(!reuse&&this.io.captureConfig)rec.cfg=await this.io.captureConfig(rec.cfg);
  if(this.io.freezeAccounts){
   if(old?.schemeId===rec.schemeId && old.cfg?.reservationOrdinals){
    rec.cfg=copy(old.cfg);rec.schemeRevision=old.schemeRevision??null;rec.snapshotAt=old.snapshotAt;rec.schemeName=old.schemeName;
   }else {
    const source=old?.schemeId===rec.schemeId && old.cfg ? old.cfg : rec.cfg;
    rec.cfg=await this.io.freezeAccounts(source);if(source===old?.cfg)rec.schemeRevision=old.schemeRevision??null;
   }
  }
  if(this.io.validateConfig)rec.cfg=await this.io.validateConfig(rec.cfg);if(old)s.items[s.items.indexOf(old)]=rec;else s.items.push(rec);
  if(item.activate!==false&&rec.enabled){
   if(epoch===this.pauseEpoch){s.paused=false;s.pauseAfter=false;s.pauseReason='';this.pauseRequested=false;
    const rows=await this.io.fleets();for(const r of s.items){const f=rows.find(x=>x.fleet?.reservationId===(r.runId||r.id))?.fleet;if(f?.state==='stopped')r.stopAcknowledged=true;}
   }else{s.paused=true;s.pauseReason='保存过程中收到停止或暂停请求';}
  }
  await this.write(s);return {...rec,queuePaused:s.paused};
 });}
 async references(schemeId){
  const {items}=await this.read();return items.filter(r=>r.schemeId===schemeId).map(r=>({
   id:r.id,name:r.name,enabled:r.enabled,status:r.status,revision:r.schemeRevision||null,snapshotAt:r.snapshotAt||0
  }));
 }
 async changeVersion(scheme,targets){return this.serial(async()=>{
  if(!scheme?.snapshot?._resolvedCfg||scheme.cfgError)throw Error('这个版本的配置不完整，无法用于预约');
  if(!Array.isArray(targets)||!targets.length||new Set(targets.map(t=>t.id)).size!==targets.length)throw Error('请选择待更新的预约');
  const state=await this.read();
  for(const target of targets){
   const item=state.items.find(r=>r.id===target.id);
   if(item?.schemeId!==scheme.id||item.status!=='pending'||(item.snapshotAt||0)!==target.snapshotAt||(item.schemeRevision||null)!==(target.revision||null))throw Error('预约已执行、已修改或已删除，请刷新后重选');
   let cfg=applyVersionToFrozenRoster(item.cfg,scheme.snapshot._resolvedCfg);
   if(this.io.captureConfig)cfg=await this.io.captureConfig(cfg);
   item.cfg=this.io.validateConfig?await this.io.validateConfig(cfg):cfg;
   item.schemeName=scheme.name;item.schemeRevision=scheme.revision||1;item.snapshotAt=Date.now();
  }
  await this.write(state);return {count:targets.length};
 });}
 async control({id,action,value,reason}){if(action==='pause'){this.pauseEpoch++;this.pauseRequested=!!value;}return this.serial(async()=>{const s=await this.read();if(action==='pause'){s.paused=!!value;s.pauseReason=value?(reason||'你已手动暂停预约队列'):'';}else if(action==='pauseAfter')s.pauseAfter=!!value;else{const index=s.items.findIndex(r=>r.id===id),r=s.items[index];if(!r)throw Error('预约不存在');if(['launching','preempting','running'].includes(r.status))throw Error('预约正在执行，请使用停止任务');
  if(action==='delete')s.items.splice(index,1);else if(action==='toggle'){r.enabled=!!value;if(value&&terminal.has(r.status)){r.status='pending';r.message='重新启用';delete r.startedAt;delete r.finishedAt;}}
  else if(action==='move'){const j=index+(value<0?-1:1);if(j>=0&&j<s.items.length)[s.items[index],s.items[j]]=[s.items[j],s.items[index]];}else throw Error('未知队列操作');}await this.write(s);return this.list();});}
 finish(r,status,message,now){r.status=status;r.message=message;r.finishedAt=now;
  if(status==='done'&&r.repeat!=='none'){const period=(r.repeat==='daily'?1:7)*86400000;r.at+=Math.max(1,Math.floor((now-r.at)/period)+1)*period;r.status='pending';r.enabled=true;delete r.startedAt;}else r.enabled=false;
 }
 async tick(){return this.serial(async()=>{
  const s=await this.read(),now=this.io.now?.()??Date.now();let rows=await this.io.fleets(),active=s.items.find(r=>['running','launching','preempting'].includes(r.status));
  if(active&&active.status!=='preempting'){
   const f=rows.find(x=>x.fleet?.reservationId===(active.runId||active.id))?.fleet;
   if(!f){this.finish(active,'interrupted','启动结果未确认或任务已被替换；不会自动重复启动',now);await this.write(s);return;}
   if(!settled(f)){active.status='running';await this.write(s);}else{this.finish(active,f.state==='done'?'done':'interrupted',f.state==='done'?'全部任务页已完成':f.preempted?'被定时预约抢断，未完成部分不自动补跑':'任务已停止',now);if(s.pauseAfter||f.state==='stopped'&&!f.preempted&&!active.stopAcknowledged){s.paused=true;s.pauseReason=s.pauseAfter?'已按设置在当前任务收队后暂停':'手动停止任务后暂停，避免旧预约立即重启任务';s.pauseAfter=false;}await this.write(s);active=null;}
  }
  if(s.paused||this.pauseRequested)return;
  const running=rows.some(x=>!settled(x.fleet));
  // Same-time reservations never preempt each other; they retain queue order.
  const due=s.items.filter(r=>r.enabled&&r.status==='pending'&&r.mode==='time'&&r.at<=now);
  for(const r of due)if((r.missed==='skip'&&now-r.at>60000)||(r.missed==='expire'&&now-r.at>r.expiryMs)){this.finish(r,'skipped','已错过允许的启动时间',now);}
  let next=active?.status==='preempting'?active:s.items.find(r=>r.enabled&&r.status==='pending'&&r.preempt&&r.mode==='time'&&r.at<=now&&(!active||active.mode==='after'||r.at>active.at));
  if(!next&&!active)next=s.items.find(r=>r.enabled&&r.status==='pending'&&(r.mode==='after'||r.at<=now));
  if(!next){await this.write(s);return;}
  if(this.io.validateConfig||this.io.freezeAccounts){try{
   if(this.io.freezeAccounts)next.cfg=prepareReservationAccounts(next.cfg);
   if(this.io.validateConfig)next.cfg=await this.io.validateConfig(next.cfg);
  }catch(e){this.finish(next,'failed','预约预检失败：'+e.message,now);await this.write(s);return;}}
  if(running){
   if(!next.preempt){next.message='等待全部工作组及共生页面结束';await this.write(s);return;}
   if(next.status!=='preempting'){
    next.status='preempting';next.message='预约已到点，正在停止旧轮换补位并收队';next.cleanupAt=now;if(active&&active!==next)this.finish(active,'interrupted','被「'+next.name+'」抢断；未完成部分不自动补跑',now);await this.write(s);
    try{await this.io.stop(next.name);}catch(e){next.message='收队未确认：'+e.message;await this.write(s);}return;
   }
   next.message='等待旧任务收队确认';await this.write(s);return;
  }
  if(next.preempt&&await this.io.trainingBusy?.()){try{await this.io.preemptTraining(next.name);next.message='正在停止培养并核对在途请求；待核对结果未解决前不会启动预约';}catch(e){next.message='培养交接待处理：'+e.message;}if(await this.io.trainingBusy()){await this.write(s);return;}}
  const jobsBusy=await this.io.jobsBusy();if(jobsBusy){next.message=typeof jobsBusy==='string'?jobsBusy:'等待独立作业或仓库采集结束';await this.write(s);return;}
  if(this.pauseRequested)return;next.runId=crypto.randomUUID();next.status='launching';next.startedAt=now;next.message='正在启动';await this.write(s);
  try{await this.io.beforeStart?.(next.name);if(this.pauseRequested)return;await this.io.start({...copy(next.cfg),_scheduleName:next.name,_schemeVersion:next.schemeRevision?{id:next.schemeId,name:next.schemeName,revision:next.schemeRevision}:null,_reservationId:next.runId});next.status='running';next.message='已启动，等待全部任务页完成';await this.io.log?.('info','预约「'+next.name+'」已启动'+(next.schemeRevision?' · '+next.schemeName+' v'+next.schemeRevision:''));}
  catch(e){const current=await this.io.fleets();if(current.some(x=>x.fleet?.reservationId===next.runId)){next.status='running';next.message='已核对启动记录';}else this.finish(next,'failed','启动失败：'+e.message,now);}
  await this.write(s);
 });}
}
