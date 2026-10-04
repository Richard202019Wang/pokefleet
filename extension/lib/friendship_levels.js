// Preserve LPM's level and milestone independently. Do not infer a number from
// a tier name: API milestones need not equal the game's visible heart count.
export function friendshipFields(friend) {
 const raw=friend?.friendship_level, milestone=friend?.friendship_milestone;
 return {friendshipLevel:typeof raw==='string'&&raw.trim()?raw.trim():null,
  friendshipMilestone:typeof milestone==='number'&&Number.isSafeInteger(milestone)&&milestone>=0?milestone:null};
}
export function friendshipGroup(row) {
 const level=typeof row?.friendshipLevel==='string'&&row.friendshipLevel.trim()?row.friendshipLevel.trim():null;
 const n=row?.friendshipMilestone, milestone=Number.isSafeInteger(n)&&n>=0?n:null;
 return {key:level===null&&milestone===null?'unknown':JSON.stringify([milestone,level]),level,milestone,
  label:milestone===null?(level?level+'（编号未返回）':'等级未读取'):('等级 '+milestone+(level?' · '+level:''))};
}
export function compareFriendship(a,b){return (a.milestone??Infinity)-(b.milestone??Infinity)||String(a.level??'').localeCompare(String(b.level??''));}
export function matchesFriendship(row,key='all'){return key==='all'||friendshipGroup(row).key===key;}
