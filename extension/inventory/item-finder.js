import {accountSearchKey} from '../lib/account_search.js';
import {TASK_LABELS, TASK_TYPES} from '../lib/api.js';
import {createPagination} from '../ui/pagination.js';
import {cidListsButton} from '../ui/cid-lists.js';
import {searchableItems} from './items.js';
import {activeDirectory} from './value-groups.js';
import {warehouseAccountMatcher} from './warehouse-account-search.js';

const labels = {below:'不足', met:'已达标', unknown:'待确认'};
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

export function installItemFinder({rows,directorySize,getAccounts,send}) {
  const report = $('item-report'), dialog = $('item-task-dialog'), message = $('item-message');
  let catalog, result, draft, tab = 'below', page = 1, loading = false;
  const call = async (cmd,args={}) => {
    const reply = await send({cmd,...args});
    if (!reply?.ok) throw Error(reply?.error || '后台无响应');
    return reply.data;
  };
  const pagination = createPagination({label:'道具查找分页',onPage:n=>{page=n;draw();}});
  $('item-pages').append(pagination);
  const saveList=cidListsButton({label:'保存不足账号名单',getIds:()=>result?.below.map(r=>r.id)});
  $('item-report-title').after(saveList);
  $('item-find-form').append(cidListsButton({label:'使用已存账号名单',apply:ids=>{
    $('item-scope').value=ids.map(id=>'CID:'+id).join('、');
    $('item-scope').dispatchEvent(new Event('input',{bubbles:true}));
  }}));
  function options() {
    if (catalog) return;
    catalog = searchableItems(rows().filter(r=>r.ordinal!=null).map(r=>r.snapshot));
    $('item-options').replaceChildren(...catalog.map(item=>new Option(
      [item.name,item.english].filter(Boolean).join(' · ') || '道具 #'+item.id, item.id)));
  }
  function draw() {
    if (!result) return;
    const current = result[tab];
    const pages = Math.max(1,Math.ceil(current.length/pageSize));
    page = Math.min(page,pages);
    for (const button of $('item-buckets').children) {
      const key = button.dataset.bucket;
      button.textContent = labels[key]+' '+result[key].length;
      button.setAttribute('aria-pressed',String(key === tab));
    }
    pagination.update({page,pages,total:current.length});
    pagination.hidden = pages === 1;
    $('item-task').disabled = saveList.disabled = !result.below.length;
    $('item-report-title').textContent = (result.item.name || '道具')+' #'+result.item.id+' · 每号至少 '+result.min+' 个';
    $('item-rows').replaceChildren(...current.slice((page-1)*pageSize,page*pageSize).map(row=>{
      const card=document.createElement('article'), owner=document.createElement('div'), name=document.createElement('strong');
      const detail=document.createElement('small'), amount=document.createElement('span');
      name.textContent = '#'+row.ordinal+' '+(row.label || row.username || row.snapshot?.label || '');
      const at = row.snapshot?.itemsUpdatedAt ?? (row.count == null ? null : row.snapshot?.capturedAt);
      detail.textContent = 'CID '+row.id+(at>0?' · 背包记录 '+time.format(Number(at)):'');
      amount.textContent = row.count == null ? row.snapshot?.itemWarning || '尚无可确认的道具数量' :
        '持有 '+row.count+' 个'+(row.count<result.min?' · 还差 '+(result.min-row.count)+' 个':' · 已达标');
      owner.append(name,detail);card.append(owner,amount);return card;
    }));
    if (!current.length) $('item-rows').textContent = '这个范围内没有'+labels[tab]+'的账号。';
    report.hidden = false;
  }
  function search() {
    result=null;report.hidden=true;
    try {
      options();
      const min=$('item-min').valueAsNumber, item=resolveItem($('item-key').value,catalog);
      if (!Number.isSafeInteger(min) || min<0) throw Error('最低数量必须是零或正整数。');
      if (!directorySize()) throw Error('当前账号目录为空或尚未载入，请登录后更新显示。');
      const matches=warehouseAccountMatcher($('item-scope').value,directorySize());
      const buckets={item,min,below:[],met:[],unknown:[]};
      let total=0;
      for (const row of rows()) {
        if (row.ordinal == null || matches && !matches(row)) continue;
        const count=heldCount(row.snapshot,item.id);
        buckets[count==null?'unknown':count<min?'below':'met'].push({...row,count});total++;
      }
      for (const key of Object.keys(labels)) buckets[key].sort((a,b)=>a.ordinal-b.ordinal);
      result=buckets;page=1;
      message.textContent='范围内 '+total+' 个账号 · 按各号最近保存的道具背包统计';
      draw();
    } catch(e) { message.textContent=e.message; }
  }
  $('item-find-form').onsubmit=e=>{e.preventDefault();tab='below';search();};
  $('item-find-form').oninput=()=>{
    result=null;report.hidden=true;message.textContent='条件已更改，点击「查找道具」查看结果。';
  };
  $('item-buckets').onclick=e=>{if(e.target.dataset.bucket){tab=e.target.dataset.bucket;page=1;draw();}};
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
    review.open=false;review.hidden=true;$('item-task-ids').value='';
    $('item-task-summary').textContent='正在核对可运行账号…';$('item-task-error').textContent='';
    dialog.showModal();
    try {
      const [directory,all,pages]=await Promise.all([
        call('rosterAccountSelection'),call('listPresets'),call('listPresetPages')
      ]);
      if (!dialog.open || draft!==token) return;
      const available=activeDirectory(directory.credentials);
      const protectedIds=new Set(directory.protectedIds.map(String));
      const selected=source.below.filter(r=>available.has(r.id) && !protectedIds.has(r.id) &&
        !r.snapshot?.banned && !r.snapshot?.suspended);
      const presets=[...all.map(p=>({...p,pageId:'',display:p.name})),
        ...pages.flatMap(pg=>pg.presets.map(p=>({...p,pageId:pg.id,display:pg.name+' / '+p.name})))];
      draft={item:source.item,min:source.min,ids:selected.map(r=>Number(r.id)),
        presets:presets.map((p,i)=>({...p,key:String(i+1)}))};
      $('item-task-ids').value=selected.map(r=>'#'+r.ordinal+' '+(r.label||r.username||'')+' · CID '+r.id).join('\n');
      review.hidden=!selected.length;
      type.onchange();
      $('item-task-summary').textContent=(source.item.name||'道具')+' #'+source.item.id+' 少于 '+source.min+' 个。'+
        '不足 '+source.below.length+' 个号，本次可运行 '+selected.length+' 个，跳过保留、异常或已移除账号 '+(source.below.length-selected.length)+' 个。';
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
      const latest=new Map((await getAccounts()).map(a=>[String(a.credentialId),a]));
      if (ids.some(id=>{const n=heldCount(latest.get(String(id)),item.id);return n==null || n>=min;})) {
        draft=null;result=null;report.hidden=true;
        message.textContent='不足名单已变化，请更新显示并重新查找。';
        throw Error('有账号已经达标或数量待确认，请取消并更新显示后重新查找。');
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
  return {
    open(){const changed=!catalog;options();if(changed && result)search();},
    updated(){
      catalog=null;
      if ($('view-item-finder').hidden) return;
      options();if(result)search();
    }
  };
}
