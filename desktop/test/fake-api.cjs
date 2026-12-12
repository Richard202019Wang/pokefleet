const accounts=new Map();let n=1;
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
module.exports.fetch=async(input,options={})=>{
 const u=new URL(input),p=u.pathname,b=options.body?JSON.parse((typeof options.body==='string'?options.body:new TextDecoder().decode(options.body))||'{}'):{},method=options.method??'GET';
 if(u.hostname!=='play.livepokemap.com')return new Response('{}',{status:404});
 if(p==='/api/auth/login')return json({token:'eyJhbGciOiJub25lIn0.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+86400,sub:b.username})).toString('base64url')+'.test',user:{username:b.username,max_sessions:20}});
 const token=new Headers(options.headers).get('Authorization')?.replace(/^Bearer /,'');
 const identity=token?JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub:'desktop-qa';
 if(!accounts.has(identity))accounts.set(identity,{sessions:new Map(process.env.POKEFLEET_TRAINING_QA==='1'?[[1,{credential_id:1,status:'online'}]]:[]),tasks:[],
  pokemon:[{pokemon_id:'2422050721214595924',pokedex_id:111,form:846,pokemon_name:'Rhyhorn',family_id:111,level:20,cp:1000,move_fast:233,move_charged_1:95}],dust:1000000,candy:1000,items:{1106:2,1201:20,1202:20,1203:2,1204:2}});
 const {sessions,tasks}=accounts.get(identity);
 if(process.env.POKEFLEET_FEATURES_0375==='1'){
  const a=accounts.get(identity),cid=Number(new Headers(options.headers).get('X-Credential-ID'));a.featureLog??=[];a.interactions??=new Set();a.effects??={};a.autoEffects??={};
  if(p==='/api/qa/features')return json({log:a.featureLog,auto:a.autoEffects});
  if(p==='/api/game/friends'&&process.env.POKEFLEET_FRIENDSHIP_QA==='1')return json({friends:[3,4,900].map(id=>({player_id:'friend-'+id,codename:id===900?'OutsideLPM':'QA '+id,interacted_today:id===4,friendship_level:id===3&&cid===6?'ULTRA':'BEST',friendship_milestone:id===3&&cid===6?4:5,is_lucky:id===3,has_gift_to_me:false,can_send_gift:false}))});
  if(p==='/api/game/friends')return json({friends:[3,4].map(id=>({player_id:'gift-'+id,codename:'QA '+id,interacted_today:a.interactions.has(cid+':'+id),has_gift_to_me:!a.interactions.has(cid+':'+id),gifts_to_me:[{giftbox_id:'1316918510496780324'+id}],can_send_gift:true})).concat(process.env.POKEFLEET_FEATURES_0377==='1'?[{player_id:'gift-900',codename:'OutsideLPM',interacted_today:a.interactions.has(cid+':900'),has_gift_to_me:!a.interactions.has(cid+':900'),gifts_to_me:[{giftbox_id:'18446744073709551000'}],can_send_gift:true}]:[])});
  if(p==='/api/game/open_gift'||p==='/api/game/send_gift'){a.featureLog.push({p,cid,body:b});if(p.endsWith('open_gift'))a.interactions.add(cid+':'+Number(b.player_id.split('-')[1]));return json({success:true,data:{result:'SUCCESS'}});}
  if(p==='/api/game/inventory')return json({gifts:[1,2,3].map(n=>({giftbox_id:'174467440737095516'+n+cid})).filter(g=>!a.featureLog.some(r=>r.p.endsWith('send_gift')&&r.cid===cid&&r.body.giftbox_id===g.giftbox_id)),stardust:1000000});
  if(p==='/api/game/pokemon')return json({pokemon:cid===5?[]:[{id:'673614819720758739'+cid,pokemon_id:483,move2:394}]});
  if(p==='/api/game/adventure_effect'&&method==='GET')return json({active:a.effects[cid]||null,settings:[{bonus_type:1,bonus_name:'Roar of Time',move_id:394,move_name:'ROAR_OF_TIME',enabled:true,duration_ms:360000}]});
  if(p==='/api/game/adventure_effect'&&method==='POST'){a.featureLog.push({p,cid,body:b});return json(a.effects[cid]={bonus_type:1,bonus_name:'Roar of Time',applied_at_ms:Date.now(),expires_at_ms:Date.now()+360000});}
  if(p==='/api/game/adventure_effect/auto'){a.featureLog.push({p,cid,body:b});a.autoEffects[cid]=b;return json({...b,activated:1});}
 }

 if(process.env.POKEFLEET_NONSHINY_QA==='1'&&!accounts.get(identity).nonShinySeeded){const a=accounts.get(identity);a.nonShinySeeded=true;a.pokemon.push({...a.pokemon[0],pokemon_id:'2422050721214599999',pokedex_id:112,form:849,pokemon_name:'Rhydon',shiny:true,cp:3000,individual_attack:15});}
 if(process.env.POKEFLEET_DAILY_BATCH_QA==='1'){
  const cid=Number(new Headers(options.headers).get('X-Credential-ID'));
  if(p==='/api/game/friends')return json({friends:[2,3].map(id=>({player_id:'batch-'+id,codename:'BatchName'+id,interacted_today:false,is_lucky:true}))});
  if(p==='/api/game/player'){await new Promise(r=>setTimeout(r,1500));return json({name:'BatchName'+cid,team:1});}
 }
 if(process.env.POKEFLEET_DAILY_NAMES_QA==='1'){
  const id=Number(new Headers(options.headers).get('X-Credential-ID')),a=accounts.get(identity);
  if(p==='/api/game/friends')return json({friends:[3,4].map(cid=>({player_id:'name-'+cid,codename:'LuckyRex'+cid,interacted_today:cid===4,is_lucky:true}))});
  if(p==='/api/game/player'){a.nameReads??={};a.nameReads[id]=(a.nameReads[id]||0)+1;if(id===4&&a.nameReads[id]===1)return json({name:''});return json({name:'LuckyRex'+id,team:1});}
 }
 if(process.env.POKEFLEET_DAILY_QA==='1'&&p==='/api/game/friends'){
  const id=Number(new Headers(options.headers).get('X-Credential-ID')),a=accounts.get(identity);a.dailyCompleted??=new Set();
  const rows=(id===1?[3,4,6,7,8]:[3,5]).map(cid=>({player_id:'daily-'+cid,codename:cid===7?'not-in-account-list':'QA '+cid,interacted_today:cid===6?true:cid===8?null:a.dailyCompleted.has(cid),has_gift_from_me:cid!==4,has_gift_to_me:false,points_earned_today:0,last_interact_day:1}));return json({success:true,data:{friends:rows}});
 }
 if(process.env.POKEFLEET_TRAINING_QA==='1'){
  const a=accounts.get(identity);
  if(process.env.POKEFLEET_TRAINING_BATCH_QA==='1'&&!a.batchSeeded){a.batchSeeded=true;a.items[1106]=10;a.pokemon.push(...[0,1].map(i=>({pokemon_id:String(2422050721214596924n+BigInt(i)*1000n),pokedex_id:112,form:i?849:0,pokemon_name:'Rhydon',family_id:111,level:20,cp:1100-i*50,individual_attack:14-i,individual_defense:14,individual_stamina:13,move_fast:233,move_charged_1:95})));}
  if(process.env.POKEFLEET_MAX_QA==='1'&&!a.maxSeeded){a.maxSeeded=true;a.pokemon.forEach((m,i)=>m.bread_mode=i%2?3:1);a.pokemon.push({...a.pokemon[0],pokemon_id:'2422050721214598888',pokedex_id:112,form:849,pokemon_name:'Rhydon',bread_mode:0,cp:5000,individual_attack:15});}
  if(process.env.POKEFLEET_RECORDS_QA==='1'&&!a.recordsSeeded){a.recordsSeeded=true;a.pokemon.push({...a.pokemon[0],pokemon_id:'2422050721214597777',pokedex_id:112,form:849,pokemon_name:'Rhydon',bread_mode:1,costume:1,cp:6000,individual_attack:15});}
  if(process.env.POKEFLEET_GOALS_QA==='1'&&!a.goalsSeeded){a.goalsSeeded=true;a.items[1106]=1;a.dust=7500;a.items[1201]=0;}
  if(process.env.POKEFLEET_SMART_QA==='1'&&!a.smartSeeded){a.smartSeeded=true;a.candy=0;a.items[1301]=500;a.items[1302]=0;}
  if(process.env.POKEFLEET_SMART_048==='1'&&!a.fallbackSeeded){a.fallbackSeeded=true;a.items[1302]=11;a.smartExtraCandy={890:{candy:3000,xl_candy:500}};a.pokemon.push({pokemon_id:'2422050721214589890',pokedex_id:890,form:0,family_id:890,pokemon_name:'Eternatus',level:20,cp:2000,shiny:true,bread_mode:0,move_fast:233,move_charged_1:95});}
  if(p==='/api/game/use_rare_candy'){a.items[b.item_id]-=b.count;if(a.smartExtraCandy?.[b.pokemon_id])a.smartExtraCandy[b.pokemon_id][b.item_id===1302?'xl_candy':'candy']+=b.count;else if(b.item_id===1301)a.candy+=b.count;return json({status:'SUCCESS'});}
  const mon=b.pokemon_id?a.pokemon.find(m=>m.pokemon_id===b.pokemon_id):a.pokemon[0];if(b.pokemon_id&&!mon)return new Response(JSON.stringify({error:'Pokemon not found'}),{status:404});
  if(p==='/api/game/pokemon')return json({pokemon:a.pokemon});
  if(p==='/api/game/inventory')return json({stardust:a.dust,player_level:70,candy:[{family_id:111,candy:a.candy,xl_candy:100},...Object.entries(a.smartExtraCandy||{}).map(([id,v])=>({family_id:Number(id),...v}))],items:Object.entries(a.items).map(([item_id,count])=>({item_id:Number(item_id),count}))});
  if(p==='/api/game/power_up_preview'&&process.env.POKEFLEET_WATCHDOG_QA==='1'&&(a.powerReadFailures||0)<3){a.powerReadFailures=(a.powerReadFailures||0)+1;return new Response(JSON.stringify({error:'Temporary preview read failure'}),{status:503});}
  if(p==='/api/game/power_up_preview')return json({status:'SUCCESS',cost_table:Array.from({length:Math.round((50-mon.level)*2)},(_,i)=>({number_of_upgrades:i+1,pokemon_level:Math.round(mon.level+(i+1)/2),pokemon_cp:mon.cp+20*(i+1),total_stardust_cost:2500*(i+1),total_candy_cost:2*(i+1),total_xl_candy_cost:0}))});
  if(p==='/api/game/evolve'){if(process.env.POKEFLEET_TRAINING_ID_QA==='1')mon.pokemon_id=String(BigInt(mon.pokemon_id)+100n);mon.pokedex_id=b.target_dex_id;mon.form=b.target_form;mon.pokemon_name=b.target_dex_id===112?'Rhydon':'Rhyperior';mon.move_charged_1=32;mon.cp+=100;a.candy-=b.target_dex_id===112?25:100;if(b.item_id)a.items[b.item_id]-=b.item_count;return json({status:'SUCCESS',evolved_pokemon:{pokemon_id:mon.pokemon_id}});}
  if(p==='/api/game/power_up'){mon.level+=b.number_of_upgrades/2;mon.cp+=b.number_of_upgrades*20;a.dust-=b.number_of_upgrades*2500;a.candy-=b.number_of_upgrades*2;return json({status:'SUCCESS',new_cp:mon.cp});}
  if(p==='/api/game/use_tm'){a.items[b.item_id]--;if([1201,1203].includes(b.item_id))mon.move_fast=b.target_move||(mon.pokedex_id===464?297:241);else mon[b.reroll_unlocked_move?'move_charged_2':'move_charged_1']=b.target_move||32;return json({status:'SUCCESS',fast_move:mon.move_fast,charged_move:mon.move_charged_1,charged_move_2:mon.move_charged_2});}
 }
 if(p==='/api/settings/credentials/ptc-auth/auto'&&method==='POST')return json({id:10000+n++,auth_username:b.username,label:b.label});
 if(p==='/api/settings/credentials')return json(Array.from({length:process.env.POKEFLEET_DAILY_BATCH_QA==='1'?42:process.env.POKEFLEET_RENAME_LARGE_QA==='1'?3430:process.env.POKEFLEET_UI_QA==='1'?3500:process.env.POKEFLEET_MULTI_QA==='1'?20:1},(_,i)=>({id:i+1,label:process.env.POKEFLEET_UI_QA==='1'?'000shadowk'+(42500+i):i?'QA '+(i+1):'Desktop QA',auth_username:process.env.POKEFLEET_RANDOM_RENAME_QA==='1'?'LettersOnly':process.env.POKEFLEET_UI_QA==='1'?'qaTrainer'+String(i+1).padStart(4,'0'):'game-qa-'+i})));
 if(p==='/api/sessions/status'||p==='/api/session/status')return json({max_sessions:20,sessions:[...sessions.values()]});
 if(p.includes('activate')&&!p.includes('deactivate')){sessions.set(b.credential_id,{credential_id:b.credential_id,status:'online'});return json({ok:true});}
 if(p.includes('deactivate')){sessions.delete(b.credential_id);return json({ok:true});}
 if(p==='/api/automation/tasks'&&method==='GET'){if(process.env.POKEFLEET_RELAY_QA==='1')for(const t of tasks)if(t.status==='running')t.progress.message=process.env.POKEFLEET_RELAY_SETTLED==='1'?'No raid pass available — paused':'Battle in progress...';return json(tasks);}
 if(p==='/api/auth/me')return json({username:identity,max_sessions:20});
 if(p==='/api/automation/tasks'&&method==='POST'){if(process.env.POKEFLEET_FEATURES_0379==='1')accounts.get(identity).featureLog.push({p,cid:Number(new Headers(options.headers).get('X-Credential-ID')),body:b});const t={id:n++,credential_id:Number(new Headers(options.headers).get('X-Credential-ID')),type:b.type??b.task_type,status:'running',started_at:new Date().toISOString(),progress:{message:'No raid pass available — paused'}};tasks.push(t);if(process.env.POKEFLEET_DAILY_QA==='1'&&t.type==='friend_manager'){const a=accounts.get(identity);a.dailyCompleted??=new Set();if(t.credential_id===3)a.dailyCompleted.add(3);}return json(t);}
 if(p.startsWith('/api/automation/tasks/')){const t=tasks.find(t=>String(t.id)===p.split('/')[4]);if(method!=='GET'&&t)t.status='stopped';return json(t??{ok:true});}
 if(p.includes('/configs'))return json([{task_type:'raider'}]);
 if(process.env.POKEFLEET_RENAME_QA==='1'){
  const a=accounts.get(identity),cid=Number(new Headers(options.headers).get('X-Credential-ID'));a.renameNames??={};a.renameAttempts??={};
  if(p==='/api/game/claim_codename'){a.renameAttempts[cid]=(a.renameAttempts[cid]||0)+1;if(process.env.POKEFLEET_RENAME_RETRY_QA==='1'&&cid===10&&a.renameAttempts[cid]===1)return json({success:true,data:{status:'NAME_CHANGE_LIMIT_REACHED'}});if(a.renameAttempts[cid]===1)return json({success:true,data:{status:'CODENAME_NOT_AVAILABLE'}});a.renameNames[cid]=b.codename;return json({success:true,data:{status:'SUCCESS',codename:b.codename,is_assignable:true}});}
  if(p==='/api/game/player')return json({name:a.renameNames[cid]||'OldTrainer'+(process.env.POKEFLEET_RENAME_RULE_QA==='1'?cid-1:cid),team:1});
 }
 if(p.includes('/player'))return json({name:'QA Player',team:1});
 if(p.endsWith('/untether')){const s=sessions.get(b.follower_credential_id);if(s)s.tethered_to=null;return json({ok:true});}
 if(p.endsWith('/tether')){const s=sessions.get(b.follower_credential_id);if(s)s.tethered_to=b.leader_credential_id;return json({ok:true});}
 if(p.includes('focus'))return json({ok:true});
 return new Response(JSON.stringify({error:'Unmocked route: '+method+' '+p}),{status:404,headers:{'Content-Type':'application/json'}});
};
