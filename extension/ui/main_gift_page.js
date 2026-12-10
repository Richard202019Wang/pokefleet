import {createRotationAccountPicker} from './rotation_account_picker.js';
import {createPagination} from './pagination.js';
const node=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
const categories={all:'全部',pending:'待开礼物',identify:'待认号',interacted:'已互动',empty:'无礼物',unknown:'待确认',skipped:'跳过'};
const category=r=>r.giftOutcome==='interacted'?'interacted':
  r.giftOutcome==='empty'?'empty':r.giftOutcome==='skipped'?'skipped':
  r.giftOutcome==='identify'?'identify':r.giftOutcome==='pending'?'pending':'unknown';
export function mainGiftPage({call,accounts,getListId,refresh,say,handoff}){
  const host=node('section'),bar=node('div');host.className='main-gift-page';bar.className='daily-footer-actions';
  const form=node('div'),config=node('div'),results=node('section'),tools=node('nav'),table=node('div'),summary=node('p'),title=node('h3');
  tools.className='daily-state-tabs';config.className='gift-config';
  const sender=node('select'),query=node('input'),parallel=node('input');query.type='search';query.placeholder='搜索名称或 CID';parallel.type='number';parallel.min=1;parallel.value=5;
  const field=(name,control)=>{control.setAttribute('aria-label',name);const e=node('label',name);e.className='roster-field';e.append(control);return e;};
  const picker=createRotationAccountPicker({title:'小号范围',compact:true,load:()=>call('rosterAccountSelection')});
  picker.set({mode:'selected',selectedIds:[]});
  config.append(field('查找大号',query),field('送礼大号',sender),field('小号并发',parallel));form.append(config,picker.host);
  results.append(title,summary,tools,table);
  let preview=null,job=null,editing=false,busy=false,ready=false,loading=null,filter='all',page=1;
  const act=(text,fn)=>{const b=node('button',text);b.type='button';b.className='btn ghost';b.onclick=async()=>{
    if(busy)return;busy=true;render();try{await fn();}catch(e){say(e.message);}finally{busy=false;render();}
  };return b;};
  const inspect=act('检查并预览',async()=>{
    if(!sender.value)throw Error('请选择大号');
    preview=await call('dailyGiftPreview',{scope:'small-open-from-main',id:getListId(),interactionFirst:true,mainId:Number(sender.value),
      selectedIds:picker.read().accountIds,concurrency:Number(parallel.value)});
    editing=false;page=1;filter='all';say('');
  });
  const start=act('开始开礼',async()=>{await call('dailyGiftStart',{token:preview.token});preview=null;editing=false;await refresh();});
  const edit=act('调整名单',async()=>{
    const data=preview||job;preview=null;editing=true;await load();
    if(data){query.value=String(data.senderId);senders();sender.value=String(data.senderId);parallel.value=data.concurrency;
      picker.set({mode:'selected',selectedIds:data.rows.map(r=>r.mainId)});}
  });
  const back=act('查看运行结果',async()=>{editing=false;});
  const stop=act('停止',async()=>{await call('dailyStop');await refresh();});
  const resume=act('继续本批',async()=>{await call('dailyGiftRecheck',{token:job.token,resume:true});await refresh();});
  const verify=act('只复核状态',async()=>{await call('dailyGiftRecheck',{token:job.token});await refresh();});
  const battle=act('无礼物账号转对战',async()=>{const source=preview||job;await handoff(source.senderId,source.rows.filter(r=>category(r)==='empty').map(r=>r.mainId));});
  const pendingRows=source=>source.rows.filter(r=>!['skipped','interacted','identify'].includes(category(r))&&(r.mainInteracted===false||['empty','pending'].includes(category(r))));
  const pendingBattle=act('本批未互动转对战',async()=>{
    const source=preview||job,rows=pendingRows(source);
    await handoff(source.senderId,rows.map(r=>r.mainId),'pending',rows.map(r=>({cid:r.mainId,name:r.smallGameName,label:r.mainName})));
  });
  inspect.className=start.className='btn primary';
  const buttons=Object.fromEntries(Object.entries(categories).map(([k,label])=>{const b=node('button',label);b.onclick=()=>{filter=k;page=1;render();};tools.append(b);return [k,b];}));
  const pager=createPagination({label:'开礼账号结果分页',onPage:p=>{page=p;render();}});results.append(pager);
  bar.append(inspect,start,stop,resume,verify,pendingBattle,battle,edit,back);host.append(form,results);
  function senders(){
    const old=sender.value,q=query.value.trim().toLowerCase();const hits=accounts().filter(a=>[a.id,a.label,a.auth_username,a.playerName].some(v=>String(v??'').toLowerCase().includes(q)));
    sender.replaceChildren(new Option('选择大号',''),...hits.slice(0,80).map(a=>new Option((a.label||a.auth_username)+' · '+a.id,a.id)));
    if([...sender.options].some(o=>o.value===old))sender.value=old;else if(hits.length===1)sender.selectedIndex=1;
  }
  query.oninput=senders;
  async function load(){
    senders();if(ready)return;
    if(!loading)loading=picker.refresh().then(()=>{ready=true;}).finally(()=>{loading=null;});await loading;
  }
  function render(){
    const data=preview||job,show=!!data&&!editing;
    const active=!!job&&(job.inFlight||job.cleanupPending||['running','verifying'].includes(job.state));
    form.hidden=show;results.hidden=!show;
    const rows=data?.rows||[],empty=rows.filter(r=>category(r)==='empty');
    inspect.hidden=show;start.hidden=!show||!preview;stop.hidden=!active;resume.hidden=!show||!!preview||active||!job||
      !(job.state==='paused'||job.state==='review'||rows.some(r=>['pending','identify'].includes(category(r))||category(r)==='unknown'&&!r.giftId));
    verify.hidden=!show||!!preview||active||!rows.some(r=>category(r)==='unknown');battle.hidden=!show||active||!empty.length||!handoff;
    pendingBattle.hidden=!show||active||!handoff||!pendingRows(data).length;
    edit.hidden=!show||active;back.hidden=show||!job;
    for(const b of bar.children)b.disabled=busy;inspect.disabled=busy||active;start.disabled=busy||active;
    if(!show)return;
    const counts={all:rows.length};for(const r of rows){const c=category(r);counts[c]=(counts[c]||0)+1;}
    title.textContent=(preview?'开礼预览':'开礼结果')+' · '+data.senderLogin;
    summary.textContent=(preview?'已检查大号好友 · 并发 '+data.concurrency+' · 已排除 '+data.skipped+' 个账号':(data.message||'')+' · 确认已开 '+rows.filter(r=>r.confirmedOpen).length+' 份');
    for(const [k,b] of Object.entries(buttons)){b.hidden=k==='identify'&&!counts[k]&&filter!==k;b.textContent=categories[k]+' '+(counts[k]||0);b.setAttribute('aria-pressed',String(filter===k));}
    const list=filter==='all'?rows:rows.filter(r=>category(r)===filter),pages=Math.max(1,Math.ceil(list.length/20));page=Math.min(page,pages);
    pager.hidden=pages<=1;pager.update({page,pages,total:list.length});table.replaceChildren();
    for(const r of list.slice((page-1)*20,page*20)){const line=node('div');line.className='gift-result-line';line.append(node('strong',r.mainName),node('span',r.mainUsername),node('span',r.confirmedOpen&&r.dayDone?'确认已开，今日已互动':r.state==='running'?r.open:r.message||r.open));table.append(line);}
    if(!list.length)table.append(node('p','没有此状态的账号。'));
  }
  render();
  return {host,bar,open:async()=>{if(!job||editing)await load();render();},update:v=>{job=v?.interactionFirst?v:null;render();}};
}
