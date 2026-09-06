import assert from 'node:assert/strict';
import fs from 'node:fs';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL);
import { normalizeInventorySnapshot as normalize, matchesPokemon, hasCostume, isPerfectPokemon, formatIv } from '../extension/lib/inventory_normalize.js';
import { artworkCandidates, resolveLocationCard, loadLocationCardAssets } from '../extension/inventory/assets.js';
import * as db from '../extension/lib/inventory_db.js';
import { exportInventoryArchive, restoreInventoryArchive } from '../extension/lib/inventory_archive.js';
import { zipSync, strToU8 } from '../extension/lib/vendor/fflate.js';
import { createInventoryActions } from '../extension/lib/inventory_actions.js';
import { LpmApi } from '../extension/lib/api.js';
let checks = 0;
const eq=(a,b,label)=>{assert.deepEqual(a,b,label);checks++;};
const rejects=async(fn,re)=>{await assert.rejects(fn,re);checks++;};
const raw={pokedex_id:150,pokemon_id:'18446744073709551001',pokemon_name:'Mewtwo',alignment:1,costume:4,shiny:1,
  individual_attack:15,individual_defense:15,individual_stamina:15,pvp_great:{rank:12,pokemon:151,cp:1499,level:21.5,capped:true},
  pvp_ultra:{rank:2000,pokemon:150,cp:2498,level:28}};
const snap=(cid,at=100,rows=[raw])=>normalize({credential:{id:cid,label:'Account '+cid},player:{maxItemStorage:100},
  pokemon:{data:rows},inventory:{data:{items:[{item_id:1301,count:40},{item_id:1302,count:3}]}},capturedAt:at});
const s=snap(1), mon=s.pokemon[0];
eq(mon.shadow,1,'alignment shadow');eq(mon.instanceId,raw.pokemon_id,'64-bit id preserved');
eq(mon.pvpGreat.rank,12,'GL rank retained');eq(mon.pvpGreat.speciesId,151,'evolution target retained');
eq(mon.pvpGreat.capped,true,'capped retained');eq(mon.pvpUltra.cp,2498,'UL target cp retained');
eq(formatIv(84.4444444),'84.44','2-place IV');eq(formatIv(null),'?','missing IV');
eq(isPerfectPokemon(mon),true,'perfect');eq(isPerfectPokemon({...mon,attackIv:14,iv:100}),false,'components override rounded percentage');
eq(isPerfectPokemon({iv:99.999}),false,'do not round into perfect');
for(const costume of [null,0,'0','','NONE','COSTUME_UNSET']) eq(hasCostume({costume}),false,'non-costume '+costume);
eq(hasCostume(mon),true,'costume present');
for(const query of ['shadow','暗影','4*','4★','costume','gl']) eq(matchesPokemon(mon,{query,pvpMaxRank:100}),true,'shortcut '+query);
eq(matchesPokemon(mon,{pvpLeague:'ul',pvpMaxRank:100}),false,'poor UL rejected');
eq(matchesPokemon({...mon,pvpGreat:null},{pvpLeague:'gl'}),false,'unknown rank not eligible');
eq(matchesPokemon(mon,{pvpLeague:'gl',pvpMaxRank:10}),false,'rank threshold');
eq(matchesPokemon(mon,{pvpLeague:'either',pvpMaxRank:100}),true,'either league');
eq(matchesPokemon(mon,{shiny:true,costume:true,shadow:true,perfect:true}),true,'compound conditions');
eq(matchesPokemon({...mon,costume:'0'},{costume:true}),false,'exclude regular costume zero');
if(process.argv[2]) {
 const rows=JSON.parse(fs.readFileSync(process.argv[2],'utf8')).data;
 const actual=snap(999,200,rows).pokemon;
 for(const [filter,predicate] of [
   [{shadow:true},r=>r.alignment===1],
   [{costume:true},r=>Number(r.costume)>0],
   [{perfect:true},r=>r.attack_iv===15&&r.defense_iv===15&&r.stamina_iv===15],
   [{pvpLeague:'gl',pvpMaxRank:100},r=>r.pvp_great?.rank>0&&r.pvp_great.rank<=100],
   [{pvpLeague:'ul',pvpMaxRank:100},r=>r.pvp_ultra?.rank>0&&r.pvp_ultra.rank<=100],
 ]) eq(actual.filter(r=>matchesPokemon(r,filter)).length,rows.filter(predicate).length,'8655-row fixture '+JSON.stringify(filter));
}
await db.replaceAccountSnapshot(s);
await db.replaceAccountSnapshot(snap(2,100,Array.from({length:125},(_,i)=>({...raw,pokemon_id:String(i+100)}))));
const scoped=await db.searchPokemonPage({credentialId:2,shadow:true,costume:true,pvpLeague:'gl',pvpMaxRank:100},3,60);
eq(scoped.total,125,'account scoped count');eq(scoped.rows.length,5,'account scoped tail pagination');
eq(scoped.rows.every(p=>p.credentialId==='2'),true,'no other account leakage');
eq((await db.searchPokemonPage({credentialId:2,speciesId:25},1,60)).total,0,'account plus dex');
await db.updateAccountItems(1,{'1301':32,'1302':3},200);
eq((await db.getAccountSnapshot(1)).account.capturedAt,100,'item refresh does not advance full snapshot time');
eq((await db.getAccountSnapshot(1)).account.rareCandy,32,'item counts updated');
eq((await db.getAccountSnapshot(1)).account.itemCount,null,'item refresh does not invent bag total');
const names=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/pokemon.json',import.meta.url)));
const bgs=JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/background.json',import.meta.url)));
const catalog={source:{base:'https://icons.pogomap.fr/wwm-uicons'},keys:new Set(names.map(n=>n.slice(0,-4)))};
eq(artworkCandidates({speciesId:889,form:2578,shiny:1},[catalog])[0].url.endsWith('/889_f2578_s.png'),true,'recorded shiny form');
eq(artworkCandidates({speciesId:25,costume:1,shiny:1},[catalog])[0].url.endsWith('/25_c1_s.png'),true,'shiny costume');
for(const id of [249,290,298,307]){
 const assets=bgs.map(name=>({source:'wwm',id:name.slice(0,-4),name,url:'https://icons.pogomap.fr/wwm-uicons/background/'+name}));
 eq(resolveLocationCard({locationCardId:id},assets)?.endsWith('/'+id+'.png'),true,'previous missing card '+id);
}
const stored={};const storage={get:async(k)=>({[k]:structuredClone(stored[k])}),set:async(obj)=>Object.assign(stored,structuredClone(obj))};
globalThis.chrome={storage:{local:storage}};
const originalFetch=globalThis.fetch;let calls=0;
globalThis.fetch=async(url)=>{calls++;return Response.json(String(url).includes('/background/')?bgs:names);};
await loadLocationCardAssets();eq(calls,4,'four independent indexes');
await loadLocationCardAssets();eq(calls,4,'cached indexes no extra traffic');
await loadLocationCardAssets({force:true});eq(calls,8,'force checks catalogs');
globalThis.fetch=async()=>{throw new Error('offline');};
eq((await loadLocationCardAssets({force:true})).length,bgs.length*2,'offline keeps known indexes');
globalThis.fetch=originalFetch;

// Real compressed ZIP, chunked streaming, restore across a cleared DB.
const chunks=[];let closed=false;
eq(await exportInventoryArchive({write:async b=>chunks.push(b.slice()),close:async()=>{closed=true;}}),2,'export accounts');
eq(closed,true,'output closed');const archive=new Blob(chunks);
await db.clearInventoryIndex();
eq(await restoreInventoryArchive(archive),{restored:2,skipped:0,failed:0},'archive restore');
eq((await db.getAccountSnapshot(1)).pokemon[0].pvpGreat.rank,12,'PvP survives ZIP');
eq((await db.getAccountSnapshot(1)).pokemon[0].instanceId,raw.pokemon_id,'long id survives ZIP');
eq(await restoreInventoryArchive(archive),{restored:0,skipped:2,failed:0},'older/equal ZIP skipped');
const bad={...s,pokemon:[]};
const broken=new Blob([zipSync({'PokeFleetBackup/accounts/1.json':strToU8(JSON.stringify(bad))})]);
eq((await restoreInventoryArchive(broken)).failed,1,'incomplete account rejected');
eq((await db.getAccountSnapshot(1)).pokemon.length,1,'bad archive preserves previous');
await rejects(()=>restoreInventoryArchive(new Blob([strToU8('not a zip')])),/没有找到|损坏/);

// Candy: live stock, explicit scope, persisted at-most-once submission, no login.
let stock=40, xlStock=3, posts=0, online=true, mode='success', after=0;
const api={sessionStatus:async()=>({sessions:online?[{credential_id:1,status:'online'}]:[]}),
  syncInventory:async()=>({items:[{item_id:1301,count:stock},{item_id:1302,count:xlStock}]}),
  useRareCandy:async(cid,dex,count,itemId)=>{
    posts++;eq([cid,dex],[1,150],'Candy CID and species routing');
    if(mode==='raid')throw Object.assign(new Error('This action is not permitted while a raid is in progress'),{status:409});
    if(mode==='timeout')throw new Error('Timeout');if(itemId===1302)xlStock-=count;else stock-=count;return {status:'SUCCESS'};
  }};
const actions=createInventoryActions({api,storage,onSuccess:async()=>{after++;}});
const prepare=()=>actions.prepare({credentialId:1,pokemonKey:mon.key});
await rejects(()=>actions.prepare({credentialId:2,pokemonKey:mon.key}),/不在/);
online=false;await rejects(prepare,/未在线/);online=true;
let intent=await prepare();eq(intent.available,40,'read live balance');
await rejects(()=>actions.use({credentialId:1,token:intent.token,count:1.5}),/正整数/);
await rejects(()=>actions.use({credentialId:1,token:intent.token,count:41}),/超过/);
stock=7;await rejects(()=>actions.use({credentialId:1,token:intent.token,count:8}),/余额已变化/);
stock=40;eq((await actions.use({credentialId:1,token:intent.token,count:8})).state,'success','candy success');
eq(stock,32,'only requested quantity consumed');eq(after,1,'successful action queues full refresh');
await actions.use({credentialId:1,token:intent.token,count:8});eq(posts,1,'repeated confirmation never replays');
mode='raid';intent=await prepare();const denied=await actions.use({credentialId:1,token:intent.token,count:1});
eq(denied.state,'rejected','raid is rejected');eq(denied.message.includes('团战'),true,'useful raid explanation');
mode='timeout';intent=await prepare();eq((await actions.use({credentialId:1,token:intent.token,count:1})).state,'unknown','timeout remains unknown');
const restarted=createInventoryActions({api,storage});
await restarted.use({credentialId:1,token:intent.token,count:1});eq(posts,3,'restart does not replay unknown request');
stored['pokefleet_candy_intent_v1:1']={...stored['pokefleet_candy_intent_v1:1'],state:'submitting',result:null};
eq((await restarted.use({credentialId:1,token:intent.token,count:1})).state,'unknown','worker interrupted during POST stays unknown');
eq(posts,3,'interrupted POST not resent');
const recheck=await restarted.prepare({credentialId:1,pokemonKey:mon.key});eq(recheck.warning.includes('不确定'),true,'uncertain history retained for manual review');
eq((await restarted.acknowledge({credentialId:1,token:recheck.token})).state,'reviewed','explicitly resolve unknown before switching Candy type');
mode='success';const xl=await actions.prepare({credentialId:1,pokemonKey:mon.key,itemId:1302});
eq(xl.available,3,'XL balance distinct');eq((await actions.use({credentialId:1,token:xl.token,count:2})).state,'success','XL exchange');
eq(xlStock,1,'only requested XL consumed');eq(stock,32,'XL never consumes ordinary stock');
await rejects(()=>actions.prepare({credentialId:1,pokemonKey:mon.key,itemId:1}),/普通或 XL/);
let recovered=0;const http=new LpmApi();http.setToken('TEST');http.setAuthRecoverer(async()=>{recovered++;return true;});
globalThis.fetch=async(url,opts)=>{
 eq(String(url).endsWith('/api/game/use_rare_candy'),true,'verified candy URL');eq(opts.method,'POST','verified POST');
 eq(opts.headers['X-Credential-ID'],'1','credential header');eq(JSON.parse(opts.body),{item_id:1301,pokemon_id:150,count:8},'verified exact payload');
 return new Response('{}',{status:401});
};
await rejects(()=>http.useRareCandy(1,150,8),/HTTP 401/);eq(recovered,0,'consuming API never retries auth automatically');
globalThis.fetch=async(url,opts)=>{eq(JSON.parse(opts.body),{item_id:1302,pokemon_id:150,count:2},'XL uses verified 1302 payload');return Response.json({data:{status:'SUCCESS'}});};
eq((await http.useRareCandy(1,150,2,1302)).status,'SUCCESS','XL success status contract');
globalThis.fetch=originalFetch;
console.log(`v1.11.3 inventory/artwork/archive/Candy: ${checks} assertions passed`);
