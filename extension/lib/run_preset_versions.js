// Revisions belong to a single run and symbiosis page. Version 0 is immutable.
const pageIndex = fleet => fleet.symbiosis?.pageIndex ?? 0;
const slotKey = (fleet,path) => JSON.stringify([pageIndex(fleet),...path]);
function slots(fleet) {
  const cfg=fleet.cfg, result=[];
  const add=(path,label,task,config,presetId=null)=>{
    result.push({key:slotKey(fleet,path),path,label,task,config,presetId});
  };
  for(const [id,p] of Object.entries(cfg.pinnedPresets??{}))
    add(['pinnedPresets',id,'config'],p.name,p.taskType,p.config,id);
  const bundle=(prefix,map,tasks,label)=>{
    for(const t of new Set(tasks??[]))if(map && Object.hasOwn(map,t))
      add([...prefix,t],label+' · '+t,t,map[t]);
  };
  if(cfg.configSource==='bundle'){
    const inherited=[...(cfg.taskTypes??[]),...(cfg.leaderConfigSource==='inherit'?cfg.leaderTaskTypes??[]:[]),
      ...(cfg.soloConfigSource==='inherit'?cfg.soloTaskTypes??[]:[]),...(cfg.anchorPlans??[]).filter(p=>p.configSource==='inherit').flatMap(p=>p.taskTypes)];
    bundle(['bundleConfigs'],cfg.bundleConfigs,inherited,'通用');
  }
  if(cfg.leaderPlanEnabled && cfg.leaderConfigSource==='bundle')bundle(['leaderBundleConfigs'],cfg.leaderBundleConfigs,cfg.leaderTaskTypes,'车头');
  if(cfg.soloEnabled && cfg.soloConfigSource==='bundle')bundle(['soloBundleConfigs'],cfg.soloBundleConfigs,cfg.soloTaskTypes?.length?cfg.soloTaskTypes:cfg.taskTypes,'独立小号');
  (cfg.anchorPlans??[]).forEach((p,i)=>{if(p.configSource==='bundle')bundle(['anchorPlans',i,'bundleConfigs'],p.bundleConfigs,p.taskTypes,p.name||'大号');});
  return result;
}
export function runPresetView(fleet){
  return {id:fleet.id,batchNo:fleet.batchNo,page:pageIndex(fleet),pageName:fleet.symbiosis?.pages?.[pageIndex(fleet)]?.name,
    revision:fleet.presetRevisions?.revision??0,slots:slots(fleet).map(s=>{
      const entry=fleet.presetRevisions?.entries[s.key];
      return {key:s.key,label:s.label,task:s.task,presetId:s.presetId,active:fleet.cfg.batchPresetSelection?.[s.key]??0,
        next:entry?.next??0,versions:entry?.versions??[s.config]};
    })};
}
export function editRunPreset(fleet,edit){
  const book=fleet.presetRevisions??{revision:0,entries:{}};
  if(edit.revision!==book.revision || edit.batchNo!==fleet.batchNo || edit.page!==pageIndex(fleet))
    throw Error('批次或版本已变化，请重新打开后选择');
  const slot=slots(fleet).find(s=>s.key===edit.key);
  if(!slot)throw Error('该任务预设已变化，请重新选择');
  const previous=book.entries[slot.key]??{versions:[structuredClone(slot.config)],next:0};
  let {versions,next}=previous;
  if(edit.action==='save'||edit.action==='saveAndUse'){
    if(!edit.config||typeof edit.config!=='object'||Array.isArray(edit.config))throw Error('预设配置必须是 JSON 对象');
    versions=[...versions,structuredClone(edit.config)];
    if(edit.action==='saveAndUse')next=versions.length-1;
  }else if(edit.action==='use' && Number.isInteger(edit.version) && edit.version>=0 && edit.version<versions.length)next=edit.version;
  else throw Error('请选择有效的预设版本');
  return {revision:book.revision+1,entries:{...book.entries,[slot.key]:{versions,next}}};
}
export function bindBatchVersions(fleet){
  if(!fleet.presetRevisions)return fleet.cfg;
  const cfg={...fleet.cfg,batchPresetSelection:{}};
  for(const s of slots(fleet)){
    const entry=fleet.presetRevisions.entries[s.key];
    if(!entry)continue;
    let parent=cfg;
    for(const k of s.path.slice(0,-1)){
      const child=parent[k];parent[k]=Array.isArray(child)?[...child]:{...child};parent=parent[k];
    }
    parent[s.path.at(-1)]=entry.versions[entry.next];
    cfg.batchPresetSelection[s.key]=entry.next;
  }
  return cfg;
}
