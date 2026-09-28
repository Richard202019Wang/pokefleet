import tzlookup from '../vendor/tz-lookup.js';
import {computerZone,validZone,validDate,validTime,wallEpoch,partsAt,addDays} from './relay_time.js';
export function relayCoordinates(value){
 const pair=typeof value==='string'?value.trim().split(/[,，\s]+/):[value?.lat,value?.lon];
 if(pair.length!==2||pair.some(v=>v==null||v===''||!Number.isFinite(Number(v)))||Math.abs(Number(pair[0]))>90||Math.abs(Number(pair[1]))>180)throw Error('坐标请填写有效的纬度, 经度');
 return {lat:Number(pair[0]),lon:Number(pair[1])};
}
export const zoneForCoordinates=value=>{const c=relayCoordinates(value);return tzlookup(c.lat,c.lon);};
const hours=value=>{const n=Number(value);if(!Number.isFinite(n)||n<1/60||n>336)throw Error('时长需在 1 分钟到 336 小时之间');return Math.round(n*60)*60000;};
function wall(date,time,zone,edge){if(!validDate(date)||!validTime(time)||!validZone(zone))throw Error('日期、时间或时区无效');const value=wallEpoch(date,time,zone,edge);if(value==null)throw Error('所填时间处于夏令时跳过的时段，请调整');return value;}
export function normalizeSimpleRelay(raw,{now=Date.now()}={}){
 if(!raw||!Array.isArray(raw.rows)||!raw.rows.length||raw.rows.length>50)throw Error('请添加 1–50 个地点或暂停步骤');
 if(!['now','at'].includes(raw.startMode)||!['ask','earlier','order'].includes(raw.conflictPolicy??'ask'))throw Error('简易排程设置无效');
 const seen=new Set(),rows=raw.rows.map((r,i)=>{const id=String(r.id||crypto.randomUUID());if(seen.has(id))throw Error('步骤标识重复');seen.add(id);if(!['duration','local','computer','pause'].includes(r.kind))throw Error(`第 ${i+1} 行时间方式无效`);
  const value={id,kind:r.kind,name:String(r.name||'').trim().slice(0,60)};
  if(r.kind==='pause'){value.name=value.name||'暂停';value.hours=hours(r.hours)/3600000;return value;}
  if(!value.name)throw Error(`第 ${i+1} 行请填写地点名称`);value.coordinates=relayCoordinates(r.coordinates);value.timeZone=r.timeZone?.trim()||zoneForCoordinates(value.coordinates);if(!validZone(value.timeZone))throw Error(`「${value.name}」时区无效`);
  if(r.kind==='duration')value.hours=hours(r.hours)/3600000;
  else {if(!validDate(r.date)||!validTime(r.start)||!validTime(r.end)||r.endDate&&!validDate(r.endDate))throw Error(`「${value.name}」请填写完整日期和时间`);Object.assign(value,{date:r.date,start:r.start,end:r.end,endDate:r.endDate||''});}
  return value;
 });
 if(!rows.some(r=>r.kind!=='pause'))throw Error('至少需要一个运行地点');
 if(raw.startMode==='at'&&(!validDate(raw.startDate)||!validTime(raw.startTime)))throw Error('请填写电脑时间的开始日期和时间');
 const anchorAt=Number(raw.anchorAt??Math.ceil(now/60000)*60000);if(!Number.isSafeInteger(anchorAt)||Math.abs(anchorAt)>8e15)throw Error('开始时间无效');
 return {version:1,startMode:raw.startMode,startDate:raw.startDate||'',startTime:raw.startTime||'',anchorAt,conflictPolicy:raw.conflictPolicy??'ask',rows};
}
export function compileSimpleRelay(raw,{now=Date.now(),computerTimeZone=computerZone(),allowConflicts=false}={}){
 const simple=normalizeSimpleRelay(raw,{now}),anchor=simple.startMode==='at'?wall(simple.startDate,simple.startTime,computerTimeZone):simple.anchorAt;
 let cursor=anchor;const requested=simple.rows.map((row,index)=>{let startAt,endAt;
  try{if(['duration','pause'].includes(row.kind)){startAt=cursor;endAt=startAt+hours(row.hours);}else{const zone=row.kind==='computer'?computerTimeZone:row.timeZone;startAt=wall(row.date,row.start,zone);const endDate=row.endDate||addDays(row.date,row.end<=row.start?1:0);endAt=wall(endDate,row.end,zone,'end');if(endAt<=startAt)throw Error('结束时间必须晚于开始时间');}}catch(e){throw Error(`「${row.name}」${e.message}`);}
  cursor=endAt;return {row,index,startAt,endAt};
 });
 const conflicts=[];for(let i=0;i<requested.length;i++)for(let j=i+1;j<requested.length;j++){const a=requested[i],b=requested[j];if(Math.max(anchor,a.startAt,b.startAt)<Math.min(a.endAt,b.endAt))conflicts.push({first:a.row.name,second:b.row.name,startAt:Math.max(anchor,a.startAt,b.startAt),endAt:Math.min(a.endAt,b.endAt)});}
 if(conflicts.length&&simple.conflictPolicy==='ask'&&!allowConflicts)throw Error(`存在 ${conflicts.length} 处重叠，请修改时间或选择重叠优先规则后重新排程`);
 const priorities=[...requested].sort(simple.conflictPolicy==='order'?(a,b)=>a.index-b.index:(a,b)=>a.startAt-b.startAt||a.index-b.index);
 const warnings=requested.filter(r=>r.startAt<anchor).map(r=>`「${r.row.name}」早于接力开始时间的部分不运行`);
 const boundaries=[...new Set([anchor,...requested.flatMap(r=>[r.startAt,r.endAt]).filter(t=>t>anchor)])].sort((a,b)=>a-b),timeline=[];
 for(let i=0;i<boundaries.length-1;i++){const startAt=boundaries[i],endAt=boundaries[i+1],active=priorities.find(r=>r.startAt<=startAt&&r.endAt>=endAt),row=active?.row,kind=!row||row.kind==='pause'?'pause':'run',identity=row?.id||'gap';const last=timeline.at(-1);if(last&&last.identity===identity&&last.endAt===startAt)last.endAt=endAt;else timeline.push({identity,kind,name:row?.name||'空档暂停',row,startAt,endAt});}
 const slotCounts=new Map(),slots=timeline.filter(t=>t.kind==='run').map(t=>{const n=slotCounts.get(t.identity)||0;slotCounts.set(t.identity,n+1);const a=partsAt(t.startAt,t.row.timeZone),b=partsAt(t.endAt,t.row.timeZone);return {id:t.identity+'-part-'+n,name:t.name,timeZone:t.row.timeZone,mode:'once',date:`${a.year}-${a.month}-${a.day}`,endDate:`${b.year}-${b.month}-${b.day}`,start:`${a.hour}:${a.minute}`,end:`${b.hour}:${b.minute}`,fixedStartAt:t.startAt,fixedEndAt:t.endAt,weekdays:[],coordinates:t.row.coordinates,schemeId:'',progress:'continue'};});
 if(!slots.length)throw Error('开始时间之后没有可运行地点，请调整接力开始时间或活动日期');
 return {simple,slots,timeline,conflicts,warnings,computerTimeZone,requested};
}
function durationText(text){const m=text.trim().match(/^(\d+(?:\.\d+)?)\s*(小时|h|分钟|min)$/i);if(!m)throw Error('时长格式如 3小时 或 30分钟');return Number(m[1])/(m[2]==='分钟'||m[2].toLowerCase()==='min'?60:1);}
export function parseSimpleRelayText(text){
 if(String(text).length>30000)throw Error('粘贴内容过长');const lines=String(text).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(!lines.length||lines.length>50)throw Error('请粘贴 1–50 行安排');
 return lines.map((line,i)=>{try{const cells=line.split(/[|｜\t]/).map(x=>x.trim());if(cells[0]==='暂停'&&cells.length===2)return {id:crypto.randomUUID(),kind:'pause',name:'暂停',hours:durationText(cells[1])};if(cells.length<3||cells.length>4)throw Error('每行使用 地点 | 纬度,经度 | 时间');const [name,coords,time,override]=cells,coordinates=relayCoordinates(coords),timeZone=override||zoneForCoordinates(coordinates);if(!validZone(timeZone))throw Error('时区无效');
 const fixed=time.match(/^(当地|电脑)\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*[-–—~～]\s*(?:(\d{4}-\d{2}-\d{2})\s+)?(\d{2}:\d{2})$/);return fixed?{id:crypto.randomUUID(),name,coordinates,timeZone,kind:fixed[1]==='当地'?'local':'computer',date:fixed[2],start:fixed[3],endDate:fixed[4]||'',end:fixed[5]}:{id:crypto.randomUUID(),name,coordinates,timeZone,kind:'duration',hours:durationText(time)};
 }catch(e){throw Error(`第 ${i+1} 行：${e.message}`);}});
}
