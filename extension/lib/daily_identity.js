const key=x=>String(x??'').trim().toLowerCase();
// Use current names only. Never treat rename candidates or historical old names as identity.
export function dailyCredentials(credentials,{profiles={},history={},accounts=[]}={}){
 const warehouse=new Map(accounts.map(a=>[String(a.credentialId),a]));
 return credentials.map(c=>{
  const id=String(c.id),h=history[id],a=warehouse.get(id),direct=c.codename||c.player_name||c.playerName||c.game_name;
  const renamed=h&&['success','user-confirmed'].includes(h.source)&&key(h.username)===key(c.auth_username)?h.currentName:'';
  const stored=typeof profiles[id]==='string'?profiles[id]:'';
  const captured=a&&key(a.gameAccount)===key(c.auth_username)?a.playerName:'';
  const gameName=String(direct||stored||renamed||captured||'').trim();
  return {...c,playerName:gameName,nameSource:direct?'LPM 游戏名':stored?'已读取游戏名':renamed?'成功改名记录':captured?'仓库游戏名':''};
 });
}
export function matchDailyIdentity(codename,credentials){
 const value=key(codename),strong=credentials.filter(c=>key(c.playerName)&&key(c.playerName)===value);
 // A known game name is authoritative; outdated labels are not another nickname.
 const matches=strong.length?strong:credentials.filter(c=>!key(c.playerName)&&[c.label,c.auth_username].some(a=>key(a)&&key(a)===value));
 return [...new Map(matches.map(c=>[Number(c.id),c])).values()];
}
