import {listedLabels,numberedLabels} from '../lib/value_actions.js';
import {rosterDirectory,resolveRosterText} from '../inventory/value-roster.js';
import {createPagination} from './pagination.js';

const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
function button(text,fn){const b=el('button',text);b.type='button';b.className='btn';b.onclick=fn;return b;}
function field(text,input){const l=el('label',text);l.append(input);return l;}
const active=job=>['running','waiting','paused'].includes(job?.state);

export function installAccountLabels({anchor,selection,directory,send,refresh}){
  const link=el('link');link.rel='stylesheet';link.href=new URL('./account-labels.css',import.meta.url).href;document.head.append(link);
  const dialog=el('dialog'),title=el('h2','批量改 LPM 名称'),note=el('p'),fields=el('div'),preview=el('div'),status=el('p'),actions=el('div');
  dialog.className='pf-label-dialog';dialog.setAttribute('aria-label',title.textContent);
  const trigger=button('改 LPM 名称',open);trigger.id='btn-lpm-labels';anchor.before(trigger);anchor.textContent='改游戏训练师名';
  const mode=el('select'),prefix=el('input'),start=el('input'),pad=el('select'),names=el('textarea'),file=el('input');
  mode.add(new Option('自动编号','number'));mode.add(new Option('粘贴名称 / 导入 TXT','list'));
  start.type='number';start.min=0;start.step=1;start.value=1;prefix.placeholder='可留空';
  for(const n of [1,2,3,4])pad.add(new Option(String(1).padStart(n,'0'),n));
  names.rows=5;names.placeholder='每行一个新名称，按下方 LPM 序号顺序对应';file.type='file';file.accept='.txt,text/plain';
  const numbers=el('div'),custom=el('div');
  numbers.append(field('名称前缀',prefix),field('起始编号',start),field('编号格式',pad));
  custom.append(field('新名称清单',names),field('导入 TXT',file));
  fields.append(field('改名方式',mode),numbers,custom);
  const importList=el('details'),source=el('textarea'),importStatus=el('p');
  source.rows=3;source.placeholder='输入轮换序号、范围、登录名或 CID:14753';
  const applyList=button('使用此账号名单',()=>{
    try{
      const creds=directory(),all=rosterDirectory(creds,new Set(creds.map(c=>String(c.id))));
      const matches=resolveRosterText(source.value,all);
      if(!matches.length)throw Error('请填写账号名单');
      const unresolved=matches.filter(m=>m.options.length!==1);
      if(unresolved.length)throw Error(unresolved.slice(0,3).map(m=>m.text+' '+(m.reason||'重名，请使用 CID')).join('；'));
      const ids=new Set(matches.map(m=>m.options[0].id));
      rows=all.rows.filter(r=>ids.has(r.id)).map(r=>({id:Number(r.id),ordinal:r.ordinal,label:r.label,auth_username:r.username}));
      serial++;reading=false;names.value=file.value='';page=1;importList.open=false;importStatus.textContent='';draw();
    }catch(e){importStatus.textContent=e.message;}
  });
  importList.append(el('summary','自行提供账号名单'),source,applyList,importStatus);
  const confirm=button('确认修改',submit),close=button('关闭',()=>dialog.close()),stop=button('停止本批',async()=>{
    try{await call('stopJob',{jobId:job.id});await poll();}catch(e){status.textContent=e.message;}
  });stop.hidden=true;actions.append(close,stop,confirm);status.setAttribute('role','status');
  dialog.append(title,note,importList,fields,preview,status,actions);document.body.append(dialog);
  let rows=[],page=1,busy=false,reading=false,serial=0,timer=null,job=null,lookup=0;
  async function call(cmd,args={}){const r=await send({cmd,...args});if(!r.ok)throw Error(r.error||'后台未响应');return r.data;}
  function plan(){return mode.value==='list'?listedLabels(rows,names.value):numberedLabels(rows,prefix.value,start.value,Number(pad.value));}
  function draw(){
    numbers.hidden=mode.value==='list';custom.hidden=!numbers.hidden;preview.replaceChildren();confirm.disabled=true;
    note.textContent='已选 '+rows.length+' 个账号 · 仅修改 LPM 显示名，可在轮换期间使用';
    let values;
    try{if(!rows.length)throw Error('请先在账号管理勾选账号');if(reading)throw Error('正在读取 TXT…');values=plan();}catch(e){preview.append(el('p',e.message));}
    const table=el('table'),header=table.createTHead().insertRow();
    for(const name of ['序号 / CID','登录账号','当前名称','新名称'])header.append(el('th',name));
    const body=table.createTBody(),offset=(page-1)*15;
    rows.slice(offset,offset+15).forEach((r,i)=>{const tr=body.insertRow();
      for(const value of ['#'+r.ordinal+' / '+r.id,r.auth_username||'—',r.label||'—',values?.[offset+i]?.label??'—'])tr.insertCell().textContent=value;});
    if(rows.length)preview.append(table);
    if(rows.length>15)preview.append(createPagination({page,pages:Math.ceil(rows.length/15),total:rows.length,onPage:n=>{page=n;draw();}}));
    confirm.textContent='确认修改 '+rows.length+' 个名称';confirm.disabled=!values||busy||active(job);
  }
  async function open(){
    rows=selection();source.value='';importStatus.textContent='';importList.open=!rows.length;page=1;serial++;reading=false;names.value=file.value='';status.textContent='';busy=true;dialog.showModal();draw();
    try{await poll(true);}finally{busy=false;draw();}
  }
  dialog.onclose=()=>{clearTimeout(timer);lookup++;serial++;};
  for(const input of [mode,prefix,start,pad,names])input.oninput=()=>{page=1;draw();};
  file.onchange=async()=>{const f=file.files[0];if(!f)return;const token=++serial;reading=true;draw();
    try{const text=await f.text();if(token===serial){names.value=text;page=1;}}
    catch(e){if(token===serial){names.value='';status.textContent=e.message;}}
    finally{if(token===serial){file.value='';reading=false;draw();}}};
  async function submit(){
    if(confirm.disabled||busy)return;busy=true;draw();
    try{job=await call('startValueAction',{kind:'valueLabel',rows:plan()});await poll();}
    catch(e){status.textContent=e.message;}finally{busy=false;draw();}
  }
  async function poll(latest=false){
    const token=++lookup;clearTimeout(timer);
    try{
      const prev=job,next=await call('valueActionStatus',{id:latest?undefined:job?.id,kind:'valueLabel'});
      if(lookup!==token)return;job=next;stop.hidden=!active(job);
      if(!job)return;
      status.textContent='已处理 '+job.done+'/'+job.total+' · 成功 '+job.ok+' · 失败 '+job.failed+' · '+job.message;
      if(job.failures?.length)status.append(el('br'),document.createTextNode(job.failures.join('；')));
      if(active(job)&&dialog.open)timer=setTimeout(poll,1500);
      else if(prev?.id===job.id&&active(prev)&&!active(job)){await refresh();const current=new Map(directory().map(r=>[r.id,r]));rows=rows.map(r=>({...r,label:current.get(r.id)?.label??r.label}));}
      draw();
    }catch(e){status.textContent=e.message;if(dialog.open)timer=setTimeout(poll,3500);}
  }
  // A transient account task can finish with its panel closed. Refresh the directory once at that point.
  chrome.runtime.onMessage.addListener(msg=>{if(msg?.evt==='job'&&msg.job?.kind==='valueLabel'&&!active(msg.job)&&!dialog.open)void refresh().catch(()=>{});});
}
