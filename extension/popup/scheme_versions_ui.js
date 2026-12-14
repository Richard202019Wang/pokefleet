const node=(tag,text='',cls='')=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;};
const button=(text,cls='')=>{const el=node('button',text,cls);el.type='button';return el;};
const values={pending:'待执行',running:'运行中',preempting:'正在收队',launching:'启动中',done:'已结束',failed:'失败',cancelled:'取消',interrupted:'已中断',skipped:'已跳过'};
function panel(title){
  const dialog=node('dialog','','pf-dialog scheme-version-dialog');dialog.setAttribute('aria-label',title);
  const head=node('div','','version-head'),exit=button('关闭','btn ghost tiny');head.append(node('h2',title),exit);
  const body=node('div'),status=node('p','','dialog-error'),actions=node('div','','dialog-actions');
  status.setAttribute('role','status');dialog.append(head,body,status,actions);document.body.append(dialog);
  exit.onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
  return {dialog,body,actions,status};
}
function differences(rows){
  const box=node('div','','version-diff');
  if(!rows.length){box.append(node('p','两个版本的配置相同。'));return box;}
  const table=node('table');
  const head=table.createTHead().insertRow();
  for(const title of ['设置','原值','新值']){const th=node('th',title);th.scope='col';head.append(th);}
  const body=table.createTBody();
  for(const row of rows){const tr=body.insertRow();for(const v of [row.field,row.before,row.after])tr.insertCell().textContent=v;}
  box.append(table);return box;
}
export function reviewSchemeRemoval(name, references) {
  const {dialog,body,actions} = panel('删除轮换方案');
  dialog.classList.add('scheme-removal');
  body.append(node('strong',name,'removal-target'),node('p','删除后无法恢复此方案及其历史版本。已启动的任务不受影响。'));
  const pending = references.filter(r => r.status === 'pending');
  const check = node('input');
  check.type = 'checkbox';
  const cancel = button('取消','btn ghost'), confirm = button('确认删除','btn remove-confirm');
  if (pending.length) {
    const list = node('ul','','removal-list');
    for (const r of pending) list.append(node('li',r.name+' · '+(r.enabled?'待执行':'已停用')));
    const label = node('label','','removal-option');
    label.append(check,node('span','同时删除以上 '+pending.length+' 条预约'));
    body.append(list,label,node('p','不勾选时，预约保留并按原设置执行。','muted'));
  }
  actions.append(cancel,confirm);
  cancel.focus();
  return new Promise(resolve => {
    let choice = null;
    dialog.addEventListener('close',()=>resolve(choice),{once:true});
    cancel.onclick = () => dialog.close();
    confirm.onclick = () => {
      choice = {removePending: check.checked ? pending : []};
      dialog.close();
    };
  });
}

export function reviewSchemeSave(name,revision,changes){
  const {dialog,body,actions}=panel('保存「'+name+'」');
  body.append(node('p','v'+revision+' → v'+(revision+1)+' · 已建预约继续使用各自的快照'),differences(changes));
  const cancel=button('返回编辑'),save=button('保存新版本','primary');actions.append(cancel,save);
  return new Promise(resolve=>{let accepted=false;dialog.addEventListener('close',()=>resolve(accepted),{once:true});
    cancel.onclick=()=>dialog.close();save.onclick=()=>{accepted=true;dialog.close();};
  });
}
export async function openSchemeVersions({id,name,call,loadDraft}){
  const {dialog,body,actions,status}=panel(name+' · 版本对比');
  const {versions,references}=await call('getSchemeHistory',{id}).catch(e=>{status.textContent=e.message;return {};});if(!versions)return;
  const makeSelect=()=>{const el=node('select');for(const v of versions)el.add(new Option('v'+v.revision+' · '+new Date(v.updatedAt).toLocaleString(),String(v.revision)));return el;};
  const selectors=node('div','','version-selectors'),before=makeSelect(),after=makeSelect();
  if(versions.length>1)before.selectedIndex=1;
  for(const [label,input] of [['对比起点',before],['查看版本',after]]){const field=node('label',label);field.append(input);selectors.append(field);}
  const diff=node('section','','version-comparison'),refs=node('div','','version-references');
  const refSection=node('details','','version-ref-section');
  const refTitle=node('summary','引用此方案的预约 · '+references.length);refSection.append(refTitle,refs);body.append(selectors,diff,refSection);
  const restore=button('载入此版为草稿'),apply=button('更新勾选预约','primary');actions.append(restore,apply);
  let tick=0;
  function renderRefs(){
    const selected=new Set([...refs.querySelectorAll('input:checked')].map(input=>input.value));
    refs.replaceChildren();if(!references.length)refs.append(node('p','暂无引用此方案的预约。'));
    for(const r of references){
      const label=node('label'),cb=node('input');cb.type='checkbox';cb.value=r.id;
      cb.disabled=r.status!=='pending'||Number(r.revision)===Number(after.value);
      cb.checked=!cb.disabled&&selected.has(String(r.id));
      cb.onchange=sync;label.append(cb,node('span',r.name+' · '+(r.revision?'v'+r.revision:'旧快照')+' · '+(r.enabled?values[r.status]||r.status:'已停用')));refs.append(label);
    }sync();
  }
  function sync(){const version=versions.find(v=>v.revision===Number(after.value));apply.disabled=!!version?.cfgError||!refs.querySelector('input:checked');}
  async function refresh(){
    const n=++tick;status.textContent='';diff.textContent='正在读取版本…';renderRefs();
    try{const rows=await call('compareSchemeVersions',{id,from:Number(before.value),to:Number(after.value)});if(n===tick)diff.replaceChildren(node('h3',rows.length?'改动 '+rows.length+' 项':'配置对比'),differences(rows));}
    catch(e){if(n===tick){diff.replaceChildren();status.textContent=e.message;}}
  }
  before.onchange=after.onchange=refresh;
  function syncApplyVisibility(){apply.hidden=!refSection.open;}
  refSection.ontoggle=syncApplyVisibility;syncApplyVisibility();
  restore.onclick=async()=>{restore.disabled=true;try{const sc=await call('getSchemeVersion',{id,revision:Number(after.value)});await loadDraft(sc);dialog.close();}catch(e){status.textContent=e.message;}finally{restore.disabled=false;}};
  apply.onclick=async()=>{
    const ids=new Set([...refs.querySelectorAll('input:checked')].map(el=>el.value)),revision=Number(after.value);
    const targets=references.filter(r=>ids.has(r.id)).map(({id,snapshotAt,revision})=>({id,snapshotAt,revision}));
    apply.disabled=before.disabled=after.disabled=true;
    try{
      const result=await call('applySchemeVersion',{id,revision,targets});
      const fresh=await call('getSchemeHistory',{id});references.splice(0,references.length,...fresh.references);refTitle.textContent='引用此方案的预约 · '+references.length;
      renderRefs();status.textContent=result.count+' 项预约已采用 v'+revision+'，原预约名单、顺序和时间已保留。';
    }catch(e){status.textContent=e.message;}finally{before.disabled=after.disabled=false;sync();}
  };
  refs.after(node('p','切换版本仅更新所选预约的任务配置，沿用预约保存的账号及顺序。','muted'));
  await refresh();
}
