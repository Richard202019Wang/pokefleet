import {createGiftScope} from './gift_scope.js';
import {canRetryMissed} from '../lib/main_gift_queue.js';
import {createRotationAccountPicker} from './rotation_account_picker.js';
import {createPagination} from './pagination.js';
const node=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
const categories={all:'全部',pending:'待开礼物',identify:'待认号',interacted:'已互动',empty:'无礼物',unknown:'待确认',rejected:'开礼被拒',skipped:'跳过'};
const category=r=>r.giftOutcome==='interacted'?'interacted':
  r.giftOutcome==='rejected'||r.receipt==='rejected'&&r.giftOutcome==='skipped'?'rejected':
  r.giftOutcome==='empty'?'empty':r.giftOutcome==='skipped'?'skipped':
  r.giftOutcome==='identify'?'identify':r.giftOutcome==='pending'?'pending':'unknown';
let settingsWrites=Promise.resolve();
export function mainGiftPage({call,accounts,getListId,refresh,say,handoff}){
  const host=node('section'),bar=node('div');host.className='main-gift-page';bar.className='daily-footer-actions';
  const form=node('div'),config=node('div'),results=node('section'),tools=node('nav'),table=node('div'),summary=node('p'),title=node('h3');
  tools.className='daily-state-tabs';config.className='gift-config';
  const sender=node('select'),query=node('input'),parallel=node('input');query.type='search';query.placeholder='搜索名称或 CID';parallel.type='number';parallel.min=1;parallel.value=5;
  const field=(name,control)=>{control.setAttribute('aria-label',name);const e=node('label',name);e.className='roster-field';e.append(control);return e;};
  const draftKey='pokefleet_main_gift_settings_v1';
  let restored=false,hasDraft=false;
  const picker=createRotationAccountPicker({onChange:saveSettings,title:'小号范围',compact:true,giftMode:true,load:()=>call('rosterAccountSelection')});
  picker.set({mode:'selected',selectedIds:[]});
  config.append(field('查找大号',query),field('送礼大号',sender),field('小号并发',parallel));form.append(config,picker.host);
  let preview=null,job=null,editing=false,busy=false,ready=false,loading=null,filter='all',page=1;
  const selection=createGiftScope({
    changed:restart=>{if(restart)page=1;render();},
    resetFilter:()=>{filter='all';}
  });
  results.append(title,summary,tools,selection.host,table);
  picker.host.classList.add('gift-account-picker');
  const formNote=node('p','小号打开指定大号送来的礼物，每笔请求错开 0.2 秒。');
  formNote.className='gift-picker-note';
  const act=(text,fn)=>{const b=node('button',text);b.type='button';b.className='btn ghost';b.onclick=async()=>{
    if(busy)return;busy=true;render();try{await fn();}catch(e){say(e.message);}finally{busy=false;render();}
  };return b;};
  const inspect=act('检查并预览',async()=>{
    if(!sender.value)throw Error('请选择大号');
    preview=await call('dailyGiftPreview',{scope:'small-open-from-main',id:getListId(),interactionFirst:true,mainId:Number(sender.value),
      selectedIds:picker.read().accountIds,concurrency:Number(parallel.value)});
    editing=false;page=1;filter='all';selection.reset();say('');host.closest('.daily-scroll')?.scrollTo(0,0);
  });
  const start=act('开始开礼',async()=>{await call('dailyGiftStart',{token:preview.token});history.hidden=true;recent.textContent='最近 10 次';preview=null;editing=false;await refresh();});
  const edit=act('调整名单',async()=>{
    const data=preview||job;preview=null;editing=true;await load();
    if(data&&!hasDraft){query.value=String(data.senderId);senders();sender.value=String(data.senderId);parallel.value=data.concurrency;
      picker.set({mode:'selected',selectedIds:data.rows.map(r=>r.mainId)});saveSettings();}
  });
  const back=act('查看运行结果',async()=>{editing=false;});
  const stop=act('停止',async()=>{await call('dailyStop');await refresh();});
  async function recheck(options={},rows){
    await call('dailyGiftRecheck',{token:job.token,...options,...selection.args(rows)});
    await refresh();
  }
  const resume=act('继续本批',()=>recheck({resume:true}));
  const retry=act('复核并补开未成功',()=>recheck({retryMissed:true}));
  retry.className='btn primary';
  const verify=act('只复核状态',()=>recheck());
  const pending=r=>!r.dayDone&&!r.confirmedOpen&&r.mainInteracted!==true&&
    !['skipped','interacted','identify'].includes(category(r))&&
    (r.mainInteracted===false||['empty','pending'].includes(category(r)));
  async function transfer(emptyOnly){
    const source=preview||job;
    const rows=selection.scope().filter(r=>pending(r)&&(!emptyOnly||category(r)==='empty'));
    if(!rows.length)throw Error('当前范围没有可转对战的未互动小号');
    await handoff(source.senderId,rows.map(r=>r.mainId),emptyOnly?'empty':'pending',
      rows.map(r=>({cid:r.mainId,name:r.smallGameName,label:r.mainName})));
  }
  const battle=act('无礼物账号转对战',()=>transfer(true));
  const pendingBattle=act('本批未互动转对战',()=>transfer(false));
  inspect.className=start.className='btn primary';
  const buttons=Object.fromEntries(Object.entries(categories).map(([k,label])=>{const b=node('button',label);b.onclick=()=>{filter=k;page=1;render();};tools.append(b);return [k,b];}));
  const changePage=p=>{page=p;render();tools.scrollIntoView?.({block:'start'});};
  const pager=createPagination({label:'开礼账号结果分页',onPage:changePage});
  const topPager=createPagination({label:'开礼账号结果顶部分页',onPage:changePage});
  table.before(topPager);results.append(pager);
  bar.append(inspect,start,stop,retry,resume,verify,pendingBattle,battle,edit,back);host.append(form,results);
  function senders(old=sender.value){
    const q=query.value.trim().toLowerCase();
    const hits=accounts().filter(a=>[a.id,a.label,a.auth_username,a.playerName].some(v=>String(v??'').toLowerCase().includes(q)));
    // Keep an exact label/username available even when a short name
    // is also a prefix of hundreds of accounts.
    const exact=q?hits.filter(a=>[a.id,a.label,a.auth_username,a.playerName].some(v=>String(v??'').toLowerCase()===q)):[];
    const visible=[...new Set([...exact,...hits.slice(0,80)])];
    const selected=hits.find(a=>String(a.id)===old);
    if(selected&&!visible.includes(selected))visible.unshift(selected);
    sender.replaceChildren(new Option('选择大号',''),...visible.map(a=>new Option((a.label||a.auth_username)+' · '+a.id,a.id)));
    if(selected)sender.value=old;
    else if(hits.length===1)sender.selectedIndex=1;
  }
  function saveSettings(){
    if(!restored)return;
    const main=accounts().find(a=>String(a.id)===sender.value);
    const value={senderId:sender.value,login:main?.auth_username||'',query:query.value,parallel:parallel.value,picker:picker.settings()};
    hasDraft=true;
    settingsWrites=settingsWrites.then(()=>chrome.storage.local.set({[draftKey]:value})).catch(e=>say('开礼设置保存失败，'+e.message));
  }
  function applySettings(value){
    query.value=value.query||'';
    parallel.value=value.parallel??5;
    const id=String(value.senderId||'');
    senders(id);
    const main=accounts().find(a=>String(a.id)===id);
    if(!id||!main||sender.value!==id||value.login&&main.auth_username!==value.login){
      sender.value='';
      if(id)say('保存的大号已变化，请重新选择。');
    }
    picker.set(value.picker||{mode:'selected'});
  }
  query.oninput=()=>{senders();saveSettings();};
  sender.onchange=parallel.oninput=saveSettings;
  async function load(){
    if(ready)return;
    if(!loading)loading=(async()=>{
      form.inert=true;
      try{
        if(!restored){
          await settingsWrites;
          const saved=(await chrome.storage.local.get(draftKey))[draftKey];
          if(saved){applySettings(saved);hasDraft=true;}else senders();
          restored=true;
        }
        await picker.refresh();ready=true;render();
      }finally{form.inert=false;loading=null;}
    })();
    await loading;
  }
  const history=node('section'),historyBar=node('div');
  history.className='main-gift-history';history.hidden=true;
  const recent=act('最近 10 次',async()=>{
    if(!history.hidden){history.hidden=true;recent.textContent='最近 10 次';return;}
    const records=await call('dailyGiftHistory');
    history.replaceChildren();
    for(const record of records){
      const card=node('article'),head=node('div'),list=node('div');
      const rows=record.rows;
      const state=({running:'运行中',paused:'暂停',done:'完成',review:'待复核'})[record.state]||record.state;
      head.append(node('strong',record.senderLogin),node('span',new Date(record.startedAt).toLocaleString()+' · '+state));
      const counts=node('p','小号 '+rows.length+' · 并发 '+record.concurrency+' · 已开 '+rows.filter(r=>r.confirmedOpen).length+' · 已互动 '+rows.filter(r=>r.dayDone||category(r)==='interacted').length+' · 无礼物 '+rows.filter(r=>category(r)==='empty').length);
      const details=node('button','查看明细');details.type='button';details.className='btn ghost';
      list.hidden=true;
      function showPage(index){
        list.replaceChildren();
        for(const row of rows.slice(index*20,index*20+20)){
          const line=node('div');line.className='gift-result-line';
          if(row.mainId)line.dataset.pfCid=String(row.mainId);
          line.append(node('strong',row.mainName),node('span',row.mainUsername),node('span',row.message||categories[category(row)]));list.append(line);
        }
        if(rows.length>20){
          const nav=createPagination({label:'历史开礼明细',onPage:n=>showPage(n-1)});
          nav.update({page:index+1,pages:Math.ceil(rows.length/20),total:rows.length});list.prepend(nav);
        }
      }
      details.onclick=()=>{list.hidden=!list.hidden;details.textContent=list.hidden?'查看明细':'收起明细';if(!list.hidden)showPage(0);};
      card.append(head,counts,details,list);history.append(card);
    }
    if(!records.length)history.append(node('p','还没有启动过指定大号开礼。'));
    history.hidden=false;recent.textContent='关闭记录';
  });
  historyBar.className='gift-history-bar';historyBar.append(formNote,recent);host.prepend(historyBar,history);
  function render(){
    const data=preview||job,show=!!data&&!editing;
    const active=!!job&&(job.inFlight||job.cleanupPending||['running','verifying'].includes(job.state));
    formNote.hidden=show;form.hidden=show;results.hidden=!show;
    const rows=data?.rows||[];
    const {list,targets,mode}=selection.update(data||{rows:[]},rows.filter(r=>filter==='all'||category(r)===filter),filter!=='all',active||busy);
    const canRecover=show&&!preview&&!active;
    const waiting=targets.filter(r=>['pending','identify'].includes(category(r)));
    const empty=targets.filter(r=>pending(r)&&category(r)==='empty').length;
    const toBattle=targets.filter(pending).length;
    const missed=targets.filter(canRetryMissed).length;
    inspect.hidden=show;start.hidden=!show||!preview;stop.hidden=!active;
    start.textContent='开始整批开礼（'+rows.length+'）';
    resume.hidden=!canRecover||!targets.length||(!waiting.length&&!['paused','review'].includes(job?.state));
    resume.textContent=mode==='整批'?'继续本批':'继续'+mode+'范围';
    verify.hidden=!canRecover||!targets.length;
    verify.textContent=mode+'只复核（'+targets.length+'）';
    battle.hidden=!show||active||!empty||!handoff||empty===toBattle;
    pendingBattle.hidden=!show||active||!handoff||!toBattle;
    pendingBattle.textContent=mode+'未互动转对战（'+toBattle+'）';
    battle.textContent=mode+'无礼物转对战（'+empty+'）';
    retry.hidden=!canRecover||!missed;
    retry.textContent=mode+'复核并补开未成功（'+missed+'）';
    edit.hidden=!show||active;back.hidden=show||!job;
    for(const b of bar.children)b.disabled=busy;inspect.disabled=busy||active||!ready;start.disabled=busy||active;
    if(!show)return;
    const counts={all:rows.length};for(const r of rows){const c=category(r);counts[c]=(counts[c]||0)+1;}
    title.textContent=(preview?'开礼预览':'开礼结果')+' · '+data.senderLogin;
    summary.textContent=(preview?'已检查大号好友 · 开礼并发 '+data.concurrency+' · 间隔 0.2 秒 · 已排除 '+data.skipped+' 个账号 · 首次开礼按整批执行':(data.message||'')+' · 确认已开 '+rows.filter(r=>r.confirmedOpen).length+' 份');
    for(const [k,b] of Object.entries(buttons)){b.hidden=['identify','rejected'].includes(k)&&!counts[k]&&filter!==k;b.textContent=categories[k]+' '+(counts[k]||0);b.setAttribute('aria-pressed',String(filter===k));}
    const pages=Math.max(1,Math.ceil(list.length/20));page=Math.min(page,pages);
    topPager.hidden=pages<=1;topPager.update({page,pages,total:list.length});
    pager.hidden=pages<=1;pager.update({page,pages,total:list.length});table.replaceChildren();
    for(const r of list.slice((page-1)*20,page*20)){
      const line=node('div'),state=category(r),outcome=node('div');
      line.className='gift-result-line gift-scoped-row';line.dataset.state=state;
      if(r.mainId)line.dataset.pfCid=String(r.mainId);
      const label=node('strong',r.state==='running'?'处理中':categories[state]);
      const detail=state==='rejected'&&r.message?.includes('同一礼物已有操作记录')?'可复核并补开':r.confirmedOpen&&r.dayDone&&!r.firstIssue?'确认已开':r.state==='running'?r.open:r.message||r.open;
      outcome.className='gift-result-reason';outcome.append(label);
      if(detail&&detail!==label.textContent&&detail!=='大号已确认今日互动')outcome.append(node('span',detail));
      const name=node('div'),actions=node('div'),check=selection.checkbox(r,r.mainName||r.mainUsername,active||busy);
      name.className='gift-result-name';actions.className='gift-row-actions';
      name.append(node('strong',r.mainName),node('small',r.mainUsername));
      if(r.smallGameName&&r.smallGameName!==r.mainName)name.append(node('small',r.smallGameName));
      if(canRecover&&r.mainId){
        const read=act('只复核',()=>recheck({},[r]));
        read.disabled=busy;actions.append(read);
        if(canRetryMissed(r)){
          const open=act('复核并补开',()=>recheck({retryMissed:true},[r]));
          open.disabled=busy;actions.append(open);
        }
      }
      line.append(check,name,outcome,actions);table.append(line);
    }
    if(!list.length)table.append(node('p','没有此状态的账号。'));
  }
  render();
  return {host,bar,open:async()=>{if(!job||editing)await load();render();},setFilter:value=>{filter=Object.hasOwn(categories,value)?value:'all';page=1;selection.reset();render();},
    update:v=>{const next=v?.interactionFirst?v:null;
      if(!preview&&job?.token!==next?.token){page=1;filter='all';}
      job=next;render();}};
}
