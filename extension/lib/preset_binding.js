/** Page-local preset references: never fall back to another library. */
export async function bindPresetConfig(input, repo, {repair=true, onRepair=()=>{},capture=false,sourcePins=null}={}) {
 const root=structuredClone(input),cache=new Map();let known;
 async function oldReference(id){
  if(!known){const global=await repo.listPresetsMap();const pages=await repo.listPresetPages?.()||[];known=[...Object.values(global),...pages.flatMap(p=>Array.isArray(p.presets)?p.presets:Object.values(p.presets||{}))];}
  const found=known.filter(p=>p.id===id);return found.length&&found.every(p=>p.name===found[0].name&&p.taskType===found[0].taskType)?found[0]:null;
 }
 async function pageMap(id){
  if(!cache.has(id))cache.set(id,(async()=>{
   if(!id)return await repo.listPresetsMap();
   const page=await repo.readPresetPage(id);if(!page)throw Error(`预设库 ${id} 已不存在，请重新选择预设库并保存方案`);
   return page.presets||{};
  })());
  return cache.get(id);
 }
 async function bind(cfg,label){
  if(cfg.symbiosis?.enabled){for(const p of cfg.symbiosis.pages||[])await bind(p.cfg,`任务页「${p.name}」`);return;}
  const pageId=String(cfg.presetPageId||''), groups=[];
  const add=(source,tasks,holder,key,title)=>{if(source==='preset'&&tasks?.length)groups.push({tasks,holder,key,title});};
  const general=(tasks,title)=>add(cfg.configSource,tasks,cfg,'presetIds',title);
  const anchors=cfg.anchorPlans||[];
  if(!cfg.tether||!cfg.leaderPlanEnabled||(cfg.anchorIds||[]).some(id=>!anchors.some(p=>p.credentialId===id)))general(cfg.taskTypes,'通用');
  if(cfg.leaderPlanEnabled){if(cfg.leaderConfigSource==='inherit')general(cfg.leaderTaskTypes,'车头');else add(cfg.leaderConfigSource,cfg.leaderTaskTypes,cfg,'leaderPresetIds','车头');}
  if(cfg.soloEnabled){if(cfg.soloConfigSource==='inherit')general(cfg.soloTaskTypes?.length?cfg.soloTaskTypes:cfg.taskTypes,'小号');else add(cfg.soloConfigSource,cfg.soloTaskTypes?.length?cfg.soloTaskTypes:cfg.taskTypes,cfg,'soloPresetIds','小号');}
  for(const p of anchors){if(p.configSource==='inherit')general(p.taskTypes,'大号');else add(p.configSource,p.taskTypes,p,'presetIds','大号');}
  if(capture) delete cfg.pinnedPresets;
  if(!groups.length)return;
  const archived=cfg.pinnedPresets;
  let map=archived??null;
  if(capture)cfg.pinnedPresets={};
  for(const {tasks,holder,key,title} of groups){
   holder[key]??={};holder.presetBindings??={};holder.presetBindings[key]??={};
   for(const task of tasks){
    let id=holder[key][task],preset=sourcePins?.[id];
    if(!preset){map??=await pageMap(pageId);preset=map[id];}
    if(preset&&preset.taskType!==task)throw Error(`${label}${title}预设类型不匹配：${task}`);
    if(!preset){
     if(archived)throw Error(label+title+'预设缺少版本快照：'+task);
     const saved=holder.presetBindings[key][task]||await oldReference(id);
     const candidates=Object.values(map).filter(p=>p.taskType===task&&(!saved?.name||p.name===saved.name));
     // Legacy IDs may migrate only within the explicitly selected page, and only
     // when there is exactly one possible target. Empty selections are errors.
     if(archived||!repair||!id||!pageId||!saved||saved.taskType!==task||candidates.length!==1)throw Error(`${label}${title}任务 ${task} 的预设 ${id||'（未选）'} 在指定预设库中无效${candidates.length>1?'，存在多个候选，请明确选择':''}；请重新选择并保存方案`);
     preset=candidates[0];holder[key][task]=preset.id;
     await onRepair(`${label}${title} ${task}：修复旧预设引用 ${id} → ${preset.id}`);
    }
    if(capture)cfg.pinnedPresets[preset.id]={id:preset.id,name:preset.name,taskType:preset.taskType,config:structuredClone(preset.config??null)};
    holder.presetBindings[key][task]={id:preset.id,name:preset.name,taskType:task,pageId};
   }
  }
 }
 await bind(root,'');return root;
}
