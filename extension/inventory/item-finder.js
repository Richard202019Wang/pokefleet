import {accountSearchKey} from '../lib/account_search.js';
import {TASK_LABELS, TASK_TYPES} from '../lib/api.js';
import {createPagination} from '../ui/pagination.js';
import {cidListsButton} from '../ui/cid-lists.js';
import {searchableItems} from './items.js';
import {activeDirectory} from './value-groups.js';
import {warehouseAccountMatcher} from './warehouse-account-search.js';

const labels = {all:'全部',met:'已达标',below:'不足',unknown:'待确认'};
const pageSize = 50;
const $ = id => document.getElementById(id);
const time = new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'});

// A missing item in a dated bag is zero. A failed read can retain a previous
// bag, and older imports can lack a bag timestamp. Neither proves absence.
export function heldCount(account, id) {
  const bag = account?.items;
  if (account?.itemWarning || !bag || typeof bag !== 'object' || Array.isArray(bag)) return null;
  const dated = Number(account.itemsUpdatedAt) > 0;
  if (!Object.hasOwn(bag,id)) return dated ? 0 : null;
  if (!dated && !(account.itemsUpdatedAt == null && account.capturedAt > 0)) return null;
  const value = bag[id];
  return (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) &&
    Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}

function resolveItem(text, catalog) {
  const query = accountSearchKey(text);
  const number = /^(?:道具\s*)?#?(\d+)$/.exec(query);
  if (number && Number.isSafeInteger(+number[1]) && +number[1] > 0) {
    const id = String(Number(number[1]));
    return catalog.find(item => item.id === id) || {id,name:''};
  }
  const aliases = {'彩糖':'1301','普通彩糖':'1301','xl彩糖':'1302','彩糖xl':'1302'};
  const exact = catalog.filter(item => item.id === aliases[query] ||
    [item.name,item.english].some(name => name && accountSearchKey(name) === query));
  const found = exact.length ? exact : catalog.filter(item =>
    [item.name,item.english].some(name => name && accountSearchKey(name).includes(query)));
  if (found.length !== 1) throw Error(found.length ? '多个道具符合，请从候选项选择准确的 ID。' : '找不到该道具，可输入道具 ID 查询。');
  return found[0];
}

const quickIds = ['1','2','3','1301','202'];
const clock = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit', minute:'2-digit'});
const date = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit'});
const node = (tag, cls = '', value = '') => {
  const element = document.createElement(tag);
  element.className = cls;
  element.textContent = value;
  return element;
};

function visibleTime(value) {
  const at = new Date(Number(value)), now = new Date();
  if (!(at.getTime() > 0)) return node('span','','—');
  const sameYear = at.getFullYear() === now.getFullYear();
  const label = !sameYear ? time.format(at) : at.toDateString() === now.toDateString() ?
    clock.format(at) : date.format(at)+' '+clock.format(at);
  const part = node('time','',label);
  part.dateTime = at.toISOString();
  part.title = time.format(at);
  return part;
}

// No network requests for the five pinned icons. The icon only takes a
// known numeric ID; catalog strings are always inserted as text.
function quickIcon(id,n=21){
let b='<svg aria-hidden="true" viewBox="0 0 44 44" width="'+n+'" height="'+n+'">';
if(id==1301)return b+'<g transform="rotate(-29 22 22)" stroke="#3e7991" stroke-width="1.4"><path fill="#7edbe7" d="M15 21 3 13l1 6-3 4 3 4-.5 5 12-8M29 21l12-8-1 6 3 4-3 4 .5 5-12-8"/><circle cx="22" cy="22" r="13.4" fill="#6dc9ed"/><path fill="#f6a8c9" stroke="none" d="M10 18Q20 14 29 12L34 21Q28 18 11 28Z"/><path stroke="#fff" opacity=".85" stroke-width="3.3" fill="none" d="M15 17q2-4 8-4"/></g></svg>';
if(id==202)return b+'<path fill="#ffd662" stroke="#c99430" stroke-width="1.5" d="M22 2l5 9 11-4-2 12 6 5-10 6-1 10-9-5-9 5-1-10-10-6 6-5L6 7l11 4Z"/><path fill="#ffb542" d="M22 22 8 19l4 11 10 5 10-5 4-11Z"/><path fill="#fff0ac" d="M22 3 27 12 22 22 17 12Z"/></svg>';
let c=id==1?'#f33e45':id==2?'#4084e2':'#353b48';
return b+'<circle cx="22" cy="22" r="19.2" fill="white"/><path d="M2.7 22a19.3 19.3 0 1 1 38.6 0Z" fill="'+c+'"/>'+(id==2?'<path stroke="#fe565d" stroke-width="5" d="m8 11 4 5m24-5-4 5"/>':id==3?'<path stroke="#ffd755" stroke-width="5" fill="none" d="M12 19V7m0 5h20m0 7V7"/>':'')+'<g stroke="#242733" fill="none"><circle cx="22" cy="22" r="19.1" stroke-width="3"/><path d="M4 22h36" stroke-width="4"/><circle cx="22" cy="22" r="6.2" fill="white" stroke-width="3.3"/></g></svg>'}


function resultRow(row,min,openBag) {
  const tr = node('tr');
  tr.dataset.pfCid = row.id;
  const owner = node('td'), identity = node('div','item-owner');
  const login = row.username || row.snapshot?.gameAccount;
  const display = row.label || row.snapshot?.label || login || 'CID '+row.id;
  const detail = '#'+row.ordinal+' · CID '+row.id;
  if (globalThis.pfDesktopArtwork) identity.append(globalThis.pfDesktopArtwork.avatar(row.id,'item-avatar'));
  const title = node('div','item-owner-title');
  title.append(node('strong','',display),node('small','item-narrow-id',login || detail));
  title.title = display+' · '+detail;
  identity.append(title);
  owner.append(identity);
  const username = node('td','item-login',login || '—');
  username.append(node('small','',detail));
  const number = node('td','item-quantity',row.count == null?'—':row.count.toLocaleString());
  const status = node('td');
  const kind = row.count == null?'unknown':row.count < min?'below':'met';
  status.append(node('span','item-verdict '+kind,kind==='below'?'还差 '+(min-row.count).toLocaleString()+' 个':labels[kind]));
  if (kind === 'unknown' && row.snapshot) {
    status.append(node('small','',row.snapshot.itemWarning || '缺少有效数量或时间'));
  }
  const at = node('td','item-snapshot');
  at.append(visibleTime(row.snapshot?.itemsUpdatedAt ?? (row.count == null ? null : row.snapshot?.capturedAt)));
  const action = node('td');
  if (row.snapshot) {
    const button = node('button','item-open','查看背包');
    button.type = 'button';
    button.title = display+' · '+detail;
    button.onclick = () => openBag(row.id);
    action.append(button);
  } else action.append(node('small','','暂无快照'));
  tr.append(owner,username,number,status,at,action);
  return tr;
}

// Keep the selected CIDs as a set while filtering or moving between pages.
// An empty manual selection must never silently expand to the full directory.
function installScopePicker(scope,rows) {
  const dialog=$('item-scope-dialog'), field=$('item-pick-query'), list=$('item-pick-rows');
  const commit=$('item-pick-apply'), all=$('item-pick-matches');
  let directory=[], found=[], chosen=new Set(), page=1;
  const pager=createPagination({label:'勾选账号分页',onPage:n=>{page=n;draw();}});
  $('item-pick-pages').append(pager);
  function apply(ids){
    scope.value=ids.map(id=>'CID:'+id).join('、');
    scope.dispatchEvent(new Event('input',{bubbles:true}));
    dialog.close();
  }
  function summarize(){
    commit.disabled=!chosen.size;
    $('item-pick-count').textContent='匹配 '+found.length.toLocaleString()+' 个 · 已选 '+chosen.size.toLocaleString()+' 个';
  }
  function draw(){
    const pages=Math.max(1,Math.ceil(found.length/pageSize));
    pager.update({page,pages,total:found.length});
    pager.hidden=pages===1;
    all.disabled=!found.length;
    const fragment=document.createDocumentFragment();
    for(const row of found.slice((page-1)*pageSize,page*pageSize)){
      const label=node('label'),box=node('input');
      box.type='checkbox';box.value=row.id;box.checked=chosen.has(row.id);
      box.onchange=()=>{if(box.checked)chosen.add(row.id);else chosen.delete(row.id);summarize();};
      label.append(box,node('strong','',row.label||row.username||row.id),
        node('small','',[row.username,'#'+row.ordinal,'CID '+row.id].filter(Boolean).join(' · ')));
      fragment.append(label);
    }
    if(!found.length)fragment.append(node('p','muted','没有匹配的账号。'));
    list.replaceChildren(fragment);list.scrollTop=0;summarize();
  }
  function filter(){
    const match=warehouseAccountMatcher(field.value,directory.length);
    found=match?directory.filter(match):directory;
    page=1;draw();
  }
  const opener=node('button','ghost','选择名单');
  opener.type='button';opener.setAttribute('aria-haspopup','dialog');
  opener.onclick=()=>{
    directory=rows().filter(r=>r.ordinal!=null).sort((a,b)=>a.ordinal-b.ordinal);
    const match=warehouseAccountMatcher(scope.value,directory.length);
    chosen=new Set(match?directory.filter(match).map(r=>r.id):[]);
    field.value='';filter();dialog.showModal();field.focus();
  };
  $('item-scope-field').append(opener);
  $('item-pick-stored').append(cidListsButton({label:'使用已存名单',apply}));
  $('item-pick-all').onclick=()=>apply([]);
  $('item-pick-close').onclick=()=>dialog.close();
  $('item-pick-clear').onclick=()=>{chosen.clear();draw();};
  all.onclick=()=>{for(const row of found)chosen.add(row.id);draw();};
  commit.onclick=()=>{if(chosen.size)apply([...chosen]);};
  field.oninput=filter;
  dialog.onclose=()=>{directory=[];found=[];chosen.clear();list.replaceChildren();};
}

function availableForTask(directory){
  const available=activeDirectory(directory.credentials);
  const blocked=new Set(directory.protectedIds.map(String));
  const usernames=new Map();
  for(const account of directory.credentials){
    const id=String(account.id);
    if(available.has(id)&&!blocked.has(id)&&!account.locked&&!account.is_locked&&account.auth_username){
      usernames.set(id,account.auth_username);
    }
  }
  return usernames;
}

export function installItemFinder({rows,directorySize,getAccounts,send,openBag,prepareCapture}) {
  const report = $('item-report'), dialog = $('item-task-dialog'), message = $('item-message');
  const input = $('item-key'), minInput = $('item-min'), scope = $('item-scope');
  let catalog, result, draft, tab = 'all', page = 1, order = 0, loading = false;
  // A pending local refresh must not execute the user's unsubmitted draft.
  let firstOpen = true;
  const call = async (cmd,args={}) => {
    const reply = await send({cmd,...args});
    if (!reply?.ok) throw Error(reply?.error || '后台无响应');
    return reply.data;
  };
  const pagination = createPagination({label:'道具查找分页',onPage:n=>{
    page=n;draw();
    report.scrollIntoView({block:'start'});
  }});
  $('item-pages').append(pagination);
  const saveList=cidListsButton({label:'保存不足名单',getIds:()=>result?.below.map(r=>r.id)});
  $('item-task').before(saveList);
  installScopePicker(scope,rows);
  scope.addEventListener('paste',event=>{
    const text=event.clipboardData?.getData('text/plain');
    if(!text || !/[\r\n]/.test(text))return;
    event.preventDefault();
    scope.setRangeText(text.trim().replace(/[\r\n]+/g,'、'),scope.selectionStart,scope.selectionEnd,'end');
    scope.dispatchEvent(new Event('input',{bubbles:true}));
  });
  function setIcon() {
    let id;
    try {id=resolveItem(input.value,catalog).id;} catch { /* incomplete input */ }
    $('item-icon').innerHTML=quickIds.includes(id)?quickIcon(Number(id),23):'';
    for(const button of $('item-quick').querySelectorAll('button')){
      button.setAttribute('aria-pressed',String(id===button.dataset.item));
    }
  }
  function options() {
    if (catalog) return;
    catalog = searchableItems(rows().filter(r=>r.ordinal!=null).map(r=>r.snapshot));
    scope.placeholder='全部账号  '+directorySize().toLocaleString();
    $('item-options').replaceChildren(...catalog.map(item=>new Option(
      [item.name,item.english].filter(Boolean).join(' · ') || '道具 #'+item.id, item.id)));
    if (!$('item-quick').querySelector('button')) {
      for (const id of quickIds) {
        const item = catalog.find(i=>i.id===id);
        const b = node('button');
        b.type='button';b.dataset.item=id;
        b.innerHTML=quickIcon(Number(id),18);
        b.append(item.name);
        b.onclick=()=>{
          input.value=item.name;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          $('item-find-form').requestSubmit();
        };
        $('item-quick').append(b);
      }
    }
    setIcon();
  }
  const currentRows = () => {
    const list = result[tab];
    if(!order) return list;
    return [...list].sort((a,b)=>{
      if(a.count===null||b.count===null)return Number(a.count===null)-Number(b.count===null);
      return order*(a.count-b.count);
    });
  };
  function draw() {
    if (!result) return;
    const current = currentRows();
    const pages = Math.max(1,Math.ceil(current.length/pageSize));
    page = Math.min(page,pages);
    for (const button of $('item-buckets').children) {
      const key = button.dataset.bucket;
      button.replaceChildren(labels[key]+' ',node('span','',result[key].length.toLocaleString()));
      button.setAttribute('aria-pressed',String(key === tab));
    }
    pagination.update({page,pages,total:current.length});
    pagination.hidden = pages === 1;
    $('item-pages').hidden = pages === 1;
    $('item-copy').disabled = !current.length;
    $('item-copy').title = '复制当前筛选的全部 '+current.length+' 个登录账号，包括其他页。缺少登录名时使用 CID。';
    $('item-task').disabled = saveList.disabled = !result.below.length;
    $('item-recapture').hidden = tab!=='unknown' || !result.unknown.length;
    $('item-report-title').textContent = (result.item.name || '道具')+' #'+result.item.id+' · 每号至少 '+result.min+' 个 · '+labels[tab]+' '+current.length.toLocaleString()+' 个账号';
    $('item-rows').replaceChildren(...current.slice((page-1)*pageSize,page*pageSize).map(row=>resultRow(row,result.min,openBag)));
    $('item-empty').hidden = !!current.length;
    $('item-empty').textContent = !result.all.length?'本次范围没有匹配的账号，请核对账号名、序号或 CID。':'当前没有「'+labels[tab]+'」的账号。';
    $('item-sort').querySelector('span').textContent = order > 0 ? '↑' : order < 0 ? '↓' : '⇅';
    $('item-count-heading').setAttribute('aria-sort',order > 0?'ascending':order < 0?'descending':'none');
    report.hidden = false;
  }
  function search(reset = false) {
    result=null;report.hidden=true;
    if(reset){tab='all';page=1;order=0;}
    try {
      options();
      const min=minInput.valueAsNumber, item=resolveItem(input.value,catalog);
      if (!Number.isSafeInteger(min) || min<0) throw Error('最低数量必须是零或正整数。');
      if (!directorySize()) throw Error('当前账号目录为空或尚未载入，请登录后更新显示。');
      const matches=warehouseAccountMatcher(scope.value,directorySize());
      const buckets={item,min,all:[],below:[],met:[],unknown:[]};
      for (const row of rows()) {
        if (row.ordinal == null || matches && !matches(row)) continue;
        buckets.all.push({...row,count:heldCount(row.snapshot,item.id)});
      }
      buckets.all.sort((a,b)=>a.ordinal-b.ordinal);
      for (const row of buckets.all) buckets[row.count==null?'unknown':row.count<min?'below':'met'].push(row);
      result=buckets;message.textContent='';
      draw();
    } catch(e) { message.textContent=e.message; }
  }
  $('item-find-form').onsubmit=e=>{e.preventDefault();firstOpen=false;search(true);};
  $('item-find-form').oninput=e=>{
    firstOpen=false;
    if(e.target===input)setIcon();
    result=null;report.hidden=true;message.textContent='条件已更改，点击「查找道具」查看结果。';
  };
  for(const [name,direction] of [['decrease',-1],['increase',1]]){
    $('item-'+name).onclick=()=>{
      if(direction>0) minInput.stepUp(); else minInput.stepDown();
      minInput.dispatchEvent(new Event('input',{bubbles:true}));
    };
  }
  $('item-buckets').onclick=e=>{
    const key=e.target.closest('button')?.dataset.bucket;
    if(key){tab=key;page=1;message.textContent='';draw();}
  };
  $('item-sort').onclick=()=>{order=order===0?-1:order===-1?1:0;page=1;draw();};
  $('item-recapture').onclick=()=>{
    if(result?.unknown.length)prepareCapture(result.unknown.map(r=>r.id));
  };
  $('item-copy').onclick=async()=>{
    if(!result)return;
    const list=currentRows();
    const accounts=list.map(row=>row.username||row.snapshot?.gameAccount||'CID:'+row.id).join('\n');
    try {
      await navigator.clipboard.writeText(accounts);
      message.textContent='已复制 '+list.length.toLocaleString()+' 个账号，包含本次筛选的所有页。';
    }catch{
      $('item-copy-text').value=accounts;
      $('item-copy-fallback').showModal();
      $('item-copy-text').select();
    }
  };
  const type=$('item-task-type'), preset=$('item-task-preset'), start=$('item-task-start');
  type.replaceChildren(new Option('选择任务',''),...TASK_TYPES.map(t=>new Option(TASK_LABELS[t] || t,t)));
  type.onchange=()=>{
    preset.replaceChildren(new Option('按号分配 / 服务端配置',''),
      ...(draft?.presets || []).filter(p=>p.taskType===type.value).map(p=>new Option(p.display,p.key)));
    start.disabled = !draft?.ids?.length || !type.value;
  };
  $('item-task-cancel').onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(loading)e.preventDefault();};
  $('item-task').onclick=async()=>{
    if (!result?.below.length || dialog.open) return;
    const source=result, token={};draft=token;
    type.value='';preset.replaceChildren();start.disabled=true;
    const review=$('item-task-review');
    review.hidden=true;$('item-task-ids').value='';
    $('item-task-summary').textContent='正在核对可运行账号…';$('item-task-error').textContent='';
    dialog.showModal();
    try {
      const [directory,all,pages]=await Promise.all([
        call('rosterAccountSelection'),call('listPresets'),call('listPresetPages')
      ]);
      if (!dialog.open || draft!==token) return;
      const available=availableForTask(directory);
      const selected=source.below.filter(r=>r.username && available.get(r.id)===r.username &&
        !r.snapshot?.banned && !r.snapshot?.suspended);
      const presets=[...all.map(p=>({...p,pageId:'',display:p.name})),
        ...pages.flatMap(pg=>pg.presets.map(p=>({...p,pageId:pg.id,display:pg.name+' / '+p.name})))];
      draft={item:source.item,min:source.min,ids:selected.map(r=>Number(r.id)),usernames:new Map(selected.map(r=>[r.id,r.username])),
        presets:presets.map((p,i)=>({...p,key:String(i+1)}))};
      $('item-task-ids').value=selected.map(r=>'#'+r.ordinal+' '+(r.label||r.username||'')+' · CID '+r.id).join('\n');
      review.hidden=!selected.length;
      type.onchange();
      $('item-task-summary').textContent=(source.item.name||'道具')+' #'+source.item.id+' 少于 '+source.min+' 个。'+
        '不足 '+source.below.length+' 个号，本次可运行 '+selected.length+' 个，跳过保留、锁定、异常或身份变化的账号 '+(source.below.length-selected.length)+' 个。';
    } catch(e) {if(dialog.open && draft===token)$('item-task-summary').textContent=e.message;}
  };
  $('item-task-form').onsubmit=async e=>{
    e.preventDefault();
    if (loading || !draft?.ids?.length || !type.value) return;
    const {ids,item,min,presets}=draft, task=type.value, chosen=presets.find(p=>p.key===preset.value);
    const minutes=$('item-task-minutes').valueAsNumber;
    if (!Number.isInteger(minutes) || minutes<1 || minutes>1440) return;
    loading=true;for(const field of $('item-task-form').elements)field.disabled=true;
    $('item-task-error').textContent='正在核对仓库记录…';
    try {
      const [inventory,directory]=await Promise.all([getAccounts(),call('rosterAccountSelection')]);
      const available=availableForTask(directory);
      const changed=ids.find(id=>available.get(String(id))!==draft.usernames.get(String(id)));
      if(changed!=null){
        draft=null;
        throw Error('CID '+changed+' 的登录账号或可运行状态已变化。请取消并更新显示后重新查找。');
      }
      const latest=new Map(inventory.map(a=>[String(a.credentialId),a]));
      if (ids.some(id=>{const a=latest.get(String(id)),n=heldCount(a,item.id);return a?.banned || a?.suspended || n==null || n>=min;})) {
        draft=null;result=null;report.hidden=true;
        message.textContent='不足名单已变化，请更新显示并重新查找。';
        throw Error('有账号已达标、数量待确认或状态异常。请取消并更新显示后重新查找。');
      }
      const cfg={poolIds:ids,strictPoolIds:true,taskTypes:[task],autoBatchSize:true,
        tether:false,onboardEnabled:false,specialResearchEnabled:false,stampAuto:false,loops:1,earlyExit:true,battleFinish:{mode:'timer'},soakMs:minutes*60000,
        configSource:chosen?'preset':'server',presetIds:chosen?{[task]:chosen.id}:{},presetPageId:chosen?.pageId || ''};
      $('item-task-error').textContent='正在启动轮换…';
      const run=await call('startFleet',{cfg});
      dialog.close();message.textContent=(run?.queuedRestart?'已排队，收队后启动':'已启动')+' · '+TASK_LABELS[task]+' · 提交 '+ids.length+' 个不足账号，可在运行中心查看。';
    } catch(err) { $('item-task-error').textContent=err.message; }
    finally {
      loading=false;for(const field of $('item-task-form').elements)field.disabled=false;
      start.disabled=!draft?.ids?.length || !type.value;
    }
  };
  function open() {
    const changed=!catalog;
    options();
    if(firstOpen && directorySize()) { firstOpen=false; search(); }
    else if(changed && result) search();
  }
  return {
    open,
    updated(){
      catalog=null;
      if (!$('view-item-finder').hidden) open();
    }
  };
}
