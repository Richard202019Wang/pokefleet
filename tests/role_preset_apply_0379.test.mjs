import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {repairSchemeRoleReferences} from '../extension/lib/role_plan_repair.js';
import {resolveRolePresets} from '../extension/lib/role_presets.js';
import {planPagePresetReplacement} from '../extension/lib/page_presets.js';
import {catchConfigSummary} from '../extension/lib/catch_config_summary.js';
import * as presets from '../extension/lib/presets.js';
import * as roles from '../extension/lib/role_presets.js';
import * as schemes from '../extension/lib/schemes.js';
const state={};globalThis.chrome={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(state[k])])),set:async x=>Object.assign(state,structuredClone(x))}}};
const raid={filters:[{name:'净化百闪',target_boss_dex_ids:[642],catch:{enabled:true,only_if_shiny:true,min_atk:13,min_def:13,min_sta:13}},{name:'百',target_boss_dex_ids:[642,716],catch:{enabled:true,min_iv:100}},{name:'闪',target_boss_dex_ids:[716],catch:{enabled:true,only_if_shiny:true}}],enabled_filter_ids:[1,2,3]};
state.pokefleet_preset_pages_v1={old:{id:'old',name:'Old',presets:{p:{id:'p',taskType:'raider',config:{filters:[{name:'old',target_boss_dex_ids:[150]}]}}}},fresh:{id:'fresh',name:'Fresh',presets:{p:{id:'p',taskType:'raider',config:raid}}}};
const form=()=>({'fleet-anchor-own':true,'fleet-anchor-1':'11','fleet-anchor-2':'12','fleet-solo-on':true,'fleet-solo-count':'1','fleet-role-primary-preset':'page:old','fleet-role-secondary-preset':'page:old','fleet-role-solo-preset':'page:old',_anchorCheckedTasksBySlot:{primary:['raider'],secondary:['raider']},_soloCheckedTasks:['raider']});
const source=fs.readFileSync(new URL('../extension/popup/popup.js',import.meta.url),'utf8');
function collector(s){
 const $=id=>({value:s[id],checked:s[id],querySelectorAll:()=>[]});
 const context=vm.createContext({structuredClone,$,ANCHOR_SLOTS:{primary:{accountId:'fleet-anchor-1'},secondary:{accountId:'fleet-anchor-2'}},document:{querySelector:()=>({value:'bundle'}),querySelectorAll:()=>[]},S:{anchorBundleConfigs:{primary:{raider:{old:true}},secondary:{raider:{old:true}}},soloBundleConfigs:{raider:{old:true}}},anchorTaskOrder:()=>['raider'],soloTaskOrder:()=>['raider'],taskLabel:t=>t,rolePresetControls:{selection(slot){const ref=s['fleet-role-'+slot+'-preset'];return ref?{name:ref,rolePresetRef:ref,taskTypes:['raider'],configSource:'bundle',presetIds:{},bundleConfigs:{raider:{}}}:null;}}});
 vm.runInContext('function anchorDef(slot){return ANCHOR_SLOTS[slot]}\n'+source.slice(source.indexOf('function collectAnchorPlan('),source.indexOf('/* ---------------- 坐标轮换'))+source.slice(source.indexOf('function collectSoloCfg('),source.indexOf('function renderSoloBox(')),context);
 return {cfg:()=>structuredClone(vm.runInContext('({...collectAnchorCfg(),...collectSoloCfg()})',context)),local:()=>structuredClone(vm.runInContext('collectAnchorPlan("secondary",true)',context))};
}
test('bulk replacement followed by real UI collector uses all three references without Load; preserves full catch rules',async()=>{
 const original=form(),result=await planPagePresetReplacement({pages:[{id:'a',name:'A',snapshot:original}],ids:['a'],replacements:{primary:'page:fresh',secondary:'page:fresh',solo:'page:fresh'}},{...presets,...roles});
 const c=collector(result.pages[0].snapshot),raw=c.cfg();
 assert.deepEqual(raw.anchorPlans.map(p=>p.rolePresetRef),['page:fresh','page:fresh']);assert.equal(raw.soloRolePresetRef,'page:fresh');assert.equal(c.local().rolePresetRef,undefined);assert.equal(c.local().bundleConfigs.raider.old,true);
 const frozen=await resolveRolePresets(raw);for(const p of frozen.anchorPlans)assert.deepEqual(p.bundleConfigs.raider,raid);assert.deepEqual(frozen.soloBundleConfigs.raider,raid);assert.equal(raw.anchorPlans[1].bundleConfigs.raider.filters,undefined);assert.equal(original['fleet-role-secondary-preset'],'page:old');
});
const cfg=()=>({anchorPlans:[{slot:'primary',credentialId:11,taskTypes:['raider'],configSource:'bundle',bundleConfigs:{raider:{old:true}}},{slot:'secondary',credentialId:12,taskTypes:['raider'],configSource:'bundle',bundleConfigs:{raider:{old:true}}}],soloEnabled:true,soloTaskTypes:['raider'],soloBundleConfigs:{raider:{old:true}},poolIds:[1,2],soakMs:1234});
test('legacy direct scheme repairs refs without mutating storage or unrelated settings',async()=>{
 const s={...form(),'fleet-role-secondary-preset':'page:fresh',_resolvedCfg:cfg()},record={id:'direct',snapshot:s};state.pokefleet_schemes_v1=[record];
 const fixed=await schemes.getScheme('direct');assert.equal(fixed.snapshot._resolvedCfg.anchorPlans[1].rolePresetRef,'page:fresh');assert.equal(record.snapshot._resolvedCfg.anchorPlans[1].rolePresetRef,undefined);assert.equal(fixed.snapshot._resolvedCfg.soakMs,1234);assert.deepEqual(fixed.snapshot._resolvedCfg.poolIds,[1,2]);assert.deepEqual(fixed.snapshot._resolvedCfg.anchorPlans[1].bundleConfigs,{raider:{old:true}});
 assert.deepEqual((await resolveRolePresets(fixed.snapshot._resolvedCfg)).anchorPlans[1].bundleConfigs.raider,raid);
});
test('symbiosis repair matches IDs after reordering, skips absent or ambiguous pages',()=>{
 const a={...form(),'fleet-role-secondary-preset':'page:fresh'},b={...form(),'fleet-role-secondary-preset':'page:old'};
 const record={snapshot:{_resolvedCfg:{symbiosis:{pages:[{id:'b',cfg:cfg()},{id:'a',cfg:cfg()},{id:'missing',cfg:cfg()}]}}},symbiosis:{pages:[{id:'a',snapshot:a},{id:'b',snapshot:b}]}};
 const fixed=repairSchemeRoleReferences(record).snapshot._resolvedCfg.symbiosis.pages;assert.equal(fixed[0].cfg.anchorPlans[1].rolePresetRef,'page:old');assert.equal(fixed[1].cfg.anchorPlans[1].rolePresetRef,'page:fresh');assert.equal(fixed[2].cfg.anchorPlans[1].rolePresetRef,undefined);
 record.symbiosis.pages.push({id:'a',snapshot:b});assert.equal(repairSchemeRoleReferences(record).snapshot._resolvedCfg.symbiosis.pages[1].cfg.anchorPlans[1].rolePresetRef,undefined);
});
test('repair respects disabled roles, different accounts, explicit local and old forms without refs',()=>{
 for(const change of [{'fleet-anchor-own':false},{'fleet-anchor-2':'99'},{'fleet-role-secondary-preset':''},{'fleet-role-secondary-preset':undefined}]){const r=repairSchemeRoleReferences({snapshot:{...form(),...change,_resolvedCfg:cfg()}});assert.equal(r.snapshot._resolvedCfg.anchorPlans[1].rolePresetRef,undefined);}
 const c=cfg();c.soloEnabled=false;const r=repairSchemeRoleReferences({snapshot:{...form(),_resolvedCfg:c}});assert.equal(r.snapshot._resolvedCfg.soloRolePresetRef,undefined);
});
test('missing referenced preset fails instead of executing embedded old bundle',async()=>{
 const fixed=repairSchemeRoleReferences({snapshot:{...form(),'fleet-role-secondary-preset':'page:deleted',_resolvedCfg:cfg()}});await assert.rejects(resolveRolePresets(fixed.snapshot._resolvedCfg),/已删除/);
});
test('import, get, duplicate and export all expose repaired legacy schemes',async()=>{
 state.pokefleet_schemes_v1=[];await schemes.importSchemes({format:'pokefleet.schemes',schemes:[{name:'legacy',snapshot:{...form(),'fleet-role-secondary-preset':'page:fresh',_resolvedCfg:cfg()}}]});
 const exported=await schemes.exportSchemes();assert.equal(exported.schemes[0].snapshot._resolvedCfg.anchorPlans[1].rolePresetRef,'page:fresh');const d=await schemes.duplicateScheme(exported.schemes[0].id,'copy');assert.equal((await schemes.getScheme(d.id)).snapshot._resolvedCfg.anchorPlans[1].rolePresetRef,'page:fresh');
});
test('outgoing catch summary distinguishes thresholds, disabled, unspecified and server config without modifying JSON',()=>{
 const before=structuredClone(raid),s=catchConfigSummary(raid);for(const part of ['净化百闪','图鉴 642','仅闪光','攻击≥13','防御≥13','体力≥13','IV≥100'])assert.ok(s.includes(part),part);assert.deepEqual(raid,before);assert.match(catchConfigSummary(null),/服务端/);assert.match(catchConfigSummary({}),/未明确/);assert.match(catchConfigSummary({catch:{enabled:false}}),/不抓捕/);
});
