import {compileSimpleRelay} from './relay_simple.js';
// Wall times are interpreted in either each region's IANA zone or the current
// computer zone. Epoch deadlines are frozen only for an already running slot.
const formatters=new Map();
export const computerZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
export function validZone(zone){try{new Intl.DateTimeFormat('en-US',{timeZone:zone}).format();return true;}catch{return false;}}
export function partsAt(at,zone){let f=formatters.get(zone);if(!f){f=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});formatters.set(zone,f);}return Object.fromEntries(f.formatToParts(at).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));}
const dayString=p=>`${p.year}-${p.month}-${p.day}`;
export const addDays=(date,n)=>new Date(Date.parse(date+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
export const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s??'')&&Number.isFinite(Date.parse(s+'T12:00:00Z'))&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
export const validTime=s=>/^([01]\d|2[0-3]):[0-5]\d$/.test(s??'');
export function wallEpoch(date,time,zone,edge='start'){
 const naive=Date.parse(date+'T'+time+':00Z'),offsets=new Set();
 for(const delta of [-36,-12,0,12,36]){const at=naive+delta*3600000,p=partsAt(at,zone);offsets.add(Date.parse(dayString(p)+'T'+p.hour+':'+p.minute+':'+p.second+'Z')-at);}
 const hits=[...offsets].map(o=>naive-o).filter(at=>{const p=partsAt(at,zone);return dayString(p)===date&&`${p.hour}:${p.minute}`===time;}).sort((a,b)=>a-b);
 // A missing spring-forward wall time is rejected rather than silently shifted.
 return hits.length?(edge==='end'?hits.at(-1):hits[0]):null;
}
export function occurrences(plan,now=Date.now(),localZone=computerZone()){
 const out=[],warnings=[];let slots=plan.slots;
 if(plan.simple){try{slots=compileSimpleRelay(plan.simple,{now,computerTimeZone:localZone}).slots;}catch(e){return {windows:[],warnings:['简易时间表需检查：'+e.message]};}}
 for(const [priority,slot] of slots.entries()){
  if(plan.simple){if(slot.fixedEndAt>now)out.push({key:slot.id+':'+slot.fixedStartAt,slotId:slot.id,name:slot.name,startAt:slot.fixedStartAt,endAt:slot.fixedEndAt,zone:slot.timeZone,priority,slot});continue;}
  const zone=plan.timeBasis==='computer'?localZone:slot.timeZone;
  const today=dayString(partsAt(now,zone));
  const dates=slot.mode==='once'?[slot.date]:Array.from({length:10},(_,i)=>addDays(today,i-1)).filter(d=>slot.weekdays.includes(new Date(d+'T12:00:00Z').getUTCDay()));
  for(const date of dates){const endDate=slot.mode==='once'&&slot.endDate?slot.endDate:addDays(date,slot.end<=slot.start?1:0);
   const startAt=wallEpoch(date,slot.start,zone),endAt=wallEpoch(endDate,slot.end,zone,'end');
   if(startAt==null||endAt==null){warnings.push(`${slot.name} ${date}：夏令时跳过了所填时间，本时段不执行`);continue;}
   if(endAt<=now||endAt<=startAt)continue;
   out.push({key:slot.id+':'+date,slotId:slot.id,name:slot.name,startAt,endAt,zone,priority,slot});
  }
 }
 out.sort((a,b)=>a.startAt-b.startAt||a.priority-b.priority);
 return {windows:out,warnings};
}
export function relayWindow(plan,now=Date.now(),localZone=computerZone()){
 const {windows,warnings}=occurrences(plan,now,localZone);
 const current=windows.filter(w=>w.startAt<=now&&now<w.endAt).sort((a,b)=>a.priority-b.priority)[0]??null;
 if(current){const earlier=windows.filter(w=>w.priority<current.priority&&w.startAt>now&&w.startAt<current.endAt);current.endAt=Math.min(current.endAt,...earlier.map(w=>w.startAt));current.admitUntil=Math.max(current.startAt,current.endAt-(plan.stopBeforeMs??0));}
 const next=windows.find(w=>w.startAt>now)??null;
 return {current,next,windows,warnings,computerZone:localZone};
}
