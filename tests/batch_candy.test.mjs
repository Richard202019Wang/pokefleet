import assert from 'node:assert/strict';
import { normalizeCandyConfig as norm, validateCandyConfig, selectCandySpecies as select, candyAmount, parseCandySpecies, createBatchCandy, BATCH_CANDY_KEY } from '../extension/lib/fleet_candy.js';
import { createInventoryActions } from '../extension/lib/inventory_actions.js';
import { CANDY_INTENT_PREFIX, withCandyAccount } from '../extension/lib/candy_guard.js';
let checks = 0;
const eq = (a,b,label) => { assert.deepEqual(a,b,label); checks++; };
const rejects = async (fn,re) => { await assert.rejects(fn,re); checks++; };
const cfg = (more = {}) => norm({ enabled:true, preview:false, preferred:[150,384],
  regular:{enabled:true,amount:10,reserve:100,accountCap:20,budget:15}, ...more });
const rows=[{speciesId:150,name:'Mewtwo',iv:90,shiny:1},{speciesId:384,name:'Rayquaza',iv:100,attackIv:15,defenseIv:15,staminaIv:15,shadow:1}];
eq(norm().enabled,false,'off by default');eq(norm().preview,true,'preview by default');eq(norm().xl.enabled,false,'XL disabled by default');
eq(parseCandySpecies('150，#384\n150;483'),[150,384,483],'ordered dedupe');
assert.throws(()=>parseCandySpecies('Mewtwo'),/图鉴/);checks++;
eq(select(rows,cfg()).speciesId,150,'fixed list wins');
eq(select(rows,cfg({excluded:[150]})).speciesId,384,'exclude wins fixed');
eq(select(rows,cfg({minIv:95})).speciesId,384,'min IV wins fixed');
eq(select(rows,cfg({strategy:'priority',preferred:[25]})),null,'fixed only never arbitrary fallback');
eq(select(rows,cfg({preferred:[25],weights:{shiny:1,shadow:100}}),()=>0.99).speciesId,384,'weighted fallback');
eq(select(rows,cfg({strategy:'weighted',weights:{shiny:100,shadow:1}}),()=>0).speciesId,150,'weights user controlled');
eq(select(rows,cfg({strategy:'highest',weights:{shiny:1,perfect:10,shadow:2}})).speciesId,384,'highest total priority');
eq(select([...Array(500).fill(rows[0]),rows[1]],cfg({strategy:'weighted',weights:{shiny:1,shadow:1}}),()=>0.51).speciesId,384,'duplicates not extra tickets');
eq(select([{speciesId:1,name:'A',pvpGreat:{rank:10,capped:true}}],cfg({strategy:'weighted',weights:{gl:10}})),null,'capped PvP excluded');
eq(select([{speciesId:1,name:'A',pvpUltra:{rank:10}}],cfg({strategy:'weighted',weights:{ul:10}})).speciesId,1,'real UL rank');
eq(select([{speciesId:1,cp:1499}],cfg({strategy:'weighted',weights:{gl:10}})),null,'CP alone is not PvP rank');
eq(select(rows,cfg({strategy:'weighted',weights:{}})),null,'zero weights no candidate');
eq(candyAmount(107,cfg().regular,15),7,'reserve clamps');
eq(candyAmount(200,cfg().regular,3),3,'batch budget clamps');
eq(candyAmount(99,cfg().regular,15),0,'reserve prevents debit');
eq(candyAmount(200,{...cfg().regular,mode:'percent',amount:33,accountCap:100},100),33,'percentage of excess not total');
eq(candyAmount(250,{...cfg().regular,mode:'excess'},100),20,'excess account cap');
eq(candyAmount(NaN,cfg().regular,100),0,'bad balance no debit');
for (const bad of [cfg({regular:{enabled:true,mode:'percent',amount:101,accountCap:5,budget:10}}),cfg({regular:{enabled:true,budget:0}}),cfg({regular:{enabled:false}})]) {
  assert.throws(()=>validateCandyConfig(bad));checks++;
}

function harness(options={}) {
  const data={}; const posts=[]; const reads=[]; const counts=new Map(); let mode=options.mode??'success'; let live=true;
  const storage={get:async k=>({[k]:structuredClone(data[k])}),set:async obj=>{
    if(options.failWrite?.(obj)) throw new Error('storage failed');
    Object.assign(data,structuredClone(obj));
  }};
  const balance = id => { if(!counts.has(id)) counts.set(id,{1301:150,1302:30});return counts.get(id); };
  const api={
    sessionStatus:async()=>{reads.push('status');return {sessions:live?Array.from({length:5},(_,i)=>({credential_id:i+1,status:'online'})):[]};},
    getPlayer:async()=>options.player ?? ({maxItemStorage:1000,total_items:500}),
    syncPokemon:async id=>{reads.push('pokemon:'+id);if(options.readError)throw options.readError;return {data:[{pokedex_id:150,pokemon_id:'999999999999999999',pokemon_name:'Mewtwo',shiny:1}]};},
    syncInventory:async id=>{reads.push('items:'+id);return {data:{items:Object.entries(balance(id)).map(([item_id,count])=>({item_id:Number(item_id),count}))}};},
    useRareCandy:async(id,species,count,itemId)=>{
      posts.push({id,species,count,itemId});
      const saved=data[CANDY_INTENT_PREFIX+id];
      eq(saved.state,'submitting','intent durable before POST');
      eq(Object.values(data[BATCH_CANDY_KEY].entries).some(e=>e.actions.some(a=>a.state==='submitting')),true,'journal durable before POST');
      if(mode==='timeout') {balance(id)[itemId]-=count;throw new Error('lost response');}
      if(mode==='raid')throw Object.assign(new Error('raid in progress'),{status:409});
      if(mode==='408')throw Object.assign(new Error('request timeout'),{status:408});
      if(mode==='500')throw Object.assign(new Error('backend restarting'),{status:500});
      if(mode==='ambiguous')return {ok:true};
      if(mode==='denied')return {status:'FAILED'};
      balance(id)[itemId]-=count;return {status:'SUCCESS'};
    },
  };
  const runner=()=>createBatchCandy({api,storage});
  const args=(id=1,more={})=>({runId:'run1',scope:'0:0:0',batchKey:'0:0:0:1',credential:{id},config:cfg(),...more});
  return {data,storage,api,runner,args,posts,reads,balance,setMode:v=>{mode=v;},setLive:v=>{live=v;}};
}
{
  const h=harness(), run=h.runner();
  eq((await run.runAccount(h.args(1,{config:cfg({preview:true})}))).state,'preview','preview state');
  eq(h.posts.length,0,'preview sends no POST');eq(h.balance(1)[1301],150,'preview no debit');
  eq(h.data[CANDY_INTENT_PREFIX+'1'],undefined,'preview no mutation intent');
  eq((await run.runAccount(h.args(2,{config:cfg({preview:true})}))).actions[0].count,5,'preview budget shared');
}
{
  const h=harness({player:{maxItemStorage:500}});
  const result=await h.runner().runAccount(h.args(1,{config:cfg({bagThreshold:90})}));
  eq(result.state,'skipped','unknown bag usage skips percentage trigger');
  eq(result.reason.includes('真实背包占用量'),true,'unknown bag usage is explained');
  eq(h.posts.length,0,'unknown bag usage never spends Candy');
}
{
  const h=harness(), run=h.runner();
  const a=await run.runAccount(h.args());eq(a.state,'success','execute success');eq(h.balance(1)[1301],140,'exact count');
  eq((await h.runner().runAccount(h.args())).replaySkipped,true,'worker restart / whole batch retry skipped');eq(h.posts.length,1,'no repeat POST');
  eq((await run.runAccount(h.args(2))).actions[0].count,5,'budget remaining to second account');
  eq((await run.runAccount(h.args(3))).state,'skipped','budget spent blocks rest');
  eq((await run.runAccount(h.args(4,{batchKey:'0:0:0:2'}))).actions[0].count,10,'new batch resets budget');
  eq((await run.runAccount(h.args(1,{scope:'0:1:0',batchKey:'0:1:0:3'}))).state,'success','sym page has separate scope');
}
for(const mode of ['timeout','408','500','ambiguous']) {
  const h=harness({mode});
  eq((await h.runner().runAccount(h.args())).state,'unknown',mode+' unknown');
  eq((await h.runner().runAccount(h.args(1,{runId:'run2'}))).state,'unknown',mode+' blocks new run');
  eq(h.posts.length,1,mode+' never replayed');
}
for(const mode of ['raid','denied']) {
  const h=harness({mode});
  eq((await h.runner().runAccount(h.args(1,{config:cfg({xl:{enabled:true,amount:1,reserve:0,accountCap:1,budget:2}})}))).state,'rejected',mode+' rejected');
  eq(h.posts.length,1,mode+' no XL fallback or retry');eq(h.balance(1)[1301],150,mode+' no debit');
}
{
  const h=harness();
  const c=cfg({xl:{enabled:true,amount:2,reserve:20,accountCap:5,budget:20}});
  const a=await h.runner().runAccount(h.args(1,{config:c}));
  eq(a.actions.map(x=>x.itemId),[1301,1302],'normal XL distinct');
  eq(h.balance(1),{1301:140,1302:28},'separate balances');
  eq(h.posts.every(p=>p.species===150),true,'one species both types');
}
{
  const h=harness();h.setLive(false);
  eq((await h.runner().runAccount(h.args())).state,'skipped','offline skipped');eq(h.posts.length,0,'offline no relog or debit');
}
{
  const h=harness();
  eq((await h.runner().runAccount(h.args(1,{config:cfg({bagThreshold:90})}))).state,'skipped','per-account bag trigger');
  eq(h.posts.length,0,'below threshold no debit');
}
{
  const h=harness({failWrite:obj=>Object.keys(obj).some(k=>k.startsWith(CANDY_INTENT_PREFIX))});
  await rejects(()=>h.runner().runAccount(h.args()),/storage/);eq(h.posts.length,0,'no POST if durable guard fails');
  eq((await h.runner().runAccount(h.args())).state,'unknown','partial checkpoint safely blocks retry');
}
{
  const h=harness({readError:Object.assign(new Error('503 read'),{status:503})});
  await rejects(()=>h.runner().runAccount(h.args()),/503/);eq(h.posts.length,0,'read failure no mutation');
}
{
  const h=harness();
  await rejects(()=>h.runner().runAccount(h.args(1,{assertActive:async()=>{throw new Error('STOP');}})),/STOP/);
  eq(h.posts.length,0,'stop guard no POST');
  let release;const first=withCandyAccount(1,()=>new Promise(r=>{release=r;}));
  await rejects(()=>h.runner().runAccount(h.args()),/正在读取或使用/);release();await first;
}
{
  const h=harness({mode:'timeout'});await h.runner().runAccount(h.args());
  const manual=createInventoryActions({api:h.api,storage:h.storage,getPokemon:async()=>({key:'1:p',credentialId:'1',speciesId:150}),saveItems:async()=>{}});
  const intent=await manual.prepare({credentialId:1,pokemonKey:'1:p'});
  eq(intent.needsReview,true,'manual read does not silently clear unknown');
  eq((await h.runner().runAccount(h.args(1,{runId:'run2'}))).state,'unknown','read only still blocked');
  eq((await manual.acknowledge({credentialId:1,token:intent.token})).state,'reviewed','explicit review can unlock without spending');
  h.setMode('success');eq((await h.runner().runAccount(h.args(1,{runId:'run3'}))).state,'success','next run after review allowed');
  await rejects(()=>manual.acknowledge({credentialId:1,token:intent.token}),/读取/);
}
console.log(`Batch Candy: ${checks} assertions passed`);
// Parallel accounts reserve from one durable batch budget before any POST.
{
 const h=harness(), run=h.runner(), results=await Promise.all([1,2,3,4].map(id=>run.runAccount(h.args(id))));
 eq(h.posts.reduce((n,p)=>n+p.count,0),15,'parallel batch never exceeds shared budget');
 eq(Object.keys(h.data[BATCH_CANDY_KEY].entries).length,4,'parallel journals retain every account');
 eq(results.filter(r=>r.state==='success').length,2,'only funded accounts post');
}
{
 const h=harness(),run=h.runner();await Promise.all([run.runAccount(h.args(1)),run.runAccount(h.args(2,{runId:'other-run'}))]);
 eq((await run.runAccount(h.args(1))).replaySkipped,true,'another run cannot erase debit journal');
 eq((await run.runAccount(h.args(3))).actions[0].count,5,'another run cannot reset first run budget');
}
