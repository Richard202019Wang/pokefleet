import {test} from 'node:test';
import assert from 'node:assert/strict';
import {jsonErrorPosition} from '../extension/ui/preset_import.js';

const key = 'pokefleet_assignments';
const preset = {id:'new',taskType:'routing',name:'Route',config:{field:1},updatedAt:1};
async function setup(t, {failAt, ackLost} = {}) {
  const data = {pokefleet_presets:{new:structuredClone(preset),old:{...preset,id:'old'},extra:{...preset,id:'extra',taskType:'researcher'}},
    [key]:{1:{routing:'old',researcher:'extra'},2:{routing:'old'}}};
  let writes = 0;
  globalThis.chrome = {storage:{local:{
    get:async k=>({[k]:structuredClone(data[k])}),
    set:async patch=>{
      if (patch[key]) {
        writes++;
        if (writes === failAt && !ackLost) throw Error('disk unavailable');
      }
      Object.assign(data,structuredClone(patch));
      if (writes === failAt && ackLost) throw Error('connection lost');
    },
  }}};
  t.after(()=>{delete globalThis.chrome;});
  const repo = await import('../extension/lib/presets.js?test=' + encodeURIComponent(t.name));
  return {data,repo,writes:()=>writes};
}
const rows = Array.from({length:5400},(_,index)=>({id:index+1,before:index<2?'old':null}));

test('5,400 assignments use six writes, preserve other tasks and skip already applied rows',async t=>{
  const {data,repo,writes}=await setup(t);
  const result=await repo.assignPresetBatch({rows,preset});
  assert.equal(writes(),6);
  assert.equal(result.succeeded.length,5400);
  assert.equal(Object.keys(data[key]).length,5400);
  assert.deepEqual(data[key][1],{routing:'new',researcher:'extra'});
  assert.deepEqual(data[key][5400],{routing:'new'});
  assert.deepEqual((await repo.assignPresetBatch({rows,preset})).succeeded,result.succeeded);
  assert.equal(writes(),6);
  assert.deepEqual((await repo.assignPresetBatch({clearAll:true,rows:[{id:1,before:{...data[key][1]}},{id:2,before:{routing:'old'}}]})).failed,[2]);
  assert.equal(writes(),7);
  assert.equal(data[key][1],undefined);
  assert.deepEqual(data[key][2],{routing:'new'});
});

test('failed writes return disjoint lists and do not advance the cached assignment map',async t=>{
  const {data,repo,writes}=await setup(t,{failAt:2});
  const result=await repo.assignPresetBatch({rows,preset});
  assert.equal(writes(),2);
  assert.deepEqual(result.succeeded,rows.slice(0,1000).map(r=>r.id));
  assert.deepEqual(result.failed,rows.slice(1000,2000).map(r=>r.id));
  assert.deepEqual(result.notAttempted,rows.slice(2000).map(r=>r.id));
  assert.equal((await repo.listAssignments())[1001],undefined);
  assert.deepEqual(await repo.listAssignments(),data[key]);
  const retry=await repo.assignPresetBatch({rows:rows.slice(1000),preset});
  assert.equal(retry.succeeded.length,4400);
  assert.equal(writes(),7);
  assert.equal(Object.keys(data[key]).length,5400);
});

test('a lost acknowledgement rereads storage and reports what actually persisted',async t=>{
  const {repo}=await setup(t,{failAt:1,ackLost:true});
  const result=await repo.assignPresetBatch({rows,preset});
  assert.equal(result.failed.length,0);
  assert.equal(result.succeeded.length,1000);
  assert.equal(result.notAttempted.length,4400);
});

test('reject stale presets and malformed requests before writing, keep concurrent edits intact',async t=>{
  const {data,repo,writes}=await setup(t);
  await assert.rejects(repo.assignPresetBatch({rows,preset:{...preset,config:{changed:true}}}),/变更/);
  await assert.rejects(repo.assignPresetBatch({rows:[rows[0],rows[0]],preset}),/重复/);
  await assert.rejects(repo.assignPresetBatch({rows:[{id:'__proto__',before:null}],preset}),/无效/);
  assert.equal(writes(),0);
  const a=await repo.assignPresetBatch({rows:[{id:1,before:null}],preset});
  assert.deepEqual(a.failed,[1]);
  assert.equal(data[key][1].routing,'old');
  await Promise.all([repo.assignPresetBatch({rows:[rows[0]],preset}),repo.assignPreset(1,'researcher',null)]);
  assert.deepEqual(data[key][1],{routing:'new'});
});

test('import preview distinguishes changed, same-name, identical and skipped and blocks stale saves',async t=>{
  const {repo,data}=await setup(t);
  const json={_lpm_manager_bundle:true,tools:{routing:{tag:1},researcher:{},unsupported:{}}};
  data.pokefleet_presets.new={...preset,source:'bundle',name:'routing'};
  data.pokefleet_presets.extra={...data.pokefleet_presets.extra,source:'manual',name:'researcher'};
  const first=await repo.previewPresetBundle(json);
  assert.deepEqual(first.changes.map(c=>[c.state,c.duplicate]),[['changed',true],['new',true]]);
  assert.deepEqual(first.skipped,['unsupported']);
  assert.deepEqual(data.pokefleet_presets.new.config,{field:1});
  await repo.savePreset({...data.pokefleet_presets.new,config:{tag:3}});
  await assert.rejects(repo.importBundle(json,{fingerprint:first.fingerprint}),/重新预览/);
  assert.deepEqual(data.pokefleet_presets.new.config,{tag:3});
  const next=await repo.previewPresetBundle(json);
  const result=await repo.importBundle(json,{fingerprint:next.fingerprint});
  assert.deepEqual([result.created,result.updated],[1,1]);
  assert.deepEqual((await repo.previewPresetBundle(json)).changes.map(c=>c.state),['same','same']);
});

test('JSON input errors point to the original line even with blank lines or token-only messages',()=>{
  for(const [raw,line] of [['\n\n{\n "name": bad\n}',4],['{\n"a":1,\n}',3],['{\n"x":\n}',3],['{\n "x":1',2]]){
    assert.throws(()=>JSON.parse(raw),error=>{
      const located=jsonErrorPosition(raw,error);
      assert.equal(located.line,line);
      assert.equal(located.offset,raw.split('\n').slice(0,line-1).join('\n').length+located.column);
      return true;
    });
  }
});

test('last progress survives reload and ignores background-only changes',async t=>{
  await setup(t);
  const jobs=await import('../extension/lib/jobs.js?183');
  const {id}=await jobs.createJob('import',{total:100});
  await jobs.patchJob(id,{done:1});
  const first=jobs.publicJob(await jobs.getJob(id));
  assert.ok(first.lastProgressAt);
  await new Promise(resolve=>setTimeout(resolve,5));
  await jobs.patchJob(id,{done:1,cursor:2});
  const reloaded=await import('../extension/lib/jobs.js?183-reloaded');
  assert.equal(reloaded.publicJob(await reloaded.getJob(id)).lastProgressAt,first.lastProgressAt);
  await reloaded.patchJob(id,{message:'updated'});
  assert.ok((await reloaded.getJob(id)).lastProgressAt>first.lastProgressAt);
});
