import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createTraining,TRAINING_KEY} from '../extension/lib/training.js';
import {formPlan} from '../extension/lib/training_form.js';
import {newTarget,compileSheet,emptyRules} from '../extension/lib/training_sheet_plan.js';
import {LpmApi} from '../extension/lib/api.js';
const catalog=JSON.parse(readFileSync(new URL('../extension/inventory/catalogs/training.json',import.meta.url)));
const id='18129638725334758021', partner='6290125008434890070';
const formFixture=({dex=800,form=2717,target=2718,partnerDex=791,tm=false,unknown=false,other=false,refuse=false,stock=100,sourceOnly=false,combined=false}={})=>{
 const box=[{id,pokedex_id:dex,form,level:30,cp:2100,individual_attack:15,individual_defense:15,individual_stamina:13,family_id:dex,move_fast:226,move_charged_1:74}];
 if(partnerDex)box.push({id:partner,pokedex_id:partnerDex,cp:1700,individual_attack:12,individual_defense:13,individual_stamina:13});
 if(other)box.push({...box[1],id:'919'});
 const state={},writes=[];let rare=5;
 const api={sessionStatus:async()=>({sessions:[{credential_id:8,status:'online'}],max_sessions:1}),listTasks:async()=>[],
   syncInventory:async()=>({player_level:45,stardust:20000,candy:[{family_id:dex,candy:stock,xl_candy:0}],items:[{item_id:1201,count:5},{item_id:1301,count:rare}]}),
   syncPokemon:async()=>({pokemon:structuredClone(box)}),
   useTrainingTM:async()=>{writes.push('tm');box[0].move_fast=Object.values(catalog.pokemon[dex].forms)[0].quick_moves?.[0]??catalog.pokemon[dex].quick_moves[0];return {status:'SUCCESS'};},
   useRareCandy:async(cid,species,n)=>{rare-=n;stock+=n;writes.push('candy');return {status:'SUCCESS'};},
   powerUpPreview:async()=>({cost_table:[{number_of_upgrades:1,total_stardust_cost:1000,total_candy_cost:2,total_xl_candy_cost:0}]}),
   powerUpPokemon:async()=>{box[0].level+=0.5;box[0].cp+=20;stock-=2;writes.push('power');return {status:'SUCCESS',updated_pokemon:structuredClone(box[0])};},
   changeTrainingForm:async(cid,sp,instance,to,pid)=>{
     assert.equal(cid,8);assert.equal(instance,id);assert.equal(sp,dex);writes.push([to,pid]);
     if(unknown)throw Error('lost receipt');
     if(refuse)return {result:'INSUFFICIENT_ENERGY'};
     box[0].form=to;box[0].move_fast=999;return {result:'SUCCESS'};
   }};
 const runner=createTraining({api,storage:{get:async k=>({[k]:structuredClone(state[k])}),set:async v=>Object.assign(state,structuredClone(v))},
   lock:{acquireOperation:async()=>{},renewOperation:async()=>true,releaseOperation:async()=>{}},loadCatalog:async()=>catalog,delay:async()=>{}});
 const row=newTarget(dex);if(sourceOnly){row.form=form;box.push({...box[0],id:"99"});}row.options.changeForm=target;
 if(tm){const fast=catalog.pokemon[dex].forms[form]?.quick_moves?.[0]??catalog.pokemon[dex].quick_moves[0];box[0].move_fast=999;api.useTrainingTM=async()=>{writes.push('tm');box[0].move_fast=fast;return {status:'SUCCESS'};};row.options.fastTargets=[fast];}
 if(combined){row.regular='2';row.options.power='level';row.options.targetLevel=30.5;}
 const sheet={mode:'manual',rules:{...emptyRules(),execution:'online'},targets:[row],concurrency:1};
 return {state,writes,run:async()=>{await runner.queue(compileSheet(sheet,{accountIds:['8'],perAccount:1},catalog));await runner.tick();return runner.status();},runner};
};
for(const [dex,form,target,pd] of [[888,2577,2576,0],[888,2576,2577,0],[889,2579,2578,0],[889,2578,2579,0],[800,2717,2718,791],[800,2717,2719,792],[800,2719,2717,0]]){
 test('sheet to worker confirms '+dex+' → '+target,async()=>{
  const f=formFixture({dex,form,target,partnerDex:pd});const j=await f.run();
  assert.deepEqual(f.writes,[[target,pd?partner:undefined]],JSON.stringify(j));
  assert.equal(j.rows[0].state,'done');assert.equal(j.goalReports[0].attained,1);
 });
}
test('TM finishes before form and form-induced move replacement does not restart TM',async()=>{
 const f=formFixture({dex:888,form:2577,target:2576,partnerDex:0,tm:true});const j=await f.run();
 assert.deepEqual(f.writes,['tm',[2576,undefined]],JSON.stringify(j));assert.equal(j.rows[0].state,'done');assert.equal(j.goalReports[0].attained,1);
});
test('ambiguous partners, already achieved and failed receipt',async()=>{
 const f=formFixture({other:true});const j=await f.run();assert.deepEqual(f.writes,[]);assert.match(j.rows[0].message,/待选伙伴/);
 const done=formFixture({form:2718});await done.run();assert.deepEqual(done.writes,[]);
 const failed=formFixture({refuse:true});const result=await failed.run();assert.equal(failed.writes.length,1);assert.notEqual(result.rows[0].state,'done');
 const lost=formFixture({unknown:true});await lost.run();await lost.runner.tick();assert.equal(lost.writes.length,1);
 assert.ok(lost.state[TRAINING_KEY].pending||lost.state[TRAINING_KEY].issues?.length||lost.state[TRAINING_KEY].rows[0].state==='unknown');
});
test('partner selection honors account and exact long ID, blocks cross-fusion',()=>{
 const subject={speciesId:800,form:2717,instanceId:id,credentialId:'8'},p={speciesId:791,instanceId:partner,credentialId:'8',shiny:1};
 const options={changeForm:2718,partnerMode:'specified',formPartners:{8:[partner]}};
 assert.equal(formPlan(subject,[p],options).action.partnerId,partner);
 assert.ok(formPlan(subject,[{...p,credentialId:'9'}],options).reason);
 assert.ok(formPlan(subject,[p],{changeForm:2718}).reason);
 assert.ok(formPlan({...subject,form:2719},[p],options).reason);
});
test('LPM form payloads preserve both uint64 strings and scope writes to CID',async()=>{
 const api=new LpmApi();api.request=(path,opts)=>({path,...opts});
 for(const [dex,to,component,path] of [[888,2576,undefined,'change_form'],[800,2718,partner,'fuse'],[800,2717,undefined,'unfuse']]){
  const result=api.changeTrainingForm(8,dex,id,to,component);assert.equal(result.path,'/api/game/'+path);
  assert.equal(result.credentialId,8);assert.equal(result.noAuthRetry,true);assert.deepEqual(result.body,{pokemon_id:id,target_form:to,...component?{component_pokemon_id:partner}:{}});
 }
});
test('insufficient candy is reported without sending a form write',async()=>{
 const f=formFixture({stock:29});const j=await f.run();
 assert.deepEqual(f.writes,[]);assert.match(j.rows[0].message,/同族糖不足/);
});
test('row editor pins the exact selected partner and previews the pair before submission',async t=>{
 const {trainingPage}=await import('./training_sheet_ui_fixture.mjs');
 const box={account:{level:45},pokemon:[
  {key:'1:'+id,credentialId:'1',speciesId:800,instanceId:id,form:2717,name:'本体',iv:90,cp:2000,level:20},
  {key:'1:'+partner,credentialId:'1',speciesId:791,instanceId:partner,name:'指定伙伴',iv:98,cp:2400}
 ]};
 const ui=await trainingPage(t,async()=>box);await ui.choose();ui.mode('manual');ui.paste('800,1');ui.edit(1);
 ui.set(ui.field('改变形态（最后执行）'),'2718');ui.set(ui.field('融合伙伴 · 索尔迦雷欧'),'specified');
 ui.set(ui.field('按账号选择（可多选，按勾选顺序使用）'),'1');await new Promise(r=>setTimeout(r,0));
 const choice=[...ui.dialog.querySelectorAll('label')].find(n=>n.textContent.includes(partner));assert.ok(choice);
 ui.set(choice.querySelector('input'),true);ui.button('保存目标',ui.dialog).click();
 const preview=ui.preview();ui.set(ui.field('变形对象与融合伙伴'),'1');await new Promise(r=>setTimeout(r,0));
 assert.match(preview.textContent,new RegExp(id));assert.match(preview.textContent,new RegExp(partner));
 const req=await ui.submit();assert.equal(req.goals[0].options.changeForm,2718);assert.deepEqual(req.goals[0].options.formPartners,{'1':[partner]});
});

test('one requested source-form slot stays occupied after it changes form',async()=>{
 const f=formFixture({dex:889,form:2579,target:2578,partnerDex:0,sourceOnly:true});const j=await f.run();
 assert.equal(f.writes.length,1);assert.equal(j.goalReports[0].attained,1);
});

test('combined sheet converts candy, powers and trains before the only form request',async()=>{
 const f=formFixture({dex:888,form:2577,target:2576,partnerDex:0,tm:true,combined:true});const j=await f.run();
 assert.deepEqual(f.writes,['candy','power','tm',[2576,undefined]],JSON.stringify(j.rows.map(r=>[r.state,r.message])));
 assert.equal(j.rows.at(-1).state,'done');assert.equal(j.goalReports[0].attained,1);
});

for(const [dex,target] of [[888,2577],[889,2579],[800,2717]]){
 test('unconfirmed form of '+dex+' cannot count as a returned base form',async()=>{
  const f=formFixture({dex,form:null,target,partnerDex:0}),j=await f.run();
  assert.equal(j.goalReports[0].attained,0);
  assert.deepEqual(f.writes,[]);
  assert.match(JSON.stringify(j),/形态未知/);
 });
}
