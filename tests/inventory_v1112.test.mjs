import assert from 'node:assert/strict';
import fs from 'node:fs';
await import(process.env.FAKE_INDEXEDDB_AUTO_URL);
const { normalizeInventorySnapshot, inventoryTraits, matchesPokemon } = await import('../PokeFleet/lib/inventory_normalize.js');
const { resolveLocationCard } = await import('../PokeFleet/inventory/assets.js');
const db = await import('../PokeFleet/lib/inventory_db.js');
const { validateInventoryBackup } = await import('../PokeFleet/lib/inventory_backup_format.js');
let checks = 0;
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const snap = (id, at, list = [{ pokemon_id: '12077148021617722407', pokedex_id: 412, pokemon_name: 'Burmy', size: 5, bread_mode: 2 }]) =>
  normalizeInventorySnapshot({ credential: { id }, player: {}, pokemon: { success: true, data: list }, inventory: { data: [] }, capturedAt: at });
const s = snap(1, 100);
eq(s.pokemon[0].speciesId, 412, 'use dex id');
eq(s.pokemon[0].instanceId, '12077148021617722407', 'retain 64-bit individual id as string');
eq(inventoryTraits({ size: 1 }).xxs, 1, 'XXS enum');
eq(inventoryTraits({ size: '5' }).xxl, 1, 'XXL enum numeric string');
for (const mode of [1,2,3,4,99]) {
  const t = inventoryTraits({ bread_mode: mode });
  eq([t.dynamax,t.gigantamax,t.eternamax], [Number(mode===1),Number(mode===2||mode===3),Number(mode===4)], `bread enum ${mode}`);
}
eq(matchesPokemon(s.pokemon[0], { xxl: true, xxs: true }), true, 'size OR');
eq(matchesPokemon(s.pokemon[0], { dynamax: true, gigantamax: true }), true, 'max OR');
eq(matchesPokemon(s.pokemon[0], { xxl: true, shiny: true }), false, 'cross-group AND');
const assets = [{source:'lpm',id:'224',name:'224.png',url:'https://example.test/224.png'}, {name:'lc_event_2026_one.png',url:'named.png'}];
eq(resolveLocationCard({locationCardId:224},assets),'https://example.test/224.png','exact numeric card');
eq(resolveLocationCard({locationCardId:299},assets),null,'missing card never guessed');
eq(resolveLocationCard({locationCardName:'event_2026'},assets),null,'partial event name not guessed');
await db.replaceAccountSnapshot(s);
eq(await db.replaceAccountSnapshot(snap(1, 99),{onlyNewer:true}),false,'older backup skipped');
eq(await db.replaceAccountSnapshot(snap(1, 100),{onlyNewer:true}),false,'equal backup skipped');
eq(await db.replaceAccountSnapshot(snap(1, 101),{onlyNewer:true}),true,'newer backup restored');
await assert.rejects(db.replaceAccountSnapshot({...s,pokemon:[]},{onlyNewer:true}));checks++;
eq((await db.getAccountSnapshot(1)).account.capturedAt,101,'corrupt backup did not overwrite');
const cross = structuredClone(s); cross.pokemon[0].credentialId='2';
assert.throws(()=>validateInventoryBackup(cross)); checks++;
const duplicate = structuredClone(s); duplicate.pokemon.push(duplicate.pokemon[0]); duplicate.account.pokemonIndexed=2;
assert.throws(()=>validateInventoryBackup(duplicate)); checks++;
const folder = { async *entries(){
  for (const [name,text] of [['1.json',JSON.stringify(snap(1,102))],['bad.json','{'],['old.json',JSON.stringify(snap(1,90))]])
    yield [name,{kind:'file',name,getFile:async()=>({text:async()=>text})}];
},getDirectoryHandle:async()=>{throw new Error('not a nested folder');}};
eq(await db.restoreFromDirectory(folder),{restored:1,skipped:1,failed:1},'local folder restore reports outcomes');

if (process.argv[2]) {
  const payload=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  const actual=snap(999, 200,payload.data);
  eq(actual.pokemon.length,8655,'real payload total');
  for (const [flag,total] of [['xxs',53],['xxl',86],['dynamax',138],['gigantamax',186],['eternamax',67]])
    eq(actual.pokemon.filter(p=>matchesPokemon(p,{[flag]:true})).length,total,`real payload ${flag}`);
  eq(actual.pokemon.every(p=>p.speciesId>0&&p.speciesId<10000),true,'all real dex ids usable');
  eq(new Set(actual.pokemon.map(p=>p.key)).size,8655,'unique real pokemon ids');
}

// Fully mocked Google Drive: no personal account, credentials, or remote writes.
const makeStore=()=>{const data={};return {get:async(k)=>typeof k==='string'?{[k]:structuredClone(data[k])}:structuredClone(data),
set:async(obj)=>Object.assign(data,structuredClone(obj)), remove:async(k)=>{delete data[k];}};};
globalThis.chrome={storage:{local:makeStore(),session:makeStore()},alarms:{create:async()=>{},clear:async()=>{}},identity:{
getRedirectURL:()=> 'https://test.chromiumapp.org/drive',
launchWebAuthFlow:async({url})=>{const u=new URL(url);return 'https://test.chromiumapp.org/drive#'+new URLSearchParams({state:u.searchParams.get('state'),access_token:'TEST_ONLY',expires_in:'3600',scope:u.searchParams.get('scope')});}}};
const remote=new Map();let uploads=0;let force401=false;
globalThis.fetch=async(url, options={})=>{
  assert.match(String(url),/^https:\/\/www.googleapis.com\//,'only Drive requested');
  if(force401)return new Response('{}',{status:401});
  const u=new URL(url);
  if(u.pathname.includes('/upload/')){
    const parts=options.body.split('\r\n\r\n');
    const metadata=JSON.parse(parts[1].split('\r\n--')[0]);
    const value=JSON.parse(parts[2].split('\r\n--')[0]);
    const id=options.method==='PATCH'?u.pathname.split('/').pop():String(remote.size+1);
    remote.set(id,{id,...metadata,value});uploads++;
    return Response.json({id});
  }
  if(u.searchParams.get('alt')==='media')return Response.json(remote.get(u.pathname.split('/').pop()).value);
  return Response.json({files:[...remote.values()].map(({value,...meta})=>meta)});
};
const drive=await import('../PokeFleet/lib/inventory_drive.js');
await drive.saveDriveSettings({clientId:'test.apps.googleusercontent.com',auto:false});
await drive.authorizeDrive(true);
const finish=async()=>{for(let i=0;i<100;i++){
  await new Promise(r=>setImmediate(r));await drive.processDriveJob();
  const state=(await drive.driveStatus()).job?.state;if(state!=='running')return state;
}throw new Error('cloud job failed to finish');};
for(let id=2;id<=7;id++)await db.replaceAccountSnapshot(snap(id,102));
await drive.startDriveJob('backup');eq(await finish(),'done','multi-turn cloud backup');
eq(remote.size,7,'one file per account');
eq(uploads,7,'all snapshots uploaded');
eq(JSON.stringify(await drive.driveStatus()).includes('TEST_ONLY'),false,'status never exposes token');
eq('entries' in (await drive.driveStatus()).job,false,'status omits large job entries');
await drive.startDriveJob('backup');await finish();eq(uploads,7,'unchanged data skipped');
await db.clearInventoryIndex();
await drive.startDriveJob('restore');await finish();
eq((await db.getAccounts()).length,7,'restore after local data loss');
eq((await db.getAccountSnapshot(1)).pokemon[0].instanceId,'12077148021617722407','restored individual id intact');
await db.replaceAccountSnapshot(snap(1,900));
await drive.startDriveJob('restore');await finish();
eq((await db.getAccountSnapshot(1)).account.capturedAt,900,'cloud restore keeps newer local data');
const file=remote.values().next().value;file.value.pokemon=[];
await drive.startDriveJob('restore');await finish();
eq((await drive.driveStatus()).job.failed,1,'corrupt cloud snapshot counted');
eq((await db.getAccountSnapshot(1)).account.capturedAt,900,'corrupt cloud backup kept local');
force401=true;
await assert.rejects(drive.startDriveJob('backup'));checks++;
eq((await drive.driveStatus()).authorized,false,'401 invalidates token');
force401=false;
await drive.authorizeDrive(true);
await drive.startDriveJob('backup');await finish();
eq((await drive.driveStatus()).job.state,'done','backup after reauthorization');
await db.clearInventoryIndex();
console.log(`v1.11.2 filters/backup/Drive: ${checks} assertions passed`);
