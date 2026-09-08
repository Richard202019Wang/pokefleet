const accounts=new Map();let n=1;
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
module.exports.fetch=async(input,options={})=>{
 const u=new URL(input),p=u.pathname,b=options.body?JSON.parse(typeof options.body==='string'?options.body:new TextDecoder().decode(options.body)):{},method=options.method??'GET';
 if(u.hostname!=='play.livepokemap.com')return new Response('{}',{status:404});
 if(p==='/api/auth/login')return json({token:'eyJhbGciOiJub25lIn0.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+86400,sub:b.username})).toString('base64url')+'.test',user:{username:b.username,max_sessions:20}});
 const token=new Headers(options.headers).get('Authorization')?.replace(/^Bearer /,'');
 const identity=token?JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub:'desktop-qa';
 if(!accounts.has(identity))accounts.set(identity,{sessions:new Map(),tasks:[]});
 const {sessions,tasks}=accounts.get(identity);
 if(p==='/api/settings/credentials')return json(Array.from({length:process.env.POKEFLEET_MULTI_QA==='1'?20:1},(_,i)=>({id:i+1,label:i?'QA '+(i+1):'Desktop QA',auth_username:'game-qa-'+i})));
 if(p==='/api/sessions/status'||p==='/api/session/status')return json({max_sessions:20,sessions:[...sessions.values()]});
 if(p.includes('activate')&&!p.includes('deactivate')){sessions.set(b.credential_id,{credential_id:b.credential_id,status:'online'});return json({ok:true});}
 if(p.includes('deactivate')){sessions.delete(b.credential_id);return json({ok:true});}
 if(p==='/api/automation/tasks'&&method==='GET')return json(tasks);
 if(p==='/api/auth/me')return json({username:identity,max_sessions:20});
 if(p==='/api/automation/tasks'&&method==='POST'){const t={id:n++,credential_id:Number(new Headers(options.headers).get('X-Credential-ID')),type:b.type??b.task_type,status:'running',started_at:new Date().toISOString(),progress:{message:'Paused'}};tasks.push(t);return json(t);}
 if(p.startsWith('/api/automation/tasks/')){const t=tasks.find(t=>String(t.id)===p.split('/')[4]);if(method!=='GET'&&t)t.status='stopped';return json(t??{ok:true});}
 if(p.includes('/configs'))return json([{task_type:'raider'}]);
 if(p.includes('/player'))return json({name:'QA Player',team:1});
 if(p.endsWith('/untether')){const s=sessions.get(b.follower_credential_id);if(s)s.tethered_to=null;return json({ok:true});}
 if(p.endsWith('/tether')){const s=sessions.get(b.follower_credential_id);if(s)s.tethered_to=b.leader_credential_id;return json({ok:true});}
 if(p.includes('focus'))return json({ok:true});
 return new Response(JSON.stringify({error:'Unmocked route: '+method+' '+p}),{status:404,headers:{'Content-Type':'application/json'}});
};
