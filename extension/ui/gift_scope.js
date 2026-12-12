import {giftRowKey} from '../lib/gift_scope.js';

const textKey=value=>String(value??'').normalize('NFKC').trim().toLowerCase();
const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
function button(text,fn){
  const b=node('button',text);b.type='button';b.onclick=fn;return b;
}

// All pages of the current filter are included. A checkbox explicitly changes
// the scope to the checked rows, which can span multiple pages and filters.
export function createGiftScope({main=false,changed,resetFilter}){
  const key=row=>giftRowKey(row,main);
  const host=node('div'),search=node('input'),note=node('span'),controls=node('div');
  host.className='gift-result-search';
  search.type='search';
  search.placeholder=main?'大号、好友、登录名或 CID':'小号、登录名、游戏名或 CID';
  search.setAttribute('aria-label',main?'搜索补礼结果':'搜索本批开礼账号');
  let exact=false,lastToken=null,selected=new Set(),list=[],targets=[],mode='整批';
  const input=()=>changed(true);
  search.oninput=e=>{if(!e.isComposing)input();};
  search.addEventListener('compositionend',input);
  const toggle=button('精确匹配',()=>{exact=!exact;input();});
  const select=button('全选匹配',()=>{for(const row of list)if(key(row))selected.add(key(row));changed();});
  const clear=button('清空勾选',()=>{selected.clear();changed();});
  const all=button('恢复整批',()=>{reset();resetFilter();input();});
  controls.className='gift-scope-controls';controls.append(toggle,select,clear,all);
  note.className='gift-scope-caption';note.setAttribute('aria-live','polite');
  host.append(search,controls,note);
  function reset(){search.value='';selected.clear();exact=false;}
  function update(job,filtered,filtering,active){
    if(lastToken!==job.token){lastToken=job.token;reset();}
    const query=textKey(search.value);
    list=query?filtered.filter(r=>{
      const values=[r.mainId,r.mainName,r.mainUsername];
      if(main)values.push(r.gameName,r.username,r.smallId);
      else values.push(r.smallGameName);
      return values.some(v=>exact?textKey(v)===query:textKey(v).includes(query));
    }):filtered;
    mode=selected.size?'勾选':query||filtering?'筛选':'整批';
    targets=selected.size?job.rows.filter(r=>selected.has(key(r))):list;
    const hidden=selected.size-list.filter(row=>selected.has(key(row))).length;
    toggle.setAttribute('aria-pressed',String(exact));
    select.disabled=active||!list.some(r=>key(r)&&!selected.has(key(r)));
    select.textContent='全选匹配 '+list.length;
    clear.hidden=!selected.size;clear.disabled=active;
    all.hidden=mode==='整批';
    note.textContent='显示 '+list.length+' / '+job.rows.length+' · 操作范围 '+mode+' '+targets.length+' 项'+
      (hidden?'（含筛选外 '+hidden+' 项）':'');
    return {list,targets,mode};
  }
  function checkbox(row,label,disabled){
    const k=key(row),c=node('input');
    c.type='checkbox';c.checked=selected.has(k);c.disabled=!k||disabled;
    c.setAttribute('aria-label','勾选 '+label);
    c.onchange=()=>{if(!k)return;if(c.checked)selected.add(k);else selected.delete(k);changed();};
    return c;
  }
  function args(rows){
    if(!rows&&mode==='整批')return {};
    const targetKeys=(rows||targets).map(key);
    if(!targetKeys.length||targetKeys.includes(null))throw Error('所选范围没有可核对的账号，请刷新后重选');
    return {targetKeys};
  }
  return {host,update,checkbox,args,reset,scope:()=>targets};
}
