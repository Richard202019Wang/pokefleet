// Pure snapshot transformation. Changes are previewed and persisted as one page set.
const clone = x => structuredClone(x);
const SLOTS = ['primary','secondary','solo'];
const labels={general:'统一选择',primary:'互动主号',secondary:'互动副号',solo:'小号自主',leader:'车头'};
const tasksFor = (s, slot) => slot === 'general' ? s._checkedTasks ?? s._resolvedCfg?.taskTypes ?? []
  : slot === 'leader' ? s._leaderCheckedTasks ?? s._resolvedCfg?.leaderTaskTypes ?? []
  : slot === 'solo' ? s._soloCheckedTasks ?? s._resolvedCfg?.soloTaskTypes ?? []
  : s._anchorCheckedTasksBySlot?.[slot] ?? s._resolvedCfg?.anchorPlans?.find(p=>p.slot===slot)?.taskTypes ?? [];
const sourceKey = slot => slot==='general'?'fleet-cfg-src':slot==='leader'?'fleet-leader-src':slot==='solo'?'fleet-solo-src':`fleet-anchor-${slot}-src`;
const presetKey = slot => slot==='general'?'fleet-preset':slot==='leader'?'fleet-leader-preset':slot==='solo'?'fleet-solo-preset':`fleet-anchor-${slot}-preset`;
function source(s,slot){return ['preset','assigned','bundle','server','inherit'].find(v=>s[`${sourceKey(slot)}=${v}`]) || (slot==='general'?'server':'inherit');}
function setSource(s,slot,value){for(const v of ['preset','assigned','bundle','server','inherit'])s[`${sourceKey(slot)}=${v}`]=v===value;}
function putBundle(s,slot,configs){
  setSource(s,slot,'bundle');
  if(slot==='leader'||slot==='solo'){s[`_${slot}BundleConfigs`]=clone(configs);s[`_${slot}BundleMeta`]=null;}
  else {s._anchorBundleConfigsBySlot??={};s._anchorBundleConfigsBySlot[slot]=clone(configs);s._anchorBundleMetaBySlot??={};s._anchorBundleMetaBySlot[slot]=null;}
}
function backfillSnapshot(s) {
  const cfg=s._resolvedCfg;if(!cfg||cfg.symbiosis)return;
  s._checkedTasks??=clone(cfg.taskTypes||[]);s._taskOrder??=clone(s._checkedTasks);
  s['fleet-preset-page']??=cfg.presetPageId||'';
  for(const slot of ['general','leader','solo',...SLOTS.filter(x=>x!=='solo')]){
    const c=slot==='general'?cfg:slot==='leader'?{taskTypes:cfg.leaderTaskTypes,configSource:cfg.leaderConfigSource,presetIds:cfg.leaderPresetIds,bundleConfigs:cfg.leaderBundleConfigs}:slot==='solo'?{taskTypes:cfg.soloTaskTypes,configSource:cfg.soloConfigSource,presetIds:cfg.soloPresetIds,bundleConfigs:cfg.soloBundleConfigs,rolePresetRef:cfg.soloRolePresetRef}:cfg.anchorPlans?.find(p=>p.slot===slot);
    if(!c)continue;
    if(!['preset','assigned','bundle','server','inherit'].some(v=>`${sourceKey(slot)}=${v}` in s)&&c.configSource)setSource(s,slot,c.configSource);
    for(const [task,id]of Object.entries(c.presetIds||{}))s[`${presetKey(slot)}=${task}`]??=id;
    if(slot==='general')continue;
    s[`fleet-role-${slot}-preset`]??=c.rolePresetRef||'';
    if(slot==='solo'||slot==='leader'){
      s[`_${slot}CheckedTasks`]??=clone(c.taskTypes||[]);s[`_${slot}TaskOrder`]??=clone(c.taskTypes||[]);
      s[`_${slot}BundleConfigs`]??=clone(c.bundleConfigs||{});
    }else{
      s._anchorCheckedTasksBySlot??={};s._anchorTaskOrderBySlot??={};s._anchorBundleConfigsBySlot??={};
      s._anchorCheckedTasksBySlot[slot]??=clone(c.taskTypes||[]);s._anchorTaskOrderBySlot[slot]??=clone(c.taskTypes||[]);s._anchorBundleConfigsBySlot[slot]??=clone(c.bundleConfigs||{});
    }
  }
}
export async function planPagePresetReplacement({pages,ids,replacements}, repo) {
  if(!Array.isArray(pages)||!Array.isArray(ids)||!ids.length)throw Error('请选择共生页面');
  if(ids.some(id=>!pages.some(p=>p.id===id)))throw Error('共生页面已变化，请重新打开');
  if(!replacements||!Object.keys(replacements).length||Object.keys(replacements).some(k=>!['general',...SLOTS].includes(k)))throw Error('请选择需要替换的位置');
  const next=clone(pages),rows=[],cache=new Map();
  async function library(id){if(!cache.has(id)){const p=id?await repo.readPresetPage(id):{name:'当前预设库',presets:await repo.listPresetsMap()};if(!p)throw Error('预设配置页已删除，请刷新');cache.set(id,p);}return cache.get(id);}
  for(const page of next){
    if(!ids.includes(page.id))continue;
    const s=page.snapshot,changes=[];
    if(!s||typeof s!=='object')throw Error(`「${page.name}」没有有效页面配置`);
    backfillSnapshot(s);
    for(const slot of SLOTS){
      const ref=replacements[slot];if(!ref)continue;
      const plan=await repo.readRolePreset(ref,tasksFor(s,slot));
      s[`fleet-role-${slot}-preset`]=ref;
      // Shared role presets own task order. Config-page references preserve manual tasks.
      if(!ref.startsWith('page:')){
        if(slot==='solo'){s._soloCheckedTasks=[...plan.taskTypes];s._soloTaskOrder=[...plan.taskTypes];}
        else {s._anchorCheckedTasksBySlot??={};s._anchorTaskOrderBySlot??={};s._anchorCheckedTasksBySlot[slot]=[...plan.taskTypes];s._anchorTaskOrderBySlot[slot]=[...plan.taskTypes];}
      }
      changes.push({slot,name:plan.name,tasks:plan.taskTypes});
    }
    if(replacements.general){
      const {pageId='',presetIds={}}=replacements.general,oldId=s['fleet-preset-page']??s._resolvedCfg?.presetPageId??'',target=await library(pageId);
      if(oldId!==pageId){
        // The library selector is shared by local roles. Freeze their explicitly
        // chosen configs before changing it, retaining their account/task settings.
        for(const slot of [...SLOTS,'leader']){
          if(replacements[slot]||s[`fleet-role-${slot}-preset`])continue;
          const src=source(s,slot),ts=tasksFor(s,slot);if(!ts.length)continue;
          if(src==='assigned')throw Error(`「${page.name}」${labels[slot]}使用按号分配；请先改为明确预设再切换统一预设库`);
          if(src!=='preset')continue;
          const old=await library(oldId),configs={};
          for(const task of ts){const p=old.presets[s[`${presetKey(slot)}=${task}`]];if(!p||p.taskType!==task||!p.config)throw Error(`「${page.name}」${labels[slot]}原预设缺失，请先修复`);configs[task]=p.config;}
          putBundle(s,slot,configs);changes.push({slot,name:'保留原有独立配置',tasks:ts,preserved:true});
        }
      }
      const ts=new Set(tasksFor(s,'general'));
      // Roles inheriting the uniform selection may use additional tasks.
      for(const slot of [...SLOTS,'leader'])if(!s[`fleet-role-${slot}-preset`]&&source(s,slot)==='inherit')for(const t of tasksFor(s,slot)){if(!ts.has(t))throw Error(`「${page.name}」${labels[slot]}继承的任务 ${t} 未在统一任务中勾选，请先勾选或为该角色选择独立预设`);}
      if(!ts.size)throw Error(`「${page.name}」尚未勾选统一任务`);
      for(const task of ts){
        const candidates=Object.values(target.presets||{}).filter(p=>p.taskType===task);
        const explicit=presetIds[task],prior=s[`fleet-preset=${task}`];
        const p=explicit?candidates.find(p=>p.id===explicit):candidates.find(p=>p.id===prior)||(candidates.length===1?candidates[0]:null);
        if(!p||!p.config||typeof p.config!=='object'||Array.isArray(p.config))throw Error(`「${page.name}」任务 ${task} ${candidates.length>1?'有多个预设，请逐项指定':'缺少有效预设'}`);
        s[`fleet-preset=${task}`]=p.id;
      }
      s['fleet-preset-page']=pageId;setSource(s,'general','preset');
      changes.push({slot:'general',name:target.name,tasks:[...ts]});
    }
    delete s._resolvedCfg;
    rows.push({id:page.id,name:page.name,changes});
  }
  return {pages:next,rows};
}
