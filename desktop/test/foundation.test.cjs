const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {ProfileStore}=require('../src/store.cjs');const {DurableScheduler}=require('../src/scheduler.cjs');
const crypt={encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
test('profile/area isolation, defaults, durable state, session tokens expire on restart',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pf-store-')),file=path.join(dir,'data.db');let s=new ProfileStore(file,crypt);
 s.set('a','local',{cid:1,remaining:480000});s.set('b','local',{cid:2});s.set('a','session',{token:'test-only'});
 assert.deepEqual(s.get('a','local',{cid:0,missing:true}),{cid:1,missing:true});assert.equal(s.get('b','local','cid').cid,2);
 s.close();s=new ProfileStore(file,crypt);assert.equal(s.get('a','local','remaining').remaining,480000);assert.deepEqual(s.get('a','session'),{});
 s.remove('a','local','cid');assert.deepEqual(s.get('a','local',['cid']),{});s.close();fs.rmSync(dir,{recursive:true});
});
test('alarms remain scoped, survive reconstruction and retain in-flight recovery',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pf-alarm-'));const s=new ProfileStore(path.join(dir,'data.db'),crypt);let now=1000,seen=[];
 const a=new DurableScheduler(s,async(p,e)=>seen.push(p+':'+e.name),()=>now);
 a.enable('a');a.enable('b');a.create('a','fleet',{when:1200});a.create('b','fleet',{when:1300});await a.tick();assert.equal(seen.length,0);
 now=1250;await a.tick();assert.deepEqual(seen,['a:fleet']);assert.ok(a.get('a','fleet').scheduledTime>now);
 const b=new DurableScheduler(s,async(p,e)=>seen.push(p+':'+e.name),()=>now);b.enable('b');now=1400;await b.tick();assert.deepEqual(seen,['a:fleet','b:fleet']);
 assert.equal(b.clear('b','fleet'),true);assert.equal(a.get('a','fleet').name,'fleet');s.close();fs.rmSync(dir,{recursive:true});
});
