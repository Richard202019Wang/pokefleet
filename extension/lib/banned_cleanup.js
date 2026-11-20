export const bannedCredential = row => String(row.account_status ?? '').trim().toLowerCase() === 'banned';

export function createBannedCleanup({snapshot, remove, login, delay = ms => new Promise(r=>setTimeout(r,ms))}){
  let plan=null, job=null;
  const running=()=>job?.state==='running';
  const status=()=>job ? {...job} : null;
  async function preview(){
    if(running())throw Error('封禁账号清理正在运行');
    const owner=login(), rows=await snapshot();
    if(!owner||login()!==owner)throw Error('登录已变化，请重新预览');
    const eligible=rows.filter(r=>!r.blocked);
    plan={token:crypto.randomUUID(),owner,at:Date.now(),rows:eligible};
    return {token:plan.token,total:eligible.length,skipped:rows.length-eligible.length,sample:eligible.slice(0,4).map(r=>r.name)};
  }
  function start(token){
    if(running()||!plan||plan.token!==token||plan.owner!==login()||Date.now()-plan.at>300000)throw Error('请重新预览封禁账号');
    const batch=plan;plan=null;
    job={state:'running',total:batch.rows.length,deleted:0,skipped:0,failed:0,reason:'',stopping:false};
    const check=()=>{if(batch.owner!==login())throw Error('登录发生变化，已停止清理');};
    async function run(){
      try{
        for(let i=0;i<batch.rows.length&&!job.stopping;i+=24){
          check();
          const current=new Map((await snapshot()).filter(r=>!r.blocked).map(r=>[r.id,r]));
          for(let j=i;j<Math.min(i+24,batch.rows.length)&&!job.stopping;j++){
            const row=batch.rows[j];check();
            if(current.get(row.id)?.name!==row.name){job.skipped++;continue;}
            try{
              const result=await remove(row,()=>{check();if(job.stopping)throw Error('正在停止');});
              if(result?.status!=='deleted')throw Error('删除结果未确认');
              job.deleted++;
            }catch(e){
              if(job.stopping)break;
              job.failed++;job.reason='CID '+row.id+' · '+e.message;
              // Stop on an ambiguous response, throttling, or an expired login.
              if(![404,409].includes(Number(e.status)))throw Error(job.reason);
            }
            await delay(250);
          }
        }
        job.state=job.stopping?'stopped':'done';
      }catch(e){job.state='stopped';job.reason=e.message;}
    }
    void run();return status();
  }
  return {preview,start,status,stop(){if(running())job.stopping=true;return status();}};
}
