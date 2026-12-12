const $=id=>document.getElementById(id);
function node(tag,text,cls){const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;}
const pane=document.querySelector('.activity-main');
const browserZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
const zones=Intl.supportedValuesOf('timeZone');
for(const zone of new Set([browserZone,'UTC',...zones]))$('zone').add(new Option(zone,zone));
$('zone').value=localStorage.getItem('pf.activity.zone')||browserZone;
if(!$('zone').value)$('zone').value=browserZone;
let feed={events:[],news:[],checked:{},errors:{}},tab='calendar',selected='',busy=false,generation=0,rows=[],aliases=[];
const articleCache=new Map();
const attr=(n,key,val)=>{n.setAttribute(key,val);return n;};
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase();
const terms=()=>{const q=normalize($('query').value).trim();if(!q)return [];const names=aliases.find(p=>p.some(n=>normalize(n)===q));return names?names.map(normalize):[q];};
function options(id,first,items){const s=$(id),prev=s.value;s.replaceChildren(new Option(first,''));for(const v of [...new Set(items)].sort())s.add(new Option(v,v));if([...s.options].some(o=>o.value===prev))s.value=prev;}
let clockFormat,clockZone;
function wall(ms){
  if(clockZone!==$('zone').value){clockZone=$('zone').value;clockFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:clockZone,dateStyle:'short',timeStyle:'medium',hourCycle:'h23'});}
  return clockFormat.format(ms).replace(' ','T');
}
const instantCache=new Map();
function instant(v){
  if(!v)return NaN;
  if(/Z$|[+-]\d\d:?\d\d$/.test(v))return Date.parse(v);
  const key=$('zone').value+v;if(instantCache.has(key))return instantCache.get(key);
  const target=Date.parse(v+'Z');if(!Number.isFinite(target))return NaN;
  let t=target;for(let i=0;i<3;i++){const diff=target-Date.parse(wall(t)+'Z');if(!diff)break;t+=diff;}
  instantCache.set(key,t);return t;
}
function local(v){const t=instant(v);return Number.isFinite(t)?wall(t).slice(0,16).replace('T',' '):'待公布';}
const state=(r,now)=>r.story?'官方公告':instant(r.end)<=now?'已结束':instant(r.start)>now?'即将开始':instant(r.start)<=now?'进行中':'时间待公布';
function left(t,now){const min=Math.max(1,Math.ceil((t-now)/60000));return min<60?min+' 分钟':min<1440?Math.ceil(min/60)+' 小时':Math.ceil(min/1440)+' 天';}
const label=r=>r.official?.title||r.title||r.name;
function subtitle(r,now){
  if(r.story)return [r.date?new Date(r.date).toLocaleDateString('zh-CN',{timeZone:'UTC'}):'',...r.places].filter(Boolean).join(' · ');
  const s=state(r,now),end=instant(r.end);
  return [r.type,...r.places,s==='进行中'&&Number.isFinite(end)?'剩 '+left(end,now):s==='即将开始'?local(r.start):s].join(' · ');
}
function showFilters(){
  rows=tab==='news'?feed.news.map(n=>({...n,story:true,type:'官方公告'})):feed.events;
  options('region','全部地区',rows.flatMap(r=>r.places.length?r.places:['地区待确认']));
  options('kind','全部类型',rows.flatMap(r=>[r.type,...(r.tags||[])]));$('kind').hidden=tab==='news';
}
function list(){
  const now=Date.now(),q=terms(),region=$('region').value,kind=$('kind').value;
  const found=rows.filter(r=>{
    const search=normalize([label(r),r.name,r.enTitle,r.official?.enTitle,r.id,r.type,...(r.tags||[]),...r.places,...(r.pokemon||[])].join(' '));
    return (!kind||r.type===kind||r.tags?.includes(kind))&&(!region||(r.places.length?r.places:['地区待确认']).includes(region))&&(!q.length||q.some(t=>search.includes(t)));
  });
  const groups=tab==='news'?['官方公告']:['进行中','即将开始','时间待公布','已结束'];
  const previous=$('list').scrollTop,frag=document.createDocumentFragment();
  if(!found.some(r=>r.id===selected)) selected=found.find(r=>state(r,now)==='进行中')?.id||found[0]?.id||'';
  for(const group of groups){
    const batch=found.filter(r=>state(r,now)===group);
    if(!batch.length)continue;
    if(!batch[0].story)batch.sort((a,b)=>group==='已结束'?instant(b.end)-instant(a.end):group==='进行中'?instant(a.end)-instant(b.end):instant(a.start)-instant(b.start));
    frag.append(node('h2',group+' · '+batch.length));
    for(const row of batch){
      const button=node('button','','act-row');button.dataset.id=row.id;attr(button,'aria-current',String(row.id===selected));
      const mark=node('span','','act-icon');mark.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18m-13 4h5"/></svg>';
      const body=node('span');body.append(node('strong',label(row)),node('small',subtitle(row,now),'act-meta'));button.append(mark,body);frag.append(button);
    }
  }
  if(!found.length)frag.append(node('p',busy?'正在读取资讯…':'没有符合条件的结果','act-empty'));
  $('list').replaceChildren(frag);$('list').scrollTop=previous;
}
function link(label,url){const a=node('a',label+' ↗');a.href=url;a.target='_blank';a.rel='noreferrer';return a;}
function article(id,source,url) {
  let cached=articleCache.get(url);
  if(!cached||Date.now()-cached.at>=600000){
    const promise=pfDesktop.call('activities.article',{id,source}).catch(err=>{articleCache.delete(url);throw err;});
    articleCache.set(url,cached={at:Date.now(),promise});
    if(articleCache.size>100)articleCache.delete(articleCache.keys().next().value);
  }
  return cached.promise;
}
async function detail(){
  const ticket=++generation,r=rows.find(x=>x.id===selected),d=$('detail');d.replaceChildren();d.scrollTop=0;
  if(!r){pane.classList.remove('show-detail');d.append(node('p','选择一条活动查看详情','act-empty'));return;}
  const back=node('button','‹ 返回列表','act-back');back.onclick=()=>{pane.classList.remove('show-detail');$('list').querySelector('[aria-current=true]')?.focus({preventScroll:true});};
  d.append(back,node('h2',label(r)));
  const tags=node('div','','act-tags');for(const t of new Set([state(r,Date.now()),r.type,...(r.tags||[]),...r.places]))tags.append(node('span',t));d.append(tags);
  if(r.image){const img=node('img','','act-cover');img.alt='';img.referrerPolicy='no-referrer';img.src=r.image;img.onerror=()=>img.remove();d.append(img);}
  const facts=node('dl','','act-facts');d.append(facts);
  function fact(label,value){const line=node('div');line.append(node('dt',label),node('dd',value));facts.append(line);}
  if(!r.story){
    if(r.changed && Date.now()-r.changed.at<7*86400000)fact('日程变更','此前 '+local(r.changed.from)+' 至 '+local(r.changed.to));
    fact('活动时间',local(r.start)+' 至 '+local(r.end)+'（'+$('zone').value+'）');
    fact('活动地区',r.places.join('、')||'来源未注明，请查看活动原文');
    if(r.pokemon.length)fact('相关精灵',r.pokemon.join('、'));
    if(r.facts.length)fact('活动奖励',r.facts.join('、'));
  }else if(r.date)fact('公告日期',new Date(r.date).toLocaleDateString('zh-CN',{timeZone:'UTC'}));
  const official=r.story?r:r.official;
  d.append(node('h3','消息来源'));
  if(r.link)d.append(link('Leek Duck 活动详情',r.link));
  if(r.link)void article(r.id,'calendar',r.link).then(a=>{
    if(ticket!==generation||!a)return;
    if(a.bonuses?.length)fact('奖励与加成',a.bonuses.join(' · '));
    if(a.intro&&!official)fact('活动简介',a.intro);
  }).catch(()=>{});
  if(!official)return;
  d.append(link('Pokémon GO 官方公告',official.url));
  try{
    const art=await article(official.id,'official',official.url);if(ticket!==generation||!art)return;
    if(art.schedule){
      fact('官方时间原文',art.schedule);
      if(art.change && Date.now()-art.change.at<7*86400000){
        const notice=node('p','官方时间说明已更新 · '+art.schedule,'act-change');tags.after(notice);
        fact('此前官方说明',art.change.before);
      }
    }
    if(art.intro)fact('公告摘录',art.intro);
  }catch{/* The verified source link stays available. */}
}
function render(){showFilters();list();void detail();}
$('list').onclick=e=>{const button=e.target.closest('button[data-id]');if(!button)return;selected=button.dataset.id;for(const b of $('list').querySelectorAll('[aria-current=true]'))attr(b,'aria-current','false');attr(button,'aria-current','true');pane.classList.add('show-detail');void detail();};
function filter(){pane.classList.remove('show-detail');$('list').scrollTop=0;list();void detail();}
$('query').oninput=filter;$('region').onchange=filter;$('kind').onchange=filter;$('zone').onchange=()=>{localStorage.setItem('pf.activity.zone',$('zone').value);list();void detail();};
for(const id of ['calendar','news'])$(id).onclick=()=>{if(tab===id)return;tab=id;selected='';pane.classList.remove('show-detail');$('region').value='';$('kind').value='';$('list').scrollTop=0;for(const key of ['calendar','news'])attr($(key),'aria-pressed',String(key===tab));render();};
function freshness(){
  const keys=tab==='calendar'?['calendar']:['zh','en'];
  const stamps=keys.map(k=>feed.checked[k]).filter(Boolean);
  $('checked').textContent=stamps.length?'上次成功更新 '+new Date(Math.min(...stamps)).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'尚未同步';
  const failed=Object.keys(feed.errors).map(k=>({calendar:'Leek Duck',en:'英文公告',zh:'中文公告',storage:'本地缓存'})[k]);
  $('feed-error').hidden=!failed.length;$('feed-error').textContent=failed.join('、')+' 更新失败，可稍后刷新。已有数据仍可查看。';
}
async function sync(force=false){
  if(busy)return;busy=true;$('refresh').disabled=true;
  try{feed=await pfDesktop.call('activities.list',{refresh:force});render();freshness();}
  catch(e){$('feed-error').hidden=false;$('feed-error').textContent='资讯读取失败 · '+e.message;}
  finally{busy=false;$('refresh').disabled=false;}
}
$('refresh').onclick=()=>sync(true);
for(const key of ['news','calendar'])$(key).addEventListener('click',freshness);
fetch('/core/inventory/catalogs/collection.json').then(r=>r.json()).then(r=>{aliases=r.species.map(p=>[p.en,p.zh,p.zhHant].filter(Boolean));if($('query').value)filter();}).catch(()=>{});
void sync();let ticks=0;setInterval(()=>{if(document.hidden)return;if(++ticks%10===0)void sync();else list();},60000);
