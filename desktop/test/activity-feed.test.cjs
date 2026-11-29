const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createFeed,parseCalendar,parseNews,merge,parseArticle}=require('../src/activity-feed.cjs');
const event=(id='local-event')=>({eventID:id,name:'Singapore Stamp Rally',link:'https://leekduck.com/events/'+id+'/',extraData:{spotlight:{bonus:'2× Stardust',list:[{name:'Pikachu'}]}}});
const html=title=>'<a href="/news/local-event"><pg-date-format timestamp="12345678"></pg-date-format><div class="_newsCardTitle_13">'+title+'</div></a>';
test('verified links, missing dates, regional scope and bilingual merge',()=>{
 const records=parseCalendar(JSON.stringify([event(),{...event(),link:'https://example.com/'}]));
 assert.equal(records.length,1);assert.equal(records[0].start,'');assert.deepEqual(records[0].pokemon,['Pikachu']);
 const merged=merge({calendar:{rows:records},en:{rows:parseNews(html('Singapore &amp; friends'),'en')},zh:{rows:parseNews(html('新加坡集章'),'zh')}});
 assert.equal(merged.news.length,1);assert.equal(merged.events[0].official.title,'新加坡集章');assert.equal(merged.news[0].enTitle,'Singapore & friends');assert.deepEqual(merged.events[0].places,['新加坡']);assert.deepEqual(merged.events[0].tags,['盖章']);
 assert.throws(()=>parseNews('maintenance','en'));
});
test('official article schedule is shown verbatim separately from the calendar',()=>{
 assert.deepEqual(parseArticle('<article><p>台灣時間2026年12月5日14:00～17:00</p><p>這次活動將會在當地舉行，請前往參加。</p></article>'),{schedule:'台灣時間2026年12月5日14:00～17:00',intro:'這次活動將會在當地舉行，請前往參加。'});
});
test('single flight, per-source cache, changed dates, restart and failed refresh',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pf-activities-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 let time=1e9,calls=0,failed=false,end='2026-12-05T17:00:00';
 const opts={file:path.join(dir,'cache.json'),now:()=>time,fetchText:async url=>{calls++;if(url.includes('raw.github'))return JSON.stringify([{...event(),end}]);if(failed)throw Error('network');return html('New');}};
 let feed=createFeed(opts);await Promise.all([feed.refresh(),feed.refresh(),feed.refresh(true)]);assert.equal(calls,3);
 await feed.refresh();assert.equal(calls,3);
 time+=610000;end='2026-12-06T17:00:00';failed=true;const updated=await feed.refresh();
 assert.equal(updated.events[0].changed.to,'2026-12-05T17:00:00');assert.equal(updated.news.length,1);assert.equal(updated.errors.zh,'network');
 feed=createFeed(opts);const saved=await feed.refresh();assert.equal(saved.events[0].end,end);assert.ok(saved.checked.zh<saved.checked.calendar);
});

test('event detail parses bonus and reward text without importing remote markup',()=>{
 const {parseEventDetail}=require('../src/activity-feed.cjs');
 assert.deepEqual(parseEventDetail('<meta name="description" content="Meet Pikachu!"><div class="bonus-text"><strong>2×</strong> Candy</div>'),{intro:'Meet Pikachu!',bonuses:['2× Candy']});
});
