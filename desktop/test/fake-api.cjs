const sessions=new Map(),tasks=[];let n=1;
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
module.exports.fetch=async(input,options={})=>{
 const u=new URL(input),p=u.pathname,b=options.body?JSON.parse(typeof options.body==='string'?options.body:new TextDecoder().decode(options.body)):{},method=options.method??'GET';
 if(u.hostname!=='play.livepokemap.com')return new Response('{}',{status:404});
 if(p==='/api/auth/login')return json({token:'eyJhbGciOiJub25lIn0.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+86400})).toString('base64url')+'.test',user:{username:b.username,max_sessions:20}});
 if(p==='/api/settings/credentials')return json([{id:1,label:'Desktop QA',auth_username:'game-qa'}]);
 if(p==='/api/sessions/status'||p==='/api/session/status')return json({max_sessions:20,sessions:[...sessions.values()]});
 if(p.includes('activate')&&!p.includes('deactivate')){sessions.set(b.credential_id,{credential_id:b.credential_id,status:'online'});return json({ok:true});}
 if(p.includes('deactivate')){sessions.delete(b.credential_id);return json({ok:true});}
 if(p==='/api/automation/tasks'&&method==='GET')return json(tasks);
 if(p==='/api/auth/me')return json({username:'desktop-qa',max_sessions:20});
 if(p==='/api/automation/tasks'&&method==='POST'){const t={id:n++,credential_id:Number(new Headers(options.headers).get('X-Credential-ID')),type:b.type??b.task_type,status:'running',started_at:new Date().toISOString(),progress:{message:'Paused'}};tasks.push(t);return json(t);}
 if(p.startsWith('/api/automation/tasks/')){const t=tasks.find(t=>String(t.id)===p.split('/')[4]);if(method!=='GET'&&t)t.status='stopped';return json(t??{ok:true});}
 if(p.includes('/configs'))return json([{task_type:'raider'}]);
 if(p.includes('/player'))return json({name:'QA Player',team:1});
 if(p.includes('untether')||p.includes('tether')||p.includes('focus'))return json({ok:true});
 return new Response(JSON.stringify({error:'Unmocked route: '+method+' '+p}),{status:404,headers:{'Content-Type':'application/json'}});
};
