const key=x=>String(x??'').trim().toLowerCase();
// Use current names only. Never treat rename candidates or historical old names as identity.
export function dailyCredentials(credentials,{profiles={},history={},accounts=[],nameCache={}}={}){
 const warehouse=new Map(accounts.map(a=>[String(a.credentialId),a]));
 return credentials.map(c=>{
  const id=String(c.id),h=history[id],a=warehouse.get(id),direct=c.codename||c.player_name||c.playerName||c.game_name;
  const renamed=h&&['success','user-confirmed'].includes(h.source)&&key(h.username)===key(c.auth_username)?h.currentName:'';
  const stored=typeof profiles[id]==='string'?profiles[id]:'';
  const captured=a&&key(a.gameAccount)===key(c.auth_username)?a.playerName:'';
  const cached=nameCache[id],verified=cached&&key(cached.username)===key(c.auth_username)&&typeof cached.gameName==='string'&&cached.gameName.trim()?cached:null;
  const recent=verified?[{name:verified.gameName,at:verified.readAt||0,source:'互动页读取游戏名'},...(renamed?[{name:renamed,at:h.at||0,source:'成功改名记录'}]:[]),...(captured?[{name:captured,at:a.capturedAt||0,source:'仓库游戏名'}]:[])].sort((a,b)=>b.at-a.at)[0]:null;
  const gameName=String(recent?.name||direct||stored||renamed||captured||'').trim();
  return {...c,playerName:gameName,nameSource:recent?.source||(direct?'LPM 游戏名':stored?'已读取游戏名':renamed?'成功改名记录':captured?'仓库游戏名':''),nameReadAt:recent?.at||null};
 });
}
export function matchDailyIdentity(codename,credentials){
 const value=key(codename),strong=credentials.filter(c=>key(c.playerName)&&key(c.playerName)===value);
 // A known game name is authoritative; outdated labels are not another nickname.
 const matches=strong.length?strong:credentials.filter(c=>!key(c.playerName)&&[c.label,c.auth_username].some(a=>key(a)&&key(a)===value));
 return [...new Map(matches.map(c=>[Number(c.id),c])).values()];
}

export function dailyMatchDiagnosis(codename,credentials,matches=matchDailyIdentity(codename,credentials)){
 if(matches.length===1)return {reasonCode:'matched',reason:'账号已匹配'};
 if(matches.length>1)return {reasonCode:'ambiguous',reason:'游戏名字对应多个账号，请核对后再执行'};
 const value=key(codename),aliases=credentials.filter(c=>c.playerName&&[c.label,c.auth_username].some(v=>key(v)===value));
 if(aliases.length)return {reasonCode:'name_mismatch',reason:'账号标签／登录名相同，但已知游戏名字不同：'+aliases.slice(0,3).map(c=>(c.label||c.auth_username)+' → '+c.playerName).join('、')+'；可选择全部重新读取核对旧名'};
 const unread=credentials.filter(c=>!c.playerName).length;
 if(unread)return {reasonCode:'names_unread',reason:'当前还有 '+unread+' 个账号未读取游戏名字，请补全后确认对应关系'};
 return {reasonCode:'not_in_directory',reason:'当前账号的已知游戏名字中未找到；可全部重新读取排除旧名，再确认该小号是否在当前 LPM 空间'};
}
