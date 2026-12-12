import test from 'node:test';
import assert from 'node:assert/strict';
import {createGiftJournal, giftJournalPage, GIFT_JOURNAL, GIFT_JOURNAL_INDEX, GIFT_RECEIPT_DAYS} from '../extension/lib/daily_gift_journal.js';

const day = 86400000;
function fixture() {
  const db = {}, reads = [], writes = [];
  return {
    get: async key => { reads.push(key);return {[key]:structuredClone(db[key])}; },
    set: async changes => { writes.push(changes);Object.assign(db,structuredClone(changes)); },
    remove: async key => { delete db[key]; },
    db,reads,writes
  };
}
test('legacy gift barrier rotates days, trims only conclusive old outcomes, and reopens after restart', async () => {
  const s=fixture();
  let now=Date.UTC(2026,11,12,23,59),past=now-(GIFT_RECEIPT_DAYS+1)*day;
  s.db[GIFT_JOURNAL]={
    old:{state:'confirmed',at:past},denied:{state:'rejected',at:past},
    missing:{state:'unknown',at:past},inFlight:{state:'pending',at:past},
    noTime:{state:'unknown'},current:{state:'confirmed',at:now}
  };
  const journal=createGiftJournal(s,()=>now);
  const rows=await journal.snapshot();
  assert.deepEqual([...rows.keys()].sort(),['current','inFlight','missing','noTime']);
  assert.equal(rows.get('missing').state,'unknown');
  assert.deepEqual(s.db[GIFT_JOURNAL],{});
  assert.ok(s.db[GIFT_JOURNAL_INDEX].pages.includes(giftJournalPage('inFlight',past)));
  assert.ok(s.db[GIFT_JOURNAL_INDEX].pages.includes(giftJournalPage('current',now)));
  const previous=now;now+=120000;
  await journal.update('next',(_,at)=>({state:'confirmed',at}));
  assert.ok(s.db[GIFT_JOURNAL_INDEX].pages.includes(giftJournalPage('next',now)));
  assert.notEqual(giftJournalPage('current',previous),giftJournalPage('current',now));
  await journal.update('inFlight',(_,at)=>({state:'rejected',at}));
  now+=(GIFT_RECEIPT_DAYS+1)*day;
  const restart=await createGiftJournal(s,()=>now).snapshot();
  assert.deepEqual([...restart.keys()].sort(),['missing','noTime']);
  assert.equal(s.db[giftJournalPage('current',previous)],undefined);
});
test('a 5400-account journal updates exactly one shard per ordinary receipt', async () => {
  const s=fixture(),at=Date.UTC(2026,11,10);
  s.db[GIFT_JOURNAL]=Object.fromEntries(Array.from({length:5400},(_,i)=>[i+'|p1|open|119',{mainId:i,state:'confirmed',at}]));
  const journal=createGiftJournal(s,()=>at);
  assert.equal((await journal.snapshot()).size,5400);
  assert.ok(s.db[GIFT_JOURNAL_INDEX].pages.length>32);
  s.reads.length=s.writes.length=0;
  const key='312|p1|open|119',name=giftJournalPage(key,at);
  await journal.update(key,row=>({...row,state:'rejected'}));
  assert.deepEqual(s.reads,[name]);assert.equal(s.writes.length,1);
  assert.deepEqual(Object.keys(s.writes[0]),[name]);
  assert.ok(Object.keys(s.writes[0][name]).length<200);
  assert.equal((await createGiftJournal(s,()=>at).snapshot()).size,5400);
});
test('migration failure and missing shards stop writes without losing the v1 barrier',async()=>{
  const s=fixture(),set=s.set;
  s.db[GIFT_JOURNAL]={first:{state:'pending',at:Date.now()}};
  const j=createGiftJournal(s);
  s.set=async()=>{throw Error('disk full')};
  await assert.rejects(j.update('first',()=>({state:'confirmed'})),/disk full/);
  assert.equal(s.db[GIFT_JOURNAL].first.state,'pending');
  s.set=set;await j.maintain();
  const page=s.db[GIFT_JOURNAL_INDEX].pages[0];
  delete s.db[page];
  await assert.rejects(j.update('first',()=>({state:'confirmed'})),/防重记录/);
  await assert.rejects(createGiftJournal(s).maintain(),/防重记录/);
});
