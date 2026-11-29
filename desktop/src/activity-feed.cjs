'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const ENTITIES = {amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' ',ndash:'–',mdash:'—',rsquo:'’'};
const sources = {
  calendar: 'https://raw.githubusercontent.com/bigfoott/ScrapedDuck/data/events.min.json',
  zh: 'https://pokemongo.com/zh-Hant/news',
  en: 'https://pokemongo.com/en/news',
};
const interval = 600000;
const plain = html => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, key) => {
  if (key[0] !== '#') return ENTITIES[key] ?? all;
  const code = key[1]?.toLowerCase() === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}).replace(/\s+/g,' ').trim();
function safeURL(raw, hosts, base) {
  try { const u = new URL(raw,base); if(u.protocol==='https:' && hosts.includes(u.hostname) && !u.username && !u.password && !u.port) return u.href; } catch {}
  return '';
}
const picture = raw => safeURL(raw,['cdn.leekduck.com','lh3.googleusercontent.com','pokemongo.com','storage.googleapis.com']);
const typeLabels = {'event':'特别活动','raid-battles':'团战','raid-hour':'团战时刻','raid-day':'团战日','max-battles':'极巨对战','max-mondays':'极巨星期一','community-day':'社群日','pokemon-spotlight-hour':'聚焦时刻','timed-research':'限时调查','research':'调查','go-battle-league':'对战联盟','go-pass':'GO 通行证','season':'赛季','pokemon-go-tour':'GO Tour','choose-your-path':'分支调查'};
const regions = [
 ['日本',/日本|東京|东京|大阪|仙台|橫濱|横滨|Japan|Tokyo|Osaka|Sendai|Yokohama/i],['台湾',/台灣|臺灣|台湾|台北|臺北|高雄|台南|Taiwan|Taipei|Tainan|Kaohsiung/i],
 ['香港',/香港|Hong Kong/i],['新加坡',/新加坡|樟宜|Singapore|Changi/i],['英国',/英國|英国|倫敦|伦敦|United Kingdom|\bUK\b|London/i],['美国',/美国|美國|紐約|纽约|United States|New York|Los Angeles|Boston/i],
 ['加拿大',/加拿大|多倫多|多伦多|Canada|Toronto|Vancouver/i],['墨西哥',/墨西哥|Mexico/i],['马来西亚',/吉隆坡|馬來西亞|马来西亚|Kuala Lumpur|Malaysia/i],['韩国',/韓國|韩国|首爾|首尔|Seoul|Korea/i],
 ['法国',/法國|法国|巴黎|France|Paris/i],['德国',/德國|德国|柏林|Germany|Berlin/i],['泰国',/泰國|泰国|曼谷|Bangkok|Thailand/i],['菲律宾',/菲律賓|菲律宾|馬尼拉|马尼拉|Manila|Philippines/i],
];
function places(text) { const found=regions.filter(([,pattern])=>pattern.test(text)).map(([name])=>name); if(/\bglobal\b|全球/i.test(text))found.push('全球');return found; }
function parseCalendar(raw) {
  const items=JSON.parse(raw);
  if(!Array.isArray(items))throw Error('活动数据格式变化');
  const rows=[];
  for(const item of items){
    const link=safeURL(item.link,['leekduck.com','www.leekduck.com']);
    if(!item.name || !link || !item.eventID)continue;
    const facts=[], names=new Set();
    for(const section of Object.values(item.extraData || {})){
      if(!section || typeof section!=='object')continue;
      if(typeof section.bonus==='string')facts.push(section.bonus);
      for(const ent of [section,...(Array.isArray(section.bosses)?section.bosses:[]),...(Array.isArray(section.list)?section.list:[])]){
        if(typeof ent?.name==='string')names.add(ent.name);
      }
    }
    rows.push({id:String(item.eventID),name:item.name,type:typeLabels[item.eventType]||item.heading||'活动',link,image:picture(item.image),
      start:item.start || '',end:item.end || '',places:places(item.name),facts:[...new Set(facts)],pokemon:[...names]});
  }
  if(!rows.length)throw Error('未能读取活动清单');
  return rows;
}
function parseNews(html,lang) {
  const rows=new Map();
  for(const match of html.matchAll(/<a\b[^>]*\bhref=["']([^"']*\/news\/[\w%-]+\/?)(?:[?#][^"']*)?["'][^>]*>([\s\S]*?)<\/a>/gi)){
    const url=safeURL(match[1],['pokemongo.com'],sources[lang]);if(!url)continue;
    const id=new URL(url).pathname.split('/').filter(Boolean).pop();
    const title=plain(match[2].match(/<[^>]*class=["'][^"']*newsCardTitle[^"']*["'][^>]*>([\s\S]*?)<\//i)?.[1] || match[2]);
    if(!title)continue;
    rows.set(id,{id,title,url,image:picture(match[2].match(/<img\b[^>]*\bsrc="([^"]+)"/i)?.[1]),date:Number(match[2].match(/\btimestamp="(\d+)"/)?.[1]) || 0});
  }
  if(!rows.size)throw Error('未能解析官方公告');
  return [...rows.values()];
}
function merge(feeds) {
  const news=new Map();
  for(const key of ['en','zh'])for(const row of feeds[key]?.rows || []){
    const old=news.get(row.id);news.set(row.id,{...old,...row,enTitle:key==='en'?row.title:old?.enTitle,places:[...new Set([...(old?.places||[]),...places(row.title)])]});
  }
  return {news:[...news.values()].sort((a,b)=>b.date-a.date),events:(feeds.calendar?.rows||[]).map(row=>{
    const official=news.get(row.id);
    const title=[row.name,official?.title,official?.enTitle].join(' ');
    const tags=[];
    if(/stamp rally|集章|蓋章|盖章/i.test(title))tags.push('盖章');
    if(/background|背卡|背景/i.test(title))tags.push('地点背景');
    return {...row,official,tags,places:[...new Set([...row.places,...(official?.places||[])])]};
  })};
}
function parseArticle(html){
  const article=html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || '';
  const lines=[...article.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(m=>plain(m[2])).filter(Boolean);
  const schedule=lines.find(s=>/\d{1,2}[:：]\d{2}|\b[ap]\.m\./i.test(s) && /月|day|\d{4}/i.test(s));
  return {schedule:schedule?.slice(0,400)||'',intro:(lines.find(s=>s!==schedule&&s.length>12)||'').slice(0,230)};
}
function parseEventDetail(html){
  const intro=plain(html.match(/<meta\s+name="description"\s+content="([^"]*)"/i)?.[1]);
  const bonuses=[...html.matchAll(/<div class="bonus-text"[^>]*>([\s\S]*?)<\/div>/gi)].map(m=>plain(m[1])).filter(Boolean);
  return {intro,bonuses:[...new Set(bonuses)].slice(0,10)};
}
function createFeed({fetchText,file,now=Date.now}){
  let cache={},flight,attempt=-Infinity,loaded,errors={},details=new Map();
  function load(){return loaded??=fs.readFile(file,'utf8').then(JSON.parse).then(data=>{if(data.version===1)cache=data.feeds||{};}).catch(()=>{});}
  function view(){return {...merge(cache),checked:Object.fromEntries(Object.entries(cache).map(([key,v])=>[key,v.at])),errors:{...errors}};}
  async function refresh(force=false){
    await load();if(flight)return flight;
    if(now()-attempt<(force?15000:interval))return view();
    attempt=now();
    flight=(async()=>{
      await Promise.all(Object.entries(sources).map(async([key,url])=>{
        if(!force && now()-(cache[key]?.at??0)<interval)return;
        try {
          const raw=await fetchText(url);
          const rows=key==='calendar'?parseCalendar(raw):parseNews(raw,key);
          if(key==='calendar'){
            const prev=new Map((cache.calendar?.rows||[]).map(row=>[row.id,row]));
            for(const row of rows){const old=prev.get(row.id);if(old)row.changed=old.end!==row.end||old.start!==row.start?{from:old.start,to:old.end,at:now()}:old.changed;}
          }
          cache[key]={rows,at:now()};delete errors[key];
        }catch(err){errors[key]=String(err.message||err);}
      }));
      try{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file+'.tmp',JSON.stringify({version:1,feeds:cache}));await fs.rename(file+'.tmp',file);}catch{errors.storage='本次刷新仅缓存于内存';}
      return view();
    })().finally(()=>{flight=null;});return flight;
  }
  async function article(id,source){
    await load();const calendar=source==='calendar';
    const entry=calendar?cache.calendar?.rows.find(r=>r.id===id):null;
    const row=calendar?(entry&&{url:entry.link}):(cache.zh?.rows||[]).find(x=>x.id===id)||(cache.en?.rows||[]).find(x=>x.id===id);
    if(!row)return null;
    const saved=details.get(row.url);if(saved && now()-saved.at<interval)return saved.value;
    const value=fetchText(row.url).then(async raw=>{
      const parsed=calendar?parseEventDetail(raw):parseArticle(raw);
      if(!calendar && saved){
        const previous=await saved.value.catch(()=>null);
        if(previous?.schedule && parsed.schedule)parsed.change=previous.schedule===parsed.schedule?previous.change:{before:previous.schedule,at:now()};
      }
      return parsed;
    });details.set(row.url,{at:now(),value});
    if(details.size>100)details.delete(details.keys().next().value);
    try{return await value;}catch(err){details.delete(row.url);throw err;}
  }
  return {refresh,article};
}
module.exports={parseEventDetail,createFeed,parseNews,parseCalendar,merge,parseArticle};
