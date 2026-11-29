// Account collection data is deliberately separate from current Pokémon stock.
// Only explicitly received counters are numeric; absent values stay unknown.
export const STAT_LABELS = {
  experience:'累计经验', kmWalked:'行走公里',
  numPokemonCaptured:'累计捕获', numPokemonEncountered:'累计遭遇', numEggsHatched:'孵蛋',
  pokeStopVisits:'转补给站',
  numGruntsDefeated:'击败火箭队手下', numTrades:'交换', numEvolutions:'进化',
  numBestBuddies:'最佳伙伴', numPokemonPurified:'净化', numTotalMegaEvolutions:'超级进化次数',
  numUniqueMegaEvolutions:'超级进化种类', numTotalRoutePlay:'路线完成',
  numPartyChallengesCompleted:'小队挑战', xxsPokemonCaught:'XXS 捕获', xxlPokemonCaught:'XXL 捕获',
  stardust:'星尘', pokecoins:'宝可币', level:'等级',
};
export const CATEGORY_LABELS={all:'全部精灵',shiny:'闪光',perfect:'100% / 4★',shadow:'暗影',purified:'净化',lucky:'幸运',costume:'服装',background:'背卡',dynamax:'极巨化',gigantamax:'超级巨化',mega:'超级进化',xxs:'XXS',xxl:'XXL'};
const CATEGORY_ENUM={1:'all',2:'mega',11:'shiny',12:'lucky',14:'perfect',15:'shadow',16:'purified',17:'costume',18:'dynamax',19:'gigantamax',201:'xxs',202:'xxl',ALL:'all',SHINY:'shiny',FOUR_STAR:'perfect',SHADOW:'shadow',PURIFIED:'purified',LUCKY:'lucky',COSTUME:'costume',BREAD_MODE:'dynamax',BREAD_DOUGH_MODE:'gigantamax',MEGA:'mega',SIZE_XXS:'xxs',SIZE_XXL:'xxl'};
export const snake=s=>s.replace(/[A-Z]/g,c=>'_'+c.toLowerCase());
export const field=(o,key,...aliases)=>{for(const k of [key,snake(key),...aliases])if(o?.[k]!==undefined&&o[k]!==null)return o[k];return null;};
export const numeric=v=>v!==null&&v!==undefined&&v!==''&&typeof v!=='boolean'&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
const truth=v=>v===true||v===1||v==='1'||v==='true';
const knownBool=v=>v==null?null:truth(v);
const list=v=>Array.isArray(v)?v:[];
const arr=(o,k)=>list(field(o,k)).map(v=>typeof v==='object'?v:String(v));
const category=k=>CATEGORY_ENUM[String(k).replace(/^POKEDEX_CATEGORY_/,'')]??(Object.hasOwn(CATEGORY_LABELS,k)?k:null);

function envelopes(root){
  const out=[],queue=[root];const seen=new Set();
  while(queue.length&&out.length<40){const n=queue.shift();if(!n||typeof n!=='object'||Array.isArray(n)||seen.has(n))continue;seen.add(n);out.push(n);
    for(const k of ['data','state','inventory','player','playerStats','player_stats','stats','inventoryDelta','inventory_delta'])if(n[k])queue.push(n[k]);
  }return out;
}
function inventoryEntries(root){return envelopes(root).flatMap(n=>list(n.inventoryItem??n.inventory_item??n.inventoryItems??n.inventory_items)).map(n=>n.inventoryItemData??n.inventory_item_data??n).filter(Boolean);}

export function normalizeDexEntry(e){
  const speciesId=numeric(field(e,'pokedexEntryNumber','dex_id','dexId','pokedex_id','speciesId'));
  if(!Number.isSafeInteger(speciesId)||speciesId<1||speciesId>10000)return null;
  const caught=numeric(field(e,'timesCaptured','caught','acquired_count')),seen=numeric(field(e,'timesEncountered','encountered'));
  const categories={all:caught==null?null:caught>0,shiny:knownBool(field(e,'capturedShiny'))};
  for(const [key,value] of Object.entries(field(e,'categoryStatus','categories')??{})){
    const c=category(typeof value==='object'?(field(value,'pokedexCategory')??key):key);
    if(c)categories[c]=typeof value==='object'?knownBool(field(value,'acquired','captured','caught')):knownBool(value);
  }
  for(const [c,k,alias] of [['lucky','timesLuckyReceived','lucky_received'],['purified','timesPurified','purified']]){const n=numeric(field(e,k,alias));if(n!=null)categories[c]=n>0;}
  const forms=arr(e,'capturedForms'),shinyForms=arr(e,'capturedShinyForms'),costumes=arr(e,'capturedCostumes'),genders=arr(e,'capturedGenders');
  const backgrounds=arr(e,'locationCards').map(x=>typeof x==='object'?String(field(x,'locationCard','id','location_card_id')??''):String(x)).filter(Boolean);
  if(field(e,'capturedCostumes')!=null)categories.costume=costumes.some(x=>!['0','COSTUME_UNSET'].includes(x));
  if(field(e,'locationCards')!=null)categories.background=backgrounds.length>0;
  const bread=list(field(e,'breadDexData')).map(x=>({mode:field(x,'modifierId'),obtained:numeric(field(x,'timesObtained')),seen:numeric(field(x,'timesEncountered'))}));
  for(const [c,modes] of [['dynamax',['1','BREAD_MODE']],['gigantamax',['2','3','BREAD_DOUGH_MODE','BREAD_DOUGH_MODE_2']]]){
    const found=bread.filter(x=>modes.includes(String(x.mode)));if(found.some(x=>x.obtained>0))categories[c]=true;
    else if(found.length&&found.every(x=>x.obtained!=null))categories[c]=false;
  }
  if(shinyForms.length)categories.shiny=true;
  if(forms.length||backgrounds.length||Object.values(categories).some(v=>v===true))categories.all=true;
  return {speciesId,caught,seen,categories,forms,shinyForms,costumes,genders,backgrounds,bread,lastCaptureAt:numeric(field(e,'lastCaptureTimestampMs'))};
}

export function extractCollectionData({player,inventory,state,streamState,protocol,capturedAt=Date.now(),readError=null}={}){
  const sources=[['player',player],['inventory',inventory],['account-state',state],['stream-state',streamState],['game-inventory',protocol]];
  const stats={},dexRows=new Map();let dexSource=null,dexComplete=false;
  const medals=[];const candy={};
  for(const [source,root] of sources){
    const nodes=envelopes(root),entries=inventoryEntries(root);
    const statNodes=[...nodes,...entries.map(x=>x.playerStats??x.player_stats).filter(Boolean)];
    for(const n of statNodes)for(const key of Object.keys(STAT_LABELS)){
      const value=numeric(field(n,key,...(key==='experience'?['xp','player_xp','playerXP']:[])));
      if(value!=null)stats[key]={value,at:capturedAt,source};
    }
    for(const n of nodes){
      const dex=n.pokedex??n.pokedexEntries??n.pokedex_entries;
      const rows=Array.isArray(dex)?dex:dex?.entries;
      if(Array.isArray(rows)){
        const valid=rows.map(normalizeDexEntry).filter(Boolean);
        if(valid.length&&valid.length===rows.length){dexComplete||=dex?.complete===true&&dex?.has_more!==true&&dex?.hasMore!==true;dexSource=source;for(const r of valid)dexRows.set(r.speciesId,mergeHistoricalEntry(dexRows.get(r.speciesId),r));}
      }
      if(Array.isArray(n.medals))for(const m of n.medals){
        const value=numeric(field(m,'progress','value','count')),target=numeric(field(m,'target','next_target','nextTarget','threshold'));
        if(value!=null)medals.push({id:String(field(m,'id','badge_type','type','name')??''),name:String(field(m,'name','title','label')??'奖牌').slice(0,100),value,target,rank:numeric(m.rank)});
      }
      const candies=n.candy?.entries??n.candy??n.candies;
      if(Array.isArray(candies))for(const c of candies){const id=numeric(field(c,'familyId','family_id','pokemon_id'));if(id)candy[id]={candy:numeric(c.candy??c.count),xl:numeric(field(c,'candyXl','candy_xl','xl_candy'))};}
    }
    for(const e of entries){
      const d=e.pokedexEntry??e.pokedex_entry;if(d){const r=normalizeDexEntry(d);if(r){const prev=dexRows.get(r.speciesId);dexRows.set(r.speciesId,mergeHistoricalEntry(prev,r));dexSource=source;}}
      // Game RPC is a delta. It can prove an entry was acquired, but cannot
      // establish that an absent entry was never owned.
    }
  }
  return {version:1,attemptedAt:capturedAt,error:readError?String(readError).slice(0,240):null,
    stats,pokedex:{entries:[...dexRows.values()],complete:dexComplete,source:dexSource,at:dexSource?capturedAt:null},medals,candy};
}

export function pokemonCategory(p,c){
  if(c==='all')return true;if(c==='perfect'){const ivs=[p.attackIv,p.defenseIv,p.staminaIv];return ivs.every(x=>x!=null)?ivs.every(x=>x===15):Number(p.iv)===100;}
  if(c==='background')return !!(p.locationCardId&&p.locationCardId!=='0'||p.locationCardName);
  if(c==='costume')return p.costume!=null&&!['','0','NONE','COSTUME_UNSET'].includes(String(p.costume).toUpperCase());
  if(c==='mega')return p.megaEvolvedForms?.length>0;
  return !!p[c];
}
export function summarizeStock(pokemon){
  const summary={total:pokemon.length,species:new Set(pokemon.map(p=>p.speciesId).filter(Boolean)).size};
  for(const c of Object.keys(CATEGORY_LABELS))if(c!=='all')summary[c]=pokemon.filter(p=>pokemonCategory(p,c)).length;
  return summary;
}
const compactMon=p=>({key:p.key,instanceId:p.instanceId,speciesId:p.speciesId,name:p.name,form:p.form,costume:p.costume,shiny:p.shiny,iv:p.iv,locationCardId:p.locationCardId,dynamax:p.dynamax,gigantamax:p.gigantamax});
const comparedFields=['speciesId','form','costume','locationCardId','shiny','dynamax','gigantamax','cp','iv','level','moveFast','moveCharged1','moveCharged2'];
export function compareSnapshots(before,after){
  if(!before)return {baseline:true,at:after.account.capturedAt,added:[],removed:[],addedCount:0,removedCount:0,stats:{},items:{}};
  const old=new Map(before.pokemon.map(p=>[p.key,p])),cur=new Map(after.pokemon.map(p=>[p.key,p]));
  const reliable=before.pokemon.every(p=>p.instanceId)&&after.pokemon.every(p=>p.instanceId)&&before.account.pokemonComplete!==false&&after.account.pokemonComplete!==false&&before.account.pokemonCount===before.pokemon.length&&after.account.pokemonCount===after.pokemon.length;
  const added=reliable?after.pokemon.filter(p=>!old.has(p.key)):[],removed=reliable?before.pokemon.filter(p=>!cur.has(p.key)):[];
  const stats={},items={};
  for(const key of Object.keys(STAT_LABELS)){
    const a=before.account.collection?.stats?.[key]?.value,b=after.account.collection?.stats?.[key]?.value;
    if(a!=null&&b!=null&&a!==b)stats[key]={before:a,after:b,delta:b-a,reset:b<a&&!['stardust','pokecoins'].includes(key)};
  }
  for(const id of new Set([...Object.keys(before.items??{}),...Object.keys(after.items??{})])){
    const a=Number(before.items?.[id]??0),b=Number(after.items?.[id]??0);if(a!==b)items[id]={before:a,after:b,delta:b-a};
  }
  const updated=[];
  let updatedCount=0;
  if(reliable)for(const p of after.pokemon){
    const prior=old.get(p.key);
    if(!prior)continue;
    if(comparedFields.some(k=>(p[k]??null)!==(prior[k]??null))){
      updatedCount++;
      if(updated.length<200)updated.push(compactMon(p));
    }
  }
  return {updated,updatedCount,at:after.account.capturedAt,from:before.account.capturedAt,baseline:false,stockReliable:reliable,
    added:added.slice(0,200).map(compactMon),removed:removed.slice(0,200).map(compactMon),addedCount:added.length,removedCount:removed.length,
    truncated:added.length>200||removed.length>200||updatedCount>200,stats,items};
}
export function stockChanged(change){
  return Boolean(change.addedCount || change.removedCount || change.updatedCount);
}
export function keepChange(change){
  return change.baseline || stockChanged(change) || Object.values(change.stats??{}).some(s=>s.delta!==0 && s.before!==s.after) || Object.keys(change.items??{}).length>0;
}
export function mergeHistoricalEntry(old,next){
 if(!old)return next;const result={...old,...next,categories:{...old.categories,...next.categories}};
 for(const [k,v]of Object.entries(old.categories??{}))if(v===true||result.categories[k]==null)result.categories[k]=v;
 for(const k of ['forms','shinyForms','costumes','genders','backgrounds'])result[k]=[...new Set([...(old[k]??[]),...(next[k]??[])])];
 for(const k of ['caught','seen'])result[k]=old[k]!=null||next[k]!=null?Math.max(old[k]??0,next[k]??0):null;
 return result;
}
export function mergeCollectionRecord(previous,snapshot,before){
  const fresh=snapshot.account.collection??extractCollectionData({capturedAt:snapshot.account.capturedAt});
  if(previous?.capturedAt>snapshot.account.capturedAt)return previous;
  const old=previous?.data,stats=Object.fromEntries(Object.entries({...old?.stats,...fresh.stats}).filter(([k])=>Object.hasOwn(STAT_LABELS,k)));
  let pokedex={...fresh.pokedex,complete:false,completenessVersion:2};
  if(!pokedex.source)pokedex={...old?.pokedex,...pokedex,entries:old?.pokedex?.entries??[],source:old?.pokedex?.source??null,at:old?.pokedex?.at??null};
  else if(old?.pokedex?.entries){const merged=new Map(old.pokedex.entries.map(r=>[r.speciesId,r]));for(const r of pokedex.entries)merged.set(r.speciesId,mergeHistoricalEntry(merged.get(r.speciesId),r));pokedex={...pokedex,entries:[...merged.values()]};}
  const changes=(previous?.changes??[]).filter(keepChange);
  const change=compareSnapshots(before,snapshot);
  if(keepChange(change)&&!changes.some(r=>r.at===change.at))changes.push(change);
  return {version:1,capturedAt:snapshot.account.capturedAt,data:{...fresh,stats,pokedex,medals:fresh.medals.length?fresh.medals:old?.medals??[],candy:{...old?.candy,...fresh.candy}},
    summary:summarizeStock(snapshot.pokemon),changes:changes.slice(-30)};
}

export function dexStatus(entry,complete,categoryName='all',variant=null){
  if(!entry)return complete?false:null;
  if(variant?.form){const array=categoryName==='shiny'?entry.shinyForms:categoryName==='all'?entry.forms:null;return array?.includes(String(variant.form))?true:null;}
  if(variant?.costume)return entry.costumes?.includes(String(variant.costume))?true:null;
  if(variant?.background)return entry.backgrounds?.includes(String(variant.background))?true:null;
  return entry.categories?.[categoryName]??null;
}
export function statDelta(before,after){
  const out={};for(const k of Object.keys(STAT_LABELS)){const a=before?.stats?.[k]?.value,b=after?.stats?.[k]?.value;if(a!=null&&b!=null)out[k]={before:a,after:b,delta:b-a,reset:b<a&&!['stardust','pokecoins'].includes(k)};}return out;
}
export function csvText(rows){return '\ufeff'+rows.map(row=>row.map(v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}).join(',')).join('\r\n');}
