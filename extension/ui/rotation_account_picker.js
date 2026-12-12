import {createPagination} from './pagination.js';
import {cidListsButton} from '../ui/cid-lists.js';
import {selectRotationAccounts,lookupRotationAccounts,rotationSelectionFromSaved,sortAccountCredentials} from '../lib/account_selection.js';
const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const field=(label,c)=>{c.setAttribute('aria-label',label);const n=node('label');n.className='roster-field';n.append(node('span',label),c);return n;};
const input=(value='',type='text')=>{const n=node('input');n.type=type;n.value=value;return n;};
const select=options=>{const n=node('select');options.forEach(([v,t])=>n.append(new Option(t,v)));return n;};
// Uses the same sorting, exact-name matching and protected-account rules as rotation.
export function createRotationAccountPicker({load,onChange=()=>{},compact=false,giftMode=false,title='选择检查账号',allLabel='全部非保留账号',protectionNote='保留账号自动跳过。'}){
 const host=node('section');host.className='roster-card';let data=null,selected=new Set(),page=1;
 const mode=select([['all',allLabel],['selected','勾选账号'],['range','序号范围'],['names','按名称名单']]),from=input(1,'number'),to=input(20,'number'),names=node('textarea'),nameField=select([['auto','账号名或 LPM 标签'],['auth_username','仅游戏登录账号'],['label','仅 LPM 标签']]),skip=input('','checkbox'),search=input('','search');
 for(const n of [from,to]){n.min=1;n.step=1;}names.rows=3;names.placeholder='每行一个账号或 LPM 名称';search.placeholder='账号 / LPM 名称 / #序号';
 const range=node('div');range.className='roster-grid';range.append(field('起始序号',from),field('结束序号',to));
 const nameBox=node('div');nameBox.append(field('账号范围（账号 / LPM 名称）',names),field('匹配字段',nameField),field('跳过未匹配或重名项目',skip));
 const choices=node('div'),summary=node('p'),actions=node('div');actions.className='roster-actions';
 choices.className='rotation-account-choices';nameBox.className='rotation-account-names';
 const button=(text,fn)=>{const b=node('button',text);b.type='button';b.className='btn ghost';b.onclick=async()=>{try{await fn();}catch(e){summary.textContent=e.message;}};return b;};
 const pager=giftMode?createPagination({label:'小号候选分页',onPage:p=>{page=p;render();pager.scrollIntoView?.({block:'nearest'});}}):null;
 const settings=()=>({mode:mode.value,from:Number(from.value),to:Number(to.value),text:names.value,field:nameField.value,skipMissing:skip.checked,order:'forward',selectedIds:[...selected]});
 const rows=()=>{if(!data)throw Error('请先刷新完整账号列表');return selectRotationAccounts(settings(),data.credentials,data.protectedIds);};
 const changed=()=>{render();onChange();};
 function set(v={}){page=1;mode.value=v.mode||'all';from.value=v.from??1;to.value=v.to??20;names.value=v.text||'';nameField.value=v.field||'auto';skip.checked=!!v.skipMissing;selected=new Set((v.selectedIds||[]).map(Number));render();}
 function render(){range.hidden=mode.value!=='range';nameBox.hidden=mode.value!=='names';choices.replaceChildren();
  if(!data){summary.textContent='正在读取完整 LPM 账号列表…';return;}
  try{const chosen=rows();summary.textContent=`完整列表 ${data.credentials.length} 个 · 已选 ${chosen.length} 个 · #${chosen[0].ordinal} ${chosen[0].label||chosen[0].auth_username} → #${chosen.at(-1).ordinal} ${chosen.at(-1).label||chosen.at(-1).auth_username}。序号与轮换一致。${protectionNote}`;}catch(e){summary.textContent=e.message;}
  if(giftMode&&mode.value==='selected'&&!selected.size)summary.textContent='尚未勾选小号 · 可跨页勾选或直接载入名单';
  if(!search.value.trim()&&mode.value!=='selected')return;
  const found=search.value.trim()?lookupRotationAccounts(data.credentials,search.value):sortAccountCredentials(data.credentials).map((c,i)=>({...c,ordinal:i+1}));
  const blocked=new Set((data.protectedIds||[]).map(Number)),total=Math.max(1,Math.ceil(found.length/20));page=Math.min(page,total);
  if(pager){
   pager.update({page,pages:total,total:found.length});
   choices.append(pager);
   if(!found.length)choices.append(node('p','没有匹配的账号'));
  }else choices.append(node('p',`找到 ${found.length} 个账号 · 第 ${page}/${total} 页`));
  for(const c of found.slice((page-1)*20,page*20)){const line=node('div');line.className='roster-actions';line.dataset.pfCid=String(c.id);const check=input('','checkbox');check.checked=selected.has(Number(c.id));check.disabled=blocked.has(Number(c.id))||c.locked||c.is_locked;check.onchange=()=>{check.checked?selected.add(Number(c.id)):selected.delete(Number(c.id));mode.value='selected';changed();};
   line.append(field(`#${c.ordinal} · ${c.label||c.auth_username} · 账号 ${c.auth_username||'未记录'}${check.disabled?' · 保留账号':''}`,check));
   if(!compact||mode.value==='range')for(const [label,n]of [['设为起始',from],['设为结束',to]])line.append(button(label,()=>{mode.value='range';n.value=c.ordinal;changed();}));choices.append(line);}
  if(pager)return;
  const nav=node('div');nav.className='roster-actions';if(page>1)nav.append(button('上一页',()=>{page--;render();}));if(page<total)nav.append(button('下一页',()=>{page++;render();}));if(nav.childElementCount)choices.firstElementChild.after(nav);
 }
 async function refresh(){data=null;render();try{data=await load();render();}catch(e){summary.textContent='读取账号失败：'+e.message;throw e;}}
 actions.append(cidListsButton({apply:ids=>{set({mode:'selected',selectedIds:ids});changed();}}));
 actions.append(button('沿用轮换选号设置',()=>{if(!data)throw Error('请先刷新账号列表');set(rotationSelectionFromSaved(data.saved));changed();}),button('清空勾选',()=>{selected.clear();mode.value='selected';changed();}),button('刷新账号列表',async()=>{await refresh();onChange();}));
 host.append(node('h3',title),field('账号池（与轮换一致）',mode),range,nameBox,field('查账号（与轮换相同）',search),actions,summary,choices);
 for(const n of [mode,from,to,names,nameField,skip])n.addEventListener(n===names||n===from||n===to?'input':'change',changed);
 search.oninput=()=>{page=1;render();};render();
 return {host,refresh,set,settings,read:()=>({accountIds:rows().map(c=>String(c.id)),accountNames:null,picker:settings()})};
}
