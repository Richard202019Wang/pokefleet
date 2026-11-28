import {accountSearchKey} from '../lib/account_search.js';
import {friendshipGroup,matchesFriendship,compareFriendship} from './friendship_levels.js';
// Export all filtered rows, independent of pagination and execution eligibility.
export function dailyFriendVisible(row,view='pending',query='',friendship='all'){
 const matches=view==='ambiguous'&&!row.absent&&row.match==='ambiguous'||view==='all'||view==='levels'&&!row.absent||view===row.interaction||view==='unmatched'&&row.match!=='matched'||view==='lucky'&&row.isLucky===true&&!row.absent;
 return matches&&matchesFriendship(row,friendship)&&[row.label,row.username,row.codename].some(v=>accountSearchKey(v).includes(accountSearchKey(query)));
}
export function dailyPlainNames(list,{view='pending',query='',field='username',scope='filtered',selectedIds=[],friendship='all',mainId='all'}={}){
 if(!['username','codename'].includes(field)||!['filtered','selected'].includes(scope))throw Error('名单导出设置无效');
 const selected=new Set(selectedIds.map(Number)),seen=new Set(),names=[];let skipped=0,duplicates=0;
 for(const main of list?.mains??[]){
  if(main.status!=='ready'||mainId!=='all'&&String(main.cid)!==String(mainId))continue;
  for(const row of main.rows??[]){
   if(row.absent||!dailyFriendVisible(row,view,query,friendship)||scope==='selected'&&!selected.has(Number(row.cid)))continue;
   // Do not substitute a display label or a game nickname for a login account.
   const value=String(row[field]??'').trim();
   if(!value||/[\r\n\t]/.test(value)||field==='username'&&row.match!=='matched'){skipped++;continue;}
   const key=value.toLowerCase();if(seen.has(key)){duplicates++;continue;}seen.add(key);names.push(value);
  }
 }
 return {names,text:names.join('\n'),skipped,duplicates};
}

export function dailyFriendshipRows(list,{view='levels',query='',friendship='all',mainId='all',scope='filtered',selectedIds=[]}={}){
 const selected=new Set(selectedIds.map(Number));
 return (list?.mains??[]).flatMap(main=>main.status!=='ready'||mainId!=='all'&&String(main.cid)!==String(mainId)?[]:(main.rows??[])
  .filter(r=>!r.absent&&dailyFriendVisible(r,view,query,friendship)&&(scope!=='selected'||selected.has(Number(r.cid))))
  .map(r=>({...r,group:friendshipGroup(r),mainId:main.cid,mainName:main.playerName||main.label,mainUsername:main.username||'',capturedAt:main.capturedAt})))
  .sort((a,b)=>compareFriendship(a.group,b.group));
}
export function dailyFriendshipGroups(list,options={}){
 const groups=new Map();for(const row of dailyFriendshipRows(list,options)){if(!groups.has(row.group.key))groups.set(row.group.key,{...row.group,rows:[]});groups.get(row.group.key).rows.push(row);}
 return [...groups.values()];
}
export function dailyFriendshipTable(list,options={}){
 const rows=dailyFriendshipRows(list,options),cell=v=>{const s=String(v??'').replace(/[\t\r\n]+/g,' ');return /^[=+@-]/.test(s)?"'"+s:s;};
 const headers=['好友等级','等级名称（LPM）','大号游戏名 / LPM 名称','大号登录账号','好友游戏名','好友登录账号','好友 LPM 名称','匹配状态','读取时间'];
 return {count:rows.length,text:[headers,...rows.map(r=>[r.group.milestone??'未读取',r.group.level??'未返回',r.mainName,r.mainUsername,r.codename,r.match==='matched'?r.username:'',r.match==='matched'?r.label:'',r.match==='matched'?'已匹配':r.match==='ambiguous'?'重名待核对':'未匹配',r.capturedAt?new Date(r.capturedAt).toISOString():'未记录'])].map(r=>r.map(cell).join('\t')).join('\n')};
}
export function dailyFriendshipText(list,options={}){
 const groups=dailyFriendshipGroups(list,options);let skipped=0,count=0;
 const text=groups.map(group=>{const r=dailyPlainNames({mains:[{status:'ready',rows:group.rows}]},{view:'levels',field:options.field??'username'});skipped+=r.skipped;count+=r.names.length;return '【'+group.label+'】\n'+(r.text||'（无可导出的账号）');}).join('\n\n');
 return {text,count,skipped,groups:groups.length};
}
