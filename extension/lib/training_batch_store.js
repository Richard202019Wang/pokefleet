// A debit intent, its account record, the batch state and owned sessions commit
// in the same storage.set (one SQLite transaction in Desktop).
const arrayFields = ['rows','accountResults','goalReports','smartDiagnostics','accountIssues'];
const mapFields = ['completed','attempted','smartAccounts','accountIssues'];
const baseKey = (key,id) => key + ':' + encodeURIComponent(id);
const scopeKey = (key,id) => baseKey(key,id) + ':scope';
const equal = (a,b) => {
  if (a===b) return true;
  if (!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false;
  const names=Object.keys(a);
  return names.length===Object.keys(b).length && names.every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));
};

async function readPieces(storage,names){
  const result={};
  for(let i=0;i<names.length;i+=64){
    const group=names.slice(i,i+64);
    Object.assign(result,await storage.get(group));
    // String-only storage implementations (including older adapters).
    if(!group.some(k=>Object.hasOwn(result,k))){
      for(const row of await Promise.all(group.map(k=>storage.get(k))))Object.assign(result,row);
    }
    for(const k of group)if(result[k]==null)throw Error('培养断点缺少记录：'+k+'。已停止派发以保留现有操作。');
  }
  return result;
}

export async function trainingBatchAccountIds(storage,key,header){
  if(!header?.shardedTraining)return header?.parallel?.accountIds??header?.selection?.accountIds??[];
  const k=scopeKey(key,header.id),scope=(await readPieces(storage,[k]))[k];
  return scope.accountIds;
}

// Overview only needs lane cursors, not stored Pokémon, results or debit history.
export async function trainingOverviewHeader(storage,key,header){
  if(!header?.shardedTraining)return header;
  const prefix=baseKey(key,header.id);
  const laneKeys=Array.from({length:header.shardLaneCount},(_,i)=>prefix+':lane:'+i);
  const data=await readPieces(storage,[scopeKey(key,header.id),...laneKeys]);
  return {...header,parallel:{...header.parallel,accountIds:data[scopeKey(key,header.id)].accountIds,lanes:laneKeys.map(k=>data[k].lane)}};
}

function splitLane(lane,jobKey){
  const job=lane.values[jobKey];
  if(!job)return {lane,records:new Map(),arrays:[],maps:[]};
  const compact={...job},records=new Map(),arrays=[],maps=[];
  function account(cid){
    cid=String(cid??'');
    if(!records.has(cid))records.set(cid,{});
    return records.get(cid);
  }
  for(const field of arrayFields){
    if(!Array.isArray(job[field]))continue;
    arrays.push(field);delete compact[field];
    job[field].forEach((item,index)=>{
      const row=account(item?.credentialId??item?.cid);
      (row[field]??=[]).push([index,item]);
    });
  }
  for(const field of mapFields){
    if(!job[field]||typeof job[field]!=='object'||Array.isArray(job[field]))continue;
    maps.push(field);delete compact[field];
    for(const [cid,value] of Object.entries(job[field]))account(cid)[field]=value;
  }
  return {lane:{...lane,values:{...lane.values,[jobKey]:compact}},records,arrays,maps};
}

export function createTrainingBatchStore(storage,key){
  const gc=key+':retired';
  let latest=null,revision=null,parts=new Map(),poolBase=null;
  let initialLoad=null;

  async function collect(){
    const garbage=(await storage.get(gc))[gc];
    if(!Array.isArray(garbage)||!garbage.length)return;
    // A crash between publishing the new manifest and dropping old keys is
    // recoverable. A later repair may have put one of those keys back in use.
    const unused=garbage.filter(k=>!parts.has(k));
    for(let i=0;i<unused.length;i+=100)await storage.remove(unused.slice(i,i+100));
    await storage.remove(gc);
  }
  async function load(header){
    if(!header?.shardedTraining){
      revision=null;latest=null;parts=new Map();poolBase=null;
      return header;
    }
    if(latest?.id===header.id && revision===header.shardRevision)return latest;
    const prefix=baseKey(key,header.id);
    const laneKeys=Array.from({length:header.shardLaneCount},(_,i)=>prefix+':lane:'+i);
    const keys=[scopeKey(key,header.id),prefix+':log',...laneKeys];
    if(header.poolRemaining!=null)keys.push(prefix+':queue');
    const raw=await readPieces(storage,keys);
    const accountKeys=laneKeys.flatMap(k=>raw[k].accounts.map(cid=>k+':cid:'+encodeURIComponent(cid)));
    Object.assign(raw,await readPieces(storage,accountKeys));
    const {shardedTraining,shardRevision,shardLaneCount,poolRemaining,parallel,...rest}=header;
    const scope=raw[scopeKey(key,header.id)];
    const lanes=laneKeys.map(laneKey=>{
      const {lane,accounts,arrays,maps}=raw[laneKey],value=lane.values[key];
      if(!value)return lane;
      const job={...value};
      for(const a of arrays)job[a]=[];
      for(const a of maps)job[a]={};
      for(const cid of accounts){
        const account=raw[laneKey+':cid:'+encodeURIComponent(cid)];
        for(const a of arrays)for(const [i,v] of account[a]??[])job[a][i]=v;
        for(const a of maps)if(Object.hasOwn(account,a))job[a][cid]=account[a];
      }
      return {...lane,values:{...lane.values,[key]:job}};
    });
    poolBase=raw[prefix+':queue']??null;
    const p={...rest,...scope.top,log:raw[prefix+':log'],parallel:{...parallel,...scope.par,accountIds:scope.accountIds,lanes}};
    if(poolRemaining!=null)p.parallel.pool=poolBase.slice(poolBase.length-poolRemaining);
    revision=shardRevision;latest=p;parts=new Map(keys.concat(accountKeys).map(k=>[k,raw[k]]));
    return p;
  }

  async function read(){
    // This engine is the sole writer for a sharded run. External lifecycle
    // operations replace the engine; service-worker restarts use the manifest.
    if(latest)return latest;
    if(!initialLoad){
      const task=storage.get(key).then(async v=>{const p=await load(v[key]);await collect().catch(()=>{});return p;}).finally(()=>{if(initialLoad===task)initialLoad=null;});
      initialLoad=task;
    }
    return initialLoad;
  }

  function draft(original,dirty){
    // Control/repair calls may edit arbitrary rows. Frequent worker checkpoints
    // replace entire lane values rather than mutating historical account rows.
    const par=original.parallel;
    if(!dirty)return structuredClone(original);
    const lanes=par.lanes.slice();
    for(const i of dirty)if(lanes[i])lanes[i]={...lanes[i],reserved:lanes[i].reserved?{...lanes[i].reserved}:undefined,values:{...lanes[i].values}};
    return {...original,log:original.log?.slice(),parallel:{...par,activations:{...par.activations},lanes}};
  }

  async function save(job,extra={},dirty=null){
    const prefix=baseKey(key,job.id),same=latest?.id===job.id;
    const before=same?parts:new Map(),next=new Map(before),values={...extra};
    function piece(k,v){
      if(!before.has(k)||!equal(before.get(k),v))values[k]=v;
      next.set(k,v);
    }
    const {parallel,options,selection,log=[],...top}=job;
    const {lanes,accountIds,template,pool,catalog,maxReference,...par}=parallel;
    piece(scopeKey(key,job.id),{accountIds,top:{...(options?{options}:{}),...(selection?{selection}:{})},par:{...(template?{template}:{}),...(catalog?{catalog}:{}),...(maxReference?{maxReference}:{})}});
    piece(prefix+':log',log);
    let nextPool=same?poolBase:null;
    if(pool!=null){
      const start=nextPool?nextPool.length-pool.length:-1;
      if(start<0||pool!==latest?.parallel.pool&&!pool.every((cid,i)=>cid===nextPool[i+start])){
        nextPool=pool.slice();piece(prefix+':queue',nextPool);
      }
    }else if(nextPool){next.delete(prefix+':queue');nextPool=null;}
    for(let i=0;i<lanes.length;i++){
      const laneKey=prefix+':lane:'+i;
      if(same&&dirty&&!dirty.has(i)&&before.has(laneKey))continue;
      const {lane,records,arrays,maps}=splitLane(lanes[i],key),accounts=[...records.keys()];
      piece(laneKey,{lane,accounts,arrays,maps});
      for(const [cid,record] of records)piece(laneKey+':cid:'+encodeURIComponent(cid),record);
      for(const cid of before.get(laneKey)?.accounts??[])if(!records.has(cid))next.delete(laneKey+':cid:'+encodeURIComponent(cid));
    }
    const nextRevision=same?(revision||0)+1:1;
    values[key]={...top,parallel:par,shardedTraining:1,shardLaneCount:lanes.length,shardRevision:nextRevision,poolRemaining:pool?.length??null};
    const obsolete=[...parts.keys()].filter(k=>!next.has(k));
    if(obsolete.length){
      const old=(await storage.get(gc))[gc]??[];
      values[gc]=[...new Set([...old,...obsolete])].filter(k=>!next.has(k));
    }
    await storage.set(values);
    revision=nextRevision;latest=job;parts=next;poolBase=nextPool;
    if(obsolete.length)await collect().catch(()=>{});
  }
  async function clear(extra){
    const old=(await storage.get(gc))[gc]??[];
    await storage.set({[key]:null,...extra,[gc]:[...new Set([...old,...parts.keys()])]});
    latest=null;revision=null;parts=new Map();poolBase=null;
    await collect().catch(()=>{});
  }
  return {read,draft,save,clear,current:()=>latest};
}
