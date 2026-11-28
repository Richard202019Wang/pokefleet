import test from 'node:test';
import assert from 'node:assert/strict';
import {parallelActivity,archivedTrainingActivities,dailyActivities} from '../extension/lib/batch_overview.js';
import {buildOutlook} from '../extension/lib/session_outlook.js';
import {runOverviewKeys,projectCurrentRun} from '../extension/lib/overview_projection.js';
import {trainingOverviewHeader} from '../extension/lib/training_batch_store.js';
import {createBatchOverviewCache} from '../desktop/src/batch-overview-cache.cjs';

test('training overview reads only lane cursors and scope, pending and closing are per account',async()=>{
  const key='pokefleet_training_v1',prefix=key+':t';
  const head={id:'t',state:'paused',shardedTraining:1,shardLaneCount:2};
  const lane=(accountIndex,pending)=>({lane:{values:{[key]:{accountIndex,pending,state:'paused'}}}});
  const data={[prefix+':scope']:{accountIds:[1,2,3,4]},[prefix+':lane:0']:lane(2,null),[prefix+':lane:1']:lane(1,{cid:4,secret:'never-emit'})};
  let reads=0;
  const header=await trainingOverviewHeader({get:async keys=>{reads++;assert.deepEqual(keys,Object.keys(data));return data;}},key,head);
  const a=parallelActivity('training',header,{owned:[{cid:4,phase:'closing'},{cid:'4',phase:'online'}]});
  assert.equal(reads,1);assert.equal(a.done,3);assert.equal(a.total,4);assert.equal(a.pending,1);
  assert.equal(a.cleaning,1);assert.deepEqual(a.sessions,[{cid:4,phase:'closing',owned:true}]);assert.ok(!JSON.stringify(a).includes('never-emit'));
  assert.deepEqual(archivedTrainingActivities([{id:'arch',stoppedSessions:[{cid:4},{cid:5}],cleanup:{rows:[{cid:4,state:'released'}]}}]).map(a=>[a.archived,a.cleaning,a.sessions[0].cid]),[[true,1,5]]);
});

test('rename reports deduplicated finished accounts and includes unresolved requests after pause',()=>{
  const a=parallelActivity('rename',{id:'rename',state:'review',parallel:{accountIds:[1,2,3],lanes:[
    {values:{pokefleet_trainer_rename_v1:{rows:[{cid:1,status:'success'},{cid:2,status:'failed'}]}}},
    {values:{pokefleet_trainer_rename_v1:{rows:[{cid:1,status:'skipped'},{cid:3,status:'checking'}],pending:{cid:3}}}}
  ]}},null);
  assert.deepEqual([a.done,a.total,a.pending,a.attention],[2,3,1,true]);
});

test('daily names only reads its own two keys and gifts or waiting daily lists retain their destination',async()=>{
  const data={pokefleet_daily_names_job_v1:{id:'n',listId:'l',state:'running',rows:[{cid:1,state:'done'},{cid:2,state:'reading'}]},
    pokefleet_daily_name_sessions_v1:{2:{cid:2,phase:'activating'}},
    pokefleet_daily_gifts_v1:{token:'g',listId:'l',state:'done',rows:[{mainId:2,state:'review'}]},
    pokefleet_daily_interaction_v1:[{id:'l',activeRun:{groupId:'group2',runId:'running-fleet',state:'running'}}]};
  let read;
  const storage={get:async keys=>{read=keys;return Object.fromEntries(keys.filter(k=>k in data).map(k=>[k,data[k]]));}};
  const [n]=await dailyActivities(storage,['dailyNames']);assert.equal(read.length,2);assert.deepEqual([n.listId,n.done,n.total,n.sessions.length],['l',1,2,1]);
  data.pokefleet_daily_interaction_v1.push({id:'paused',state:'ready',activeRun:{state:'review'}});
  const [g,l,review]=await dailyActivities(storage,['dailyGifts','daily']);assert.equal(g.pending,1);assert.equal(l.groupId,'group2');assert.equal(l.runId,'running-fleet');assert.equal(review.listId,'paused');assert.equal(review.pending,1);
});

test('physical slots deduplicate overlap, never count offline readers, and attribute closing and activating sessions',()=>{
  const live={max_sessions:8,sessions:[{credential_id:10,status:'active'}]};
  const activities=[{kind:'rename',label:'改名',sessions:[{cid:10,phase:'closing',owned:true},{cid:11,phase:'activating',owned:true}]},
    {kind:'dailyNames',label:'补名字',sessions:[{cid:10,phase:'checking'},{cid:12,phase:'checking'}]}];
  const summary=buildOutlook({status:live,activities,sessionLogs:{pokefleet_rename_session_v1:{cid:10,phase:'closing'}}});
  assert.equal(summary.available,6);assert.equal(summary.online,1);assert.deepEqual(summary.rows.map(r=>r.cid),[10,11]);
  assert.deepEqual(summary.rows[0].owners,['改名','补名字 · 使用已有会话']);assert.equal(summary.rows[0].closing,true);
});

test('current run handles only one group and never reads form, validation context, or another group',()=>{
  const keys=runOverviewKeys('west');
  assert.deepEqual(keys,['pokefleet_fleet_group_west','pokefleet_fleet_group_west_timing_history','pokefleet_jobs']);
  const row=projectCurrentRun({}, {id:'p',name:'test',ready:true},'west');assert.deepEqual(row.groups.map(g=>[g.id,g.runtime.kind]),[['west','idle']]);
});

test('overview cache shares an in-flight read, refreshes only changed kinds and surfaces a partial failure',async()=>{
  let fail=false,unblock;const gate=new Promise(r=>unblock=r),calls=[];
  const cache=createBatchOverviewCache(async(p,kinds)=>{calls.push(kinds);await gate;
    return Object.fromEntries(kinds.map(k=>k==='rename'&&fail?['errors',{rename:'read failed'}]:[k,[{kind:k,active:false}]]));
  });
  const engine={ready:true};const first=cache.read('p',engine),second=cache.read('p',engine);
  cache.invalidate(engine,['pokefleet_training_v1:id:lane:0']);unblock();
  assert.deepEqual(await first,await second);assert.equal(calls.length,1);
  await cache.read('p',engine);assert.deepEqual(calls[1],['training']);await cache.read('p',engine);assert.equal(calls.length,2);
  fail=true;cache.invalidate(engine,['pokefleet_rename_session_v1','pokefleet_daily_names_job_v1']);
  const partial=await cache.read('p',engine);assert.match(partial.activityError,/read failed/);assert.equal(partial.activities.length,6);
  fail=false;await cache.read('p',engine);assert.deepEqual(calls.at(-1),['rename']);
});
