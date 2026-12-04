// Item IDs follow POGOProtos ItemId; unknown/new IDs remain visible using
// LPM's supplied name (if present) and the numeric ID, never a guessed label.
const catalog = {
  1:['精灵球','Poké Ball','balls'],2:['超级球','Great Ball','balls'],3:['高级球','Ultra Ball','balls'],4:['大师球','Master Ball','balls'],5:['纪念球','Premier Ball','balls'],
  101:['伤药','Potion','potions'],102:['好伤药','Super Potion','potions'],103:['厉害伤药','Hyper Potion','potions'],104:['全满药','Max Potion','potions'],
  201:['活力碎片','Revive','revives'],202:['活力块','Max Revive','revives'],
  301:['幸运蛋','Lucky Egg','boosts'],401:['薰香','Incense','boosts'],501:['诱饵模块','Lure Module','boosts'],
  701:['蔓莓果','Razz Berry','berries'],703:['蕉香果','Nanab Berry','berries'],705:['凰梨果','Pinap Berry','berries'],706:['金色蔓莓果','Golden Razz Berry','berries'],
  901:['无限孵化器','Infinite Incubator','other'],902:['孵化器','Egg Incubator','other'],903:['超级孵化器','Super Incubator','other'],
  1101:['日之石','Sun Stone','evolution'],1102:['王者之证',"King’s Rock",'evolution'],1103:['金属膜','Metal Coat','evolution'],1104:['龙之鳞片','Dragon Scale','evolution'],1105:['升级数据','Upgrade','evolution'],
  1201:['招式学习器·一般','Fast TM','candy'],1202:['招式学习器·特殊','Charged TM','candy'],1301:['神奇糖果','Rare Candy','candy'],1302:['神奇糖果 XL','Rare Candy XL','candy'],
  1401:['团体战入场券','Raid Pass','raids'],1402:['高级对战入场券','Premium Battle Pass','raids'],1403:['EX 团体战入场券','EX Raid Pass','raids'],
};
// Include known items even if no account currently owns one.
export function searchableItems(accounts) {
  const byId = new Map(Object.entries(catalog).map(([id,[name,english]]) => [id,{id,name,english}]));
  for (const account of accounts) {
    for (const id of Object.keys(account?.items ?? {})) {
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) continue;
      const name = account.itemDetails?.[id]?.name;
      if (!byId.has(id) || (!byId.get(id).name && name)) byId.set(id,{id,name:name || '',english:''});
    }
  }
  return [...byId.values()].sort((a,b) => Number(a.id)-Number(b.id));
}
export const itemCategories = [['all','全部'],['balls','精灵球'],['potions','药品'],['revives','复活'],['berries','树果'],['boosts','增益'],['evolution','进化'],['candy','招式与糖果'],['raids','入场券'],['other','其他']];
export function itemRows(items = {}, details = {}, {query = '', category = 'all'} = {}) {
  const q = query.trim().toLocaleLowerCase();
  return Object.entries(items).filter(([id,count]) => /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id)>0 && Number.isFinite(Number(count)) && Number(count)>0)
    .map(([id,count]) => {const c=catalog[id];return {id:Number(id),count:Number(count),name:c?.[0]||details[id]?.name||`道具 #${id}`,english:details[id]?.name||c?.[1]||'',category:c?.[2]||'other'};})
    .filter(row => (category==='all'||row.category===category) && (!q || `${row.id} ${row.name} ${row.english}`.toLocaleLowerCase().includes(q)))
    .sort((a,b)=>a.id-b.id);
}
export function bagUsage(account) {
  const used=account.itemCount, max=account.maxItemStorage;
  if (account.itemCountReliable!==true || used==null || !Number.isFinite(Number(used)) || !(Number(max)>0)) return '容量待同步';
  return `${used} / ${max} · ${(Number(used)/Number(max)*100).toFixed(1)}%`;
}
export const ITEM_ICON_CACHE = 'pokefleet-item-icons-v1';
export const ICON_LIMIT_BYTES = 48 * 1024 * 1024;
export const ICON_LIMIT_COUNT = 192;
const inFlight = new Map();
let serial = Promise.resolve();
function locked(fn) {
  const run=()=>globalThis.navigator?.locks ? navigator.locks.request(ITEM_ICON_CACHE,fn) : fn();
  const p=serial.then(run,run);serial=p.catch(()=>{});return p;
}
export const itemIconUrl = id => /^\d+$/.test(String(id)) && Number(id)>0 ? `https://icons.pogomap.fr/wwm-uicons/reward/item/${id}.png` : null;
// CacheStorage is shared by every account in this workspace. Entry and byte
// caps apply to the whole cache, not to each account. No history is retained.
export async function cachedItemIcon(id) {
  const url=itemIconUrl(id);if(!url)return null;
  if(inFlight.has(url))return inFlight.get(url);
  const work=(async()=>{
    let cache;
    try {cache=await caches.open(ITEM_ICON_CACHE);} catch { /* no persistent cache available */ }
    const saved=cache && await locked(async()=>{
      const r=await cache.match(url);if(!r)return null;
      const b=await r.blob();const h=new Headers(r.headers);h.set('x-pf-used',String(Date.now()));
      await cache.put(url,new Response(b,{headers:h}));return b;
    }).catch(()=>null);
    if(saved)return saved;
    const response=await fetch(url,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw new Error('图标暂不可用');
    const blob=await response.blob();
    if(!blob.type.startsWith('image/png') || blob.size>1024*1024)throw new Error('图标格式或大小无效');
    if(cache)await locked(async()=>{
      const entries=await Promise.all((await cache.keys()).map(async key=>{const r=await cache.match(key);return {key,at:Number(r?.headers.get('x-pf-used')||0),bytes:Number(r?.headers.get('x-pf-bytes')||0)};}));
      entries.sort((a,b)=>a.at-b.at);let size=entries.reduce((s,e)=>s+e.bytes,0);
      while(entries.length>=ICON_LIMIT_COUNT || size+blob.size>ICON_LIMIT_BYTES){const e=entries.shift();if(!e)break;await cache.delete(e.key);size-=e.bytes;}
      await cache.put(url,new Response(blob,{headers:{'content-type':'image/png','x-pf-bytes':String(blob.size),'x-pf-used':String(Date.now())}}));
    }).catch(()=>{});
    return blob;
  })().finally(()=>inFlight.delete(url));
  inFlight.set(url,work);return work;
}
// Four workers, only for currently visible cards. Removing a card revokes its
// object URL and prevents queued downloads when switching account/page.
export function loadItemArt(container) {
  const queue=[];let running=0,disposed=false;const urls=new Set();
  const pump=()=>{while(!disposed && running<4 && queue.length){const img=queue.shift();if(!img.isConnected)continue;running++;
    cachedItemIcon(img.dataset.itemId).then(blob=>{if(disposed||!img.isConnected||!blob)return;const url=URL.createObjectURL(blob);urls.add(url);img.src=url;img.onload=()=>{URL.revokeObjectURL(url);urls.delete(url);};}).catch(()=>{if(img.isConnected){img.hidden=true;img.parentElement.dataset.missing='true';}}).finally(()=>{running--;pump();});
  }};
  const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);queue.push(entry.target);}pump();},{rootMargin:'80px'});
  container.querySelectorAll('img[data-item-id]').forEach(img=>observer.observe(img));
  return ()=>{disposed=true;observer.disconnect();queue.length=0;for(const url of urls)URL.revokeObjectURL(url);urls.clear();};
}
