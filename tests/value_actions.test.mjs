import assert from 'node:assert/strict';
import test from 'node:test';
import {friendCodes,numberedLabels,sendValueInvites} from '../extension/lib/value_actions.js';
test('frozen order, optional prefix, width and a leading-zero friend code',()=>{
  assert.deepEqual(numberedLabels([{id:43},{id:9}], '极巨', 9,3),[{id:43,label:'极巨009'},{id:9,label:'极巨010'}]);
  assert.deepEqual(friendCodes('0123 4567 8901\n012345678901'),['012345678901']);
  assert.throws(()=>friendCodes('1234'));
});
test('confirmed and ambiguous pairs are never resent across job restarts',async()=>{
  const db={},sent=[],sessions={ensure:async()=>{},release:async()=>{},status:async()=>null};
  const io={storage:{get:async()=>structuredClone(db),set:async row=>Object.assign(db,structuredClone(row))},
    sessions,check:async()=>{},api:{request:async(path,opt)=>{
      assert.equal(path,'/api/game/send_friend_invite');assert.equal(opt.noAuthRetry,true);
      sent.push([opt.credentialId,opt.body.friend_code]);
      if(opt.body.friend_code.endsWith('2'))throw Error('timeout');
      return {result:'SUCCESS'};
    }}};
  const codes=['000000000001','000000000002'];
  for(const id of [15,15,22])await assert.rejects(sendValueInvites({id,codes},io),/结果未知/);
  assert.deepEqual(sent,[[15,codes[0]],[15,codes[1]],[22,codes[0]],[22,codes[1]]]);
});
