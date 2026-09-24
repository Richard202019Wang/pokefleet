// Public game parameters, not a scraped third-party ranking.
export const MAX_TYPES={normal:'一般',fire:'火',water:'水',electric:'电',grass:'草',ice:'冰',fighting:'格斗',poison:'毒',ground:'地面',flying:'飞行',psychic:'超能力',bug:'虫',rock:'岩石',ghost:'幽灵',dragon:'龙',dark:'恶',steel:'钢',fairy:'妖精'};
export const MAX_SOURCE='https://raw.githubusercontent.com/PokeMiners/game_masters/master/latest/';
const CACHE='pokefleet_max_reference_v1';
const gmax={3:'grass',6:'fire',9:'water',12:'bug',25:'electric',52:'normal',68:'fighting',94:'ghost',99:'water',131:'ice',133:'normal',143:'normal',569:'poison',809:'steel',812:'grass',815:'fire',818:'water',823:'flying',826:'psychic',834:'water',839:'rock',841:'grass',842:'grass',844:'ground',849:'electric',851:'fire',858:'fairy',861:'dark',869:'fairy',879:'steel',884:'dragon'};
export function buildMaxReference(gm,identity,version){
 if(!Array.isArray(gm)||gm.length<1000)throw Error('极巨资料不完整');
 const dexByName=Object.fromEntries(Object.entries(identity.species).map(([id,n])=>[n,Number(id)])),forms=identity.forms,moves={},mons={},compatible=new Set();
 for(const t of gm){const d=t.data||{};
  if(d.moveSettings){const m=d.moveSettings;moves[m.movementId]={type:m.pokemonType?.replace('POKEMON_TYPE_','').toLowerCase(),duration:m.durationMs};}
  for(const p of d.breadPokemonScalingSettings?.visualSettings||[])compatible.add(dexByName[p.pokemonId]);
 }
 for(const t of gm){const p=t.data?.pokemonSettings;if(!p)continue;const dex=dexByName[p.pokemonId],form=forms[p.form]||0;if(!dex||!(p.stats?.baseAttack>0)||/MEGA|PRIMAL|SHADOW/.test(p.form||''))continue;
  mons[`${dex}:${form}`]={dex,form,attack:p.stats.baseAttack,types:[p.type,p.type2].filter(Boolean).map(t=>t.replace('POKEMON_TYPE_','').toLowerCase()),quick:(p.quickMoves||[]).map(proto=>({proto,...moves[proto]})).filter(m=>MAX_TYPES[m.type]&&m.proto!=='HIDDEN_POWER_FAST'),gmaxType:gmax[dex]||null};
 }
 if(Object.keys(mons).length<500||compatible.size<20)throw Error('极巨资料校验失败，保留上次资料');
 return {version:String(version).trim(),fetchedAt:Date.now(),source:MAX_SOURCE+'latest.json',model:'max-output-v1',assumptions:'同等级、攻击 IV 15、极巨攻击 3 级；普通极巨威力 350 / 超极巨 450，属性一致加成 1.2。输出潜力参考，非实战 DPS；不计场地、天气、蘑菇、生存和充能。',mons,compatible:[...compatible].filter(Boolean)};
}
const moveMaps=new WeakMap();
export function maxAttacks(reference,dex,form,gigantamax,catalog){
 const p=catalog.pokemon[dex],normal=Number(p?.default_form_id)||0;
 const m=reference.mons[`${dex}:${form}`]||((!form||form===normal)?reference.mons[`${dex}:0`]:null);if(!m)return [];
 let available=moveMaps.get(catalog);if(!available){available=new Map(Object.entries(catalog.moves).map(([id,v])=>[v.proto,Number(id)]));moveMaps.set(catalog,available);}
 const quick=m.quick.map(v=>({...v,id:available.get(v.proto)})).filter(v=>v.id);
 const types=gigantamax?(m.gmaxType?[m.gmaxType]:[]):[...new Set(quick.map(v=>v.type))];
 return types.map(type=>({type,score:(m.attack+15)*(gigantamax?450:350)*(m.types.includes(type)?1.2:1),fastTargets:gigantamax?[]:quick.filter(v=>v.type===type).sort((a,b)=>a.duration-b.duration).map(v=>v.id),attack:m.attack}));
}
export function createMaxReference({storage,fetcher=fetch,loadBase,loadIdentity,now=Date.now}){
 let pending=null;
 async function get(force=false){if(pending)return pending;pending=(async()=>{
  const saved=(await storage.get(CACHE))[CACHE],base=saved?.data||await loadBase();
  if(!force&&saved?.checkedAt&&now()-saved.checkedAt<86400000)return {...base,updateError:saved.error||null};
  try{const r=await fetcher(MAX_SOURCE+'timestamp.txt',{signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('更新检查 HTTP '+r.status);const version=(await r.text()).trim();let data=base;
   if(version!==base.version){const response=await fetcher(MAX_SOURCE+'latest.json',{signal:AbortSignal.timeout(25000)});if(!response.ok)throw Error('资料下载 HTTP '+response.status);data=buildMaxReference(await response.json(),await loadIdentity(),version);}
   await storage.set({[CACHE]:{data,checkedAt:now()}});return data;
  }catch(e){await storage.set({[CACHE]:{data:base,checkedAt:now(),error:String(e.message)}});return {...base,updateError:String(e.message)};}
 })();try{return await pending;}finally{pending=null;}}
 return {get};
}
