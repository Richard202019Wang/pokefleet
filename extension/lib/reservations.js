import {applyVersionToFrozenRoster} from './scheme_versions.js';
import {prepareReservationAccounts} from './reservation_accounts.js';
export const RESERVATION_KEY='pokefleet_reservations_v2';
export const RESERVATION_ALARM='pokefleet_reservations';
export const settled=f=>!f||f.state==='done'||f.state==='stopped'&&f.teardownDone===true;
const terminal=new Set(['done','failed','cancelled','skipped','interrupted']);
const copy=v=>structuredClone(v);
const isActive=r=>['running','launching','preempting'].includes(r.status);
const expired=(r,now)=>r.mode==='time'&&((r.missed==='skip'&&now-r.at>60000)||(r.missed==='expire'&&now-r.at>r.expiryMs));
function reference(r) {
 return {id:r.id, name:r.name, enabled:r.enabled, status:r.status, revision:r.schemeRevision||null,
  snapshotAt:r.snapshotAt||0, createdAt:r.createdAt||0, at:r.at??null, mode:r.mode, repeat:r.repeat};
}
function nextRunnable(items,active,now){
 if(active?.status==='preempting')return active;
 const due=r=>r.enabled&&r.status==='pending'&&(r.mode==='after'||r.at<=now)&&!expired(r,now);
 return items.find(r=>due(r)&&r.preempt&&r.mode==='time'&&(!active||active.mode==='after'||r.at>active.at))
  ||(!active&&items.find(due))||null;
}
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
  if(mode==='time'&&(item.at==null||item.at===''||!Number.isFinite(at)))throw Error('预约时间无效');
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
 // Use the same expiry and preemption rules as tick. Include both the queue
 // and live work in the approval so a newly due task cannot silently preempt.
 async impact(state,{action,item,id}){
  const s={...state,items:state.items.map(r=>({...r}))};
  if(action==='save'){
   const index=s.items.findIndex(r=>r.id===item.id),old=s.items[index];
   if(item.id&&!old)throw Error('预约已删除，请刷新后重新选择');
   if(old&&isActive(old))throw Error('预约已开始执行，不能编辑');
   if(index<0)s.items.push(item);else s.items[index]=item;
   s.paused=false;s.pauseAfter=false;
  }else if(action==='toggle'){
   const selected=s.items.find(r=>r.id===id);
   if(!selected||isActive(selected))throw Error('预约已执行或已删除，请刷新队列');
   selected.enabled=true;selected.status='pending';
  }else if(action==='resume')s.paused=false;
  else if(action==='continue')s.pauseAfter=false;
  else throw Error('无法预览该预约操作');
  const [fleets,training,busy,relayRows]=await Promise.all([
   this.io.fleets(),this.io.trainingBusy?.(),this.io.jobsBusy?.(),this.io.relays?.()
  ]);
  const relays=(relayRows||[]).filter(r=>r.enabled||r.active).map(r=>({
   id:r.id,name:r.name,resume:!!(r.resumeAfterReservation&&r.enabled)
  }));
  const running=fleets.filter(row=>!settled(row.fleet)).map(({id,fleet:f})=>({
   id,name:this.io.groupName?.(id)||f.groupName||(id==='default'?'默认组':id)||'工作组',
   task:f.config?._scheduleName||f.cfg?._scheduleName||f.name||'轮换任务',
   state:f.state,run:f.reservationId||f.id||f.startedAt
  }));
  const now=this.io.now?.()??Date.now();
  const active=s.items.find(isActive);
  const next=s.paused?null:nextRunnable(s.items,active,now);
  const tasks=s.items.filter(r=>isActive(r)||r.enabled&&r.status==='pending').map(r=>{
   let state='排队等待';
   if(isActive(r))state=r.status==='preempting'?'收队中':'执行中';
   else if(s.paused)state='队列已暂停';
   else if(r.mode==='time'&&r.at>now)state='尚未到点';
   else if(expired(r,now))state='过期跳过';
   else if(next===r){
    if(r.preempt&&(running.length||training))state='即将抢断';
    else state=running.length||busy||training?'等待任务结束':'可立即启动';
   }
   return {id:r.id,name:r.name,state,schemeId:r.schemeId,schemeName:r.schemeName,revision:r.schemeRevision,
    snapshotAt:r===item?null:r.snapshotAt,at:r.at,mode:r.mode,preempt:r.preempt,repeat:r.repeat,missed:r.missed,expiryMs:r.expiryMs};
  });
  const details={action,paused:!!s.paused,pauseAfter:!!s.pauseAfter,resuming:!!state.paused&&!s.paused,
   clearsPauseAfter:!!state.pauseAfter&&!s.pauseAfter,tasks,running,relays,training:!!training,
   busy:busy?(typeof busy==='string'?busy:'等待其他作业结束'):'',preempt:!!next?.preempt};
  const value=JSON.stringify([this.pauseEpoch,action,id,state.items.map(r=>[r.id,r.status,r.enabled,r.snapshotAt]),details]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return {...details,approval:Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')};
 }
 preview({action,item,id}){return this.serial(async()=>{
  const s=await this.read();
  if(action==='save'){
   const old=s.items.find(r=>r.id===item.id);
   const scheme=old?.schemeId===item.schemeId&&old.cfg?{id:old.schemeId,name:old.schemeName,revision:old.schemeRevision,snapshot:{_resolvedCfg:old.cfg}}:await this.io.scheme(item.schemeId);
   const rec=this.record({...item,enabled:true},scheme);rec.id=item.id||null;
   if(old?.schemeId===item.schemeId&&old.cfg?.reservationOrdinals)rec.schemeRevision=old.schemeRevision??null;
   return this.impact(s,{action,item:rec});
  }
  return this.impact(s,{action,id});
 });}
 async verifyImpact(state,change,approval){
  if(!approval||approval!==(await this.impact(state,change)).approval)throw Error('预约队列、执行时间或运行任务已变化，请重新核对后启用');
 }
 async save(item,{approval,requireApproval=false}={}){const epoch=this.pauseEpoch;return this.serial(async()=>{
  const s=await this.read(),old=s.items.find(r=>r.id===item.id);if(old&&['running','launching','preempting'].includes(old.status))throw Error('此预约已开始执行，不能编辑');
  if(requireApproval&&item.id&&!old)throw Error('预约已删除，请刷新后重新选择');
  if(s.items.length>=500&&!old)throw Error('预约最多保留500项，请先删除旧记录');
  const reuse=old?.schemeId===item.schemeId&&old.cfg;
  const scheme=reuse?{id:old.schemeId,name:old.schemeName,revision:old.schemeRevision,snapshot:{_resolvedCfg:old.cfg}}:await this.io.scheme(item.schemeId);
  const rec=this.record(item.activate===false?{...item,enabled:false}:item,scheme);
  if(!reuse&&this.io.captureConfig)rec.cfg=await this.io.captureConfig(rec.cfg);
  if(this.io.freezeAccounts){
   if(old?.schemeId===rec.schemeId && old.cfg?.reservationOrdinals){
    rec.cfg=copy(old.cfg);rec.schemeRevision=old.schemeRevision??null;rec.snapshotAt=old.snapshotAt;rec.schemeName=old.schemeName;
   }else {
    const source=old?.schemeId===rec.schemeId && old.cfg ? old.cfg : rec.cfg;
    rec.cfg=await this.io.freezeAccounts(source);if(source===old?.cfg)rec.schemeRevision=old.schemeRevision??null;
   }
  }
  if(this.io.validateConfig)rec.cfg=await this.io.validateConfig(rec.cfg);
  if((requireApproval||approval)&&rec.enabled)await this.verifyImpact(s,{action:'save',item:{...rec,id:item.id||null}},approval);
  if(old)s.items[s.items.indexOf(old)]=rec;else s.items.push(rec);
  if(item.activate!==false&&rec.enabled){
   if(epoch===this.pauseEpoch){s.paused=false;s.pauseAfter=false;s.pauseReason='';this.pauseRequested=false;
    const rows=await this.io.fleets();for(const r of s.items){const f=rows.find(x=>x.fleet?.reservationId===(r.runId||r.id))?.fleet;if(f?.state==='stopped')r.stopAcknowledged=true;}
   }else{s.paused=true;s.pauseReason='保存过程中收到停止或暂停请求';}
  }
  await this.write(s);return {...rec,queuePaused:s.paused};
 });}
 async references(schemeId){
  const {items}=await this.read();return items.filter(r=>r.schemeId===schemeId).map(reference);
 }
 // Keep queue changes serialized with scheduling. Pass only the verified
 // queue to the storage transaction, never a caller-supplied configuration.
 async removeScheme(id, targets, remove) {
  await this.initialize();
  return this.serial(async()=>{
   if (!Array.isArray(targets)) throw Error('预约选择无效');
   if (!targets.length) return remove({});
   const state = await this.read();
   const selected = new Map(targets.map(t=>[t.id,t]));
   const rows = state.items.filter(r=>selected.has(r.id));
   if (selected.size!==targets.length || rows.length!==targets.length ||
       rows.some(r=>r.schemeId!==id || r.status!=='pending' ||
         !Object.entries(reference(r)).every(([k,v])=>selected.get(r.id)[k]===v))) {
    throw Error('预约已变更，未删除方案。请重新核对。');
   }
   state.items = state.items.filter(r=>!selected.has(r.id));
   return remove({[RESERVATION_KEY]:state});
  });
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
 async control({id,action,value,reason,approval},{requireApproval=false}={}){
  if(action==='pause'&&value){this.pauseEpoch++;this.pauseRequested=true;}
  const epoch=this.pauseEpoch;
  return this.serial(async()=>{
   const s=await this.read();
   const impactAction=action==='toggle'&&value?'toggle':action==='pause'&&!value?'resume':action==='pauseAfter'&&!value?'continue':null;
   if(impactAction&&(requireApproval||approval)){
    await this.verifyImpact(s,{action:impactAction,id},approval);
    if(epoch!==this.pauseEpoch)throw Error('已收到新的暂停请求，请重新核对队列');
   }
   if(action==='pause'){
    if(!value){if(epoch!==this.pauseEpoch)throw Error('已收到新的暂停请求');this.pauseRequested=false;}
    s.paused=!!value;s.pauseReason=value?(reason||'你已手动暂停预约队列'):'';
   }else if(action==='pauseAfter')s.pauseAfter=!!value;
   else{const index=s.items.findIndex(r=>r.id===id),r=s.items[index];if(!r)throw Error('预约不存在');if(['launching','preempting','running'].includes(r.status))throw Error('预约正在执行，请使用停止任务');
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
  for(const r of due)if(expired(r,now)){this.finish(r,'skipped','已错过允许的启动时间',now);}
  const next=nextRunnable(s.items,active,now);
  if(!next){await this.write(s);return;}
  if(this.io.validateConfig||this.io.freezeAccounts){try{
   if(this.io.freezeAccounts)next.cfg=prepareReservationAccounts(next.cfg);
   if(this.io.validateConfig)next.cfg=await this.io.validateConfig(next.cfg);
  }catch(e){this.finish(next,'failed','预约预检失败：'+e.message,now);await this.write(s);return;}}
  if(this.pauseRequested)return;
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
