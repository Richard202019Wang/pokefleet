import {friendCodes,numberedLabels} from '../lib/value_actions.js';
import {createPagination} from '../ui/pagination.js';

const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
function button(text,fn){const b=node('button',text);b.type='button';b.onclick=fn;return b;}
function call(cmd,args={}) {
  return new Promise((resolve,reject)=>chrome.runtime.sendMessage({cmd,...args},r=>{
    if(chrome.runtime.lastError||!r?.ok)reject(Error(chrome.runtime.lastError?.message||r?.error||'后台未响应'));
    else resolve(r.data);
  }));
}

export function installValuePanel({list,pager,identity,refreshDirectory}) {
  const layout=node('div'), left=node('div'), toolbar=node('div'), panel=node('aside'), results=node('div');
  layout.className='vf-layout';toolbar.className='vf-bar vf-actions';panel.className='vf-inspector';panel.hidden=true;
  list.before(layout);layout.append(left,panel);left.append(toolbar,list,pager,results);
  const selected=new Set();
  let matches=[],visible=[],frozen=[],mode='',previewPage=1,job=null,timer,submitting=false,selectionChanged=true;
  const title=node('h3'),fields=node('div'),preview=node('div'),feedback=node('p'),confirm=button('',submit);
  const prefix=node('input'),start=node('input'),pad=node('select'),codes=node('textarea');
  start.type='number';start.min=0;start.value=1;codes.rows=4;codes.placeholder='每行一个 12 位好友码';
  for(const [name,val] of [['1、2、3',1],['01、02、03',2],['001、002、003',3],['0001、0002、0003',4]])pad.add(new Option(name,val));
  function field(text,input){const label=node('label',text);label.append(input);return label;}
  const more=node('details');more.append(node('summary','更多编号设置'),field('编号格式',pad));
  const close=button('关闭',()=>{panel.hidden=true;mode='';layout.classList.remove('vf-open');});
  const head=node('div');head.className='vf-inspector-head';head.append(title,close);
  confirm.className='primary';feedback.setAttribute('role','status');panel.append(head,fields,preview,feedback,confirm);
  const rename=button('改 LPM 名称',()=>open('valueLabel')),invite=button('发好友申请',()=>open('valueInvite'));
  const count=node('strong'),pickPage=button('选本页',()=>choose(visible)),pickAll=button('',()=>choose(matches));
  const clear=button('清空',()=>{selected.clear();changed();});toolbar.append(pickPage,pickAll,clear,count,rename,invite);
  function choose(rows){for(const r of rows)selected.add(r.id);changed();}
  function changed(){selectionChanged=true;panel.hidden=true;layout.classList.remove('vf-open');mode='';sync();}
  function sync(){
    count.textContent='已选 '+selected.size+' 个';pickAll.textContent='选全部 '+matches.length+' 个';
    pickAll.disabled=!matches.length;pickPage.disabled=!visible.length;clear.disabled=!selected.size;
    rename.disabled=invite.disabled=!selected.size||submitting;
    for(const c of list.querySelectorAll('input[data-cid]'))c.checked=selected.has(c.dataset.cid);
  }
  function open(kind){
    if(selectionChanged){frozen=matches.filter(r=>selected.has(r.id)).map(r=>identity(r.id));selectionChanged=false;}
    mode=kind;previewPage=1;panel.hidden=false;layout.classList.add('vf-open');feedback.textContent='';
    title.textContent=kind==='valueLabel'?'批量改 LPM 名称':'发送好友申请';
    fields.replaceChildren(...(kind==='valueLabel'?[field('名称前缀（可留空）',prefix),field('起始编号',start),more]:[field('目标好友码',codes)]));
    draw();
  }
  function plan(){
    if(!frozen.length)throw Error('请先选择账号');
    return mode==='valueLabel'?numberedLabels(frozen,prefix.value,start.value,Number(pad.value)):friendCodes(codes.value);
  }
  function draw(){
    preview.replaceChildren();confirm.disabled=true;
    const labels=mode==='valueLabel';
    confirm.textContent=labels?'确认修改 '+frozen.length+' 个名称':'发送好友申请';
    let values;
    try{values=plan();feedback.textContent='';}catch(e){feedback.textContent=e.message;return;}
    if(!labels)confirm.textContent='发送 '+(frozen.length*values.length)+' 条好友申请';
    preview.append(node('h4',labels?'改名预览':frozen.length+' 个发送账号 × '+values.length+' 个目标'));
    const table=node('table'),thead=table.createTHead().insertRow();
    for(const title of labels?['登录账号','当前名称','新名称']:['发送账号','LPM 名称'])thead.append(node('th',title));
    const body=table.createTBody();
    frozen.slice((previewPage-1)*15,previewPage*15).forEach((a,i)=>{
      const row=body.insertRow();row.insertCell().textContent=a.username;row.insertCell().textContent=a.label;
      if(labels)row.insertCell().textContent=values[(previewPage-1)*15+i].label;
    });
    preview.append(table);
    if(frozen.length>15)preview.append(createPagination({page:previewPage,pages:Math.ceil(frozen.length/15),total:frozen.length,label:'预览分页',onPage:p=>{previewPage=p;draw();}}));
    confirm.disabled=submitting||['running','waiting','paused'].includes(job?.state);
  }
  for(const f of [prefix,start,pad,codes])f.oninput=()=>{previewPage=1;draw();};
  async function submit(){
    if(confirm.disabled||submitting)return;
    submitting=true;confirm.disabled=true;sync();
    try{
      const values=plan(),args=mode==='valueLabel'?{rows:values}:{rows:frozen.map(({id})=>({id})),codes:values.join('\n')};
      job=await call('startValueAction',{kind:mode,...args});
      panel.hidden=true;layout.classList.remove('vf-open');mode='';await poll(job.id);
    }catch(e){feedback.textContent=e.message;}
    finally{submitting=false;sync();if(mode)confirm.disabled=['running','waiting','paused'].includes(job?.state);}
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
        frozen=frozen.map(r=>identity(String(r.id)));
        }
      if(!active && mode)draw();
    }catch(e){results.replaceChildren(node('p',e.message),button('刷新进度',()=>poll(id)));}
  }
  return {
    reset(){selected.clear();changed();},
    update(rows,slice){matches=rows;visible=slice;sync();},
    checkbox(r){const c=node('input');c.type='checkbox';c.dataset.cid=r.id;c.checked=selected.has(r.id);c.setAttribute('aria-label','选择 '+identity(r.id).username);
      c.onchange=()=>{if(c.checked)selected.add(r.id);else selected.delete(r.id);changed();};return c;},
    restore:()=>poll()
  };
}
