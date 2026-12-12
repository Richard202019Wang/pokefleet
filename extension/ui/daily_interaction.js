import {createGiftScope} from './gift_scope.js';
import {mainGiftPage} from './main_gift_page.js';
import {giftCategory,giftLabels,mainGiftRejected,mainGiftUncertain,mainGiftRetryable,mainGiftNeedsCheck} from '../lib/daily_target_gifts.js';
import {accountSearchKey} from '../lib/account_search.js';
import {friendshipGroup,compareFriendship} from '../lib/friendship_levels.js';
import {createDailyGiftMonitor} from './daily_gift_monitor.js';
import {createRotationAccountPicker} from './rotation_account_picker.js';
import {dailyFriendVisible,dailyPlainNames,dailyFriendshipTable,dailyFriendshipText} from '../lib/daily_export.js';
import {nameIssue} from '../lib/daily_name_reader.js';
import {matchDailyIdentity,dailyMatchDiagnosis} from '../lib/daily_identity.js';
import {dailyLuckyRows} from '../lib/daily_interaction.js';
import {createPagination} from './pagination.js';
const node=(tag,text,cls='')=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;n.className=cls;return n;};
const field=(label,control)=>{control.setAttribute('aria-label',label);const n=node('label',null,'roster-field');n.append(node('span',label),control);return n;};
const input=(value='',type='text')=>{const n=node('input');n.type=type;n.value=value;return n;};
const select=options=>{const n=node('select');for(const [v,t]of options)n.append(new Option(t,v));return n;};
const time=t=>t?new Date(t).toLocaleString():'尚未读取';
async function call(cmd,args={}){const r=await chrome.runtime.sendMessage({cmd,...args});if(!r?.ok)throw Error(r?.error||'后台无响应');return r.data;}
const eligible=r=>r.interaction==='pending'&&r.match==='matched'&&!r.excluded&&!r.smallOpenExcluded&&!r.absent;
function disclosure(title,cls='daily-fold'){
 const d=node('details',null,cls);
 const summary=node('summary',title);summary.dataset.noToggleLabel='';d.append(summary);
 return d;
}
function dailyStyles(){
 if(document.getElementById('daily-workbench-style'))return;
 const link=node('link');link.id='daily-workbench-style';link.rel='stylesheet';
 link.href=new URL('./daily-workbench.css',import.meta.url).href;
 document.head.append(link);
}

export function openDailyDialog({groupId='default',onSelect=null,landing=null}={}){
 dailyStyles();
 const existing=document.querySelector('dialog.daily-workbench[open]');
 if(existing)return existing;
 const dialog=node('dialog',null,'roster-dialog daily-workbench'),host=node('div',null,'roster-center daily-layout');
 dialog.setAttribute('aria-label','每日互动');
 const header=node('header',null,'daily-titlebar'),heading=node('h2','每日互动');
 const mark=node('span',null,'daily-mark');
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS(svg.namespaceURI,'path');
 svg.setAttribute('viewBox','0 0 24 24');path.setAttribute('d','M3.5 9h17v4h-17z M5 13v8h14v-8 M12 9v12 M12 9H8a3 3 0 1 1 3-3l1 3Z M12 9h4a3 3 0 1 0-3-3l-1 3Z');svg.append(path);mark.append(svg);
 mark.setAttribute('aria-hidden','true');
 const close=node('button','关闭','btn ghost');close.type='button';close.onclick=()=>dialog.close();
 header.append(mark,heading,close);
 const modes=node('nav',null,'daily-mode-tabs');modes.setAttribute('aria-label','每日互动操作');
 const modeSmall=node('button','预设轮换开礼'),modeMain=node('button','大号补开／送礼');
 const modeTarget=node('button','小号开大号礼物'),modeTools=node('button','名单工具');
 modes.append(modeTarget,modeSmall,modeMain,modeTools);
 const scroll=node('div',null,'daily-scroll'),scope=node('section',null,'daily-scope');
 const editor=disclosure('大号范围'),smallPage=node('section'),bigPage=node('section'),footer=node('footer',null,'daily-footer');
 const smallSummary=node('strong'),mainSummary=node('strong'),footerCopy=node('div'),footerActions=node('div',null,'daily-footer-actions'),footerHint=node('small');
 footerCopy.append(smallSummary,mainSummary,footerHint);
 footer.append(footerCopy,footerActions);
 const maintenance=disclosure('名单管理与账号维护'),exports=disclosure('复制与导出'),runConfig=disclosure('轮换设置');
 let mode='target',accountById=new Map(),lastDraft='',luckyOnly=false;
 host.inert=true;host.append(header,modes,scroll,footer);dialog.append(host);document.body.append(dialog);
 const draftKey='pokefleet_daily_form_v1:'+groupId;let hydrated=false,draftWrites=Promise.resolve();
 let busy=false,all=[],accounts=[],id='',current=null,picked=new Set(),pages=new Map(),presets=[],timer,giftJob=null;
 const status=node('p','正在读取账号和已保存的名单…','roster-status');status.setAttribute('role','status');
 const say=t=>{status.textContent=t;delete status.dataset.error;};
 const button=(label,fn,{primary=false,independent=false}={})=>{const b=node('button',label,'btn '+(primary?'primary':'ghost'));b.type='button';b.onclick=async()=>{if(busy&&!independent)return;if(!independent)busy=true;b.disabled=true;try{await fn();}catch(e){status.textContent=e.message;status.dataset.error='true';}finally{if(!independent)busy=false;b.disabled=false;if(hydrated&&dialog.isConnected)updateFooter();}};return b;};
 const named=id=>{const a=accountById.get(Number(id));return a?(a.label||a.auth_username||'名称未记录')+(a.auth_username&&a.label&&a.label!==a.auth_username?'（'+a.auth_username+'）':''):null;};
 const setAccounts=rows=>{accounts=rows;accountById=new Map(rows.map(a=>[Number(a.id),a]));};
 const saved=select([['','新建每日互动名单']]),title=input('每日互动'),mains=node('textarea');mains.rows=3;mains.placeholder='填写要检查的大号账号或 LPM 名称，每行一个';
 const search=input('','search');search.placeholder='搜索账号后点选添加大号';const choices=node('div',null,'roster-source-scroll');
 const searchBox=node('div');searchBox.append(field('搜索大号',search),choices);
 const renderChoices=()=>{choices.replaceChildren();if(!search.value.trim()){choices.append(node('p','输入账号或 LPM 名称筛选。','muted'));return;}for(const a of accounts.filter(a=>accountSearchKey(`${a.label} ${a.auth_username} ${a.playerName||''}`).includes(accountSearchKey(search.value))).slice(0,30)){const option=button(named(a.id),()=>{mains.value=[...new Set([...mains.value.split('\n').filter(Boolean),a.auth_username||a.label])].join('\n');mains.dispatchEvent(new Event('input'));say('已添加大号。');});option.dataset.pfCid=String(a.id);choices.append(option);}};search.oninput=renderChoices;
 const scopeLine=node('div',null,'daily-scope-line'),lastCheck=node('small');
 scopeLine.append(field('检查名单',saved),lastCheck);
 editor.append(field('新名单名称',title),field('要检查的大号（账号 / LPM 名称）',mains),node('small','修改已保存的大号范围后，再次检查时另存一份名单。'),searchBox);
 scope.append(scopeLine,editor);
 scroll.append(scope,status,smallPage,bigPage,maintenance);

 const actions=node('div',null,'roster-actions');
 const stopRead=async()=>{await call('dailyStop');say('已请求停止读取；已有小号轮换请在运行中心停止。');};
 const stopActive=button('停止检查',stopRead,{independent:true});stopActive.hidden=true;
 async function checkOperation(task){
  stopActive.hidden=false;
  try{return await task();}finally{stopActive.hidden=true;}
 }
 const scan=button('检查今日互动',async()=>{const names=mains.value.split(/[\n,，、;；]+/).map(x=>x.trim()).filter(Boolean);say('正在读取大号好友状态；离线且非保留的大号会临时上线，完成后下线。');const result=await checkOperation(()=>call('dailyScan',id?{id}:{mainNames:names,name:title.value}));if(!dialog.isConnected)return;id=result.id;await refresh();editor.open=false;say(result.message);},{primary:true});scopeLine.append(scan,stopActive);actions.append(button('停止读取／清理读取会话',stopRead,{independent:true}),button('刷新账号对应关系',async()=>{if(!id)throw Error('请先选择已保存名单');say('正在重新匹配游戏名字与 LPM 账号…');const result=await call('dailyRematch',{id});setAccounts((await call('dailyAccounts')).credentials);await refresh();say(result.message);}),button('刷新已保存结果',()=>refresh()),button('删除此名单',()=>{
  if(!id||!current)throw Error('请选择名单');
  const removeId=id,d=node('dialog',null,'roster-dialog'),body=node('div',null,'roster-center'),error=node('p');
  body.append(node('h2','删除每日互动名单'),node('p','将删除「'+current.name+'」及其互动结果，无法恢复。'),
   button('取消',()=>d.close()),button('确认删除',async()=>{
    try{
     await call('dailyRemove',{id:removeId});
     if(id===removeId){saved.value='';saved.onchange();}
     d.close();await refresh();say('名单已删除。');
    }catch(e){error.textContent=e.message;}
   }),error);
  d.append(body);document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 }));maintenance.append(actions);
 const clearAll=button('清空全部已结束记录',async()=>{
  const d=node('dialog',null,'roster-dialog'),body=node('div',null,'roster-center'),message=node('p');
  body.append(node('h2','清空每日互动记录'),node('p',`当前保存 ${all.length} 份名单。将删除已结束名单，并清除当前未运行的开送礼物任务及日志。暂停的开礼任务清除后无法继续。`),node('p','正在使用或等待轮换复核的名单、补名暂停中的名单、账号对应关系、排除名单和预设会保留。小号开大号礼物保留最近 10 次历史。已确认成功或失败的防重记录保留 14 天，未确认的继续保留。'));
  body.append(button('确认清空已结束记录',async()=>{try{const r=await call('dailyClearFinished');await refresh();if(!current){id='';saved.value='';mains.value='';picked.clear();render();}d.close();say(`已清空 ${r.removed} 份名单${r.giftsCleared?'及大号礼物记录':''}；保留 ${r.retained} 份未结束名单。`);}catch(e){message.textContent=e.message;}}),button('取消',()=>d.close()),message);d.append(body);document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 });actions.append(clearAll);
 async function recheckGifts(token,retryMissed=false,scope={}){
  await call('dailyGiftRecheck',{token,retryMissed,...scope});await refresh();
 }
 const giftMonitor=createDailyGiftMonitor({recheck:recheckGifts,stop:async()=>{await call('dailyStop');await refresh();}});bigPage.append(giftMonitor.host);
 const exclusionsPanel=node('details'),exclusionsInfo=node('p');exclusionsPanel.id='daily-small-exclusions';
 const exclusionsPicker=createRotationAccountPicker({title:'选择不自动上线开礼物的账号',load:async()=>({credentials:accounts,protectedIds:[],saved:{}})});
 exclusionsPicker.set({mode:'selected',selectedIds:[]});let exclusionsReady=false;
 const showExclusions=ids=>{exclusionsInfo.textContent=ids.length?'已保存 '+ids.length+' 个：'+ids.map(x=>named(x)||'已移除账号').join('、'):'尚未排除任何账号';};
 exclusionsPanel.append(node('summary','小号开礼物排除名单'),node('p','对当前 LPM 空间的所有每日互动名单生效。排除账号仍显示未互动，小号轮换不会上线这些号；大号补开／送礼物仍可处理这些好友。','muted'),exclusionsInfo,exclusionsPicker.host,button('保存排除名单',async()=>{
  const settings=exclusionsPicker.settings(),ids=settings.mode==='selected'&&!settings.selectedIds.length?[]:exclusionsPicker.read().accountIds;
  const saved=await call('dailySetSmallExclusions',{accountIds:ids});showExclusions(saved);await refresh();say('排除名单已保存，大号补开送礼物不受影响。');
 }),button('清空排除名单',async()=>{await call('dailySetSmallExclusions',{accountIds:[]});exclusionsPicker.set({mode:'selected',selectedIds:[]});showExclusions([]);await refresh();}));maintenance.append(exclusionsPanel);
 exclusionsPanel.ontoggle=async()=>{if(exclusionsPanel.open&&!exclusionsReady){try{await exclusionsPicker.refresh();exclusionsReady=true;}catch(e){say(e.message);}}};
 const namePanel=node('details',null,'roster-attribute'),nameSummary=node('summary','补全游戏名字与账号对应关系'),nameProgress=node('p'),nameRows=node('div'),nameMode=select([['missing','只补缺少游戏名字的账号'],['all','全部重新读取（核对改名或旧资料）']]);const nameBatch=input(20,'number');nameBatch.min=1;nameBatch.step=1;let nameJob=null,namePickerReady=false,nameJobStamp='',namePage=1;
 const namePicker=createRotationAccountPicker({title:'选择读取游戏名字的账号',load:()=>call('rosterAccountSelection'),onChange:()=>saveDraft()});
 namePanel.append(nameSummary,node('p','默认同时读取 20 个账号。一个账号读完并释放临时会话，就补下一个；慢号独立等待。大号和保留号跳过，原本在线的账号保持在线。','muted'),namePicker.host,field('名字读取方式',nameMode),field('最多同时读取的账号数',nameBatch));
 const nameActions=node('div',null,'roster-actions');
 nameActions.append(button('开始补全游戏名字',async()=>{if(!id)throw Error('请先检查大号并保存互动名单');const scope=namePicker.read();nameJob=await call('dailyNameStart',{id,accountIds:scope.accountIds,mode:nameMode.value,batchSize:Number(nameBatch.value)});await refresh();say(nameJob.message);},{primary:true}),button('停止名字读取',async()=>{await call('dailyStop');await refresh();say('已停止开新账号；已有结果保留，临时会话会完成清理。');},{independent:true}),button('继续剩余读取',async()=>{if(!nameJob)throw Error('没有可继续的名字读取任务');await call('dailyNameResume',{id:nameJob.id,batchSize:Number(nameBatch.value)});await refresh();}),button('仅重试失败账号',async()=>{if(!nameJob)throw Error('没有名字读取任务');await call('dailyNameResume',{id:nameJob.id,failedOnly:true,batchSize:Number(nameBatch.value)});await refresh();}));
 const issueFilter=select([['all','全部读取结果'],['missing','仍缺游戏名'],['timeout','读取超时'],['other','其他失败']]);
 const retryGroup=button('只重试这组',async()=>{if(!nameJob||issueFilter.value==='all')throw Error('请先选择要重试的问题组');await call('dailyNameResume',{id:nameJob.id,batchSize:Number(nameBatch.value),issue:issueFilter.value});await refresh();});
 issueFilter.onchange=()=>{namePage=1;renderNameJob();};
 const namePager=createPagination({label:'名字读取结果分页',onPage:p=>{namePage=p;renderNameJob();}});
 namePanel.append(nameActions,nameProgress,field('问题分组',issueFilter),retryGroup,namePager,nameRows);maintenance.append(namePanel);
 namePanel.ontoggle=async()=>{renderNameJob();if(!namePanel.open||namePickerReady)return;try{await namePicker.refresh();namePickerReady=true;}catch(e){say(e.message);}};
 function renderNameJob(){nameRows.replaceChildren();const q=nameJob;if(!q){nameProgress.textContent='尚未读取。缺少对应关系时，先在这里补全小号游戏名字。';namePager.hidden=true;return;}namePager.hidden=false;nameSummary.textContent='补全游戏名字与账号对应关系 · '+({running:'读取中',paused:'已暂停',review:'需处理',done:'已结束'}[q.state]||q.state);nameProgress.textContent=`共 ${q.total} 个 · 已读取 ${q.done} · 失败 ${q.failed} · 尚未读完 ${q.pending} · 跳过 ${q.skipped} · 并发上限 ${q.batchSize??20} 个 · 读取或收队中 ${q.activeBatchIds?.length??0} 个。${q.message}`;
  if(!namePanel.open)return;
  const active=new Set(q.activeBatchIds??[]),rows=issueFilter.value==='all'?q.rows:q.rows.filter(r=>nameIssue(r)===issueFilter.value);
  retryGroup.disabled=issueFilter.value==='all'||!rows.length||q.state==='running';
  const ordered=[...rows.filter(r=>active.has(r.cid)),...rows.filter(r=>!active.has(r.cid)&&r.state==='failed'),...rows.filter(r=>!active.has(r.cid)&&r.state!=='failed')],total=Math.max(1,Math.ceil(ordered.length/20));namePage=Math.min(namePage,total);
  for(const r of ordered.slice((namePage-1)*20,namePage*20)){const card=node('article',null,'roster-card');card.append(node('strong',r.label),node('p','游戏登录账号：'+r.username+' · 游戏内名字：'+(r.gameName||'未读取')),node('small',({pending:'待读取',reading:'读取中',done:'已读取',failed:'失败',skipped:'跳过'}[r.state]||r.state)+' · '+(active.has(r.cid)&&r.state==='done'&&!r.cleanupError?'等待临时会话收队':r.message||'')));nameRows.append(card);}namePager.update({page:namePage,pages:total,total:ordered.length});
 }
 const view=select([['pending','未互动'],['unknown','待检查'],['unmatched','名称未匹配／重名'],['ambiguous','重名待选账号'],['done','已互动'],['lucky','亮晶晶（Lucky）好友'],['all','全部'],['levels','好友等级（全部互动状态）']]),query=input('','search');query.placeholder='搜索游戏内名字 / 登录账号 / LPM 名称';const filters=node('div',null,'roster-actions daily-toolbar');filters.append(field('查找小号',query));const friendship=select([['all','全部等级']]),mainFilter=select([['all','全部大号']]);friendship.id='daily-friendship-level';mainFilter.id='daily-friendship-main';filters.append(field('好友等级',friendship),field('所属大号',mainFilter));const results=node('div',null,'daily-results');
 const resultHead=node('div',null,'daily-result-head'),stateTabs=node('div',null,'daily-state-tabs');
 resultHead.append(node('h3','好友关系'),stateTabs);
 const states=[['pending','未互动'],['done','已互动'],['unmatched','待匹配']];
 const extraState=select([['','其他视图'],['ambiguous','重名待选账号'],['unknown','待检查'],['all','全部好友'],['levels','按好友等级'],['lucky','全部亮晶晶好友']]);
 extraState.setAttribute('aria-label','其他好友视图');
 extraState.onchange=()=>{view.value=extraState.value||'pending';pages.clear();render();};
 const stateButtons=new Map(states.map(([value,label])=>{
  const b=node('button',label);b.type='button';
  b.onclick=()=>{view.value=value;pages.clear();render();};stateTabs.append(b);return [value,b];
 }));
 stateTabs.append(extraState);
 const luckyToggle=node('button','✦ 仅亮晶晶');luckyToggle.type='button';
 luckyToggle.onclick=()=>{luckyOnly=!luckyOnly;pages.clear();render();};
 const source=()=>luckyOnly&&current?{...current,mains:current.mains.map(m=>({...m,rows:m.rows.filter(r=>r.isLucky===true&&!r.absent)}))}:current;
 const bigSelection=node('div',null,'daily-gift-accounts');
 const reviewBox=disclosure('检查时间与各大号状态');
 smallPage.append(resultHead,filters,results);

 const visible=r=>(!luckyOnly||r.isLucky===true&&!r.absent)&&dailyFriendVisible(r,view.value,query.value,friendship.value);
 const exportOptions=()=>({view:view.value,query:query.value,friendship:friendship.value,mainId:mainFilter.value,field:exportField.value,scope:exportScope.value,selectedIds:[...picked]});
 const download=(text,name,type='text/plain;charset=utf-8')=>{const url=URL.createObjectURL(new Blob([text],{type})),a=node('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);};
 const detailBody=node('div');
 const luckyActions=node('div',null,'roster-actions');
 filters.append(luckyToggle);
 luckyActions.append(button('复制当前 Lucky 名单',async()=>{const rows=dailyLuckyRows({...current,mains:(current?.mains||[]).filter(m=>mainFilter.value==='all'||String(m.cid)===mainFilter.value).map(m=>({...m,rows:m.rows.filter(r=>visible(r)&&dailyFriendVisible(r,'lucky',query.value,friendship.value))}))});if(!rows.length)throw Error('当前没有已确认的 Lucky 好友；旧结果需重新检查大号');const cell=v=>String(v??'').replace(/[\t\r\n]+/g,' ');await navigator.clipboard.writeText([['大号（游戏名 / LPM 名称）','大号登录账号','小号游戏名','小号登录账号','LPM 名称','匹配状态'],...rows.map(r=>[r.mainName,r.mainUsername,r.gameName,r.username,r.lpmName,r.match==='matched'?'已匹配':r.match==='ambiguous'?'重名待核对':'未匹配'])].map(row=>row.map(cell).join('\t')).join('\n'));say('已复制 '+rows.length+' 条 Lucky 好友关系，含游戏名和登录账号。');}),button('导出 Lucky 名单',()=>{if(!current)throw Error('请先检查大号');const data={name:current.name,friends:dailyLuckyRows({...current,mains:(current?.mains||[]).filter(m=>mainFilter.value==='all'||String(m.cid)===mainFilter.value).map(m=>({...m,rows:m.rows.filter(r=>visible(r)&&dailyFriendVisible(r,'lucky',query.value,friendship.value))}))})},url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),a=node('a');a.href=url;a.download='PokeFleet-Lucky好友.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);}));detailBody.append(luckyActions);
 const exportField=select([['username','小号登录账号'],['codename','小号游戏内名字']]),exportScope=select([['filtered','当前筛选全部（跨页）'],['selected','当前筛选内已勾选']]);
 const plainActions=node('div',null,'roster-actions');
 const plainResult=()=>{if(!current)throw Error('请先检查大号或选择已保存名单');const r=dailyPlainNames(source(),exportOptions());if(!r.names.length)throw Error(r.skipped?'没有可导出的已匹配登录账号，请先补全账号对应关系，或改选游戏内名字':'当前范围没有可导出的名字');return r;};
 const plainNotice=(action,r)=>say(action+' '+r.names.length+' 个'+(exportField.value==='username'?'小号登录账号':'小号游戏内名字')+'，每行一个，已去重。'+(r.skipped?'跳过 '+r.skipped+' 条未匹配或缺少名字的记录。':''));
 plainActions.append(field('复制／TXT 内容',exportField),field('复制／TXT 范围',exportScope),button('复制纯名单',async()=>{const r=plainResult();await navigator.clipboard.writeText(r.text);plainNotice('已复制',r);}),button('导出纯名单 TXT',()=>{const r=plainResult(),url=URL.createObjectURL(new Blob([r.text],{type:'text/plain;charset=utf-8'})),a=node('a');a.href=url;a.download='PokeFleet-'+(view.value==='lucky'?'亮晶晶':view.value==='pending'?'未互动':'筛选名单')+'-'+(exportField.value==='username'?'登录账号':'游戏名字')+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);plainNotice('已导出',r);}));
 const levelActions=node('div',null,'roster-actions');levelActions.append(button('复制等级关系表',async()=>{if(!current)throw Error('请先检查大号');const r=dailyFriendshipTable(source(),exportOptions());if(!r.count)throw Error('当前筛选下没有好友关系');await navigator.clipboard.writeText(r.text);say('已复制 '+r.count+' 条好友关系，含等级、所属大号及账号；未匹配好友保留游戏名。');}),button('导出等级关系表 TSV',()=>{if(!current)throw Error('请先检查大号');const r=dailyFriendshipTable(source(),exportOptions());if(!r.count)throw Error('当前筛选下没有好友关系');download('\ufeff'+r.text,'PokeFleet-好友等级关系.tsv','text/tab-separated-values;charset=utf-8');say('已导出 '+r.count+' 条好友关系，可用 Excel 打开。');}),button('按等级分组导出 TXT',()=>{if(!current)throw Error('请先检查大号');const r=dailyFriendshipText(source(),exportOptions());if(!r.count)throw Error('当前筛选没有可导出的账号／游戏名，请检查匹配结果');download(r.text,'PokeFleet-好友等级分组.txt');say('已导出 '+r.groups+' 个等级分组、'+r.count+' 个名字；同等级跨大号去重。'+(r.skipped?'跳过 '+r.skipped+' 条未匹配或无有效账号记录；可在等级关系表查看。':''));}));exports.append(levelActions);
 exports.append(plainActions,node('p','只输出小号，每行一个，无标题和其他字段；按上方互动状态、所属大号、好友等级及搜索条件导出全部页，跨大号去重。登录账号仅导出已匹配结果。','muted'));

 const use=node('div',null,'roster-actions');const selectMatching=node('button');selectMatching.type='button';selectMatching.onclick=()=>{for(const m of current?.mains??[])if(m.status==='ready'&&(mainFilter.value==='all'||String(m.cid)===mainFilter.value))for(const r of m.rows)if(visible(r)&&eligible(r))picked.add(r.cid);render();};filters.append(selectMatching);use.append(button('复制勾选账号',async()=>{if(!picked.size)throw Error('请先勾选小号');const r=dailyPlainNames(current,{view:'all',scope:'selected',selectedIds:[...picked]});if(!r.names.length)throw Error('勾选的小号没有已匹配登录账号');await navigator.clipboard.writeText(r.text);say('已复制 '+r.names.length+' 个小号登录账号，每行一个。');}),button('载入方案选号',async()=>{if(!picked.size)throw Error('请先勾选小号');const runnable=[...new Set(current.mains.flatMap(m=>m.rows.filter(r=>eligible(r)&&!r.smallOpenExcluded&&picked.has(r.cid)).map(r=>r.cid)))];if(!runnable.length)throw Error('勾选账号都已排除小号开礼物，可改用大号补开送礼物');if(onSelect)await onSelect(runnable);else document.dispatchEvent(new CustomEvent('pokefleet:roster-select',{detail:runnable}));say('已载入方案选号，请检查预设后启动；从本页启动可自动关联复核。');}));detailBody.append(button('导出互动结果',()=>{if(!current)throw Error('请先检查');const data={name:current.name,checkedAt:current.updatedAt,mains:current.mains.map(m=>({name:m.label,checkedAt:m.capturedAt,status:m.status,error:m.error,friends:m.rows.map(({cid,playerId,...r})=>r)}))};const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),a=node('a');a.href=url;a.download='PokeFleet-每日互动.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);}));exports.append(use,detailBody);
 const config=node('div',null,'roster-grid'),group=select([['default','默认组']]),preset=select([['','选择开礼物预设']]),batch=input(20,'number'),minutes=input(5,'number'),tether=input('','checkbox');batch.min=1;batch.max=100;minutes.min=0.1;minutes.max=1440;minutes.step=0.1;
 config.append(field('运行工作组',group),field('小号开礼物预设',preset),field('每批并发账号数',batch),field('每批时间上限（分钟）',minutes),field('启用车头编队（每批自动选车头）',tether));
 runConfig.append(node('p','每批账号同时保持在线执行，完成后轮换下一批。关闭车头时各号独立执行；开启时车头和跟随号使用同一份预设。同一个小号去重运行；按所选预设执行，目标好友和开礼物条件由你的预设决定。','muted'),config);
 const runActions=node('div',null,'roster-actions');runActions.append(button('刷新预设库',loadPresets),button('预览并启动互动轮换',async()=>{
  if(!id||!picked.size)throw Error('请先检查并勾选未互动小号');if(!preset.value){smallView(1);preset.focus();throw Error('请先在轮换设置中选择开礼物预设。');}const options={groupId:group.value,preset:presets[Number(preset.value)-1],batchSize:Number(batch.value),minutes:Number(minutes.value),tether:tether.checked};
  say('正在重新检查互动状态并生成预览…');const preview=await checkOperation(()=>call('dailyPreview',{id,selectedIds:[...picked],options}));await refresh();if(!dialog.isConnected)return;
  const d=node('dialog',null,'roster-dialog'),body=node('div',null,'roster-center'),message=node('p');body.append(node('h2','确认每日互动轮换'),node('p',`未互动小号 ${preview.count} 个 · 每批并发 ${preview.batchSize} 个 · 上限 ${preview.minutes} 分钟 · ${preview.tether?'启用车头编队':'独立并发'}`),node('p','小号预设：'+preview.preset.name),node('p','车头预设：'+(preview.leader?.name||'沿用小号预设')),node('p',preview.accounts.map(a=>a.label+(a.username?'（'+a.username+'）':'')).join('、')));
  const detail=node('details',null,'daily-preview-config');detail.append(node('summary','本次预设内容'),node('pre',JSON.stringify({small:preview.preset.config,leader:preview.leader?.config},null,2)));body.append(detail,node('p','开始前会再次核对，已互动的小号不会按旧名单启动。轮换结束后重新读取大号好友状态，确认互动才移出待办。','muted'));
  const start=button('确认开始轮换',async()=>{try{await call('dailyStart',{token:preview.token});d.close();await refresh();say('互动轮换已启动，可在运行中心查看或停止。');}catch(e){message.textContent=e.message;}}),back=button('返回',()=>d.close());body.append(start,back,message);d.append(body);document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 },{primary:true}));const previewSmall=runActions.lastElementChild;
 runConfig.append(runActions.firstElementChild);
 const friendList=node('section'),smallNav=node('nav',null,'daily-state-tabs');
 friendList.append(resultHead,filters,results);smallPage.append(smallNav,friendList,runConfig,exports,reviewBox);

 const smallViews=[['好友名单',friendList],['轮换设置',runConfig],['复制与导出',exports],['检查结果',reviewBox]];
 function smallView(index){
  smallViews.forEach(([,section],i)=>{section.hidden=i!==index;if(section.tagName==='DETAILS')section.open=i===index;smallNav.children[i]?.setAttribute('aria-pressed',String(i===index));});
 }
 for(const [i,[label]] of smallViews.entries()){const tab=node('button',label);tab.onclick=()=>smallView(i);smallNav.append(tab);}
 smallView(0);

 async function handoff(senderId,ids,source='empty',rows=[]){
   await chrome.storage.local.set({pokefleet_gift_battle_selection:{senderId,ids,source,rows,at:Date.now()}});
   dialog.close();const {openIndependent}=await import('/independent.js');await openIndependent();
   document.dispatchEvent(new Event('pokefleet:gift-battle'));
 }
 if(window.pfDesktop)filters.append(button('当前未互动转对战',async()=>{
   let mains=(current?.mains||[]).filter(m=>m.status==='ready'&&(mainFilter.value==='all'||String(m.cid)===mainFilter.value));
   if(mains.length>1){
     const winners=await call('sparringWinners');
     if(winners.length!==1)throw Error('请先在 LPM 开启本轮的大号 Winner。');
     mains=mains.filter(m=>m.cid===winners[0].id);
   }
   if(mains.length!==1)throw Error('请先检查这位大号的今日互动。');
   const rows=mains[0].rows.filter(r=>eligible(r)&&visible(r)&&(!luckyOnly||r.isLucky===true))
     .map(r=>({cid:r.cid,name:r.codename,label:r.label}));
   if(!rows.length)throw Error('当前筛选下没有可对战的未互动小号。');
   await handoff(mains[0].cid,rows.map(r=>r.cid),'pending',rows);
 }));
 const targetView=mainGiftPage({call,getListId:()=>id,accounts:()=>accounts,refresh,say,handoff:window.pfDesktop?handoff:null});
 const targetPage=node('section');targetPage.append(targetView.host);scroll.append(targetPage);footer.append(targetView.bar);
 const toolNav=node('nav');toolNav.className='daily-state-tabs';
 const toolSections=[['名单维护',actions],['开礼排除名单',exclusionsPanel],['补全游戏名字',namePanel]];
 maintenance.querySelector(':scope > summary')?.setAttribute('hidden','');maintenance.children[0].after(toolNav);
 for(const box of [namePanel,exclusionsPanel])box.querySelector('summary')?.setAttribute('hidden','');
 function selectTool(index){
   for(const [i,[,section]] of toolSections.entries()){
     section.hidden=i!==index;if(section.tagName==='DETAILS')section.open=i===index;
     toolNav.children[i]?.setAttribute('aria-pressed',String(i===index));
   }
 }
 toolSections.forEach(([name],i)=>{const b=node('button',name);b.onclick=()=>selectTool(i);toolNav.append(b);});selectTool(0);
 const giftPanel=node('section'),giftMains=bigSelection,giftConcurrency=input(3,'number'),giftPin=input('','checkbox'),giftState=node('p'),giftRows=node('div');giftPanel.id='daily-main-gifts';giftConcurrency.min=1;
 const giftOptions=node('div',null,'roster-grid');
 giftOptions.append(field('大号并发数量（正整数）',giftConcurrency),field('开礼物时收藏明信片',giftPin));
 giftPanel.append(node('h3','由哪些大号补礼？'),node('p','每个大号处理自己的全部未互动好友，有礼物就开，能送就送。包括未匹配到 LPM 小号和已排除小号开礼物的好友。','muted'),giftMains,giftOptions);

 let giftMainSelection=new Set(),giftListId='',giftPage=1;const giftPager=createPagination({label:'大号补礼物结果分页',onPage:p=>{giftPage=p;renderGifts();}});
 const giftActions=node('div',null,'roster-actions');giftActions.append(button('预览大号补开送礼物',async()=>{
  if(!id||!giftMainSelection.size)throw Error('请先检查互动并选择补礼物的大号');const p=await call('dailyGiftPreview',{id,mainIds:[...giftMainSelection],concurrency:Number(giftConcurrency.value),pinPostcard:giftPin.checked});if(!dialog.isConnected)return;
  const d=node('dialog',null,'roster-dialog'),body=node('div',null,'roster-center'),msg=node('p');body.append(node('h2','确认大号补开送礼物'),node('p',`所选大号 ${new Set(p.rows.map(r=>r.mainId)).size} 个 · 好友关系 ${p.rows.length} 条 · 大号并发 ${p.concurrency}`),node('p','范围为所选大号的全部未互动好友，不受上方小号勾选、搜索筛选和小号排除名单限制。运行时重新核对，已互动好友跳过；开礼物后能送也会送。'));
  const list=node('div',null,'daily-preview-list'),nav=createPagination({label:'补礼预览分页',onPage:showPreviewPage});
  function showPreviewPage(page){
    list.replaceChildren();
    for(const r of p.rows.slice((page-1)*20,page*20))list.append(node('p',r.mainName+'（'+r.mainUsername+'） → '+r.gameName+(r.username?'（'+r.username+'）':'（无 LPM 登录账号）')));
    nav.update({page,pages:Math.ceil(p.rows.length/20),total:p.rows.length});list.scrollTop=0;
  }
  nav.hidden=p.rows.length<=20;showPreviewPage(1);body.append(nav,list);
  body.append(button('确认开始大号补礼物',async()=>{try{await call('dailyGiftStart',{token:p.token});d.close();say('大号补开送礼物已启动，可关闭此页面；进度和日志显示在顶部运行区。');await refresh();giftMonitor.host.scrollIntoView({block:'start'});}catch(e){msg.textContent=e.message;}}),button('返回',()=>d.close()),msg);d.append(body);document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 },{primary:true}));const previewMain=giftActions.firstElementChild;
 bigPage.prepend(giftPanel);
 const clearSelection=button('取消勾选',()=>{if(mode==='main')giftMainSelection.clear();else picked.clear();render();});
 footerActions.append(clearSelection,previewSmall,previewMain);
const giftFilter=select([['all','全部结果'],...Object.entries(giftLabels)]);
giftFilter.setAttribute('aria-label','按开礼结果筛选');giftFilter.onchange=()=>{giftPage=1;renderGifts();};
let mainGiftFilter='all',giftToken=null;
const mainGiftTabs=node('nav',null,'daily-state-tabs');
mainGiftTabs.setAttribute('aria-label','大号开送结果筛选');
const mainFilters=[
 ['all','全部',()=>true],
 ['done','已互动',r=>r.state==='done'],
 ['pending','仍未互动',r=>r.state==='pending-result'],
 ['rejected','明确失败',mainGiftRejected],
 ['unknown','回执待核对',mainGiftUncertain]
];
for(const [key] of mainFilters){
 const tab=node('button');tab.type='button';
 tab.onclick=()=>{mainGiftFilter=key;giftPage=1;renderGifts();};
 mainGiftTabs.append(tab);
}
const mainScope=createGiftScope({
  main:true,changed:restart=>{if(restart)giftPage=1;renderGifts();},
  resetFilter:()=>{mainGiftFilter='all';}
});
const giftDetails=node('section');giftDetails.id='daily-gift-results';giftDetails.append(node('h3','逐个好友结果'),giftState,giftFilter,mainGiftTabs,mainScope.host,giftMonitor.recovery,giftPager,giftRows);giftMonitor.host.append(giftDetails);
 function renderGifts(){
  targetView.update(giftJob);
  const monitorHost=giftJob?.scope==='small-open-from-main'?targetPage:bigPage;
  if(giftMonitor.host.parentNode!==monitorHost)monitorHost.prepend(giftMonitor.host);
  giftMonitor.update(giftJob?.interactionFirst?null:giftJob);
  if(mode==='target'&&(!giftJob||giftJob.interactionFirst))return;
  if(giftListId!==id){giftListId=id;giftMainSelection=new Set();}
  const mainIds=new Set((current?.mains||[]).map(m=>m.cid));giftMainSelection=new Set([...giftMainSelection].filter(id=>mainIds.has(id)));
  giftMains.replaceChildren();for(const m of current?.mains||[]){const cb=input('','checkbox');cb.checked=giftMainSelection.has(m.cid);cb.onchange=()=>{cb.checked?giftMainSelection.add(m.cid):giftMainSelection.delete(m.cid);updateFooter();saveDraft();};const line=node('div',null,'daily-main-row');line.dataset.pfCid=String(m.cid);line.append(field((m.playerName||m.label)+(m.username?'（'+m.username+'）':''),cb),node('small',m.status==='ready'?'未互动好友 '+m.rows.filter(r=>r.interaction==='pending'&&!r.absent).length+' 位':(m.error||'尚未成功读取')));giftMains.append(line);}
  if(!current?.mains?.length)giftMains.append(node('p','选择或填写大号，检查好友后可在这里勾选。','daily-empty'));
  giftRows.replaceChildren();giftPager.hidden=true;if(!giftJob){giftState.textContent='还没有大号补礼物记录。';return;}
  giftState.textContent=giftJob.message+(giftJob.cleanupError?' · 临时会话待清理：'+giftJob.cleanupError:'');
  const targeted=giftJob.scope==='small-open-from-main';giftFilter.hidden=!targeted;
  if(giftJob.interactionFirst)return;giftPager.hidden=false;
  if(giftToken!==giftJob.token){giftPage=1;giftToken=giftJob.token;mainGiftFilter='all';giftFilter.value='all';}
  mainGiftTabs.hidden=mainScope.host.hidden=targeted;
  const active=giftJob.inFlight||giftJob.cleanupPending||['running','verifying'].includes(giftJob.state);
  let filtered=giftJob.rows;
  if(targeted){
    if(giftFilter.value!=='all')filtered=giftJob.rows.filter(r=>giftCategory(r)===giftFilter.value);
  }else{
    for(const [i,[key,label,match]] of mainFilters.entries()){
      const list=giftJob.rows.filter(match),tab=mainGiftTabs.children[i];
      tab.textContent=label+' '+list.length;
      tab.setAttribute('aria-pressed',String(mainGiftFilter===key));
      if(mainGiftFilter===key)filtered=list;
    }
    const selection=mainScope.update(giftJob,filtered,mainGiftFilter!=='all',active);
    filtered=selection.list;
    giftMonitor.setScope(selection,()=>mainScope.args());
  }
  const pages=Math.max(1,Math.ceil(filtered.length/20));giftPage=Math.min(giftPage,pages);giftPager.update({page:giftPage,pages,total:filtered.length});
  giftPager.hidden=pages<=1;if(!filtered.length)giftRows.append(node('p','没有这种结果的账号。'));
  const token=giftJob.token;
  for(const r of filtered.slice((giftPage-1)*20,giftPage*20)){
   const row=node('article',null,'gift-result-line main-receipts');
   if(r.mainId)row.dataset.pfCid=String(r.mainId);
   const label=targeted?r.mainName+'（'+r.mainUsername+'） → '+r.gameName:
     r.mainName+' → '+r.gameName+(r.username?'（'+r.username+'）':'（无 LPM 登录账号）');
   if(!targeted){
    row.classList.add('gift-scoped-row');
    row.append(mainScope.checkbox(r,label,active));
   }
   row.append(node('strong',label),node('p','开礼物：'+(targeted?giftLabels[giftCategory(r)]:r.open)+' · 送礼物：'+r.send),node('p',r.message||'等待处理'));
   if(!targeted&&!active){
    const actions=node('div',null,'gift-row-actions');
    if(mainGiftNeedsCheck(r))actions.append(button('只复核',()=>recheckGifts(token,false,mainScope.args([r]))));
    if(mainGiftRetryable(r))actions.append(button('复核并重试',()=>recheckGifts(token,true,mainScope.args([r]))));
    row.append(actions);
   }
   giftRows.append(row);
  }
 }

 function updateFooter(){
  smallSummary.hidden=mode!=='small';mainSummary.hidden=mode!=='main';
  previewSmall.hidden=mode!=='small';previewMain.hidden=mode!=='main';
  const mainMode=mode==='main',count=mainMode?giftMainSelection.size:picked.size;
  const relations=(current?.mains||[]).reduce((n,m)=>{
   if(m.status!=='ready'||mainMode&&!giftMainSelection.has(m.cid))return n;
   return n+m.rows.filter(r=>!r.absent&&r.interaction==='pending'&&(mainMode||eligible(r)&&picked.has(r.cid))).length;
  },0);
  smallSummary.textContent='已选 '+picked.size+' 个小号';mainSummary.textContent='已选 '+giftMainSelection.size+' 个大号';
  footerHint.textContent=status.dataset.error==='true'?status.textContent:count?'涉及 '+relations+' 条未互动好友关系':mainMode?'勾选要上线补礼的大号':'可逐个勾选，也可跨页选择全部匹配小号';
  previewSmall.textContent='预览小号开礼物';previewMain.textContent='预览大号补礼';
  previewSmall.disabled=busy||!picked.size;previewMain.disabled=busy||!giftMainSelection.size;clearSelection.disabled=busy||!count;
 }
 function setMode(next){
  const previous=mode;mode=next;targetPage.hidden=mode!=='target';targetView.bar.hidden=mode!=='target';
  footerCopy.hidden=footerActions.hidden=scope.hidden=!['small','main'].includes(mode);if(mode==='tools')scope.hidden=false;footer.hidden=mode==='tools';
  maintenance.hidden=mode!=='tools';maintenance.open=mode==='tools';modeTools.setAttribute('aria-pressed',String(mode==='tools'));modeTarget.setAttribute('aria-pressed',String(mode==='target'));
  if(mode==='target'&&accounts.length)void targetView.open().catch(e=>say(e.message));
  smallPage.hidden=mode!=='small';bigPage.hidden=mode!=='main';
  modeSmall.setAttribute('aria-pressed',String(mode==='small'));modeMain.setAttribute('aria-pressed',String(mode==='main'));
  scroll.scrollTop=0;if(next==='main')renderGifts();if(next==='small'&&hydrated)render();updateFooter();saveDraft();
  if(previous==='target'&&next!=='target'&&hydrated)void refresh().catch(e=>say(e.message));
 }
 modeTarget.onclick=()=>setMode('target');modeTools.onclick=()=>setMode('tools');
 modeSmall.onclick=()=>setMode('small');modeMain.onclick=()=>setMode('main');
 function renderLevelFilters(){
  const chosenMain=mainFilter.value,chosenLevel=friendship.value;
  mainFilter.replaceChildren(new Option('全部大号','all'),...(current?.mains??[]).map(m=>new Option(m.playerName||m.label,String(m.cid))));
  if(chosenMain!=='all'&&![...mainFilter.options].some(o=>o.value===chosenMain))mainFilter.append(new Option('上次所选大号（当前名单无此号）',chosenMain));
  mainFilter.value=chosenMain;
  const levelCounts=new Map();
  for(const m of current?.mains||[]){
   if(m.status!=='ready'||chosenMain!=='all'&&String(m.cid)!==chosenMain)continue;
   for(const r of m.rows){
    if(r.absent||luckyOnly&&r.isLucky!==true||!dailyFriendVisible(r,view.value,query.value))continue;
    const group=friendshipGroup(r),entry=levelCounts.get(group.key);
    if(entry)entry.count++;else levelCounts.set(group.key,{...group,count:1});
   }
  }
  const groups=[...levelCounts.values()].sort(compareFriendship);
  friendship.replaceChildren(new Option('全部等级','all'),...groups.map(g=>new Option(g.label+'（'+g.count+'）',g.key)));
  if(chosenLevel!=='all'&&![...friendship.options].some(o=>o.value===chosenLevel))friendship.append(new Option('所选等级（当前筛选 0 条）',chosenLevel));
  friendship.value=chosenLevel;
 }
 function render(){
  if(!dialog.isConnected)return;
  renderGifts();if(mode==='target'){updateFooter();return;}renderLevelFilters();
  const valid=new Set(),inFilter=new Set(),matching=[],counts={pending:0,done:0,unmatched:0};
  const mains=current?.mains||[];
  reviewBox.replaceChildren(node('summary','检查时间与各大号状态'));
  for(const m of mains){
   reviewBox.append(node('p',(m.playerName||m.label)+' · '+time(m.capturedAt)+' · '+(m.status==='ready'?'读取成功':m.error||'尚未完成读取')));
   const inMain=mainFilter.value==='all'||String(m.cid)===mainFilter.value;
   for(const r of m.rows){
    const ready=m.status==='ready',runnable=ready&&eligible(r);
    if(runnable)valid.add(r.cid);
    if(!inMain)continue;
    if(ready&&!r.absent&&(!luckyOnly||r.isLucky===true)){
     if(r.interaction==='pending')counts.pending++;
     if(r.interaction==='done')counts.done++;
     if(r.match!=='matched')counts.unmatched++;
    }
    if(!visible(r)||(!ready||r.absent)&&['levels','lucky'].includes(view.value))continue;
    matching.push({r,m,runnable});if(runnable)inFilter.add(r.cid);
   }
  }
  if(current?.message)reviewBox.append(node('p',current.message,'muted'));
  for(const run of current?.history||[])reviewBox.append(node('p',time(run.verifiedAt)+' · 复核后仍未互动 '+run.pending+' 个'+(run.readErrors?.length?' · '+run.readErrors.join('、'):'')));
  extraState.value=states.some(([value])=>value===view.value)?'':view.value;
  for(const [value,label] of states){
   const b=stateButtons.get(value);b.textContent=label+' '+counts[value];b.setAttribute('aria-pressed',String(value===view.value));
  }
  luckyToggle.setAttribute('aria-pressed',String(luckyOnly));
  picked=new Set([...picked].filter(cid=>valid.has(cid)));
  selectMatching.textContent='选中全部匹配小号（'+inFilter.size+'）';
  selectMatching.disabled=!inFilter.size||[...inFilter].every(cid=>picked.has(cid));
  title.disabled=!!id;lastCheck.textContent=current?'上次检查 '+time(current.updatedAt):'尚未检查';
  results.replaceChildren();
  const errors=mains.filter(m=>m.status!=='ready');
  if(errors.length)results.append(node('p',errors.map(m=>(m.playerName||m.label)+' · '+(m.error||'尚未完成读取')).join('；'),'daily-warning'));
  if(!matching.length){
   const empty=node('div',null,'daily-empty');
   empty.append(node('strong',current?'当前筛选没有好友关系':'尚未读取好友关系'),node('p',current?'可切换互动状态或调整筛选。':'在上方选择已保存名单，或填写大号后点击「检查今日互动」。'));
   results.append(empty);
  }else{
   if(view.value==='levels')matching.sort((a,b)=>compareFriendship(friendshipGroup(a.r),friendshipGroup(b.r)));
   const key=mainFilter.value==='all'?'@all':Number(mainFilter.value);
   const pageCount=Math.ceil(matching.length/30),page=Math.max(1,Math.min(pages.get(key)||1,pageCount));
   pages.set(key,page);
   const table=node('div',null,'daily-table');
   const head=node('div',null,'daily-row daily-table-head');
   for(const h of ['','小号','所属大号','好友等级','今日状态'])head.append(node('span',h));table.append(head);
   for(const {m,r,runnable} of matching.slice((page-1)*30,page*30)){
    const row=node('article',null,'daily-row'),check=input('','checkbox');
    check.setAttribute('aria-label','勾选 '+(r.label||r.codename));check.disabled=!runnable;check.checked=runnable&&picked.has(r.cid);
    if(r.match==='matched'&&r.cid)row.dataset.pfCid=String(r.cid);
    check.dataset.dailyCid=String(r.cid);row.classList.toggle('daily-picked',check.checked);
    check.onchange=()=>{
     if(check.checked)picked.add(r.cid);else picked.delete(r.cid);
     for(const linked of table.querySelectorAll('[data-daily-cid]'))if(!linked.disabled&&linked.dataset.dailyCid===String(r.cid)){linked.checked=check.checked;linked.parentElement.classList.toggle('daily-picked',check.checked);}
     selectMatching.disabled=!inFilter.size||[...inFilter].every(cid=>picked.has(cid));updateFooter();saveDraft();
    };
    const nick=node('div',null,'daily-nick');nick.append(node('strong',r.label||r.codename),node('small',r.username||r.codename));
    const fresh=m.status==='ready'&&!r.absent,level=node('span',fresh?friendshipGroup(r).label:'本次未确认','daily-level');
    if(fresh&&r.isLucky===true)level.append(node('b',' ✦','daily-lucky'));
    const state=r.interaction==='done'?'已互动':r.interaction==='pending'?'未互动':'待检查';
    const reason=!fresh?'本次未确认':r.match==='ambiguous'?'名称重名':r.match!=='matched'?'待匹配':r.excluded?'大号／保留号':r.smallOpenExcluded?'已排除':state;
    const more=disclosure(reason,'daily-row-more');more.querySelector('summary').append(node('small','查看明细'));more.querySelector('summary').setAttribute('aria-label',(r.codename||r.label)+' · '+reason+'，查看明细');
    more.ontoggle=()=>{
     if(!more.open||more.childElementCount>1)return;
     const why=r.match==='unmatched'?(r.reason||dailyMatchDiagnosis(r.codename,accounts).reason):r.match==='ambiguous'?'对应多个账号，请核对名称':r.excluded?'大号／保留账号，不自动执行':r.smallOpenExcluded?'已排除小号开礼物，大号仍可补礼':'账号已匹配 · '+(r.nameSource||'账号名称');
     if(fresh&&r.manualBinding)more.append(button('清除人工对应，重新匹配',async()=>{await call('dailyBindFriend',{id,playerId:r.playerId,codename:r.codename,cid:null});await refresh();}));
     if(fresh&&r.match==='ambiguous'){
       const options=matchDailyIdentity(r.codename,accounts).map(a=>[String(a.id),'CID '+a.id+' · '+a.auth_username+' · '+a.label]);
       const candidate=select([['','选择对应的小号'],...options]);
       more.append(candidate,button('确认对应账号',async()=>{if(!candidate.value)throw Error('请选择候选账号');await call('dailyBindFriend',{id,playerId:r.playerId,codename:r.codename,cid:Number(candidate.value)});await refresh();}));
     }
     const gift=r.giftFromMain===true?'大号已送礼':r.giftFromMain===false?'大号没有待开礼物':'礼物状态未读取';
     more.append(node('p','游戏名 '+r.codename+' · '+state+' · '+why+' · '+gift),node('p','Lucky '+(!fresh||r.isLucky==null?'未确认':r.isLucky?'是':'否')+' · '+level.textContent));
    };
    const mainLabel=node('span',m.playerName||m.label,'daily-main-name');
    mainLabel.dataset.pfCid=String(m.cid);
    row.append(check,nick,mainLabel,level,more);table.append(row);
   }
   results.append(table);
   if(pageCount>1){const pager=createPagination({label:'好友关系分页',onPage:p=>{pages.set(key,p);render();}});pager.update({page,pages:pageCount,total:matching.length});results.append(pager);}
   else results.append(node('small',matching.length+' 条好友关系','daily-count'));
  }
  updateFooter();queueMicrotask(saveDraft);
 }
 let pollInFlight=false,refreshSerial=0,lastLists='',lastName='',lastGift='';
 async function refresh({background=false}={}){
  const serial=++refreshSerial;
  if(background&&mode==='target'){
   const next=await call('dailyGiftStatus');
   if(!dialog.isConnected||serial!==refreshSerial||mode!=='target')return;
   const stamp=JSON.stringify(next);
   if(stamp!==lastGift){lastGift=stamp;giftJob=next;renderGifts();}
   return;
  }
  const result=await Promise.all([call('dailyLists'),call('dailyNameStatus'),call('dailyGiftStatus')]);
  if(!dialog.isConnected||serial!==refreshSerial)return;
  const [lists,names,gifts]=result;
  const listStamp=JSON.stringify(lists),nameStamp=JSON.stringify(names),giftStamp=JSON.stringify(gifts);
  const listsChanged=!background||lastLists!==listStamp,namesChanged=!background||lastName!==nameStamp,giftsChanged=!background||lastGift!==giftStamp;
  if(!listsChanged&&!namesChanged&&!giftsChanged)return;
  const stamp=names?names.id+':'+names.state+(names.state==='running'?'':':'+names.done):'';
  if(stamp&&stamp!==nameJobStamp){
   const a=await call('dailyAccounts');if(!dialog.isConnected||serial!==refreshSerial)return;
   nameJobStamp=stamp;setAccounts(a.credentials);renderChoices();
  }
  lastLists=listStamp;lastName=nameStamp;lastGift=giftStamp;
  all=lists;nameJob=names;giftJob=gifts;
  if(namesChanged)renderNameJob();
  modeMain.textContent='大号补开／送礼'+(giftJob?.scope!=='small-open-from-main'&&['running','verifying'].includes(giftJob?.state)?' · 运行中':'');
  if(listsChanged){
   saved.replaceChildren(new Option('新建每日互动名单',''),...all.map(l=>new Option(l.name+' · '+time(l.updatedAt),l.id)));
   saved.value=id;current=all.find(l=>l.id===id)||null;
   if(!current&&id){id='';picked.clear();}
   render();
  }else if(giftsChanged)renderGifts();
 }
 function schedulePoll(){
  if(!dialog.isConnected)return;
  const active=['running','verifying'].includes(giftJob?.state)||giftJob?.cleanupPending||nameJob?.state==='running'||['running','starting','verify'].includes(current?.activeRun?.state);
  timer=setTimeout(async()=>{
   if(!busy&&!pollInFlight&&!document.hidden&&dialog.open){
    pollInFlight=true;
    try{await refresh({background:true});}catch(e){status.textContent='刷新互动状态失败：'+e.message;status.dataset.error='true';}finally{pollInFlight=false;}
   }
   schedulePoll();
  },active?2000:12000);
 }
 async function loadPresets(){const [global,pages]=await Promise.all([call('listPresets'),call('listPresetPages')]);const old=presets[Number(preset.value)-1];presets=[...global.map(p=>({presetId:p.id,taskType:p.taskType,name:p.name,pageId:''})),...pages.flatMap(pg=>pg.presets.map(p=>({presetId:p.id,taskType:p.taskType,pageId:pg.id,name:pg.name+' / '+p.name})))];preset.replaceChildren(new Option('选择开礼物预设',''));presets.forEach((p,i)=>{if(p.taskType==='friend_manager')preset.append(new Option(p.name,String(i+1)));});preset.value=String(presets.findIndex(p=>p.presetId===old?.presetId&&p.pageId===old?.pageId)+1);}
 saved.onchange=()=>{mainFilter.value='all';friendship.value='all';id=saved.value;current=all.find(l=>l.id===id)||null;if(current){title.value=current.name;mains.value=current.mains.map(m=>accounts.find(a=>Number(a.id)===m.cid)?.auth_username||m.label).join('\n');}else mains.value='';pages.clear();picked.clear();editor.open=!current;render();};
 friendship.onchange=mainFilter.onchange=()=>{pages.clear();render();};
 mains.oninput=()=>{mainFilter.value='all';friendship.value='all';id='';saved.value='';current=null;picked.clear();render();};
 view.onchange=()=>{pages.clear();render();};
 let composing=false;
 query.addEventListener('compositionstart',()=>{composing=true;});
 query.addEventListener('compositionend',()=>{composing=false;pages.clear();render();});
 query.oninput=e=>{if(!composing&&!e.isComposing){pages.clear();render();}};
 function saveDraft(){if(!hydrated)return;const value={mode,giftPageMode:mode,luckyOnly,editorOpen:editor.open,maintenanceOpen:maintenance.open,runConfigOpen:runConfig.open,friendship:friendship.value,mainFilter:mainFilter.value,giftConcurrency:giftConcurrency.value,giftPin:giftPin.checked,giftMains:[...giftMainSelection],giftPanelOpen:mode==='main',nameBatch:nameBatch.value,exportField:exportField.value,exportScope:exportScope.value,namePicker:namePicker.settings(),nameMode:nameMode.value,namePanelOpen:namePanel.open,id,title:title.value,mains:mains.value,picked:[...picked],view:view.value,query:query.value,search:search.value,group:group.value,preset:presets[Number(preset.value)-1]||null,batch:batch.value,minutes:minutes.value,tether:tether.checked,pages:[...pages]};const key=JSON.stringify(value);if(key===lastDraft)return;lastDraft=key;draftWrites=draftWrites.catch(()=>{}).then(()=>chrome.storage.local.set({[draftKey]:value}));draftWrites.catch(e=>{if(key===lastDraft)lastDraft='';if(dialog.isConnected){status.textContent='设置保存失败：'+e.message;status.dataset.error='true';}});}
 dialog.addEventListener('input',saveDraft);dialog.addEventListener('change',saveDraft);
 dialog.onclose=()=>{saveDraft();clearTimeout(timer);dialog.remove();};setMode('target');dialog.showModal();
 void(async()=>{const draft=(await chrome.storage.local.get(draftKey))[draftKey];const a=await call('dailyAccounts');setAccounts(a.credentials);const excluded=await call('dailySmallExclusions');exclusionsPicker.set({mode:'selected',selectedIds:excluded});showExclusions(excluded);renderChoices();const g=await call('listFleetGroups');for(const row of Array.isArray(g)?g:g.groups??[])if(row.id!=='default')group.append(new Option(row.name,row.id));group.value=groupId;await loadPresets();id=draft?.id||'';await refresh();if(!dialog.isConnected)return;
 if(draft){for(const [control,value]of [[friendship,draft.friendship],[mainFilter,draft.mainFilter]])if(value){if(![...control.options].some(o=>o.value===value))control.append(new Option('上次选择',value));control.value=value;}giftConcurrency.value=draft.giftConcurrency??3;giftPin.checked=draft.giftPin===true;mode=['tools','small','main','target'].includes(draft.giftPageMode)?draft.giftPageMode:'target';luckyOnly=draft.luckyOnly===true;giftMainSelection=new Set(draft.giftMains??[]);giftListId=id;nameBatch.value=draft.nameBatch??'20';exportField.value=draft.exportField==='codename'?'codename':'username';exportScope.value=draft.exportScope==='selected'?'selected':'filtered';if(draft.namePicker)namePicker.set(draft.namePicker);nameMode.value=draft.nameMode||'missing';title.value=draft.title??'每日互动';mains.value=draft.mains??'';picked=new Set(draft.picked??[]);view.value=draft.view||'pending';query.value=draft.query||'';search.value=draft.search||'';group.value=draft.group||groupId;batch.value=draft.batch??'20';minutes.value=draft.minutes??'5';tether.checked=draft.tether===true;pages=new Map(draft.pages||[]);preset.value=String(presets.findIndex(p=>p.presetId===draft.preset?.presetId&&p.pageId===draft.preset?.pageId)+1);}
 else if(all.length){id=all[0].id;saved.value=id;current=all[0];title.value=current.name;mains.value=current.mains.map(m=>accounts.find(a=>Number(a.id)===m.cid)?.auth_username||m.label).join('\n');}
 editor.open=draft?.editorOpen??!current;maintenance.open=draft?.maintenanceOpen??(draft?.namePanelOpen===true);if(landing){
   if(landing.listId&&all.some(l=>l.id===landing.listId)){saved.value=landing.listId;saved.onchange();}
   mode=landing.kind==='dailyGifts'?(giftJob?.scope==='small-open-from-main'?'target':'main'):landing.kind==='dailyNames'?'tools':'small';
   if(landing.kind==='dailyNames'){maintenance.open=true;selectTool(2);namePanel.open=true;}
 }
 renderChoices();setMode(mode);render();host.inert=false;hydrated=true;saveDraft();say('');schedulePoll();
 if(landing?.kind==='dailyNames')namePanel.scrollIntoView?.({block:'center'});
 if(landing?.kind==='dailyGifts'&&landing.giftFilter&&giftJob?.interactionFirst)targetView.setFilter(landing.giftFilter);
 if(landing?.kind==='dailyGifts'&&!giftJob?.interactionFirst)giftMonitor.host.scrollIntoView?.({block:'center'});})().catch(e=>{host.inert=false;status.textContent=e.message;});
 return dialog;
}

