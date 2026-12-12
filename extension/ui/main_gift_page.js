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
  const picker=createRotationAccountPicker({onChange:saveSettings,title:'小号范围',compact:true,load:()=>call('rosterAccountSelection')});
  picker.set({mode:'selected',selectedIds:[]});
  config.append(field('查找大号',query),field('送礼大号',sender),field('小号并发',parallel));form.append(config,node('p','小号打开这位大号送出的礼物。按设定并发执行，每笔请求错开 0.2 秒。'),picker.host);
  const find=node('input'),scopeNote=node('small'),searchLine=node('div');
  find.type='search';find.placeholder='查找小号、登录账号、游戏名或 CID';find.setAttribute('aria-label','搜索本批开礼账号');
  searchLine.className='gift-result-search';searchLine.append(find,scopeNote);
  find.oninput=()=>{page=1;render();};
  results.append(title,summary,tools,searchLine,table);
  let preview=null,job=null,editing=false,busy=false,ready=false,loading=null,filter='all',page=1;
  const act=(text,fn)=>{const b=node('button',text);b.type='button';b.className='btn ghost';b.onclick=async()=>{
    if(busy)return;busy=true;render();try{await fn();}catch(e){say(e.message);}finally{busy=false;render();}
  };return b;};
  const inspect=act('检查并预览',async()=>{
    if(!sender.value)throw Error('请选择大号');
    preview=await call('dailyGiftPreview',{scope:'small-open-from-main',id:getListId(),interactionFirst:true,mainId:Number(sender.value),
      selectedIds:picker.read().accountIds,concurrency:Number(parallel.value)});
    editing=false;page=1;filter='all';find.value='';say('');host.closest('.daily-scroll')?.scrollTo(0,0);
  });
  const start=act('开始开礼',async()=>{await call('dailyGiftStart',{token:preview.token});history.hidden=true;recent.textContent='最近 10 次';preview=null;editing=false;await refresh();});
  const edit=act('调整名单',async()=>{
    const data=preview||job;preview=null;editing=true;await load();
    if(data&&!hasDraft){query.value=String(data.senderId);senders();sender.value=String(data.senderId);parallel.value=data.concurrency;
      picker.set({mode:'selected',selectedIds:data.rows.map(r=>r.mainId)});saveSettings();}
  });
  const back=act('查看运行结果',async()=>{editing=false;});
  const stop=act('停止',async()=>{await call('dailyStop');await refresh();});
  const resume=act('继续本批',async()=>{await call('dailyGiftRecheck',{token:job.token,resume:true});await refresh();});
  const retry=act('复核并补开未成功',async()=>{await call('dailyGiftRecheck',{token:job.token,retryMissed:true});await refresh();});
  retry.className='btn primary';
  const verify=act('只复核状态',async()=>{await call('dailyGiftRecheck',{token:job.token});await refresh();});
  const battle=act('无礼物账号转对战',async()=>{const source=preview||job;await handoff(source.senderId,source.rows.filter(r=>category(r)==='empty').map(r=>r.mainId));});
  const pendingRows=source=>source.rows.filter(r=>!['skipped','interacted','identify'].includes(category(r))&&(r.mainInteracted===false||['empty','pending'].includes(category(r))));
  const pendingBattle=act('本批未互动转对战',async()=>{
    const source=preview||job,rows=pendingRows(source);
    await handoff(source.senderId,rows.map(r=>r.mainId),'pending',rows.map(r=>({cid:r.mainId,name:r.smallGameName,label:r.mainName})));
  });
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
    const visible=hits.slice(0,80);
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
  historyBar.className='gift-history-bar';historyBar.append(recent);host.prepend(historyBar,history);
  function render(){
    const data=preview||job,show=!!data&&!editing;
    const active=!!job&&(job.inFlight||job.cleanupPending||['running','verifying'].includes(job.state));
    form.hidden=show;results.hidden=!show;
    const rows=data?.rows||[],empty=rows.filter(r=>category(r)==='empty');
    inspect.hidden=show;start.hidden=!show||!preview;stop.hidden=!active;resume.hidden=!show||!!preview||active||!job||
      !(job.state==='paused'||job.state==='review'||rows.some(r=>['pending','identify'].includes(category(r))));
    verify.hidden=!show||!!preview||active||!rows.some(r=>category(r)==='unknown');battle.hidden=!show||active||!empty.length||!handoff;
    pendingBattle.hidden=!show||active||!handoff||!pendingRows(data).length;
    const missed=rows.filter(canRetryMissed).length;
    retry.hidden=!show||!!preview||active||!missed;
    retry.textContent='复核并补开未成功（'+missed+'）';
    edit.hidden=!show||active;back.hidden=show||!job;
    for(const b of bar.children)b.disabled=busy;inspect.disabled=busy||active||!ready;start.disabled=busy||active;
    if(!show)return;
    const counts={all:rows.length};for(const r of rows){const c=category(r);counts[c]=(counts[c]||0)+1;}
    title.textContent=(preview?'开礼预览':'开礼结果')+' · '+data.senderLogin;
    summary.textContent=(preview?'已检查大号好友 · 开礼并发 '+data.concurrency+' · 间隔 0.2 秒 · 已排除 '+data.skipped+' 个账号':(data.message||'')+' · 确认已开 '+rows.filter(r=>r.confirmedOpen).length+' 份');
    for(const [k,b] of Object.entries(buttons)){b.hidden=['identify','rejected'].includes(k)&&!counts[k]&&filter!==k;b.textContent=categories[k]+' '+(counts[k]||0);b.setAttribute('aria-pressed',String(filter===k));}
    const q=find.value.trim().toLowerCase();
    const list=rows.filter(r=>(filter==='all'||category(r)===filter)&&(!q||[r.mainName,r.mainUsername,r.smallGameName,r.mainId].some(v=>String(v??'').toLowerCase().includes(q))));
    const pages=Math.max(1,Math.ceil(list.length/20));page=Math.min(page,pages);
    scopeNote.textContent='显示 '+list.length+' / '+rows.length+' 个 · 筛选仅影响显示，底部操作按整批执行';
    topPager.hidden=pages<=1;topPager.update({page,pages,total:list.length});
    pager.hidden=pages<=1;pager.update({page,pages,total:list.length});table.replaceChildren();
    for(const r of list.slice((page-1)*20,page*20)){
      const line=node('div'),state=category(r),outcome=node('div');
      line.className='gift-result-line';line.dataset.state=state;
      const label=node('strong',r.state==='running'?'处理中':categories[state]);
      const detail=state==='rejected'&&r.message?.includes('同一礼物已有操作记录')?'可复核并补开':r.confirmedOpen&&r.dayDone&&!r.firstIssue?'确认已开':r.state==='running'?r.open:r.message||r.open;
      outcome.className='gift-result-reason';outcome.append(label);
      if(detail&&detail!==label.textContent&&detail!=='大号已确认今日互动')outcome.append(node('span',detail));
      line.append(node('strong',r.mainName),node('span',r.mainUsername),outcome);table.append(line);
    }
    if(!list.length)table.append(node('p','没有此状态的账号。'));
  }
  render();
  return {host,bar,open:async()=>{if(!job||editing)await load();render();},update:v=>{job=v?.interactionFirst?v:null;render();}};
}
