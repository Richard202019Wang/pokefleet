'use strict';
const settled=f=>!f||f.state==='done'||(f.state==='stopped'&&f.stopCleanup?.done===true);
async function stopAndWait(send,{allGroups=false,timeoutMs=300000,clock=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 const state=await send({cmd:'getState'});
 if(!state.ok)throw new Error(state.error||'无法确认当前作业');
 if(state.data.jobs?.some(j=>['running','waiting'].includes(j.state)))throw new Error('还有独立作业运行，请先在任务页停止作业，再退出');
 const shop=await send({cmd:'shopStop'});if(!shop.ok)throw new Error(shop.error);
 const rename=await send({cmd:'renameStop'});if(!rename.ok)throw new Error(rename.error);
 if(rename.data?.pending||rename.data?.state==='review')throw new Error('改名结果或会话待核对，请在批量改名页处理后退出');
 const relay=await send({cmd:'relayPause',reason:'退出程序，接力已暂停'});if(!relay.ok)throw new Error(relay.error);
 const daily=await send({cmd:'dailyStop',pause:true});if(!daily.ok)throw new Error(daily.error);
 const effect=await send({cmd:'adventureStop'});if(!effect.ok)throw new Error(effect.error);
 const stop=await send({cmd:'stopInventoryCapture'});if(!stop.ok)throw new Error(stop.error);
 const result=await send({cmd:allGroups?'stopAllFleets':'stopFleet'});if(!result.ok)throw new Error(result.error);
 const deadline=clock()+timeoutMs;
 for(;;){
  const current=await send({cmd:allGroups?'getAllFleets':'getFleet'});if(!current.ok)throw new Error(current.error);
  const dailyState=await send({cmd:'dailyStatus'});if(!dailyState.ok)throw new Error(dailyState.error);
  const shopState=shop.data?.busy?await send({cmd:'shopBusy'}):{ok:true,data:false};
  if(!shopState.ok)throw new Error(shopState.error);
  if(!shopState.data&&!dailyState.data?.busy&&(allGroups?current.data.every(row=>settled(row.fleet)):settled(current.data)))return;
  if(clock()>=deadline)throw new Error('收队尚未确认完成，程序继续运行。请查看收队日志后再退出');
  await delay(1000);
 }
}
module.exports={settled,stopAndWait};
