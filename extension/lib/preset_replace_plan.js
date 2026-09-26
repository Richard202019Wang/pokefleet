import {replacePresetConfig,validateReplacement} from './preset_replace.js';
/** Keep the purpose, replace only the location suffix. Explicit oldPlace handles unspaced names. */
export function suggestPresetName(name, location='', oldPlace='', copy=false) {
  name=String(name||'预设').trim();location=String(location||'').trim();oldPlace=String(oldPlace||'').trim();
  if(!location) return copy ? `${name} 副本` : name;
  if(oldPlace && name.endsWith(oldPlace)) return name.slice(0,-oldPlace.length)+location;
  const match=name.match(/^(.*?)([\s·_-]+)([^\s·_-]+)$/u);
  if(match) return match[1]+match[2]+location;
  return name.endsWith(location) ? name : `${name} ${location}`;
}
export function uniquePresetName(name, used) {
  let result=name, i=2;
  while(used.has(result.toLocaleLowerCase())) result=`${name} (${i++})`;
  used.add(result.toLocaleLowerCase());return result;
}
export function editPresetGroup(record, scope, taskTypes, patch) {
  validateReplacement(patch);
  const after=structuredClone(record),tasks=[],found=new Set();
  const apply=(taskType,name,config,set)=>{
    if(!taskTypes.includes(taskType)) return;found.add(taskType);
    const r=replacePresetConfig(config,patch);set(r.config);
    tasks.push({taskType,name,changes:r.changes});
  };
  if(scope==='role') for(const [task,config] of Object.entries(after.bundleConfigs||{})) apply(task,task,config,c=>after.bundleConfigs[task]=c);
  else for(const p of Object.values(after.presets||{})) apply(p.taskType,p.name,p.config,c=>p.config=c);
  return {after,tasks,missing:taskTypes.filter(t=>!found.has(t))};
}
