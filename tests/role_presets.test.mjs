import assert from 'node:assert/strict';
import {test} from 'node:test';
import { saveRolePreset, readRolePreset, resolveRolePresets, ROLE_PRESETS_KEY } from '../extension/lib/role_presets.js';
import * as presets from '../extension/lib/presets.js';
const data={};
globalThis.chrome={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async v=>Object.assign(data,structuredClone(v))}}};
let shared;
await test('saved role keeps order/configs and strips account and timing fields',async()=>{
  shared=await saveRolePreset({name:'Shared',plan:{credentialId:123,soloCount:5,soakMs:100,taskTypes:['item_cleanup','box_cleanup'],configSource:'bundle',bundleConfigs:{item_cleanup:{keep:50},box_cleanup:{keepShiny:true},raider:{unused:true}}}});
  assert.deepEqual(shared.taskTypes,['item_cleanup','box_cleanup']);assert.equal(shared.credentialId,undefined);assert.equal(shared.soloCount,undefined);assert.equal(shared.bundleConfigs.raider,undefined);
  await assert.rejects(()=>saveRolePreset({name:'empty',plan:{taskTypes:['raider'],configSource:'server'}}),/明确/);
});
await test('same reference freezes for all roles/pages, next run picks up edits',async()=>{
  const ref='role:'+shared.id, raw={anchorIds:[11,12],poolIds:[1,2],soloEnabled:true,soloCount:1,soloRolePresetRef:ref,anchorPlans:[{slot:'primary',credentialId:11,rolePresetRef:ref},{slot:'secondary',credentialId:12,rolePresetRef:ref}]};
  const cache=new Map(), a=await resolveRolePresets(raw,cache);
  await saveRolePreset({id:shared.id,name:'Shared',plan:{...shared,bundleConfigs:{...shared.bundleConfigs,item_cleanup:{keep:60}}}});
  const b=await resolveRolePresets({...raw,poolIds:[3,4]},cache), next=await resolveRolePresets(raw);
  assert.equal(a.soloBundleConfigs.item_cleanup.keep,50);assert.equal(b.anchorPlans[1].bundleConfigs.item_cleanup.keep,50);assert.equal(next.anchorPlans[0].bundleConfigs.item_cleanup.keep,60);
  assert.deepEqual(b.poolIds,[3,4]);assert.deepEqual(b.anchorIds,[11,12]);assert.equal(b.soloCount,1);
  assert.equal(raw.anchorPlans[0].bundleConfigs,undefined);
});
await test('existing saved preset page works without changing global active library',async()=>{
  await presets.savePreset({name:'Task',taskType:'item_cleanup',config:{keep:99}});
  const page=await presets.savePresetPage({name:'Saved page'});
  const plan=await readRolePreset('page:'+page.id);assert.deepEqual(plan.taskTypes,['item_cleanup']);assert.deepEqual(plan.bundleConfigs.item_cleanup,{keep:99});
  await presets.savePreset({name:'Second',taskType:'item_cleanup',config:{keep:20}});
  const ambiguous=await presets.savePresetPage({name:'Ambiguous'});
  await assert.rejects(()=>readRolePreset('page:'+ambiguous.id),/多个/);
  delete data[ROLE_PRESETS_KEY][shared.id];
  await assert.rejects(()=>resolveRolePresets({soloEnabled:true,soloRolePresetRef:'role:'+shared.id}),/已删除/);
});
