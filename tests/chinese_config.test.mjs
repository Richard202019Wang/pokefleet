import assert from 'node:assert/strict';
import { parseChineseConfig as parse } from '../extension/lib/chinese_config.js';
const context={current:{_taskOrder:['raider','stamp_rally']},tasks:[['raider','团战'],['stamp_rally','集章']]};
const p=parse('账号1到100，倒序，每批20个，开启车头模式，任务：集章，所有没盖满的，集章按完成状态结束，上限20分钟，开启无人值守',context);
assert.equal(p['fleet-range-to'],100);assert.equal(p['fleet-account-order'],'reverse');assert.equal(p['fleet-stamp-end'],'status');assert.deepEqual(p._checkedTasks,['stamp_rally']);assert.equal(p['fleet-auto-size'],false);
assert.equal(parse('恢复无进展2分钟；恢复总上限20分钟',context)['fleet-recovery-total'],20);
assert.deepEqual(parse('任务顺序：集章→raid',context)._taskOrder,['stamp_rally','raider']);
for(const text of ['每批20个，每批30个','开启车头模式，随便帮我优化一下','账号100到1','每批20个然后偷偷启动','任务：未知','账号一到十'])assert.throws(()=>parse(text,context));
assert.deepEqual(context.current._taskOrder,['raider','stamp_rally']);
const natural=parse('账号1–100，正序，车头模式运行盖章，没盖完的都盖章',context);
assert.equal(natural['fleet-tether'],true);assert.equal(natural['fleet-stamp-scope=all'],true);assert.deepEqual(natural._checkedTasks,['stamp_rally']);
assert.equal(natural['fleet-stamp-end'],undefined);assert.equal(natural['fleet-stamp-shiny'],undefined);
try{parse('账号1-100，正序，别的帮我想想',context);assert.fail();}catch(e){assert.equal(e.changes['fleet-range-to'],100);assert.deepEqual(e.unsupported,['别的帮我想想']);}
console.log('Chinese local parser: preview-only, conflicts and unknown clauses passed');
