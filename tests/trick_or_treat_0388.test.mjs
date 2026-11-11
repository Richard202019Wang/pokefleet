import assert from 'node:assert/strict';
import {TASK_TYPES,LpmApi} from '../extension/lib/api.js';
import {normalizeRefill,validateRefill,observeRefillJob} from '../extension/lib/fleet_refill.js';
assert.ok(!TASK_TYPES.includes('trick_or_treat'));
assert.throws(()=>new LpmApi().createTask(1,'trick_or_treat'),/已下线/);
for(const type of ['researcher','item_cleanup','box_cleanup','friend_manager','buddy_manager','adventure_effect','incubator','mega_rotator']){
 const cfg={taskTypes:[type],configSource:'preset',refill:normalizeRefill({enabled:true,independent:true,targetBattles:3})};
 validateRefill(cfg);
 const job={cid:12,stage:'running',deadline:60000,progressAt:0,taskId:'job'};
 const task={credential_id:12,id:'job',status:'running'};
 observeRefillJob(job,[task,{...task,id:'old',status:'completed'}],cfg,100);
 assert.equal(job.stage,'running');
 observeRefillJob(job,[{...task,status:'completed'}],cfg,200);
 assert.equal(job.outcome,'done');
}
