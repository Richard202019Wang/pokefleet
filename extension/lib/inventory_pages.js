import {pokemonInstanceId} from './inventory_normalize.js';
// Keep the wire envelope until the count, continuation and account identity are checked.
const endpoint='/api/game/pokemon', origin='https://play.livepokemap.com';
const own=(o,k)=>Object.hasOwn(o,k);
const error=message=>Object.assign(Error(message),{captureRetry:true,code:'TRAINING_READ_STATE'});
const fields=['pokemon','pokemons','pokemon_data','pokemonData','storage_pokemon','inventory_pokemon','pokemon_box'];
function integer(value,label){
  if(typeof value!=='number' && !(typeof value==='string' && /^\d+$/.test(value)))throw error(label+'无效');
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<0)throw error(label+'无效');
  return n;
}
function pathFor(next,current,cid){
  const url=new URL(current,origin);
  if(typeof next==='number'||/^\d+$/.test(String(next)))url.searchParams.set('page',String(integer(next,'分页页号')));
  else{
    const parsed=new URL(String(next),url);
    if(parsed.origin!==origin||parsed.pathname!==endpoint||parsed.username||parsed.password||parsed.hash)throw error('精灵分页地址无效');
    url.search=parsed.search;
  }
  if(url.searchParams.has('credential_id') && url.searchParams.get('credential_id')!==String(cid))throw error('精灵分页账号不一致');
  url.searchParams.set('sync','true');url.searchParams.sort();return url.pathname+url.search;
}
function pageOf(payload,cid,current){
  let node=payload, rows, total=null, more=false, end=false, next=null, cursor=null, currentPage=null,lastPage=null, terminal=false, partial=false, revision=null;
  const same=(a,b,label)=>{if(a!=null && a!==b)throw error(label+'不一致');return b;};
  for(let depth=0;depth<8 && node && typeof node==='object';depth++){
    if(Array.isArray(node)){rows=node;break;}
    for(const m of [node,node.pagination,node.meta,node.meta?.pagination].filter(Boolean)){
      const owner=m.credential_id??m.credentialId;
      if(owner!=null && String(owner)!==String(cid))throw error('精灵响应的账号不一致');
      if(m.ready===false||m.is_ready===false||m.success===false||['pending','loading','not_ready','error','failed'].includes(m.status))throw error('精灵列表尚未就绪');
      partial ||= m.partial===true||m.complete===false||m.is_complete===false||['incomplete','partial'].includes(m.status);
      for(const k of ['total','total_count','totalCount','pokemon_count','pokemonCount'])if(m[k]!=null)total=same(total,integer(m[k],'精灵总数'),'分页总数');
      if(m.snapshot_id!=null)revision=same(revision,String(m.snapshot_id),'分页快照');
      const target=m.next??m.next_page??m.nextPage??m.next_url??m.links?.next;
      if(target!=null&&target!=='')next=same(next,pathFor(target,current,cid),'下页地址');
      if(m.next_cursor!=null&&m.next_cursor!=='')cursor=same(cursor,String(m.next_cursor),'下页游标');
      if(m.current_page!=null)currentPage=same(currentPage,integer(m.current_page,'页号'),'当前页');
      const last=m.last_page??m.total_pages;
      if(last!=null)lastPage=same(lastPage,integer(last,'总页数'),'总页数');
      more ||= m.has_more===true || m.hasMore===true;
      terminal ||= m.has_more===false || m.hasMore===false;
      end ||= m.has_more===false || m.hasMore===false || m.complete===true || m.is_complete===true ||
        ['next','next_page','nextPage','next_cursor'].some(k=>own(m,k)&&m[k]===null);
    }
    const key=fields.find(k=>node[k]!=null);
    if(key){const raw=node[key];rows=Array.isArray(raw)?raw:typeof raw==='object'?Object.values(raw):null;break;}
    node=node.data??node.inventory??node.storage;
  }
  if(!Array.isArray(rows))throw error('未收到精灵列表');
  if(currentPage!=null&&lastPage!=null){
    if(currentPage>lastPage)throw error('分页页号超过末页');
    if(currentPage<lastPage && !next && !cursor)next=pathFor(currentPage+1,current,cid);
    if(currentPage===lastPage){terminal=true;end=true;}
  }
  if(!next&&cursor){const u=new URL(current,origin);u.searchParams.set('cursor',cursor);next=pathFor(u.href,current,cid);}
  if(terminal && (more||next))throw error('精灵分页结束标记不一致');
  if((more||partial)&&!next)throw error('精灵列表尚未完整，缺少可用的下一页');
  // A response can mark the current page ready while also advertising another page.
  return {rows,total,next,end,revision,currentPage};
}
export async function readPokemonPages(read,cid){
  const visited=new Set(),ids=new Set(),rows=[];
  let lastPageNumber=null,path=endpoint+'?sync=true',expected=null,revision=null;
  while(!visited.has(path)&&visited.size<1000){
    visited.add(path);
    const p=pageOf(await read(path),cid,path);
    if(p.total!=null){if(expected!=null&&expected!==p.total)throw error('读取期间精灵总数发生变化');expected=p.total;}
    if(p.revision!=null){if(revision!=null&&revision!==p.revision)throw error('读取期间精灵快照发生变化');revision=p.revision;}
    if(p.rows.length===0 && p.next)throw error('精灵分页没有进展');
    if(p.currentPage!=null){
      if(lastPageNumber==null ? (visited.size===1 && ![0,1].includes(p.currentPage)) : p.currentPage!==lastPageNumber+1)
        throw error('精灵分页页号不连续');
      lastPageNumber=p.currentPage;
    }
    for(const row of p.rows){
      if(!row || typeof row!=='object'||Array.isArray(row))throw error('精灵记录不完整');
      const id=pokemonInstanceId(row);
      if(typeof id==='number'&&!Number.isSafeInteger(id))throw error('精灵个体编号精度不足');
      if(id!=null){if(ids.has(String(id)))throw error('精灵分页包含重复个体');ids.add(String(id));}
      rows.push(row);
    }
    if(expected!=null && rows.length>expected)throw error('本次读到 '+rows.length+' / '+expected+' 只，分页数量不符');
    if(!p.next){
      if(expected!=null && rows.length!==expected)throw error('本次读到 '+rows.length+' / '+expected+' 只，精灵清单不全');
      return {pokemon:rows,total:expected,end:p.end};
    }
    path=p.next;
  }
  throw error('精灵分页重复或超出范围，完整性待确认');
}
export function stockIsVerified(snapshot,box,player){
  const rows=snapshot.pokemon, p=player?.data??player;
  const raw=p?.pokemon_count??p?.pokemonCount??p?.currentPokemonStorage;
  const expected=raw==null?box.total:integer(raw,'玩家精灵总数');
  if(expected!=null && expected!==rows.length)throw error('本次读到 '+rows.length+' / '+expected+' 只，精灵清单不全');
  if(expected==null && !box.end)return false;
  validateStockIndividuals(rows);
  return true;
}

export function validateStockIndividuals(rows) {
  const ids=new Set();
  for(const row of rows){
    if(!row.instanceId || /^0+$/.test(row.instanceId) || ids.has(row.instanceId) || !Number.isSafeInteger(row.speciesId) || row.speciesId<1)
      throw error('精灵个体编号缺失、重复或种类无效，完整性待确认');
    ids.add(row.instanceId);
  }
}
