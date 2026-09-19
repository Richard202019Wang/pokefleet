// Existing LPM returns an array. Pagination is followed only when the response declares it.
export async function readAllCredentials(request,options={}){
 const endpoint='/api/settings/credentials',origin='https://play.livepokemap.com';let path=endpoint,rows=[],seen=new Map(),visited=new Set(),expected=null;
 for(let page=0;page<1000;page++){
  if(visited.has(path))throw Error('账号读取未完成：分页重复');visited.add(path);
  const data=await request(path,{...options,cache:'no-store'}),array=Array.isArray(data)?data:(data?.credentials??data?.items??data?.results??(Array.isArray(data?.data)?data.data:null));
  if(!Array.isArray(array))throw Error('账号读取失败：列表格式无效');
  const meta=data?.pagination??data?.meta??data??{},total=meta.total??meta.total_count??meta.count??data?.total;
  if(!Array.isArray(data)&&total!=null){if(!Number.isSafeInteger(Number(total))||Number(total)<0)throw Error('账号总数无效');if(expected!=null&&expected!==Number(total))throw Error('读取过程中账号总数变化，请重新刷新');expected=Number(total);}
  let added=0;
  for(const c of array){const id=Number(c?.id);if(!Number.isSafeInteger(id)||id<=0)throw Error('账号读取失败：账号 ID 缺失');if(seen.has(id)){const old=seen.get(id);if(old.auth_username!==c.auth_username||old.label!==c.label)throw Error('分页中的账号身份不一致，请重新刷新');continue;}seen.set(id,c);rows.push(c);added++;}
  let next=meta.next??meta.next_page??data?.next??data?.links?.next;
  if(!next&&meta.current_page!=null&&Number(meta.current_page)<Number(meta.last_page??meta.total_pages))next=Number(meta.current_page)+1;
  if(!next&&meta.has_more===true&&meta.next_cursor)next=endpoint+'?cursor='+encodeURIComponent(meta.next_cursor);
  if(!next){if(meta.has_more===true||(expected!=null&&rows.length!==expected))throw Error(`账号读取未完成：已读取 ${rows.length}${expected!=null?' / '+expected:''}，请重新刷新`);return rows;}
  if(!added)throw Error('账号读取未完成：分页没有返回新账号');
  if(typeof next==='number'||/^\d+$/.test(String(next))){const url=new URL(path,origin);url.searchParams.set('page',String(next));next=url.pathname+url.search;}
  const url=new URL(String(next),origin+path);if(url.origin!==origin||url.pathname!==endpoint)throw Error('账号分页地址无效');path=url.pathname+url.search;
 }
 throw Error('账号分页超过限制，请分批读取');
}
