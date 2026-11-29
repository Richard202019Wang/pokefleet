import {createRotationAccountPicker} from '../ui/rotation_account_picker.js';
import {createPagination} from '../ui/pagination.js';
import {healingKey} from '../lib/healing.js';

const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;return node;};
const states={success:'已完成',skipped:'部分完成或跳过',unknown:'回执待确认',failed:'失败',queued:'排队中',opening:'处理中',stopped:'已停止'};

export function createHealthUI({send,container}) {
  let mounted=false,visible=false,timer,working=false,reading=false,page=1,known,job,directory,lookup=[];
  const pick=key=>container.querySelector('[data-health='+key+']');
  const request=async(cmd,args={})=>{const r=await send({cmd,...args});if(!r?.ok)throw Error(r?.error||'后台未响应');return r.data;};
  function message(text){pick('message').textContent=text;}
  function accounts(){return directory??=request('healthAccounts').catch(error=>{directory=null;throw error;});}
  function btn(text,fn){const b=el('button',text,'ghost');b.type='button';b.onclick=()=>Promise.resolve().then(fn).catch(e=>message(e.message));return b;}
  async function showBag(cid,label) {
    const key=healingKey(cid), record=(await chrome.storage.local.get(key))[key];
    if(!record){message('该账号尚无检查记录');return;}
    const box=pick('bag');box.replaceChildren();
    const close=btn('关闭',()=>box.close());
    box.append(el('h3',label+' · 精灵背包'),el('p',new Date(record.at).toLocaleString()+' 检查 · '+record.reason));
    const rows=record.injured, list=el('ul'), per=40;
    const draw=p=>{
      list.replaceChildren(...rows.slice((p-1)*per,p*per).map(mon=>el('li',mon.name+' · CP '+mon.cp+' · '+mon.hp+'/'+mon.max+' HP · '+(mon.hp===0?'濒死':'受伤')+(mon.id?' · '+mon.id:' · 实例编号未知'))));
      pager.update({page:p,pages:Math.max(1,Math.ceil(rows.length/per)),total:rows.length});
    };
    const pager=createPagination({label:'精灵背包分页',onPage:draw});
    box.append(el('p','下列 HP 为检查时的数值。'),pager,list,close);draw(1);if(!box.open)box.showModal();
  }
  let picker,resultsPager,historyPager;
  function drawHistory(p=1){
    const word=pick('search').value.trim().toLowerCase();
    const rows=lookup.filter(x=>(x.label+' '+x.cid+' '+x.username).toLowerCase().includes(word));
    pick('history').replaceChildren(...rows.slice((p-1)*20,p*20).map(r=>btn(r.label+' · CID '+r.cid+' · 待恢复 '+r.count+' 只',()=>showBag(r.cid,r.label))));
    pick('historyInfo').textContent=rows.length?'':'没有匹配的检查记录';
    historyPager.update({page:p,pages:Math.max(1,Math.ceil(rows.length/20)),total:rows.length});
  }
  async function history(){
    const data=await accounts(), ids=data.credentials.map(c=>healingKey(c.id)+':summary');
    const summaries=await chrome.storage.local.get(ids);
    lookup=data.credentials.flatMap(c=>{const row=summaries[healingKey(c.id)+':summary'];return row?[{...row,cid:c.id,label:c.label||c.auth_username||String(c.id),username:c.auth_username||''}]:[];}).sort((a,b)=>b.at-a.at);
    drawHistory();
  }
  function drawRun(){
    const active=job&&['running','stopping'].includes(job.state);
    pick('start').disabled=working||active;pick('stop').hidden=!active;
    pick('stop').disabled=job?.state==='stopping';
    if(!job){pick('progress').textContent='尚未运行';return;}
    const done=Object.entries(job.counts).reduce((n,[k,v])=>n+(['queued','opening','buying'].includes(k)?0:v),0);
    pick('progress').textContent=(job.treatment?'轮换回血':'仅检查')+' · 已处理 '+done+'/'+job.total+' 个账号'+(active?' · 处理中 '+job.active:' · 已结束')+(job.scheduleError?' · '+job.scheduleError:'');
    pick('rows').replaceChildren(...job.rows.map(row=>{
      const line=el('div',null,'hp-row'),name=row.label||row.username||String(row.cid);
      line.append(el('strong',name),el('span',(states[row.state]||row.state)+(row.reason?' · '+row.reason:'')));
      if(!['opening','queued'].includes(row.state))line.append(btn('查看精灵',()=>showBag(row.cid,name)));
      return line;
    }));
    resultsPager.update({page:job.page,pages:job.pageCount,total:job.total});
  }
  async function refresh(){
    if(!visible||reading)return;
    reading=true;
    try{const requested=page,r=await request('healthStatus',{page,known});if(requested===page&&!r?.unchanged){known=r?.key;job=r;drawRun();}}
    catch(e){message(e.message);}
    finally{reading=false;clearTimeout(timer);if(visible&&job&&['running','stopping'].includes(job.state))timer=setTimeout(refresh,2000);}
  }
  async function start(){
    if(working)return;
    working=true;drawRun();
    try{
      const ids=picker.read().accountIds,concurrency=pick('parallel').value?Number(pick('parallel').value):ids.length,treatment=pick('treat').checked;
      if(!ids.length)throw Error('请先选择账号');
      if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Error('并发账号数须为正整数');
      const draft=await request('healthPreview',{ids,concurrency,treatment});
      if(treatment&&!confirm('给选中的 '+draft.accounts.length+' 个账号使用复活和治疗道具？'))return;
      await request('healthStart',{token:draft.token});pick('treat').checked=false;pick('start').textContent='开始检查';
      known=null;page=1;await refresh();message('');
    }finally{working=false;drawRun();}
  }
  function mount(){
    container.innerHTML=`<section class="panel hp-panel"><h2>轮换回血</h2><div data-health="picker"></div><div class="hp-controls"><label>并发账号数 <input type="number" min="1" step="1" data-health="parallel"></label><label><input type="checkbox" data-health="treat"> 使用治疗和复活道具</label><button type="button" data-health="start">开始检查</button><button type="button" class="ghost" hidden data-health="stop">停止并收队</button></div><p role="status" data-health="message"></p></section>
    <section class="panel hp-panel"><h3>本次运行</h3><p data-health="progress"></p><div data-health="pages"></div><div data-health="rows"></div></section>
    <section class="panel hp-panel"><h3>背包检查记录</h3><div class="hp-controls"><input type="search" aria-label="搜索检查记录" placeholder="账号、LPM 名称或 CID" data-health="search"><button class="ghost" data-health="reload">查看最近检查</button></div><p data-health="historyInfo" role="status"></p><div data-health="historyPages"></div><div data-health="history" class="hp-history"></div></section><dialog data-health="bag" class="hp-bag"></dialog>`;
    picker=createRotationAccountPicker({load:accounts,title:'选择账号',allLabel:'全部可参与账号（含在线保留号）',protectionNote:'在线保留号处理后保持在线。'});picker.set({mode:'selected',selectedIds:[]});pick('picker').append(picker.host);
    pick('parallel').placeholder='按名额';pick('treat').onchange=()=>pick('start').textContent=pick('treat').checked?'开始轮换回血':'开始检查';
    pick('start').onclick=()=>start().catch(e=>message(e.message));
    pick('stop').onclick=async()=>{try{await request('healthStop',{id:job.id});await refresh();}catch(e){message(e.message);}};
    pick('reload').onclick=()=>history().catch(e=>message(e.message));pick('search').oninput=()=>drawHistory();
    resultsPager=createPagination({label:'本次账号分页',onPage:async p=>{page=p;known=null;await refresh();}});
    historyPager=createPagination({label:'检查记录分页',onPage:drawHistory});
    pick('pages').append(resultsPager);pick('historyPages').append(historyPager);mounted=true;
  }
  return {async open(){if(visible)return;visible=true;try{if(!mounted)mount();directory=null;await picker.refresh();await Promise.all([refresh(),history()]);}catch(e){message(e.message);}},
    close(){visible=false;clearTimeout(timer);}};
}
