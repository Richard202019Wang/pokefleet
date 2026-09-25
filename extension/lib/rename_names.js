// More entropy and multiple structures; numeric suffix is appended by the caller.
const roots=['alder','brin','cedar','dray','elric','fenn','glen','harp','iven','jorin','kelp','lark','maren','norr','orlin','perrin','quill','riven','sable','thorne','ulric','vale','wren','xen','yarrow','zenn','briar','corin','dusk','ember','flint','grove'];
function integer(max){const bytes=new Uint32Array(1),limit=Math.floor(4294967296/max)*max;do{crypto.getRandomValues(bytes);}while(bytes[0]>=limit);return bytes[0]%max;}
function letters(length){let result='';for(let i=0;i<length;i++)result+='abcdefghijklmnopqrstuvwxyz'[integer(26)];return result;}
export function randomRenamePrefix(length,variant=0){
 let value;
 if(length<8||variant%3===2)value=letters(length);
 else{
  const available=roots.filter(r=>r.length<=length-4),root=available[integer(available.length)];
  if(variant%3===0)value=root+letters(length-root.length);
  else {const leading=2+integer(2);value=letters(leading)+root+letters(length-leading-root.length);}
 }
 return value[0].toUpperCase()+value.slice(1);
}
export const RENAME_NAMES='pokefleet_rename_names_v1';
export function createRenameNames(storage){
 let chain=Promise.resolve();
 const transact=fn=>{const task=chain.then(async()=>{const value=(await storage.get(RENAME_NAMES))[RENAME_NAMES]||{prefixes:[],rejected:{}};const result=await fn(value);await storage.set({[RENAME_NAMES]:value});return result;});chain=task.catch(()=>{});return task;};
 const prefix=name=>String(name||'').replace(/\d+$/,'').toLowerCase();
 return {
  known:()=>transact(v=>[...v.prefixes,...Object.keys(v.rejected)]),
  reserve:names=>transact(v=>{v.prefixes=[...new Set([...v.prefixes,...names.map(prefix).filter(Boolean)])];}),
  reject:(name,details)=>transact(v=>{v.rejected[name.toLowerCase()]=details;v.prefixes=[...new Set([...v.prefixes,prefix(name)])];}),
 };
}
