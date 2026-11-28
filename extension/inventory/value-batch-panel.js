import {friendCodes} from '../lib/value_actions.js';
import {createPagination} from '../ui/pagination.js';

const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
function button(text,fn){const b=node('button',text);b.type='button';b.onclick=fn;return b;}
function call(cmd,args={}) {
  return new Promise((resolve,reject)=>chrome.runtime.sendMessage({cmd,...args},r=>{
    if(chrome.runtime.lastError||!r?.ok)reject(Error(chrome.runtime.lastError?.message||r?.error||'后台未响应'));
    else resolve(r.data);
  }));
}

export function installValuePanel({list,pager,identity,onPin,onSelection,inspectSelection}) {
  const layout=node('div'), left=node('div'), toolbar=node('div'), panel=node('aside'), results=node('div');
  layout.className='vf-layout';toolbar.className='vf-bar vf-actions';panel.className='vf-inspector';panel.hidden=true;
  list.before(layout);layout.append(left,panel);const bulk=node('div');bulk.className='vf-bar vf-bulk';pager.classList.add('warehouse-result-nav');left.append(bulk,pager,list,results);
  layout.after(toolbar);
  const selected=new Set();
  let matches=[],visible=[],frozen=[],mode='',previewPage=1,job=null,timer,submitting=false,selectionChanged=true;
  const title=node('h3'),fields=node('div'),preview=node('div'),feedback=node('p'),confirm=button('',submit);
  const codes=node('textarea'),method=node('select'),limit=node('input');
  codes.rows=4;codes.placeholder='每行一个 12 位好友码';
  method.add(new Option('用满可用名额','auto'));method.add(new Option('固定并发','fixed'));
  limit.type='number';limit.min='1';limit.step='1';limit.value='54';
  const prefKey='pf-invite-concurrency-v1';
  try{const pref=JSON.parse(localStorage.getItem(prefKey));if(pref){method.value=pref.mode==='fixed'?'fixed':'auto';limit.value=pref.limit||'54';}}catch{}
  function field(text,input){const label=node('label',text);label.append(input);return label;}
  const fixed=field('同时处理账号数',limit);
  function changeWidth(){fixed.hidden=method.value!=='fixed';try{localStorage.setItem(prefKey,JSON.stringify({mode:method.value,limit:limit.value}));}catch{}draw();}
  method.onchange=limit.oninput=changeWidth;
  function concurrency(){
    if(method.value==='auto')return null;
    const n=Number(limit.value);if(!Number.isSafeInteger(n)||n<1)throw Error('固定并发请填写正整数');return n;
  }
  const close=button('关闭',()=>{panel.hidden=true;mode='';layout.classList.remove('vf-open');});
  const head=node('div');head.className='vf-inspector-head';head.append(title,close);
  confirm.className='primary';feedback.setAttribute('role','status');panel.append(head,fields,preview,feedback,confirm);
  const summary=button('看这批有什么',inspectSelection),invite=button('发好友申请',()=>open('valueInvite'));
  const count=node('strong'),pickPage=button('选本页',()=>choose(visible)),pickAll=button('',()=>choose(matches));
  const clear=button('取消全部勾选',()=>{selected.clear();changed();});
  const inspect=button('查看名单',()=>open('inspect'));
  const top=node('input');top.type='number';top.min='1';top.step='1';top.value='10';top.setAttribute('aria-label','排行前几名');
  const topPick=button('选前 N 个',()=>{if(top.value&&top.reportValidity())choose(matches.slice(0,Number(top.value)));});
  const pin=button('加入指定名单',()=>onPin([...selected],true)),unpin=button('移出指定名单',()=>onPin([...selected],false));
  const countField=field('按当前排序选前',top);
  topPick.textContent='选中';
  pickAll.className='wh-select-all';
  bulk.append(pickPage,pickAll,countField,topPick);
  const more=node('details'), moreLabel=node('summary','名单操作 ▾'), menu=node('div');
  more.className='wh-list-tools';
  menu.append(pin,unpin,invite,clear);
  more.append(moreLabel,menu);
  toolbar.append(count,summary,inspect,more);
  menu.addEventListener('click',event=>{if(event.target.closest('button'))more.open=false;});
  document.addEventListener('click',event=>{if(more.open&&!more.contains(event.target))more.open=false;});
  more.onkeydown=event=>{if(event.key==='Escape'){more.open=false;moreLabel.focus();}};
  let pinned=new Set(),viewMatches=new Set();
  function choose(rows){for(const r of rows)selected.add(r.id);changed();}
  function changed(persist=true){onSelection?.(selected,persist);selectionChanged=true;panel.hidden=true;layout.classList.remove('vf-open');mode='';sync();}
  function sync(){
    const outside=[...selected].filter(id=>!viewMatches.has(id)).length;
    count.textContent='已选 '+selected.size+' 个'+(outside?' · 当前结果外 '+outside+' 个':'');
    inspect.disabled=!selected.size;pin.disabled=![...selected].some(id=>!pinned.has(id));
    const removable=[...selected].filter(id=>pinned.has(id)).length;unpin.hidden=!removable;unpin.textContent='移出指定名单（'+removable+'）';pickAll.textContent='选全部 '+matches.length+' 个';
    topPick.disabled=pickAll.disabled=!matches.length;pickPage.disabled=!visible.length;clear.disabled=!selected.size;
    summary.disabled=!selected.size;invite.disabled=!selected.size||submitting;
    for(const c of list.querySelectorAll('input[data-cid]'))c.checked=selected.has(c.dataset.cid);
  }
  function open(kind){
    if(selectionChanged){
      frozen=[...selected].map(id=>{const row=identity(id);return {...row,id:Number(id)};});
      selectionChanged=false;
    }
    mode=kind;previewPage=1;panel.hidden=false;layout.classList.add('vf-open');feedback.textContent='';
    confirm.hidden=kind==='inspect';
    if(kind==='inspect'){
      title.textContent='已选名单 · 操作顺序';fields.replaceChildren(button('复制 CID 名单',async()=>{
        try{await navigator.clipboard.writeText(frozen.map(r=>'CID:'+r.id).join('\n'));feedback.textContent='已复制，可在账号管理的「改 LPM 名称」中粘贴';}
        catch(e){feedback.textContent='复制失败：'+e.message;}
      }));draw();return;
    }
    title.textContent='发送好友申请';
    fields.replaceChildren(field('目标好友码',codes),field('好友申请并发',method),fixed);
    changeWidth();
  }
  function draw(){
    preview.replaceChildren();confirm.disabled=true;
    if(mode==='inspect'){
      const table=node('table'),head=table.createTHead().insertRow();
      for(const label of ['顺序','轮换序号','LPM 名称 / 登录账号','CID'])head.append(node('th',label));
      const body=table.createTBody(),offset=(previewPage-1)*15;
      for(const [i,r] of frozen.slice(offset,offset+15).entries()){
        const tr=body.insertRow();for(const val of [offset+i+1,'#'+r.ordinal,(r.label||'—')+' / '+r.username,r.id])tr.insertCell().textContent=val;
      }
      preview.append(table);if(frozen.length>15)preview.prepend(createPagination({page:previewPage,pages:Math.ceil(frozen.length/15),total:frozen.length,onPage:n=>{previewPage=n;draw();}}));return;
    }
    confirm.textContent='发送好友申请';
    let values,width;
    try{values=friendCodes(codes.value);width=concurrency();feedback.textContent='';}
    catch(e){feedback.textContent=e.message;return;}
    confirm.textContent='发送 '+(frozen.length*values.length)+' 条好友申请';
    preview.append(node('h4',frozen.length+' 个发送账号 × '+values.length+' 个目标 · '+(width==null?'用满可用名额':'最多同时 '+Math.min(width,frozen.length)+' 个账号')));
    const table=node('table'),thead=table.createTHead().insertRow();
    for(const name of ['发送账号','LPM 名称'])thead.append(node('th',name));
    const body=table.createTBody();
    frozen.slice((previewPage-1)*15,previewPage*15).forEach((a,i)=>{
      const row=body.insertRow();row.insertCell().textContent='#'+a.ordinal+' · '+a.username;row.insertCell().textContent=a.label;
    });
    preview.append(table);
    if(frozen.length>15)preview.prepend(createPagination({page:previewPage,pages:Math.ceil(frozen.length/15),total:frozen.length,label:'预览分页',onPage:p=>{previewPage=p;draw();}}));
    confirm.disabled=!values||submitting||['running','waiting','paused'].includes(job?.state);
  }
  codes.oninput=()=>{previewPage=1;draw();};
  async function submit(){
    if(confirm.disabled||submitting)return;
    submitting=true;confirm.disabled=true;sync();
    try{
      const args={rows:frozen.map(({id})=>({id})),codes:friendCodes(codes.value).join('\n'),concurrency:concurrency()};
      job=await call('startValueAction',{kind:mode,...args});
      panel.hidden=true;layout.classList.remove('vf-open');mode='';await poll(job.id);
    }catch(e){feedback.textContent=e.message;}
    finally{submitting=false;sync();if(mode){const message=feedback.textContent;draw();if(message)feedback.textContent=message;}}
  }
  async function poll(id){
    clearTimeout(timer);
    try{
      job=await call('valueActionStatus',{id,kind:'valueInvite'});if(!job)return;
      const active=['running','waiting','paused'].includes(job.state);
      results.replaceChildren(node('p','好友申请 · 已处理 '+job.done+'/'+job.total+' 个账号'+(job.inviteTotal!=null?' · 已确认发送 '+job.inviteConfirmed+'/'+job.inviteTotal+' 条 · 此前已发送 '+job.inviteExisting+' 条 · 结果未知 '+job.inviteUnknown+' 条':'')+' · '+job.message));
      if(job.failures.length){const details=node('details');details.append(node('summary','最近失败明细'));job.failures.forEach(s=>details.append(node('p',s)));results.append(details);}
      if(active){
        results.append(button('停止本批',async()=>{try{await call('stopJob',{jobId:job.id});}catch(e){results.append(node('p',e.message));}}));
        timer=setTimeout(()=>poll(job.id),1500);
      }
      if(!active && mode)draw();
    }catch(e){results.replaceChildren(node('p',e.message),button('刷新进度',()=>poll(id)));}
  }
  return {
    include(ids,keep){
      const previous=keep?[...selected]:[];selected.clear();
      for(const id of [...ids,...previous])selected.add(String(id));
      changed();
    },
    restoreSelection(ids,eligible){
      const available=ids.filter(id=>eligible.has(id));
      if(selected.size===available.length&&[...selected].every((id,i)=>id===available[i]))return;
      selected.clear();
      for(const id of available)selected.add(id);
      changed(false);
    },
    update(rows,slice,options={}){
      matches=rows;visible=slice;viewMatches=new Set(rows.map(r=>r.id));pinned=options.pinned??new Set();
      top.hidden=topPick.hidden=!options.ranked;sync();
    },
    checkbox(r){const c=node('input');c.type='checkbox';c.dataset.cid=r.id;c.checked=selected.has(r.id);c.setAttribute('aria-label','选择 '+identity(r.id).username);
      c.onchange=()=>{if(c.checked)selected.add(r.id);else selected.delete(r.id);changed();};return c;},
    restore:()=>poll()
  };
}
