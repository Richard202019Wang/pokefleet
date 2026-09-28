import {compileSimpleRelay} from './relay_simple.js';
import {computerZone,validZone,validDate,validTime,relayWindow} from './relay_time.js';
import {runReport} from './run_insights.js';
import {RELAY_RECEIPTS,relayTaskConfig,recordRelayReceipt} from './relay_runtime.js';
import {createFollowupList,updateFollowupLists,followupCategory} from './followup_lists.js';
export const RELAY_KEY='pokefleet_region_relay_v1';
export const RELAY_ALARM='pokefleet_region_relay';
const copy=structuredClone,settled=f=>!f||f.state==='done'||f.state==='stopped'&&f.teardownDone;
const pageList=c=>c.symbiosis?.enabled?c.symbiosis.pages:[{name:'当前方案',cfg:c}];
const topology=c=>JSON.stringify({outer:c.symbiosis?.enabled?c.symbiosis.loops??1:1,pages:pageList(c).map(p=>({ids:p.cfg.poolIds,loops:p.cfg.loops??1}))});
function stepOf(cfg,progress){const pages=pageList(cfg);return pages[progress.page??0];}
function nextStep(cfg,p){const pages=pageList(cfg);p.remaining=null;p.refillState=null;p.loop++;if(p.loop>=Math.max(1,pages[p.page].cfg.loops??1)){p.loop=0;p.page++;if(p.page>=pages.length){p.page=0;p.outer++;}}if(p.outer>=Math.max(1,cfg.symbiosis?.enabled?cfg.symbiosis.loops??1:1))p.complete=true;}
const freshProgress=(round=1)=>({round,outer:0,page:0,loop:0,remaining:null,processed:0,complete:false});
export function validateRelay(raw){
 let simple=null;if(raw.simple){const result=compileSimpleRelay(raw.simple);simple=result.simple;raw={...raw,slots:result.slots,timeBasis:'local'};}
 if(!String(raw.name??'').trim())throw Error('请填写接力名称');if(!raw.defaultSchemeId)throw Error('请选择默认方案');
 if(!Array.isArray(raw.slots)||!raw.slots.length||raw.slots.length>(simple?200:50))throw Error('请设置 1–50 个地区时段');
 const timeBasis=raw.timeBasis==='computer'?'computer':'local',seen=new Set();
 const slots=raw.slots.map((s,i)=>{const id=s.id||crypto.randomUUID();if(seen.has(id))throw Error('时段标识重复');seen.add(id);
  if(!String(s.name??'').trim())throw Error(`时段 ${i+1} 缺少地区名称`);
  if(!validZone(s.timeZone))throw Error(`「${s.name}」的地区时区无效，请使用城市时区`);
  if(!validTime(s.start)||!validTime(s.end))throw Error(`「${s.name}」开始／结束时间无效`);
  const mode=s.mode==='once'?'once':'weekly',weekdays=[...new Set((s.weekdays??[]).map(Number))].filter(v=>Number.isInteger(v)&&v>=0&&v<7);
  if(mode==='once'&&(!validDate(s.date)||(s.endDate&&!validDate(s.endDate))))throw Error(`「${s.name}」日期无效`);
  if(!simple&&mode==='once'&&s.endDate&&(s.endDate<s.date||s.endDate===s.date&&s.end<=s.start))throw Error(`「${s.name}」结束时间必须晚于开始时间`);
  if(mode==='weekly'&&!weekdays.length)throw Error(`「${s.name}」请至少选择一天`);
  let coordinates=null;if(s.coordinates){const {lat,lon}=s.coordinates;if(typeof lat!=='number'||!Number.isFinite(lat)||Math.abs(lat)>90||typeof lon!=='number'||!Number.isFinite(lon)||Math.abs(lon)>180)throw Error(`「${s.name}」坐标无效`);coordinates={lat,lon,name:String(s.name).trim()};}
  return {...(simple?{fixedStartAt:s.fixedStartAt,fixedEndAt:s.fixedEndAt}:{}),id,name:String(s.name).trim().slice(0,60),timeZone:s.timeZone,start:s.start,end:s.end,mode,weekdays,date:mode==='once'?s.date:'',endDate:mode==='once'?s.endDate||'':'',coordinates,schemeId:s.schemeId||'',progress:s.progress==='new'?'new':'continue'};
 });
 const stopBeforeMs=Number(raw.stopBeforeMs??0);if(!Number.isFinite(stopBeforeMs)||stopBeforeMs<0||stopBeforeMs>86400000)throw Error('停止开新批次的提前时间需在 0–1440 分钟');
 return {...(simple?{simple}:{}),id:raw.id||crypto.randomUUID(),name:raw.name.trim().slice(0,100),groupId:raw.groupId||'default',timeBasis,defaultSchemeId:raw.defaultSchemeId,slots,stopBeforeMs,afterComplete:raw.afterComplete==='repeat'?'repeat':'wait',resumeAfterReservation:raw.resumeAfterReservation===true};
}
export function createRegionRelay(io){
 let chain=Promise.resolve(),epoch=0,working=false;
 const serial=fn=>{const p=chain.catch(()=>{}).then(async()=>{working=true;try{return await fn();}finally{working=false;}});chain=p;return p;};
 const read=async()=>copy((await io.storage.get(RELAY_KEY))[RELAY_KEY]??[]);
 const write=async rows=>{await io.storage.set({[RELAY_KEY]:rows});if(rows.some(p=>p.enabled||p.active))await io.wake?.(5000);};
 const byId=(rows,id)=>{const p=rows.find(p=>p.id===id);if(!p)throw Error('接力方案不存在');return p;};
 async function list(){const rows=await read(),now=io.now?.()??Date.now();return rows.map(({configs,...p})=>({...p,schemeName:configs?.[p.defaultSchemeId]?.name,accountCount:configs?new Set(pageList(configs[p.defaultSchemeId].cfg).flatMap(p=>p.cfg.poolIds)).size:0,clock:relayWindow(p,now,io.zone?.()??computerZone())}));}
 async function save(raw){return serial(async()=>{const rows=await read(),p=validateRelay(raw),old=rows.find(v=>v.id===p.id);if(old?.enabled||old?.active)throw Error('请先停止接力并等待收队后编辑');if(!old&&rows.length>=20)throw Error('最多保存 20 个接力方案');
  const configs={};for(const id of new Set([p.defaultSchemeId,...p.slots.map(s=>s.schemeId).filter(Boolean)])){const s=await io.scheme(id);if(!s?.snapshot?._resolvedCfg||s.cfgError)throw Error('所选方案不可执行，请在方案库重新保存');configs[id]={name:s.name,cfg:await io.resolve(copy(s.snapshot._resolvedCfg))};}
  let base=configs[p.defaultSchemeId].cfg;for(const slot of p.slots){const c=configs[slot.schemeId||p.defaultSchemeId].cfg;if(slot.progress==='continue'&&topology(c)!==topology(base))throw Error(`「${slot.name}」账号范围／页数／轮数与上一段不同，请选“新开一轮”或统一方案范围`);base=c;}
  const value={...p,configs,enabled:false,status:'off',message:'已保存，尚未启用',progress:freshProgress(),history:[],createdAt:old?.createdAt??Date.now(),updatedAt:Date.now()};if(old)rows[rows.indexOf(old)]=value;else rows.unshift(value);await write(rows);return {id:p.id};
 });}
 async function control({id,action,reset=false}){
  if(action==='stop')return pause({id,reason:'已手动停止，需手动继续',stop:true});
  return serial(async()=>{const rows=await read(),p=byId(rows,id);if(p.active)await consume(p);if(action==='delete'){if(p.enabled||p.active)throw Error('请先停止并完成收队');rows.splice(rows.indexOf(p),1);}
   else if(action==='start'){await io.allow();if(rows.some(x=>x.id!==id&&(x.enabled||x.active)))throw Error('已有地区接力启用，请先停止它');if(p.active)throw Error('当前接力仍在收尾，请等待');if(reset){p.progress=freshProgress((p.progress?.round??0)+1);p.lastWindow=null;p.currentSchemeId=null;}p.enabled=true;p.status='waiting';p.message='等待有效地区时段';p.pausedBy=null;}
   else throw Error('未知接力操作');await write(rows);return list();
  });
 }
 async function pause({id,groupId,reason='已暂停地区接力',stop=false,preempt=false}={}){epoch++;const pending=working;const result=serial(async()=>{const rows=await read();for(const p of rows){if(id&&p.id!==id||groupId&&p.groupId!==groupId)continue;if(!p.enabled&&!p.active)continue;p.enabled=!!(preempt&&p.resumeAfterReservation&&p.enabled);p.status=p.enabled?'reservation':'paused';p.pausedBy=preempt?'reservation':'manual';p.message=reason;}await write(rows);
  if(stop)for(const p of rows)if(p.active&&(!id||p.id===id)&&(!groupId||p.groupId===groupId))await io.stop(p.groupId);return {paused:true};
 });if(pending){void result.catch(()=>{});return {paused:true,pending:true};}return result;}
 async function consume(p){if(!p.active)return false;const receipt=((await io.storage.get(RELAY_RECEIPTS))[RELAY_RECEIPTS]??[]).find(r=>r.token===p.active.token);
  if(!receipt){const f=await io.fleet(p.groupId).catch(()=>null);if(f?.relay?.token!==p.active.token){p.enabled=false;p.status='review';p.message='运行记录已被替换或启动结果不明，进度保留，请核对后继续';p.active=null;return true;}if(settled(f)){await recordRelayReceipt(io.storage,f,runReport(f));return consume(p);}if(f.state==='error'){p.status='review';p.message='当前轮换异常：'+f.message;}else if(f.state==='stopped'&&!f.teardownDone){p.status='finishing';p.message='等待当前账号完成收队确认';}else if((io.now?.()??Date.now())>=f.relay.endAt){p.status='finishing';p.message='时段已结束，正在按原保护规则收尾';}else {p.status='running';p.message='正在运行「'+p.active.name+'」';}return true;}
  const attempted=p.active.ids.filter(id=>!receipt.remaining.includes(id));p.progress.processed+=attempted.length;p.progress.remaining=receipt.remaining;p.progress.refillState=receipt.refillState??null;
  if(!receipt.remaining.length)nextStep(p.configs[p.active.schemeId].cfg,p.progress);
  const unfinished=receipt.report.rows.filter(r=>attempted.includes(r.cid)&&['unfinished','unknown'].includes(followupCategory(r)));
  if(unfinished.length)await updateFollowupLists(io.storage,lists=>{if(lists.some(l=>l.sourceRunId===receipt.runId))return;lists.unshift(createFollowupList({...receipt.report,rows:unfinished},{name:p.name+' · '+p.active.name+' · 未完成',groupId:p.groupId,plan:receipt.plan,categories:['unfinished','unknown']},io.now?.()??Date.now()));});
  p.history.unshift({at:Date.now(),name:p.active.name,runId:receipt.runId,processed:attempted.length,unfinished:new Set(unfinished.map(r=>r.cid)).size,remaining:receipt.remaining.length,reason:receipt.hold?'时段收尾':receipt.state==='done'?'本页完成':'已停止'});p.history=p.history.slice(0,50);
  if(receipt.state==='stopped'&&!receipt.hold&&!receipt.preempted&&p.pausedBy!=='reservation'){p.enabled=false;p.status='paused';p.message='轮换已手动停止，接力不会自动重启';}
  p.active=null;return true;
 }
 async function tick(){return serial(async()=>{const rows=await read(),now=io.now?.()??Date.now(),startEpoch=epoch;
  let allowed=true;try{await io.allow();}catch{allowed=false;}
  for(const p of rows){if(p.active)await consume(p);if(p.active||!p.enabled||!allowed)continue;
   const clock=relayWindow(p,now,io.zone?.()??computerZone()),w=clock.current;
   if(!w||now>=w.admitUntil){p.status='waiting';p.message=clock.next?'空白／收尾预留时段，等待下一段':'当前没有可运行时段，保持等待';continue;}
   if(await io.reservationBusy()){p.status='reservation';p.message='等待预约执行及收队';continue;}
   if(await io.busy(p.groupId)){p.status='waiting';p.message='等待当前任务或作业收队';continue;}
   const newWindow=!(p.seenWindows??[]).includes(w.key),schemeId=w.slot.schemeId||p.defaultSchemeId,cfg=p.configs[schemeId].cfg;
   if(newWindow&&w.slot.progress==='new')p.progress=freshProgress((p.progress?.round??0)+1);
   if(p.progress.complete){if(p.afterComplete==='repeat')p.progress=freshProgress(p.progress.round+1);else{p.status='waiting';p.message='本轮账号已处理完，等待“新开一轮”时段或手动重开';continue;}}
   if(p.currentSchemeId&&topology(cfg)!==topology(p.configs[p.currentSchemeId].cfg)&&!(newWindow&&w.slot.progress==='new')){p.enabled=false;p.status='review';p.message='当前方案范围与已保存进度不同，请新开一轮';continue;}
   const page=stepOf(cfg,p.progress),ids=p.progress.remaining??copy(page.cfg.poolIds);if(!ids.length){nextStep(cfg,p.progress);continue;}
   const token=crypto.randomUUID(),runCfg=relayTaskConfig({...page.cfg,poolIds:ids,relayCoordinates:w.slot.coordinates});
   runCfg._relay={planId:p.id,token,name:p.name,region:w.name,pageName:page.name,endAt:w.endAt,admitUntil:w.admitUntil,refillState:p.progress.refillState??null};
   p.lastWindow=w.key;p.seenWindows=[...new Set([...(p.seenWindows??[]),w.key])].slice(-500);p.currentSchemeId=schemeId;p.active={token,ids,schemeId,name:w.name,startedAt:now,endAt:w.endAt};p.status='starting';p.message='正在启动「'+w.name+'」';await write(rows);
   if(startEpoch!==epoch){p.active=null;p.enabled=false;p.status='paused';p.message='启动前已收到停止请求';await write(rows);return;}
   try{const started=await io.start(p.groupId,runCfg);p.active.runId=started.fleetId;p.status='running';}
   catch(e){const f=await io.fleet(p.groupId).catch(()=>null);if(f?.relay?.token===token)p.active.runId=f.id;else p.active=null;p.enabled=false;p.status='review';p.message='启动失败，进度已保留：'+e.message;}
   if(startEpoch!==epoch){p.enabled=false;p.status='paused';p.message='启动期间收到停止请求';if(p.active)await io.stop(p.groupId);}
  }
  if(JSON.stringify(rows)!==JSON.stringify(await read()))await write(rows);else if(rows.some(p=>p.enabled||p.active))await io.wake?.(5000);
 });}
 async function recover(){const rows=await read();if(rows.some(p=>p.enabled||p.active))await io.wake?.(1000);}
 return {list,save,control,pause,tick,recover,inFlight:()=>working};
}
