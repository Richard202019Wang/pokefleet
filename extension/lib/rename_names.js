// Independent cryptographic letters; no word list or shared deterministic seed.
function integer(max){const bytes=new Uint32Array(1),limit=Math.floor(4294967296/max)*max;do{crypto.getRandomValues(bytes);}while(bytes[0]>=limit);return bytes[0]%max;}
export const RENAME_GENERATOR_VERSION=56;
export const RENAME_MAX_LENGTH=12;
export function randomRenameLength(suffixLength,previous=null){
 const max=Math.min(7,RENAME_MAX_LENGTH-suffixLength),min=Math.min(5,max);
 if(max<3)throw Error('数字尾号太长，无法在 12 位内保留尾号和至少 3 位前缀');
 const lengths=Array.from({length:max-min+1},(_,i)=>min+i).filter(n=>n!==previous||min===max);
 return lengths[integer(lengths.length)];
}
export function randomRenamePrefix(length){
 let value='';for(let i=0;i<length;i++)value+='abcdefghijklmnopqrstuvwxyz'[integer(26)];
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
