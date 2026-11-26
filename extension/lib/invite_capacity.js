// Borrow already-online sessions without subtracting their slots twice. Never
// lend a protected offline account's reserved slot to another account.
export function inviteWindow(items,cursor,requested,status,protectedIds){
  if(!Array.isArray(status?.sessions)||!Number.isSafeInteger(Number(status.max_sessions))||Number(status.max_sessions)<1)
    throw Error('未能读取好友申请的 LPM 名额');
  const limit=requested??Number(status.max_sessions);
  if(!Number.isSafeInteger(limit)||limit<1)throw Error('好友并发请填写正整数');
  const online=new Set(status.sessions.filter(s=>!['offline','disconnected'].includes(String(s.status).toLowerCase())).map(s=>Number(s.credential_id)));
  const free=Math.max(0,Number(status.max_sessions)-new Set([...protectedIds,...online]).size);
  const reusable=item=>online.has(item.id)||protectedIds.has(item.id);
  const borrow=reusable(items[cursor]);
  const width=Math.min(limit,Number(status.max_sessions),borrow?Infinity:free,items.length-cursor);
  let count=0;
  // A runner can take the next CID as soon as its previous session is released.
  // Recalculate the available quota at the next checkpoint.
  while(count<4*width&&cursor+count<items.length&&reusable(items[cursor+count])===borrow)count++;
  return {width:Math.min(width,count),count};
}

export function labelDirectoryCheck(kind,items,credentials){
  const known=new Map(credentials.map(row=>[Number(row.id),row]));
  for(const {id} of items){
    const c=known.get(id);
    if(!c)throw Error('CID '+id+' 已不在当前 LPM 空间，请重新选择');
    if(kind==='valueInvite'&&c.account_status&&!/^(active|ok|normal|good)$/i.test(c.account_status))
      throw Error('CID '+id+' 状态异常，无法发送好友申请');
  }
}

export async function inviteReceipts(job,ids,storage){
  const keys=ids.map(id=>'pokefleet_friend_invites_'+id);
  const receipts=keys.length?await storage.get(keys):{};
  let confirmed=job.inviteConfirmed??0,existing=job.inviteExisting??0,unknown=job.inviteUnknown??0;
  for(const key of keys)for(const code of job.friendCodes){
    const r=receipts[key]?.[code];
    if(r?.state==='sent'){if(r.jobId===job.id)confirmed++;else existing++;}
    else if(r?.state==='unknown')unknown++;
  }
  return {inviteConfirmed:confirmed,inviteExisting:existing,inviteUnknown:unknown};
}

export function valueActionPage(kind){
  if(kind==='valueLabel')return 'popup/popup.html';
  if(kind==='valueInvite')return 'inventory/dashboard.html';
  return null;
}
