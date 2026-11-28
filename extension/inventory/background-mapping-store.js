import {getMeta,getMetaValues,setMeta} from '../lib/inventory_db.js';
import {resolveBackgroundMappings,MAPPING_SCHEMA} from '../lib/background_mapping.js';
const KEY='collection-background-mapping-v1';
const INDEX='https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/index.json';
const GAME='https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/';
const CATALOG='https://pogotrades.com/images/BgImage/';
const JOURNAL = KEY + '-progress';
let state, loading, flight, forcedFlight, originalHashes, observations;
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const validKey=s=>typeof s==='string'&&/^[A-Za-z0-9_. -]+\.png$/.test(s);
export async function fingerprintBackground(blob){
 if(blob.size>5*1024*1024)throw Error('背景图片过大');
 const sha256=await digest(await blob.arrayBuffer());
 const bitmap=await createImageBitmap(blob);
 try{
  if(bitmap.width>4096||bitmap.height>4096)throw Error('背景图片尺寸异常');
  const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const pixelHash=await digest(pixels);
  // Use the same integer pixel bins as the bundled evidence builder. Browser
  // canvas resize filters vary across platforms and must not change ownership.
  const sample=size=>{const out=[];for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const x0=Math.ceil(x*canvas.width/size),x1=Math.ceil((x+1)*canvas.width/size),y0=Math.ceil(y*canvas.height/size),y1=Math.ceil((y+1)*canvas.height/size),sum=[0,0,0];let count=0;
   for(let sy=y0;sy<y1;sy++)for(let sx=x0;sx<x1;sx++){const i=(sy*canvas.width+sx)*4,a=pixels[i+3]/255;for(let c=0;c<3;c++)sum[c]+=pixels[i+c]*a+255*(1-a);count++;}
   out.push(...sum.map(n=>Math.round(n/Math.max(1,count))));
  }return out;};const preview=sample(16),detail=sample(32);
  return {sha256,pixelHash,width:bitmap.width,height:bitmap.height,preview,detail};
 }finally{bitmap.close();}
}
export function loadBackgroundMapping() {
 if (state) return Promise.resolve(state);
 if (loading) return loading;
 loading = (async () => {
  const json = async path => {
   const response = await fetch('catalogs/' + path);
   if (!response.ok) throw Error('背景对应目录读取失败');
   return response.json();
  };
  const [bundle, notes, saved] = await Promise.all([
   json('background-mapping.json'), json('background-mapping-notes.json').catch(() => ({})), getMeta(KEY),
  ]);
  const hashes = entries => Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, value.sha256]));
  originalHashes = {game:hashes(bundle.game), catalog:hashes(bundle.catalog)};
  observations = Object.fromEntries((notes?.verifiedAdditions ?? []).filter(row => validKey(row.file)).map(row =>
   [row.file, {id:row.locationCardId, basis:row.basis, catalogHash:originalHashes.catalog[row.file]}]));
  const cache = saved?.schema === MAPPING_SCHEMA ? saved : {};
  const fresh = Date.parse(bundle.updatedAt) > (Date.parse(cache.bundleAt) || 0);
  const merge = key => fresh ? {...cache[key], ...bundle[key]} : {...bundle[key], ...cache[key]};
  state = {...bundle, ...cache, schema:MAPPING_SCHEMA, game:merge('game'), catalog:merge('catalog'),
   verified:{...cache.verified, ...bundle.verified}, bundleAt:bundle.updatedAt};
  return state;
 })().finally(() => { loading = null; });
 return loading;
}
export async function backgroundResolution(targets, legacy = {}) {
 const data = await loadBackgroundMapping();
 return resolveBackgroundMappings(targets.map(t => t.backgroundKey).filter(Boolean), {...data, originalHashes, observations}, legacy);
}

async function listGameImages(next) {
 try {
  const response = await fetch(INDEX, {cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error();
  const data = await response.json();
  if (!Array.isArray(data) || data.length > 4096) throw Error();
  const names = data.filter(n => /^[1-9]\d{0,4}\.png$/.test(n));
  if (!names.length) throw Error();
  next.indexAt = Date.now();
  return names.map(n => n.slice(0,-4));
 } catch {
  next.errors.push('编号背景索引更新失败，保留已有对应');
  return Object.keys(next.game);
 }
}

async function refresh(keys, force, onProgress) {
 // Windows of the same workspace share this database. Read the latest saved
 // pass after taking the workspace lock so an older window cannot rewind it.
 const recent = value => !force && !value.remaining?.length && !value.errors?.length &&
  Date.now() - (value.checkedAt ?? 0) < 86400000 && keys.every(k => value.catalog[k]);
 if (recent(state) && !(await getMeta(JOURNAL))) return state;
 const [saved, journal] = await getMetaValues([KEY, JOURNAL]);
 if (saved?.bundleAt === state.bundleAt) state = saved;
 const active = journal?.bundleAt === state.bundleAt && journal.baseRevision === (state.revision ?? 0) ? journal : null;
 if (!active && recent(state)) return state;
 const next = {...state, game:{...state.game, ...active?.changes.game}, catalog:{...state.catalog, ...active?.changes.catalog},
  checkedAt:Date.now(), errors:[]};
 const ids = await listGameImages(next);
 const pending = active?.remaining ?? state.remaining ?? [];
 const continuing = !!active || pending.length > 0;
 const resumedFull = continuing && (active?.full ?? state.checkingAll);
 const full = !!resumedFull || force || (!continuing && Date.now() - (state.imagesCheckedAt ?? Date.parse(state.updatedAt)) > 7*86400000);
 const work = new Set(), available = new Set();
 // Alternate the two sources so newly introduced names can match within a
 // partial pass. Each target may be shared by many species.
 for (let i = 0; i < Math.max(ids.length, keys.length); i++) {
  if (i < ids.length) available.add('game/' + ids[i]);
  if (i < keys.length) available.add('catalog/' + keys[i]);
 }
 for (const item of pending) {
  if (available.has(item) || (next.errors.length && /^game\/[1-9]\d{0,4}$/.test(item))) work.add(item);
 }
 for (const item of available) {
  const [kind, key] = item.split('/');
  if ((!resumedFull && full) || !next[kind][key]) work.add(item);
 }
 const jobs = [...work], failed = new Set(), changes = active?.changes ?? {game:{}, catalog:{}};
 let cursor = 0, done = 0, savedCount = 0, savedAt = Date.now(), saving = Promise.resolve();
 const started = Date.now(), remaining = () => [...work, ...failed];
 const progress = () => onProgress({done, total:jobs.length, failed:failed.size});
 function checkpoint() {
  savedCount = done; savedAt = Date.now();
  saving = saving.then(() => setMeta(JOURNAL, {bundleAt:state.bundleAt, baseRevision:state.revision ?? 0,
   remaining:remaining(), changes, full}));
  return saving;
 }
 if (jobs.length) await checkpoint();
 async function worker() {
  while (cursor < jobs.length && Date.now() - started < 240000) {
   const item = jobs[cursor++], [kind, key] = item.split('/');
   try {
    const url = kind === 'game' ? GAME + key + '.png' : CATALOG + encodeURIComponent(key);
    const response = await fetch(url, {cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error();
    const blob = await response.blob();
    if (await digest(await blob.arrayBuffer()) !== next[kind][key]?.sha256) {
     changes[kind][key] = next[kind][key] = await fingerprintBackground(blob);
    }
   } catch { failed.add(item); }
   work.delete(item); done++; progress();
   if (done - savedCount >= 32 || Date.now() - savedAt >= 15000) await checkpoint();
  }
 }
 progress();
 await Promise.all(Array.from({length:Math.min(4, jobs.length)}, worker));
 await saving;
 next.remaining = remaining();
 next.checkingAll = !!full && !!next.remaining.length;
 if (work.size) next.errors.push('达到本轮时间上限，剩余 '+work.size+' 张图片下次优先检查');
 if (failed.size) next.errors.push(failed.size+' 张背景原图读取失败，已保留已有对应，可重试');
 if (full && !next.remaining.length && !next.errors.length) next.imagesCheckedAt = Date.now();
 next.lastCheck = {done, total:jobs.length, failed:failed.size, remaining:next.remaining.length, at:Date.now()};
 next.revision = (state.revision ?? 0) + 1;
 await setMeta(KEY, next);
 state = next;
 if (active || jobs.length) await setMeta(JOURNAL, null);
 return state;
}

export async function refreshBackgroundMapping(targets, {force=false, onProgress=()=>{}}={}) {
 await loadBackgroundMapping();
 if (flight) {
  if (force && !forcedFlight) {
   await flight;
   return refreshBackgroundMapping(targets, {force, onProgress});
  }
  return flight;
 }
 forcedFlight = force;
 const keys = [...new Set(targets.map(t => t.backgroundKey).filter(validKey))];
 const run = () => refresh(keys, force, onProgress);
 flight = (globalThis.navigator?.locks ? navigator.locks.request(KEY, run) : run()).finally(() => { flight = null; });
 return flight;
}
