const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {ProfileStore}=require('../src/store.cjs');const {LocalBackup}=require('../src/backup.cjs');
const {GoogleOAuth,SCOPE}=require('../src/oauth.cjs');const {stopAndWait}=require('../src/shutdown.cjs');
const crypt={encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
async function setup(){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pf-migrate-'));return {dir,store:new ProfileStore(path.join(dir,'data.db'),crypt)};}
test('portable settings retain task presets and windows, omit secrets/runtime, disable schedules',async()=>{
 const m=await import('../../extension/lib/portable_settings.js');
 const backup=m.exportPortableSettings({pokefleet_presets:[{id:'p',value:2}],pokefleet_fleet_form:{windows:[{start:1,end:23}]},pokefleet_schedules_v1:[{id:'s',enabled:true}],pokefleet_token:'secret',pokefleet_auth_vault:{password:'secret'},pokefleet_fleet:{state:'running'}});
 assert.equal(JSON.stringify(backup).includes('secret'),false);assert.equal(backup.settings.pokefleet_fleet,undefined);
 const restored=m.importPortableSettings(backup);assert.deepEqual(restored.pokefleet_presets,[{id:'p',value:2}]);assert.equal(restored.pokefleet_schedules_v1[0].enabled,false);assert.equal(backup.settings.pokefleet_schedules_v1[0].enabled,true);
 assert.throws(()=>m.importPortableSettings({format:'Wrong',version:1,settings:{}}));
});
test('native backup saves newest complete account only, separates LPM identity, preserves file on bad input',async()=>{
 const {dir,store}=await setup();try{
  store.set('a','desktop',{identity:'lpm-a'});store.set('b','desktop',{identity:'lpm-b'});const backup=new LocalBackup(store);await backup.configure('a',dir);await backup.configure('b',dir);
  const snap=t=>({version:4,account:{credentialId:'1',capturedAt:t,pokemonIndexed:1},pokemon:[{key:'1:123',credentialId:'1'}],items:{1301:10}});
  await Promise.all([backup.snapshot('a',snap(100)),backup.snapshot('a',snap(200)),backup.snapshot('a',snap(150))]);
  const file=path.join(await backup.folder('a'),'accounts/1.json');assert.equal(JSON.parse(await fs.readFile(file)).account.capturedAt,200);
  await assert.rejects(backup.snapshot('a',{...snap(300),pokemon:[]}));await assert.rejects(backup.snapshot('a',{...snap(300),pokemon:[{key:'2:123',credentialId:'2'}]}));
  assert.equal(JSON.parse(await fs.readFile(file)).account.capturedAt,200);assert.notEqual(await backup.folder('a'),await backup.folder('b'));
  await backup.configure('a',null);assert.equal(await backup.snapshot('a',snap(400)),false);
 }finally{store.close();await fs.rm(dir,{recursive:true,force:true});}
});
test('Google desktop authorization validates state, PKCE and scope then refreshes without browser',async()=>{
 const {dir,store}=await setup();let opens=0,challenge,redirect;
 const fetcher=async(url,options)=>{const p=options.body;assert.equal(url,'https://oauth2.googleapis.com/token');
  if(p.get('grant_type')==='authorization_code'){assert.equal(crypto.createHash('sha256').update(p.get('code_verifier')).digest('base64url'),challenge);assert.equal(p.get('redirect_uri'),redirect);}
  else assert.equal(p.get('refresh_token'),'refresh-test');
  return new Response(JSON.stringify({access_token:'access-test',refresh_token:'refresh-test',expires_in:3600,scope:SCOPE}));};
 const auth=new GoogleOAuth(store,async url=>{opens++;const u=new URL(url);assert.equal(u.searchParams.get('code_challenge_method'),'S256');challenge=u.searchParams.get('code_challenge');redirect=u.searchParams.get('redirect_uri');
  const bad=await fetch(redirect+'?state=wrong&code=bad');assert.equal(bad.status,400);
  const response=await fetch(redirect+'?'+new URLSearchParams({state:u.searchParams.get('state'),code:'test-code'}));assert.equal(response.status,200);
 },fetcher);
 try{await assert.rejects(auth.token('a','client.apps.googleusercontent.com',false));const token=await auth.token('a','client.apps.googleusercontent.com',true);assert.equal(token.access_token,'access-test');
  store.set('a','desktop',{googleToken:{...token,expiresAt:1}});assert.equal((await auth.token('a','client.apps.googleusercontent.com',false)).access_token,'access-test');assert.equal(opens,1);
 }finally{store.close();await fs.rm(dir,{recursive:true,force:true});}
});
test('quit waits for confirmed cleanup and refuses independent jobs or expired cleanup',async()=>{
 let now=0,reads=0;const send=async({cmd})=>({ok:true,data:cmd==='getState'?{jobs:[]}:cmd==='getFleet'?{state:'stopped',stopCleanup:{done:++reads>=3}}:{}});
 await stopAndWait(send,{clock:()=>now,delay:async ms=>{now+=ms;}});assert.equal(reads,3);
 await assert.rejects(stopAndWait(async()=>({ok:true,data:{jobs:[{state:'running'}]}})),/独立作业/);
 await assert.rejects(stopAndWait(async({cmd})=>({ok:true,data:cmd==='getState'?{jobs:[]}:{state:'stopped',stopCleanup:{done:false}}}),{timeoutMs:2000,clock:()=>now,delay:async ms=>{now+=ms;}}),/尚未确认完成/);
});
