// Independent cryptographic letters; no word list or shared deterministic seed.
function integer(max){const bytes=new Uint32Array(1),limit=Math.floor(4294967296/max)*max;do{crypto.getRandomValues(bytes);}while(bytes[0]>=limit);return bytes[0]%max;}
export const RENAME_GENERATOR_VERSION=57;
export const RENAME_MAX_LENGTH=12;
export function randomRenameLength(suffixLength,previous=null){
 const max=Math.min(7,RENAME_MAX_LENGTH-suffixLength),min=Math.min(5,max);
 if(max<3)throw Error('数字尾号太长，无法在 12 位内保留尾号和至少 3 位前缀');
 const lengths=Array.from({length:max-min+1},(_,i)=>min+i).filter(n=>n!==previous||min===max);
 return lengths[integer(lengths.length)];
}
export function randomFullRenameLength(previous=null){const lengths=[10,11,12].filter(n=>n!==previous);return lengths[integer(lengths.length)];}
export const renameLetterKey=name=>String(name||'').replace(/[^a-z]/gi,'').toLowerCase();
function shuffle(values){for(let i=values.length-1;i>0;i--){const j=integer(i+1);[values[i],values[j]]=[values[j],values[i]];}return values;}
export function randomRenamePrefix(length,variant=0,feature=''){
 const source=renameLetterKey(feature).slice(0,40);let part='';
 if(source.length>=2){
  const count=2+integer(Math.min(6,length-1,source.length)-1);
  if(variant%3===0){const start=integer(source.length-count+1);part=source.slice(start,start+count);}
  else {const indices=shuffle(Array.from({length:source.length},(_,i)=>i)).slice(0,count);if(variant%3===1)indices.sort((a,b)=>a-b);part=indices.map(i=>source[i]).join('');}
 }
 let random='';while(random.length+part.length<length)random+='abcdefghijklmnopqrstuvwxyz'[integer(26)];
 const offset=integer(random.length+1),value=random.slice(0,offset)+part+random.slice(offset);
 return value[0].toUpperCase()+value.slice(1);
}
export function interleaveRename(letters,digits){
 // Spread the original digits across letter gaps, retaining their exact order.
 const groups=Math.min(letters.length,Math.max(1,Math.ceil(digits.length/2))),sizes=Array(groups).fill(1),max=Math.ceil(digits.length/groups);
 for(let left=digits.length-groups;left>0;){const i=integer(groups);if(sizes[i]<max){sizes[i]++;left--;}}
 const gaps=shuffle(Array.from({length:letters.length},(_,i)=>i)).slice(0,groups).sort((a,b)=>a-b);let value='',index=0,group=0;
 for(let i=0;i<letters.length;i++){value+=letters[i];if(gaps[group]===i){value+=digits.slice(index,index+sizes[group]);index+=sizes[group++];}}
 return value;
}
// Explicit user confirmation, bound to both CID and login identity; not inferred
// from spelling. This exclusion affects rename only, never training or Candy.
export const MANUAL_RENAME_CONFIRMATIONS=[{cid:24902,username:'yaJW42600',beforeName:'000shadow42600',currentName:'M4a2c600',source:'user-confirmed',confirmedAt:'2026-09-25T19:32:00Z'}];
export const RENAME_NAMES='pokefleet_rename_names_v1';
export function createRenameNames(storage){
 let chain=Promise.resolve();
 const transact=(fn,{readOnly=false,extra={}}={})=>{
  const task=chain.then(async()=>{
   const value=(await storage.get(RENAME_NAMES))[RENAME_NAMES]||{prefixes:[],rejected:{}};
   const result=await fn(value);
   if(!readOnly)await storage.set({...extra,[RENAME_NAMES]:value});
   return result;
  });
  chain=task.catch(()=>{});return task;
 };
 const prefix=renameLetterKey;
 const known=v=>[...v.prefixes,...Object.keys(v.rejected)].map(prefix);
 return {
  known:()=>transact(known,{readOnly:true}),
  // Confirm the entire batch and consume its draft in the same storage operation
  // as the prefix claim. Preview, cancellation and a failed commit consume none.
  commit:(names,extra,guard)=>transact(async v=>{
   const used=new Set(known(v));
   for(const name of names){
    const key=prefix(name);
    if(!key||used.has(key))throw Error('候选名字已被使用，请重新预览');
    used.add(key);
   }
   await guard();
   v.prefixes=[...used];
  },{extra}),
  reserve:names=>transact(v=>{v.prefixes=[...new Set([...v.prefixes,...names.map(prefix).filter(Boolean)])];}),
  reject:(name,details)=>transact(v=>{v.rejected[name.toLowerCase()]=details;v.prefixes=[...new Set([...v.prefixes,prefix(name)])];}),
 };
}
