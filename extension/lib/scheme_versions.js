// Stable comparison excludes storage bookkeeping. Keep chronological page and account order.
const labels = {
  max_raids:'每号团战场次', batchSize:'每批账号数', concurrency:'并发数', taskTypes:'任务类型',
  loops:'轮数', poolIds:'账号名单（含顺序）', accountOrder:'账号顺序', taskGapMs:'任务间隔（毫秒）',
  batchGapMs:'批间隔（毫秒）', soakMs:'挂机时长（毫秒）', anchorIds:'固定大号', enabled:'启用',
  autoBatchSize:'智能批量', pinnedPresets:'版本内预设', bundleConfigs:'任务配置', config:'设置',
  raider:'团战', max_battle:'极巨团', refill:'独立补位', accountSelection:'选号规则', battleFinish:'战斗收队',
  configSource:'配置来源', presetPageId:'预设库', presetIds:'指定预设', anchorPlans:'大号方案',
  _resolvedCfg:'执行配置', snapshot:'草稿设置', symbiosis:'共生任务', pages:'任务页', cfg:'设置',
  name:'名称', note:'备注', cfgError:'校验提示', updatedAt:'更新时间'
};
function plain(x){return x!==null&&typeof x==='object'&&!Array.isArray(x);}
function canon(x){
  if(Array.isArray(x))return x.map(canon);
  if(!plain(x))return x;
  return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])]));
}
export const equivalent=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b));
export function schemeContent(s){return {name:s.name,note:s.note||'',snapshot:s.snapshot,symbiosis:s.symbiosis??null,cfgError:s.cfgError||null};}
function summary(v){
  if(v===undefined||v===null)return '未设置';
  if(typeof v==='boolean')return v?'开':'关';
  if(Array.isArray(v))return v.length>6 ? v.slice(0,5).join('、')+'…（共 '+v.length+' 项）' : v.join('、')||'空';
  return String(v);
}
export function schemeDifferences(a,b){
  const result=[];
  function walk(before,after,path){
    if(equivalent(before,after))return;
    if((plain(before)||before==null)&&(plain(after)||after==null)&&(plain(before)||plain(after))){
      for(const key of new Set([...Object.keys(before||{}),...Object.keys(after||{})]))walk(before?.[key],after?.[key],[...path,labels[key]||key]);
    }else if(Array.isArray(before)&&Array.isArray(after)&&[...before,...after].some(plain)){
      for(let i=0;i<Math.max(before.length,after.length);i++)walk(before[i],after[i],[...path,after[i]?.name||before[i]?.name||String(i+1)]);
    }else if(Array.isArray(before)&&Array.isArray(after)&&Math.max(before.length,after.length)>6){
      const first=Array.from({length:Math.max(before.length,after.length)},(_,i)=>i).find(i=>!equivalent(before[i],after[i]));
      result.push({field:path.join(' › '),before:before.length+' 项 · 第 '+(first+1)+' 项 '+summary(before[first]),after:after.length+' 项 · 第 '+(first+1)+' 项 '+summary(after[first])});
    }else result.push({field:path.join(' › '),before:summary(before),after:summary(after)});
  }
  walk(a?.snapshot?._resolvedCfg,b?.snapshot?._resolvedCfg,['执行配置']);
  walk(a?.name,b?.name,['名称']);walk(a?.cfgError,b?.cfgError,['校验提示']);walk(a?.note,b?.note,['备注']);
  if(!result.length&&!equivalent(schemeContent(a),schemeContent(b))){
    const raw=s=>{const x={...s.snapshot};delete x._resolvedCfg;return x;};
    walk(raw(a),raw(b),['草稿']);walk(a.symbiosis,b.symbiosis,['任务页草稿']);
  }
  return result;
}
function pagePairs(cfg){
  if(!cfg?.symbiosis?.enabled)return [['@single',cfg]];
  return cfg.symbiosis.pages.map(({id,cfg:page})=>[id,page]);
}
// Switching versions deliberately preserves the booked roster. A structural change needs a new booking.
export function applyVersionToFrozenRoster(oldCfg,newCfg){
  const result=structuredClone(newCfg),source=pagePairs(oldCfg),dest=pagePairs(result);
  const oldPages=new Map(source);
  if(!source.length||source.length!==dest.length||oldPages.size!==source.length||new Set(dest.map(([id])=>id)).size!==dest.length)
    throw Error('任务页发生变化，无法对应原预约名单。请另建预约。');
  for(const [id,cfg] of dest){
    const old=oldPages.get(id);
    if(!id||!old?.poolIds?.length)throw Error('此任务页缺少可对应的原预约名单，请另建预约。');
    if((cfg.anchorIds||[]).some(cid=>old.poolIds.some(id=>String(id)===String(cid))))throw Error('新版固定大号与原预约小号名单重叠，请另建预约。');
    cfg.poolIds=structuredClone(old.poolIds);cfg.accountOrder=old.accountOrder||'forward';
    delete cfg.accountSelection;
  }
  if(oldCfg.reservationOrdinals)result.reservationOrdinals=structuredClone(oldCfg.reservationOrdinals);
  return result;
}
