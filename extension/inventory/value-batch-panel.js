import {friendCodes,numberedLabels,listedLabels} from '../lib/value_actions.js';
import {createPagination} from '../ui/pagination.js';

const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
function button(text,fn){const b=node('button',text);b.type='button';b.onclick=fn;return b;}
function call(cmd,args={}) {
  return new Promise((resolve,reject)=>chrome.runtime.sendMessage({cmd,...args},r=>{
    if(chrome.runtime.lastError||!r?.ok)reject(Error(chrome.runtime.lastError?.message||r?.error||'后台未响应'));
    else resolve(r.data);
  }));
}

export function installValuePanel({list,pager,identity,refreshDirectory,onPin}) {
  const layout=node('div'), left=node('div'), toolbar=node('div'), panel=node('aside'), results=node('div');
  layout.className='vf-layout';toolbar.className='vf-bar vf-actions';panel.className='vf-inspector';panel.hidden=true;
  list.before(layout);layout.append(left,panel);const bulk=node('div');bulk.className='vf-bar vf-bulk';left.append(bulk,list,pager,results);
  layout.after(toolbar);
  const selected=new Set();
  let matches=[],visible=[],frozen=[],mode='',previewPage=1,job=null,timer,submitting=false,selectionChanged=true;
  const title=node('h3'),fields=node('div'),preview=node('div'),feedback=node('p'),confirm=button('',submit);
  const prefix=node('input'),start=node('input'),pad=node('select'),codes=node('textarea');
  start.type='number';start.min=0;start.value=1;codes.rows=4;codes.placeholder='每行一个 12 位好友码';
  for(const [name,val] of [['1、2、3',1],['01、02、03',2],['001、002、003',3],['0001、0002、0003',4]])pad.add(new Option(name,val));
  function field(text,input){const label=node('label',text);label.append(input);return label;}
  const more=node('details');more.append(node('summary','更多编号设置'),field('编号格式',pad));
  const method=node('select'),names=node('textarea'),file=node('input');
  method.add(new Option('自动编号','number'));method.add(new Option('粘贴名称 / 导入 TXT','list'));
  names.rows=6;names.placeholder='每行一个新名称，按下方账号顺序对应';
  file.type='file';file.accept='.txt,text/plain';
  let importId=0,reading=false;
  const listFields=node('div'),numberFields=node('div');
  listFields.append(field('导入 TXT',file),field('新名称清单',names));
  numberFields.append(field('名称前缀（可留空）',prefix),field('起始编号',start),more);
  function switchMethod(){
    listFields.hidden=method.value!=='list';numberFields.hidden=!listFields.hidden;previewPage=1;draw();
  }
  method.onchange=switchMethod;
  file.onchange=async()=>{
    const chosen=file.files[0];if(!chosen)return;
    const token=++importId;let readError='';reading=true;draw();
    try{
      const text=await chosen.text();if(token!==importId)return;
      names.value=text;previewPage=1;
    }catch(e){if(token===importId){names.value='';readError='读取 TXT 失败：'+e.message;}}
    finally{if(token===importId){reading=false;file.value='';draw();if(readError)feedback.textContent=readError;}}
  };
  const close=button('关闭',()=>{panel.hidden=true;mode='';layout.classList.remove('vf-open');});
  const head=node('div');head.className='vf-inspector-head';head.append(title,close);
  confirm.className='primary';feedback.setAttribute('role','status');panel.append(head,fields,preview,feedback,confirm);
  const rename=button('改 LPM 名称',()=>open('valueLabel')),invite=button('发好友申请',()=>open('valueInvite'));
  const count=node('strong'),pickPage=button('选本页',()=>choose(visible)),pickAll=button('',()=>choose(matches));
  const clear=button('清空',()=>{selected.clear();changed();});
  const inspect=button('查看名单',()=>open('inspect'));
  const top=node('input');top.type='number';top.min='1';top.step='1';top.value='10';top.setAttribute('aria-label','排行前几名');
  const topPick=button('选前 N 个',()=>{if(top.value&&top.reportValidity())choose(matches.slice(0,Number(top.value)));});
  const pin=button('加入指定名单',()=>onPin([...selected],true)),unpin=button('移出指定名单',()=>onPin([...selected],false));
  bulk.append(pickPage,pickAll,top,topPick);toolbar.append(count,inspect,clear,pin,unpin,rename,invite);
  let pinned=new Set(),viewMatches=new Set();
  function choose(rows){for(const r of rows)selected.add(r.id);changed();}
  function changed(){selectionChanged=true;panel.hidden=true;layout.classList.remove('vf-open');mode='';sync();}
  function sync(){
    const outside=[...selected].filter(id=>!viewMatches.has(id)).length;
    count.textContent='已选 '+selected.size+' 个'+(outside?' · 当前结果外 '+outside+' 个':'');
    inspect.disabled=!selected.size;pin.disabled=![...selected].some(id=>!pinned.has(id));
    const removable=[...selected].filter(id=>pinned.has(id)).length;unpin.hidden=!removable;unpin.textContent='移出指定名单（'+removable+'）';pickAll.textContent='选全部 '+matches.length+' 个';
    topPick.disabled=pickAll.disabled=!matches.length;pickPage.disabled=!visible.length;clear.disabled=!selected.size;
    rename.disabled=invite.disabled=!selected.size||submitting;
    for(const c of list.querySelectorAll('input[data-cid]'))c.checked=selected.has(c.dataset.cid);
  }
  function open(kind){
    if(selectionChanged){
      frozen=[...selected].map(id=>{const row=identity(id);return {...row,id:Number(id)};});
      names.value='';file.value='';importId++;reading=false;selectionChanged=false;
    }
    mode=kind;previewPage=1;panel.hidden=false;layout.classList.add('vf-open');feedback.textContent='';
    confirm.hidden=kind==='inspect';
    if(kind==='inspect'){
      title.textContent='已选名单 · 操作顺序';fields.replaceChildren();draw();return;
    }
    title.textContent=kind==='valueLabel'?'批量改 LPM 名称':'发送好友申请';
    fields.replaceChildren(...(kind==='valueLabel'?[field('改名方式',method),numberFields,listFields]:[field('目标好友码',codes)]));
    switchMethod();
  }
  function plan(){
    if(!frozen.length)throw Error('请先选择账号');
    if(mode!=='valueLabel')return friendCodes(codes.value);
    if(method.value==='list')return listedLabels(frozen,names.value);
    return numberedLabels(frozen,prefix.value,start.value,Number(pad.value));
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
      preview.append(table);if(frozen.length>15)preview.append(createPagination({page:previewPage,pages:Math.ceil(frozen.length/15),total:frozen.length,onPage:n=>{previewPage=n;draw();}}));return;
    }
    const labels=mode==='valueLabel';
    confirm.textContent=labels?'确认修改 '+frozen.length+' 个名称':'发送好友申请';
    let values;
    try{if(labels&&method.value==='list'&&reading)throw Error('正在读取 TXT…');values=plan();feedback.textContent='';}
    catch(e){feedback.textContent=e.message;if(!labels)return;}
    if(!labels)confirm.textContent='发送 '+(frozen.length*values.length)+' 条好友申请';
    preview.append(node('h4',labels?'改名预览':frozen.length+' 个发送账号 × '+values.length+' 个目标'));
    const table=node('table'),thead=table.createTHead().insertRow();
    for(const title of labels?['登录账号','当前名称','新名称']:['发送账号','LPM 名称'])thead.append(node('th',title));
    const body=table.createTBody();
    frozen.slice((previewPage-1)*15,previewPage*15).forEach((a,i)=>{
      const row=body.insertRow();row.insertCell().textContent='#'+a.ordinal+' · '+a.username;row.insertCell().textContent=a.label;
      if(labels)row.insertCell().textContent=values?.[(previewPage-1)*15+i]?.label??'—';
    });
    preview.append(table);
    if(frozen.length>15)preview.append(createPagination({page:previewPage,pages:Math.ceil(frozen.length/15),total:frozen.length,label:'预览分页',onPage:p=>{previewPage=p;draw();}}));
    confirm.disabled=!values||submitting||['running','waiting','paused'].includes(job?.state);
  }
  for(const f of [prefix,start,pad,codes,names])f.oninput=()=>{previewPage=1;draw();};
  async function submit(){
    if(confirm.disabled||submitting)return;
    submitting=true;confirm.disabled=true;sync();
    try{
      const values=plan(),args=mode==='valueLabel'?{rows:values}:{rows:frozen.map(({id})=>({id})),codes:values.join('\n')};
      job=await call('startValueAction',{kind:mode,...args});
      panel.hidden=true;layout.classList.remove('vf-open');mode='';await poll(job.id);
    }catch(e){feedback.textContent=e.message;}
    finally{submitting=false;sync();if(mode){const message=feedback.textContent;draw();if(message)feedback.textContent=message;}}
  }
  async function poll(id){
    clearTimeout(timer);
    try{
      const previous=job;job=await call('valueActionStatus',{id});if(!job)return;
      const active=['running','waiting','paused'].includes(job.state);
      results.replaceChildren(node('p',(job.kind==='valueInvite'?'好友申请':'修改 LPM 名称')+' · '+job.done+'/'+job.total+' 个账号 · '+job.message));
      if(job.failures.length){const details=node('details');details.append(node('summary','最近失败明细'));job.failures.forEach(s=>details.append(node('p',s)));results.append(details);}
      if(active){
        results.append(button('停止本批',async()=>{try{await call('stopJob',{jobId:job.id});}catch(e){results.append(node('p',e.message));}}));
        timer=setTimeout(()=>poll(job.id),1500);
      } else if(previous?.state!==job.state&&job.kind==='valueLabel'){
        await refreshDirectory();
        frozen=frozen.flatMap(r=>{const current=identity(r.id);return current?.eligible?[{...current,id:r.id}]:[];});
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
    retain(eligible){
      const previous=selected.size;for(const id of selected)if(!eligible.has(id))selected.delete(id);
      if(previous!==selected.size)changed();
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
