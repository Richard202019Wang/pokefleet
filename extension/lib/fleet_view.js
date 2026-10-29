// A read-only projection. UI state never controls execution or task ownership.
const end = new Set(['completed','complete','done','success','succeeded','stopped','failed','error','cancelled','canceled']);
export function taskProgressText(t) {
  const message=String(t.progress?.message??t.error??'');
  if((t.type??t.task_type)!=='trick_or_treat')return message;
  if(['failed','error','cancelled','canceled'].includes(String(t.status).toLowerCase()))return String(t.error||message||t.status);
  const d=t.progress?.details;
  const counts=d&&Number.isFinite(d.taps)&&Number.isFinite(d.target)?`Trick or Treat · ${d.taps} / ${d.target} 次点击`:message;
  return String(t.status).toLowerCase()==='stopping'?`正在停止 · ${counts}`:counts;
}
export function captureFleetTasks(fleet,tasks,now=Date.now()) {
  const members=new Set(fleet.batch.ids.map(Number));
  return {...fleet,batch:{...fleet.batch,taskSnapshotAt:now,taskSnapshot:tasks.filter(t=>members.has(Number(t.credential_id)))
    .map(t=>({id:String(t.id),cid:Number(t.credential_id),type:t.type??t.task_type,status:String(t.status??'').toLowerCase(),
      startedAt:Date.parse(t.started_at)||0,reason:taskProgressText(t).slice(0,500)}))}};
}

export function projectFleetAccounts(fleet,now=Date.now()) {
  const b=fleet.batch,terminal=['done','stopped','error'].includes(fleet.state);
  const battle=new Map((b.battleMonitor?.summary?.rows??[]).map(r=>[Number(r.cid),r]));
  const observed=b.cleanupSnapshot??b.sessionSnapshot,online=new Set((observed?.ids??b.activated??[]).map(Number));
  const rows=b.ids.map(id=>{
    const cid=Number(id),base={cid,online:online.has(cid),state:'waiting',reason:'等待本批上号',checkedAt:b.taskSnapshotAt??null};
    if(terminal||fleet.phase==='gap'){
      const confirmed=fleet.teardownDone===true||!!b.cleanupSnapshot;
      const stillOnline=confirmed&&fleet.teardownDone!==true&&online.has(cid);
      return {...base,online:confirmed?stillOnline:null,state:confirmed?(stillOnline?'error':'offline'):'unknown',reason:confirmed?(stillOnline?'收队后仍在线，等待清理':'收队已确认'):fleet.message||'等待清场确认',checkedAt:b.cleanupSnapshot?.at??null};
    }
    if(fleet.maintenanceHalt||fleet.authHalt)return {...base,online:null,state:'recovering',reason:fleet.message||'等待服务恢复'};
    if(fleet.sessionRecovery)return {...base,state:online.has(cid)?'online':'recovering',reason:online.has(cid)?'已在线，等待本组恢复':'等待 LPM 恢复上线'};
    if(fleet.phase==='teardown')return {...base,state:'stopping',reason:'正在停任务、解编队并确认下线'};
    if(!online.has(cid))return {...base,state:fleet.phase==='connect'?'connecting':'unknown',reason:fleet.phase==='connect'?'正在排队上号':'本次未确认在线'};
    if(['connect','await_window','onboard','candy','tether','dispatch'].includes(fleet.phase)) {
      const names={connect:['online','已确认上线'],await_window:['online','等待执行时段'],onboard:['initializing','正在初始化账号'],candy:['active','正在处理糖果'],tether:['forming','正在建立编队'],dispatch:['dispatching','正在按方案派发任务']};
      const [state,reason]=names[fleet.phase];return {...base,state,reason};
    }
    const br=battle.get(cid);
    if(br)return {...base,state:['battle','catching'].includes(br.activity)?br.activity:br.state,reason:br.reason,countProgress:br.countProgress,checkedAt:b.battleMonitor?.summary?.lastSuccessAt??b.taskSnapshotAt};
    const tasks=(b.taskSnapshot??[]).filter(t=>t.cid===cid&&(Number(b.taskOwners?.[t.id])===cid||b.stampBoundary&&!b.stampBoundary.baselineIds.includes(t.id)&&t.startedAt>=b.stampBoundary.startedAt-1000));
    const otherActive=tasks.find(t=>t.type!=='stamp_rally'&&!end.has(t.status));
    if(otherActive&&now-(b.taskSnapshotAt??0)<=90000)return {...base,state:otherActive.status==='stopping'?'stopping':'active',reason:otherActive.reason||`${otherActive.type} 进行中`};
    const sr=b.stampRows?.[cid];
    if(sr){const stale=sr.checkedAt&&now-sr.checkedAt>90000;return {...base,...sr,online:base.online,state:stale?'unknown':sr.state,reason:stale?'读取已过期 · 上次：'+sr.reason:sr.reason};}
    if((b.stampDone??[]).map(Number).includes(cid)||(b.stampNoWork??[]).some(k=>k===`${cid}:stamp_rally`))return {...base,state:'done',reason:'集章已处理或确认无需集章'};
    if(tasks.length){
      if(now-(b.taskSnapshotAt??0)>90000)return {...base,state:'unknown',reason:'状态已过期，等待新一轮读取'};
      const active=tasks.find(t=>!end.has(t.status));
      if(active)return {...base,state:'active',reason:active.reason||`${active.type} 进行中`};
      const failed=tasks.find(t=>['failed','error','cancelled','canceled'].includes(t.status));
      return {...base,state:failed?'error':'done',reason:failed?.reason||'本批任务已结束'};
    }
    return {...base,state:b.tethered.map(Number).includes(cid)?'following':'unknown',reason:b.tethered.map(Number).includes(cid)?'已编队跟随；等待该账号的任务进度':'等待本批任务状态'};
  });
  return {rows,checkedAt:b.taskSnapshotAt??fleet.sessionCheckedAt??null,onlineCount:rows.filter(r=>r.online===true).length};
}
