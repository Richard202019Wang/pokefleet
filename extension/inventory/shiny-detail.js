// The picker index includes every captured specimen, including those outside active rules.
export function shinyDetail(row, catalog) {
  if (!Array.isArray(row.traits)) return {title:'仓库未读取，闪光情况未知', entries:[]};
  const counts=new Map();
  let total=0;
  for (const [dex,shape,shiny,background,galar,count] of row.traits) {
    if (!shiny) continue;
    const tags=[galar?'伽勒尔':'',shape==='gmax'?'超极巨化':shape==='dmax'?'极巨化':'',background?'背景':''].filter(Boolean);
    const name=(catalog.get(dex)||'#'+dex)+(tags.length?'（'+tags.join('、')+'）':'');
    if (!counts.has(dex)) counts.set(dex,new Map());
    const variants=counts.get(dex);
    variants.set(name,(variants.get(name)||0)+count);
    total+=count;
  }
  const title=total?(row.complete?'':'已读取部分 · ')+counts.size+' 种 / '+total+' 只':
    row.complete?'仓库中没有闪光精灵':'已读取部分未发现闪光，快照不完整';
  const entries=[...counts].sort(([a],[b])=>a-b).flatMap(([,variants])=>
    [...variants].sort(([a],[b])=>a.localeCompare(b,'zh')).map(([name,count])=>name+' ×'+count));
  return {title,entries};
}
