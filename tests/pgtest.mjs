const store=new Map();
globalThis.chrome={storage:{local:{
  get:async(k)=>{const ks=Array.isArray(k)?k:[k];const o={};for(const x of ks)if(store.has(x))o[x]=JSON.parse(JSON.stringify(store.get(x)));return o;},
  set:async(o)=>{for(const[k,v]of Object.entries(o))store.set(k,JSON.parse(JSON.stringify(v)));},
  remove:async(ks)=>{for(const k of(Array.isArray(ks)?ks:[ks]))store.delete(k);}}},
  alarms:{create:async()=>{},get:async()=>null,clear:async()=>true,getAll:async()=>[]}};
const fleet=await import('../extension/lib/fleet.js');
const P=await import('../extension/lib/presets.js');
const {ApiError}=await import('../extension/lib/api.js');
let pass=0,fail=0;
const check=(n,c,d='')=>{c?(pass++,console.log('  ✓ '+n)):(fail++,console.log('  ✗ '+n+' '+d));};
const creds=Array.from({length:10},(_,i)=>({id:100+i,label:String(i),auth_username:`u${i}`}));
class FakeApi{
  constructor(){this.sessions=new Map();this.tasks=[];this.next=1000;}
  async listCredentials(){return creds;}
  async sessionStatus(){return{max_sessions:20,sessions:[...this.sessions.values()]};}
  async activate(id){this.sessions.set(id,{credential_id:id,status:'online',tethered_to:null});return{ok:true};}
  async deactivate(id){this.sessions.delete(id);return{ok:true};}
  async tether(){return{ok:true};} async untether(){return{ok:true};}
  async listTasks(){return this.tasks.slice(-200);} async stopTask(){return{ok:true};}
  async createTask(cid,type,cfg){const t={id:this.next++,credential_id:cid,type,status:'running',config:cfg??null};this.tasks.push(t);return t;}
  async createTaskEnsured(c,t,g){return this.createTask(c,t,g);}
  async listConfigs(){return[{task_type:'raider'}];}
  async getPlayer(c){return{name:`p${c}`};} async onboard(){return{};}
  async listStampRallies(){return[];} async focus(){return{ok:true};} async teleport(){return{ok:true};}
}
const api=new FakeApi(); const logs=[];
fleet.initFleet({api,log:async(l,t)=>{logs.push(`[${l}] ${t}`);},emit:()=>{},restoreToken:async()=>{},
  classifyFailure:(e)=>({kind:'unknown',retryable:true,reasonLabel:'未知',message:String(e?.message??e)}),
  startHeartbeat:()=>null,stopHeartbeat:()=>{},pushState:()=>{},pushSummary:()=>{},resetCard:()=>{},
  acquireOperation:async()=>{},releaseOperation:async()=>{},onSettled:()=>{}});

console.log('\n【AX】预设配置页：校验与派发必须读同一份数据');

// 建配置页 B，里面有 p_b；然后把全局库清空（模拟"刚导入配置页、还没载入到全局"）
await P.savePreset({id:'p_b',name:'B的raider',taskType:'raider',config:{tag:'页B'}});
const pgB=await P.savePresetPage({name:'配置页B'});
await P.deletePreset('p_b');            // 全局库里没有 p_b 了，只有配置页 B 里有
const globalNow=await P.listPresetsMap();
check('前置：全局库里已经没有 p_b', !globalNow.p_b, JSON.stringify(Object.keys(globalNow)));
const pageB=await P.readPresetPage(pgB.id);
check('前置：配置页 B 里还有 p_b', !!pageB.presets.p_b);

// 这就是你遇到的场景：选了配置页 B + 指定预设 p_b
let ok=true,msg='';
try{
  await fleet.startFleet({poolIds:[100,101],loops:1,batchSize:2,tether:false,
    taskTypes:['raider'],configSource:'preset',presetIds:{raider:'p_b'},
    presetPageId:pgB.id, soakMs:1});
}catch(e){ok=false;msg=e.message;}
check('★ 选了配置页后能启动（校验从本页取，不再读全局库）', ok,
      msg+' ← 这就是"刚导入预设、选好却启动不了"');

if(ok){
  for(let i=0;i<20;i++){
    await fleet.advanceFleet();
    const g=(await chrome.storage.local.get('pokefleet_fleet')).pokefleet_fleet;
    if(g.state==='done'||g.state==='error')break;
    for(const t of api.tasks)t.status='completed';
    await new Promise(r=>setTimeout(r,3));
  }
  const used=api.tasks.filter(t=>t.type==='raider').map(t=>t.config?.tag);
  check('★ 派发时真的用了配置页 B 的配置', used.length>0 && used.every(x=>x==='页B'),
        JSON.stringify(used));
}

// 反面：配置页里确实没有那个预设，应该报错
await chrome.storage.local.remove('pokefleet_fleet');
let ok2=true,msg2='';
try{
  await fleet.startFleet({poolIds:[100],loops:1,batchSize:1,tether:false,
    taskTypes:['raider'],configSource:'preset',presetIds:{raider:'根本不存在'},
    presetPageId:pgB.id, soakMs:1});
}catch(e){ok2=false;msg2=e.message;}
check('配置页里真没有那个预设时仍然报错', !ok2 && /预设/.test(msg2), msg2);
console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail?1:0);
