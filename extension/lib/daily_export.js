// Export all filtered rows, independent of pagination and execution eligibility.
export function dailyFriendVisible(row,view='pending',query=''){
 const matches=view==='all'||view===row.interaction||view==='unmatched'&&row.match!=='matched'||view==='lucky'&&row.isLucky===true&&!row.absent;
 return matches&&[row.label,row.username,row.codename].some(v=>String(v??'').toLowerCase().includes(String(query).trim().toLowerCase()));
}
export function dailyPlainNames(list,{view='pending',query='',field='username',scope='filtered',selectedIds=[]}={}){
 if(!['username','codename'].includes(field)||!['filtered','selected'].includes(scope))throw Error('名单导出设置无效');
 const selected=new Set(selectedIds.map(Number)),seen=new Set(),names=[];let skipped=0,duplicates=0;
 for(const main of list?.mains??[]){
  if(main.status!=='ready')continue;
  for(const row of main.rows??[]){
   if(row.absent||!dailyFriendVisible(row,view,query)||scope==='selected'&&!selected.has(Number(row.cid)))continue;
   // Do not substitute a display label or a game nickname for a login account.
   const value=String(row[field]??'').trim();
   if(!value||/[\r\n\t]/.test(value)||field==='username'&&row.match!=='matched'){skipped++;continue;}
   const key=value.toLowerCase();if(seen.has(key)){duplicates++;continue;}seen.add(key);names.push(value);
  }
 }
 return {names,text:names.join('\n'),skipped,duplicates};
}
