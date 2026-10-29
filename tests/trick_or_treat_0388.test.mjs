import test from 'node:test';
import assert from 'node:assert/strict';
import {LpmApi,TASK_TYPES,TASK_LABELS} from '../extension/lib/api.js';
import {parseBundleEntries,importBundle,listPresets,assignPreset,resolveDispatchItems} from '../extension/lib/presets.js';
import {captureFleetTasks,projectFleetAccounts} from '../extension/lib/fleet_view.js';
const config={quantity:500000,reward_type:'item',item_id:1301};
const bundle={_lpm_manager_bundle:true,version:1,tools:{trick_or_treat:config}};
const data={};globalThis.chrome={storage:{local:{get:async k=>({[k]:structuredClone(data[k])}),set:async v=>Object.assign(data,structuredClone(v))}}};
test('preset imports, persists and resolves the exact reward configuration per account',async()=>{
 assert.ok(TASK_TYPES.includes('trick_or_treat'));assert.match(TASK_LABELS.trick_or_treat,/Trick or Treat/);
 assert.deepEqual(parseBundleEntries(bundle)[0].config,config);
 await importBundle(bundle);const p=(await listPresets()).find(p=>p.taskType==='trick_or_treat');assert.ok(p);
 await assignPreset([6470],'trick_or_treat',p.id);
 const items=await resolveDispatchItems([6470],'trick_or_treat');assert.deepEqual(items[0].config,config);
 const roundtrip=parseBundleEntries({_lpm_preset:true,task_type:p.taskType,name:p.name,config:p.config});assert.deepEqual(roundtrip[0].config,config);
});
test('start and stop match recorded requests, keeping task and account identifiers dynamic',async()=>{
 const api=new LpmApi();const calls=[];api.request=async(url,options)=>{calls.push({url,...options});return {id:7152044,status:'running'};};
 await api.createTaskEnsured(6470,'trick_or_treat',config);assert.deepEqual(calls[0],{url:'/api/automation/tasks',method:'POST',credentialId:6470,body:{type:'trick_or_treat',credential_id:6470,config}});
 await api.stopTask(7152044);assert.equal(calls[1].url,'/api/automation/tasks/7152044/stop');assert.equal(calls[1].method,'POST');
});
test('progress, stopping, failure and completion remain distinct',()=>{
 const f={state:'running',phase:'soak',batch:{ids:[6470],activated:[6470],tethered:[],taskOwners:{7152044:6470}}};
 const t={id:7152044,credential_id:6470,type:'trick_or_treat',status:'running',progress:{details:{taps:12,target:500000}}};
 const row=()=>projectFleetAccounts(captureFleetTasks(f,[t],1000),1001).rows[0];
 assert.match(row().reason,/12 \/ 500000/);assert.equal(row().state,'active');t.status='stopping';assert.equal(row().state,'stopping');t.status='failed';t.error='Reward unavailable';assert.equal(row().state,'error');assert.equal(row().reason,'Reward unavailable');t.status='completed';assert.equal(row().state,'done');
});
