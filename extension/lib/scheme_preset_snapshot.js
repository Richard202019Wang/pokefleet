import {resolveRolePresets} from './role_presets.js';
import {bindPresetConfig} from './preset_binding.js';

// A historical draft carries forward the actual parameters of references it still uses.
// A new reference resolves against its selected live library.
export async function captureSchemeConfig(input,repo,source){
  async function capture(cfg,prior){
    if(cfg.symbiosis?.enabled){
      const result=structuredClone(cfg),oldPages=prior?.symbiosis?.pages??[];
      for(const page of result.symbiosis.pages)page.cfg=await capture(page.cfg,oldPages.find(p=>p.id===page.id)?.cfg);
      return result;
    }
    const cache=new Map();
    if(prior?.pinnedRolePlans){
      const seed=(ref,taskTypes,plan)=>{
        if(!ref)return;
        const key=ref.startsWith('page:')?JSON.stringify([ref,taskTypes]):ref;
        cache.set(key,plan);
      };
      for(const p of prior.anchorPlans||[])seed(p.rolePresetRef,p.taskTypes,{taskTypes:p.taskTypes,name:p.name,configSource:'bundle',bundleConfigs:p.bundleConfigs,presetIds:{}});
      seed(prior.soloRolePresetRef,prior.soloTaskTypes,{taskTypes:prior.soloTaskTypes,name:prior.soloPresetName,configSource:'bundle',bundleConfigs:prior.soloBundleConfigs,presetIds:{}});
    }
    const clean={...cfg};delete clean.pinnedRolePlans;
    const resolved=await resolveRolePresets(clean,cache);
    if(resolved.soloRolePresetRef||(resolved.anchorPlans||[]).some(p=>p.rolePresetRef))resolved.pinnedRolePlans=true;
    const sourcePins=(prior?.presetPageId||'')===(cfg.presetPageId||'')?prior?.pinnedPresets:null;
    return bindPresetConfig(resolved,repo,{capture:true,sourcePins});
  }
  return capture(input,source);
}
