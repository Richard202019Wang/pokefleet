import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteScheme,saveScheme,getSchemeVersion,schemeHistory,importSchemes,getScheme} from '../extension/lib/schemes.js';
import {schemeDifferences,applyVersionToFrozenRoster} from '../extension/lib/scheme_versions.js';
import {Reservations,RESERVATION_KEY} from '../extension/lib/reservations.js';
import {bindPresetConfig} from '../extension/lib/preset_binding.js';
import {exportPortableSettings} from '../extension/lib/portable_settings.js';
function storage(){
 const data={};
 return {data,async get(keys){return Object.fromEntries([].concat(keys).map(k=>[k,structuredClone(data[k])]));},async set(v){Object.assign(data,structuredClone(v));},async remove(k){delete data[k];}};
}
const cfg=(max)=>({configSource:'bundle',bundleConfigs:{raider:{max_raids:max}},poolIds:[151,4],taskTypes:['raider'],accountOrder:'reverse'});
const plan=(max)=>({name:'周末',snapshot:{_resolvedCfg:cfg(max)}});
test('archive a legacy scheme, reject stale writes, deduplicate unchanged saves and keep import history',async()=>{
 const local=storage();globalThis.chrome={storage:{local}};
 const id='sch_a_b';await local.set({pokefleet_schemes_v1:[{...plan(3),id,updatedAt:1}]});
 const history=await schemeHistory(id);assert.deepEqual(history.map(v=>v.revision),[1]);
 const results=await Promise.allSettled([saveScheme({...plan(5),id,expectedRevision:1}),saveScheme({...plan(7),id,expectedRevision:1})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((await getSchemeVersion(id,1)).snapshot._resolvedCfg.bundleConfigs.raider.max_raids,3);
 assert.equal((await getScheme(id)).revision,2);
 assert.equal((await saveScheme({...plan(5),id})).unchanged,true);
 await importSchemes({format:'pokefleet.schemes',schemes:[plan(8)]},true);
 assert.equal((await getScheme(id)).revision,3);assert.equal((await getSchemeVersion(id,2)).snapshot._resolvedCfg.bundleConfigs.raider.max_raids,5);
 assert.ok(exportPortableSettings(local.data).settings['pokefleet_scheme_history_'+id]);
 const diff=schemeDifferences(plan(3),plan(8));assert.equal(diff[0].before,'3');assert.equal(diff[0].after,'8');assert.match(diff[0].field,/团战场次/);
});
test('fixed reservation uses a selected version without changing time, original roster, run or other reservations; stale selection is atomic',async()=>{
 const local=storage(),r=new Reservations({storage:local,validateConfig:async c=>c});
 const old={...cfg(3),poolIds:[91,23],reservationOrdinals:{91:3,23:4}},v={...plan(5),id:'scheme',revision:2};
 const item={schemeId:'scheme',schemeRevision:1,status:'pending',cfg:old,at:140,repeat:'weekly',enabled:false,snapshotAt:100};
 await local.set({[RESERVATION_KEY]:{paused:true,items:[{...item,id:'sat'},{...item,id:'sun'},{...item,id:'work',status:'running'}]}});
 const pick=id=>({id,revision:1,snapshotAt:100});
 await assert.rejects(r.changeVersion(v,[pick('sat'),pick('work')]),/刷新/);
 assert.equal((await r.read()).items[0].schemeRevision,1);
 await r.changeVersion(v,[pick('sat')]);const state=await r.read(),updated=state.items[0];
 assert.equal(updated.cfg.bundleConfigs.raider.max_raids,5);assert.deepEqual(updated.cfg.poolIds,[91,23]);assert.deepEqual(updated.cfg.reservationOrdinals,old.reservationOrdinals);
 assert.equal(updated.at,140);assert.equal(updated.enabled,false);assert.equal(updated.repeat,'weekly');assert.equal(updated.cfg.accountOrder,'reverse');assert.equal(state.paused,true);
 assert.equal(state.items[1].schemeRevision,1);assert.equal(state.items[2].status,'running');
 await assert.rejects(r.changeVersion(v,[pick('sat')]),/刷新/);
 assert.throws(()=>applyVersionToFrozenRoster(old,{...cfg(4),anchorIds:[91]}),/名单重叠/);
 assert.throws(()=>applyVersionToFrozenRoster(old,{symbiosis:{enabled:true,pages:[{id:'a',cfg:cfg(5)}]}}),/对应/);
});
test('saved explicit presets preserve actual parameters when source preset subsequently changes or disappears',async()=>{
 const source={configSource:'preset',taskTypes:['raider'],presetIds:{raider:'preset'},presetPageId:'summer'};
 const live={id:'preset',name:'周末',taskType:'raider',config:{max_raids:3}};
 const repo={readPresetPage:async()=>({presets:{preset:live}})};
 const pinned=await bindPresetConfig(source,repo,{capture:true});live.config.max_raids=9;
 const validated=await bindPresetConfig(pinned,{readPresetPage:()=>{throw Error('deleted');}});
 assert.equal(validated.pinnedPresets.preset.config.max_raids,3);
 assert.equal((await bindPresetConfig(source,repo,{capture:true})).pinnedPresets.preset.config.max_raids,9);
});
test('historic drafts with the same preset keep the saved parameters after removal; new refs read current parameters',async()=>{
 const {captureSchemeConfig}=await import('../extension/lib/scheme_preset_snapshot.js');
 const base={configSource:'preset',taskTypes:['raider'],presetIds:{raider:'spring'},presetPageId:'local'};
 const old=await captureSchemeConfig(base,{readPresetPage:async()=>({presets:{spring:{id:'spring',taskType:'raider',name:'旧',config:{max_raids:3}}}})});
 const edited=await captureSchemeConfig({...base,batchSize:32},{readPresetPage(){throw Error('archived preset unexpectedly fetched');}},old);
 assert.equal(edited.pinnedPresets.spring.config.max_raids,3);
 const next=await captureSchemeConfig({...base,presetIds:{raider:'fall'}},{readPresetPage:async()=>({presets:{fall:{id:'fall',taskType:'raider',name:'新',config:{max_raids:5}}}})},old);
 assert.equal(next.pinnedPresets.fall.config.max_raids,5);assert.equal(Object.keys(next.pinnedPresets).length,1);
});

async function deletionFixture(){
 const local=storage();
 globalThis.chrome={storage:{local}};
 const {id}=await saveScheme(plan(3));
 await saveScheme({...plan(6),id});
 const other=await saveScheme({...plan(8),name:'其他方案'});
 const items=['pending','pending','running','done','pending'].map((status,i)=>({
   id:'r'+i,schemeId:i===4?other.id:id,schemeRevision:1,snapshotAt:100+i,
   status,enabled:i!==1,name:'预约'+i,mode:'after',cfg:cfg(3)
 }));
 await local.set({[RESERVATION_KEY]:{items,paused:true}});
 const queue=new Reservations({storage:local});
 const remove=(targets,version=2)=>queue.removeScheme(id,targets,update=>deleteScheme(id,version,update));
 const refs=await queue.references(id);
 return {local,id,other,items,queue,remove,refs};
}

test('deleting only the selected scheme keeps frozen reservations and unrelated schemes',async()=>{
 const {local,id,other,items,queue,remove}=await deletionFixture();
 await remove([]);
 assert.equal(await getScheme(id),null);
 assert.equal(local.data['pokefleet_scheme_history_'+id],undefined);
 assert.equal((await getScheme(other.id)).name,'其他方案');
 assert.deepEqual(await queue.read(),{items,paused:true});
});

test('explicit removal includes only reviewed pending reservations and retains running jobs and history',async()=>{
 const {id,items,queue,remove,refs}=await deletionFixture();
 await remove(refs.filter(r=>r.status==='pending'));
 assert.equal(await getScheme(id),null);
 assert.deepEqual(await queue.read(),{items:items.slice(2),paused:true});
});

test('stale selection, modified reservations, duplicate targets and foreign references abort deletion',async()=>{
 const {local,id,other,items,queue,remove,refs}=await deletionFixture();
 const initial=structuredClone(local.data);
 await assert.rejects(remove([],1),/变更/);
 await assert.rejects(remove([refs[0],refs[0]]),/变更/);
 await assert.rejects(remove([refs[2]]),/变更/);
 await assert.rejects(remove(await queue.references(other.id)),/变更/);
 assert.deepEqual(local.data,initial);
 items[1].status='launching';
 await local.set({[RESERVATION_KEY]:{items,paused:true}});
 await assert.rejects(remove(refs.slice(0,2)),/变更/);
 assert.equal((await getScheme(id)).revision,2);
 assert.deepEqual((await queue.read()).items,items);
});
