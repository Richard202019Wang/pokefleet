// One durable journal per LPM. The Fleet lease, stop, watchdog and reservation
// preemption remain the owners of the run. Only this coordinator writes the journal.
export const INVENTORY_RUN_KEY = 'warehouse-full-run-v1';
export const captureRankKey = id => 'warehouse-rank:'+id;
const OFFLINE = new Set(['offline','disconnected']);
const READY = new Set(['online','active','running','ready','ok']);
const OPEN_WAIT = 25000, MAX_ATTEMPTS = 3;
export const confirmedInventorySession = job =>
  job?.stage==='read'||job?.stage==='close'||(job?.stage==='opening'&&job.openAccepted===true);
export const unconfirmedInventoryResult = () => ({kind:'occupied',reason:'已有在线会话，但本批上号回执未确认；已保留，释放后可重试'});
const numberIds = obj => Object.keys(obj).map(Number);
const message = e => String(e?.message ?? e).slice(0,320);
export const rateLimited = e => e?.isRateLimited || e?.status===429 || e?.code==='RATE_LIMITED';
const transient = e => rateLimited(e) || e?.transport || e?.captureRetry || e?.noSession ||
  e?.name==='TimeoutError' || e?.status===408 || e?.status===0 || e?.status>=500 || e?.upstreamBusy;

export function newInventoryRun(id,targets,requested,rangeCount,now=Date.now()){
  return {id,targets:[...targets],rangeCount,requested,startedAt:now,updatedAt:now,state:'running',
    cursor:0,active:{},results:{},limit:0,throttleUntil:0,adaptive:null,recoverAt:0,reason:'',rankReady:false};
}

// Earlier journals stored temporary occupancy as an ordinary skip.
const occupied = result => result?.kind === 'occupied' ||
  (result?.kind === 'skipped' && result.reason === '已有其他会话');

export function inventoryProgress(run,{offset=0,details=false}={}){
  if(!run)return null;
  const rows=Object.values(run.results),jobs=Object.values(run.active);
  const saved=rows.filter(r=>r==='saved').length,failed=rows.filter(r=>r?.kind==='failed').length,skipped=rows.length-saved-failed;
  const unresolved=jobs.filter(j=>!run.results[j.cid]);
  const busy = rows.filter(occupied).length;
  const errors=details?Object.entries(run.results).filter(([,r])=>r?.kind==='failed'||occupied(r)):null;
  const start=Math.max(0,Math.min(Math.floor(Math.max(0,failed+busy-1)/25)*25,Number(offset)||0));
  return {id:run.id,state:run.state,startedAt:run.startedAt,updatedAt:run.updatedAt,requested:run.requested,limit:run.limit,
    total:run.targets.length,excluded:Math.max(0,run.rangeCount-run.targets.length),saved,failed,skipped,occupied:busy,retryable:run.targets.length-saved-skipped+busy,
    active:unresolved.length,pending:run.targets.length-rows.length-unresolved.length,
    opening:jobs.filter(j=>j.stage==='opening'||j.stage==='login').length,
    reading:jobs.filter(j=>j.stage==='read'&&j.reading).length,closing:jobs.filter(j=>j.stage==='close').length,
    reason:run.reason,throttleUntil:run.throttleUntil,rankReady:run.rankReady,offset:start,
    ...(errors?{failures:errors.slice(start,start+25).map(([cid,r])=>({cid:Number(cid),reason:r.reason}))}:{})};
}

// Shared status snapshot covers all slots. Never infer free capacity from a
// rejected request, a missing session array, or an unknown subscription limit.
export function inventoryCapacity(run,status,protectedIds,groupLimit=Infinity){
  const max=Number(status?.max_sessions);
  if(!Number.isSafeInteger(max)||max<1||!Array.isArray(status.sessions))
    throw Object.assign(Error('LPM 未返回有效的会话列表或上限'),{recoveryTemporary:true});
  const live=new Map();
  for(const s of status.sessions){
    const id=Number(s.credential_id);
    if(!Number.isSafeInteger(id)||id<1)throw Object.assign(Error('LPM 会话缺少账号编号'),{recoveryTemporary:true});
    if(!OFFLINE.has(String(s.status).toLowerCase()))live.set(id,s);
  }
  const external=new Set(protectedIds);
  for(const id of live.keys())if(!run.active[id]||run.active[id].stage==='login')external.add(id);
  const allowed=Math.max(0,Math.min(max-external.size,groupLimit,run.requested??Infinity));
  return {live,allowed};
}

export function remainingInventoryIds(run){
  return run.targets.filter(id=>run.results[id]!=='saved'&&(run.results[id]?.kind!=='skipped'||occupied(run.results[id])));
}

export async function restoreCommittedReads(run,wasSaved){
  await Promise.all(Object.values(run.active).filter(job=>!run.results[job.cid]).map(async job=>{
    if(await wasSaved(job.cid,run.id)){
      run.results[job.cid]='saved';job.stage='close';job.next=0;job.reading=false;
    }else job.reading=false;
  }));
}

// A slice keeps fast lanes moving while another CID is waiting for LPM.
// Before yielding back to Fleet, join every request so stop/cleanup cannot
// race a late activation. Mid-slice ownership is persisted BEFORE each POST.
export async function runInventorySlice(run,io){
  const {now,sleep,check,signal}=io, end=now()+(io.sliceMs??60000);
  const pending=new Map(),settled=[],unsent=new Set();
  let deferredError=null;
  function launch(job,op,work){
    const p=Promise.resolve().then(()=>{check();return work();}).then(
      ()=>settled.push({cid:job.cid,op}),
      error=>settled.push({cid:job.cid,op,error})
    );
    pending.set(job.cid,p);
  }
  const fail=(job,reason)=>{run.results[job.cid]={kind:'failed',reason};job.stage='close';job.next=0;};
  function onRate(error){
    const time=now();
    if(time>=run.throttleUntil){
      run.adaptive=Math.max(1,Math.floor((run.adaptive??Math.max(1,run.limit))/2));
      run.throttleUntil=time+Math.max(Number(error.retryAfterMs)||0,Math.min(30000,2000*2**Math.min(4,run.rateRounds??0)));
      run.rateRounds=(run.rateRounds??0)+1;run.recoverAt=run.throttleUntil+4000;
    }
  }
  function handleSettled(){
    for(const {cid,op,error} of settled.splice(0)){
      pending.delete(cid);
      const job=run.active[cid];if(!job)continue;
      if(op==='read')job.reading=false;
      if(!error){
        if(op==='open')job.openAccepted=true;
        if(op==='read'){run.results[cid]='saved';job.stage='close';job.next=0;}
        if(op==='close')job.next=now()+1500;
        continue;
      }
      const definiteRejection=Number(error.status)>=400&&Number(error.status)<500&&Number(error.status)!==408;
      if(op==='open'&&(error.inventoryNotSent||definiteRejection||rateLimited(error))){
        job.stage='login';job.next=0;
      }
      if(signal.aborted)continue;
      if(io.isAuth(error)){deferredError=error;continue;}
      if(rateLimited(error))onRate(error);
      const reason=message(error);
      if(op==='open'){
        job.reason=reason;
        // An ambiguous POST might still bring this account online. Observe
        // its CID first. A definite throttle/rejection needs no long wait.
        if(rateLimited(error)){job.stage='login';job.next=run.throttleUntil;}
        else if(definiteRejection||error.inventoryNotSent){
          // The server definitively rejected this activation. If a session
          // subsequently appears for this CID, it does not belong to this job.
          run.results[cid]={kind:'failed',reason:'上号失败：'+reason};
          delete run.active[cid];
        }else if(transient(error))job.waitUntil=now()+OPEN_WAIT;
      }else if(op==='read'){
        if(transient(error)&&job.reads<MAX_ATTEMPTS){
          job.next=Math.max(now()+800*job.reads,run.throttleUntil);
          job.reason='读取重试：'+reason;
        }else fail(job,'采集失败：'+reason);
      }else{
        job.reason='下线待确认：'+reason;
        job.next=now()+Math.min(15000,1000*job.closes);
      }
    }
  }
  async function persist(){
    run.updatedAt=now();await io.save(run);
    io.progress?.(inventoryProgress(run));
  }
  try{
    // Only active, unfinished reads can fall into the narrow window between
    // the snapshot transaction and the next journal checkpoint.
    await restoreCommittedReads(run,io.wasSaved);
    let nextCheckpoint=now()+30000;
    do{
      check();handleSettled();if(deferredError)throw deferredError;
      if(io.checkpoint&&now()>=nextCheckpoint){
        await io.checkpoint(run);check();nextCheckpoint=now()+30000;
      }
      const [status,protectedIds]=await Promise.all([io.sessions(),io.protectedIds()]);
      check();handleSettled();if(deferredError)throw deferredError;
      const {live,allowed}=inventoryCapacity(run,status,protectedIds,io.groupLimit);
      let time=now();
      if(run.adaptive!=null&&time>=run.recoverAt&&time>=run.throttleUntil){
        run.adaptive=Math.max(1,Math.ceil(run.adaptive*1.5));
        run.recoverAt=time+4000;
        if(run.adaptive>=allowed){run.adaptive=null;run.rateRounds=0;}
      }
      run.limit=Math.min(allowed,run.adaptive??Infinity);
      run.reason=time<run.throttleUntil?'LPM 限流，正在退避':!allowed?'等待可用会话名额':io.paused()?'已暂停上新号':'';
      const opens=[],reads=[],closes=[],stuck=[];
      for(const job of Object.values(run.active)){
        const id=job.cid;if(pending.has(id))continue;
        const session=live.get(id),online=READY.has(String(session?.status).toLowerCase());
        if(protectedIds.has(id)){
          run.results[id]??={kind:'skipped',reason:'已设为保留账号'};delete run.active[id];continue;
        }
        if(job.stage==='login'&&session){
          run.results[id]={kind:'occupied',reason:'已被其他会话占用，释放后可重试'};
          delete run.active[id];continue;
        }
        if(job.stage==='opening'){
          if(session&&!confirmedInventorySession(job)){
            run.results[id]=unconfirmedInventoryResult();delete run.active[id];continue;
          }
          if(online){job.stage='read';job.next=0;}
          else if(time>=job.waitUntil){
            if(!session&&job.opens<MAX_ATTEMPTS)job.stage='login';
            else fail(job,'上号未确认：'+(job.reason||'等待上线超时'));
          }
        }
        if(job.stage==='read'&&!online){
          if(!session&&job.opens<MAX_ATTEMPTS)job.stage='login';
          else fail(job,'读取前会话离线或不可用');
        }
        if(job.stage==='close'){
          if(!session){delete run.active[id];continue;}
          if(job.next<=time){
            if(job.closes>=MAX_ATTEMPTS){
              run.reason='CID '+id+' 下线仍待确认，其他空位继续采集';
              stuck.push(id);continue;
            }
            closes.push(job);
          }
        }else if(time>=run.throttleUntil&&job.next<=time&&pending.size+reads.length+opens.length<Math.max(1,run.limit)){
          if(job.stage==='login'&&!io.paused()&&run.limit>0)opens.push(job);
          if(job.stage==='read')reads.push(job);
        }
      }
      if(time>=run.throttleUntil&&!io.paused()){
        let free=Math.max(0,run.limit-numberIds(run.active).length);
        while(run.cursor<run.targets.length){
          const id=run.targets[run.cursor];
          if(run.results[id]||run.active[id]){run.cursor++;continue;}
          if(protectedIds.has(id)||live.has(id)){
            run.results[id]=protectedIds.has(id)?{kind:'skipped',reason:'保留账号'}:
              {kind:'occupied',reason:'已被其他会话占用，释放后可重试'};
            run.cursor++;continue;
          }
          if(!free)break;
          run.cursor++;
          const job={cid:id,stage:'login',opens:0,reads:0,closes:0,next:0};
          run.active[id]=job;opens.push(job);free--;
        }
      }
      for(const j of opens){unsent.add(j);j.stage='opening';j.openAccepted=false;j.opens++;j.waitUntil=time+OPEN_WAIT;}
      for(const j of closes){j.closes++;j.next=time+Math.min(15000,1000*j.closes);}
      for(const j of reads){j.reads++;j.reading=true;}
      await persist();check();
      for(const j of opens)launch(j,'open',()=>{unsent.delete(j);return io.activate(j.cid);});
      for(const j of closes)launch(j,'close',()=>io.deactivate(j.cid));
      for(const j of reads){
        launch(j,'read',()=>io.capture(j.cid,run.id,signal));
      }
      if(run.cursor===run.targets.length&&!Object.keys(run.active).length)return {done:true};
      if(!pending.size&&!Object.keys(run.active).length&&(!run.limit||io.paused()||time<run.throttleUntil))return {wait:3000};
      if(stuck.length&&!pending.size&&Object.keys(run.active).length===stuck.length)return {cleanup:stuck};
      await sleep(io.pollMs??1000);
    }while(now()<end);
    return {wait:0};
  }finally{
    await Promise.allSettled([...pending.values()]);handleSettled();
    for(const job of unsent){job.stage='login';job.opens--;job.next=0;}
    await persist();
  }
}
