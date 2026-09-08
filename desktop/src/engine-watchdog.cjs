'use strict';
// Main-process clock; independent of the worker's event loop and Chrome alarms.
function stalledReason(entry, data, now=Date.now()) {
 if(now-entry.lastHeartbeat>90000)return '任务引擎心跳中断超过 90 秒';
 for(const [key,lease] of entry.work??[]){
  const fleet=data[key];if(!lease.busy||!fleet||['done','error','stopped'].includes(fleet.state))continue;
  const cfg=fleet.cfg??{};
  const planned=Math.max(cfg.coordDwellMs??0,cfg.taskGapMs??0,cfg.dispatchGapMs??0);
  if(now-lease.at>Math.max(360000,planned+60000))return '轮换操作超过允许等待时间，没有新的断点进展';
 }
 return null;
}
function restartAllowance(history,now=Date.now()) {
 const recent=history.filter(t=>now-t<1200000);
 return {allowed:recent.length<3,history:[...recent,now]};
}
module.exports={stalledReason,restartAllowance};
