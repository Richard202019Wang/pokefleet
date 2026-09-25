import {mapConcurrent} from './util.js';
// Each account's stops are sequential. By-point mode also places a barrier
// between points. Checkpoints may finish out of order, so store exact indices.
export async function runCoordinateStops({stops,concurrency=1,byPoint=false,completed=[],run,checkpoint=async()=>{},check=()=>{}}){
 const done=new Set(completed);let chain=Promise.resolve(),fatal=null;
 const one=async index=>{if(done.has(index))return;check();if(fatal)throw fatal;try{await run(stops[index],index);check();const task=chain.then(async()=>{done.add(index);await checkpoint([...done].sort((a,b)=>a-b));});chain=task.catch(()=>{});await task;}catch(e){fatal=e;throw e;}};
 const batch=async groups=>{const result=await mapConcurrent(groups,concurrency,async indices=>{for(const i of indices)await one(i);});const error=result.find(r=>!r.ok);if(error)throw error.error;};
 if(concurrency===1){for(let i=0;i<stops.length;i++)await one(i);}
 else if(byPoint){for(const pi of [...new Set(stops.map(s=>s.pi))])await batch(stops.map((s,i)=>s.pi===pi?[i]:null).filter(Boolean));}
 else {const groups=new Map();stops.forEach((s,i)=>{if(!groups.has(s.id))groups.set(s.id,[]);groups.get(s.id).push(i);});await batch([...groups.values()]);}
 return [...done];
}
