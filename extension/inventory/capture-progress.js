import {cidListsButton} from '../ui/cid-lists.js';
import {INVENTORY_CLEAR_KEY} from '../lib/inventory_db.js';
export function installCaptureProgress({send,toast,onSaved}) {
  const el=id=>document.getElementById('capture-'+id);
  const key='pokefleet-warehouse-concurrency-v1';
  let progress=null, busy=false, offset=0, request=0, version=0;
  let clearedAt=Number(localStorage.getItem(INVENTORY_CLEAR_KEY))||0;
  function forgetClearedRun(){
    clearedAt=Number(localStorage.getItem(INVENTORY_CLEAR_KEY))||Date.now();
    request++;version++;progress=null;offset=0;
    el('report').hidden=true;el('only-state').textContent='尚无本次采集记录';el('jump').textContent='采集进度';
    el('only').disabled=busy;
  }
  window.addEventListener(INVENTORY_CLEAR_KEY,forgetClearedRun);
  window.addEventListener('storage',e=>{if(e.key===INVENTORY_CLEAR_KEY)forgetClearedRun();});
  const active=()=>!!progress&&!['stopped','done'].includes(progress.state);
  function preferences(){
    const fixed=el('mode').value==='fixed';
    el('fixed').hidden=!fixed;
    try{localStorage.setItem(key,JSON.stringify({fixed,value:el('batch').value}));}catch{}
  }
  try{
    const old=JSON.parse(localStorage.getItem(key)||'null');
    if(old){el('mode').value=old.fixed?'fixed':'auto';if(Number(old.value)>0)el('batch').value=old.value;}
  }catch{}
  preferences();el('mode').onchange=preferences;el('batch').onchange=preferences;
  function render(p){
    if(!p || (p.startedAt && p.startedAt<clearedAt))return;
    if(progress?.id!==p.id){offset=0;el('errors').open=false;}
    if(progress?.id===p.id && progress.updatedAt>p.updatedAt)return;
    const was=progress;
    progress=p;
    if(was?.id===p.id && p.saved>was.saved)onSaved?.();
    el('report').hidden=false;el('only').disabled=busy||active();
    const state={running:'后台采集中',waiting:'等待恢复',done:'采集结束',stopping:'正在收队',stopped:'已停止'};
    el('only-state').textContent=[state[p.state]||p.state,p.requested==null?'用满可用名额':'固定并发 '+p.requested,'本次可用并发 '+p.limit,p.reason].filter(Boolean).join(' · ');
    el('saved').textContent=p.saved+' / '+p.total;
    for(const field of ['reading','pending','failed'])el(field).textContent=p[field];
    const bar=el('bar');bar.max=p.total||1;bar.value=p.saved+p.failed+p.skipped;
    el('summary').textContent='上号中 '+p.opening+' · 下线中 '+p.closing+' · 跳过 '+(p.skipped-(p.occupied??0))+' · 临时占用 '+(p.occupied??0)+' · 范围内排除 '+p.excluded+' · 更新于 '+new Date(p.updatedAt).toLocaleTimeString();
    el('jump').textContent=active()?'采集进度 '+p.saved+'/'+p.total:'采集进度';
    el('retry').hidden=active()||(p.retryable??(p.total-p.saved-p.skipped))===0;
    el('end-run').hidden=!active();el('end-run').disabled=busy||p.state==='stopping';
    el('retry').disabled=busy;el('rank').hidden=!p.rankReady;
    const issues=p.failed+(p.occupied??0);
    el('errors').hidden=!issues;
    if(p.failures){
      offset=p.offset;
      el('error-list').replaceChildren(...p.failures.map(row=>{
        const li=document.createElement('li');li.textContent='CID '+row.cid+' · '+row.reason;return li;
      }));
      el('page').textContent=(Math.floor(offset/25)+1)+' / '+Math.ceil(issues/25);
      el('prev').disabled=offset===0;el('next').disabled=offset+25>=issues;
    }
  }
  async function load(){
    const seq=++request,rev=version;
    const response=await send({cmd:'getInventoryOnlyProgress',details:el('errors').open,offset});
    if(seq!==request)return;
    if(response.ok&&response.data&&(rev===version||response.data.id===progress?.id))render(response.data);
  }
  let chosenIds=null;
  const scope=document.createElement('span'),rangeButton=document.createElement('button');rangeButton.type='button';rangeButton.textContent='改用序号范围';
  function choose(ids){chosenIds=ids;scope.textContent=ids?'仅采集所选 '+ids.length+' 个账号':'';rangeButton.hidden=!ids;el('start').disabled=el('end').disabled=!!ids;}
  rangeButton.onclick=()=>choose(null);
  el('only').before(cidListsButton({label:'从名单选择采集账号',apply:choose}),scope,rangeButton);choose(null);
  async function start(retry,ids=chosenIds){
    if(active()||busy)return;
    const count=el('mode').value==='auto'?null:Number(el('batch').value);
    if(count!==null&&(!Number.isSafeInteger(count)||count<1)){toast('固定并发请填写正整数');return;}
    busy=true;el('only').disabled=true;el('retry').disabled=true;
    try{
      const r=await send({cmd:'startInventoryOnly',start:Number(el('start').value),end:Number(el('end').value),concurrency:count,...(retry?{retryRunId:progress.id}:ids?{accountIds:ids}:{})});
      if(!r.ok){toast(r.error);return;}
      toast('后台采集已启动');await load();
    }finally{busy=false;el('only').disabled=active();el('retry').disabled=false;}
  }
  el('only').onclick=()=>start(false);el('retry').onclick=()=>start(true);
  el('end-run').onclick=async()=>{
    el('end-run').disabled=true;
    try{const r=await send({cmd:'stopInventoryCapture',runId:progress.id});if(!r.ok)toast(r.error);await load();}
    finally{el('end-run').disabled=progress?.state==='stopping';}
  };
  el('jump').onclick=()=>{document.querySelector('[data-view="backup"]').click();el('run').scrollIntoView({block:'start'});void load();};
  el('rank').onclick=()=>document.querySelector('[data-view="scores"]').click();
  el('errors').ontoggle=()=>{if(el('errors').open)void load();};
  el('prev').onclick=()=>{offset=Math.max(0,offset-25);void load();};
  el('next').onclick=()=>{offset+=25;void load();};
  chrome.runtime.onMessage.addListener(msg=>{
    if(msg?.evt==='inventoryOnlyProgress'){version++;render(msg.progress);}
    if(msg?.evt==='fleet'&&msg.fleet?.inventoryProgress)void load();
  });
  const timer=setInterval(()=>{if(!document.hidden&&(!document.getElementById('view-backup').hidden||active()))void load();},5000);
  window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
  void load();return {active,choose};
}
