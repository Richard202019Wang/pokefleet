import assert from 'node:assert/strict';
import { resolveFinderAccounts } from '../extension/lib/finder_scope.js';
import { matchesPokemon } from '../extension/lib/inventory_normalize.js';
let checks=0;const eq=(a,b,s)=>{assert.deepEqual(a,b,s);checks++;};
const accounts=[{credentialId:'1',label:'Alpha',gameAccount:'user1'},{credentialId:'2',label:'Beta',gameAccount:'user2'},
  {credentialId:'3',label:'Same'},{credentialId:'4',label:'Same'}];
eq(resolveFinderAccounts('alpha\nuser2,CID:9；missing;Same',accounts),{ids:['1','2','9'],missing:['missing'],ambiguous:['Same']},'exact names, explicit unindexed CID and ambiguity');
eq(resolveFinderAccounts('Al',accounts).ids,[],'partial pasted name never silently selects accounts');
eq(matchesPokemon({credentialId:'1'},{includedCredentialIds:[]}),false,'enabled empty scope is empty');
eq(matchesPokemon({credentialId:'1'},{includedCredentialIds:[1],excludedCredentialIds:['1']}),false,'exclusion wins conflict');
await import(process.env.FAKE_INDEXEDDB_AUTO_URL);
const {replaceAccountSnapshot,searchPokemonPage}=await import('../extension/lib/inventory_db.js');
for(const cid of ['1','2','3'])await replaceAccountSnapshot({account:{credentialId:cid,label:'Account'+cid,capturedAt:1},items:{},
  pokemon:Array.from({length:65},(_,i)=>({key:cid+':'+String(i).padStart(3,'0'),credentialId:cid,instanceId:String(i),speciesId:i%2?25:1,name:'Test',iv:100,shiny:1}))});
eq((await searchPokemonPage({includedCredentialIds:['1','3']},1,60)).total,130,'only selected index ranges counted');
eq((await searchPokemonPage({includedCredentialIds:['1','3']},2,60)).rows.map(r=>r.credentialId),[...Array(5).fill('1'),...Array(55).fill('3')],'pagination crosses selected ranges without duplicates');
eq((await searchPokemonPage({includedCredentialIds:['1','3'],excludedCredentialIds:['3']},1,60)).total,65,'exclusion before pagination');
eq((await searchPokemonPage({includedCredentialIds:['1'],speciesId:25},1,60)).total,32,'species and scope combine');
eq((await searchPokemonPage({includedCredentialIds:[]},1,60)).total,0,'empty scope does not scan all');
eq((await searchPokemonPage({credentialId:'2'},1,60)).total,65,'single-account detail unaffected');
console.log(`Finder scope: ${checks} assertions passed`);
