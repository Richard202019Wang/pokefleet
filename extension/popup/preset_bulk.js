const labels={general:'统一选择',primary:'互动主号',secondary:'互动副号',solo:'小号自主',leader:'车头'};
const node=(tag,text='',cls='')=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const btn=text=>{const b=node('button',text,'btn');b.type='button';return b;};
function modal(title,help,id){
 const d=node('dialog','','feature-modal preset-bulk-dialog');d.id=id;
 const h=node('header','','feature-modal-header'),t=node('div'),close=btn('关闭');t.append(node('h2',title),node('p',help));h.append(t,close);
 const body=node('div','','feature-modal-body'),foot=node('footer','','feature-modal-footer'),status=node('p','','feature-status'),actions=node('div','','feature-footer-actions');foot.append(status,actions);d.append(h,body,foot);document.body.append(d);
 let busy=false;close.onclick=()=>{if(!busy)d.close();};d.oncancel=e=>{if(busy)e.preventDefault();};d.onclose=()=>d.remove();
 async function run(fn){if(busy)return;busy=true;const controls=[...d.querySelectorAll('button,input,select')],states=controls.map(e=>e.disabled);controls.forEach(e=>e.disabled=true);try{await fn();}catch(e){status.textContent=e.message;status.dataset.error='true';}finally{controls.forEach((e,i)=>e.disabled=states[i]);busy=false;}}
 d.showModal();return {d,body,actions,status,run};
}
async function call(send,cmd,args={}){const r=await send({cmd,...args});if(!r.ok)throw Error(r.error||'操作失败');return r.data;}
export function installPresetBulkDeletion({send,refresh,toast}){
 const open=btn('批量删除预设');open.id='btn-preset-bulk-delete';document.getElementById('btn-preset-replace').after(open);
 open.onclick=async()=>{
  const {d,body,actions,status,run}=modal('批量删除预设','选择旧预设，或全选全部。删除后引用它们的页面需重新选择；正在运行的配置快照继续保留。','preset-delete-dialog');
  let groups=[],preview=null;const selected=new Set(),search=node('input'),all=btn('全选全部预设'),none=btn('取消全选'),list=node('div','','replace-entries'),review=btn('预览删除'),remove=btn('确认删除'),undo=btn('撤销上次删除');search.placeholder='搜索名称';search.id='preset-delete-search';all.id='preset-delete-all';list.id='preset-delete-list';review.id='preset-delete-preview';remove.id='preset-delete-confirm';undo.id='preset-delete-undo';remove.classList.add('danger');
  const count=node('p'),toolbar=node('div','','preset-bulk-toolbar');toolbar.append(all,none);body.append(search,toolbar,count,list);actions.append(undo,review,remove);remove.disabled=true;
  function invalidate(){preview=null;remove.disabled=true;count.textContent=`已选 ${selected.size} / ${groups.length} 项`;}function render(){list.replaceChildren();for(const g of groups.filter(g=>g.name.toLowerCase().includes(search.value.trim().toLowerCase()))){const row=node('label'),c=node('input');c.type='checkbox';c.checked=selected.has(g.key);c.dataset.key=g.key;c.onchange=()=>{c.checked?selected.add(g.key):selected.delete(g.key);invalidate();};row.append(c,node('span',`${g.name} · ${g.scope==='role'?'角色预设':g.scope==='page'?'保存配置页':'当前全部任务预设'}`));list.append(row);}invalidate();}
  async function load(){groups=(await call(send,'listPresetReplacementGroups')).groups;selected.clear();render();}
  search.oninput=render;all.onclick=()=>{groups.forEach(g=>selected.add(g.key));render();};none.onclick=()=>{selected.clear();render();};
  review.onclick=async()=>{preview=null;await run(async()=>{preview=await call(send,'previewPresetDeletion',{groupKeys:[...selected]});status.dataset.error='false';status.textContent=`将删除 ${preview.length} 项：${preview.map(p=>p.name).join('、')}。请核对后确认删除；可撤销最近一次删除。`;});remove.disabled=!preview;};
  remove.onclick=async()=>{await run(async()=>{if(!preview)throw Error('请先预览');const r=await call(send,'deletePresetGroups',{groupKeys:[...selected],preview});await load();await refresh();status.textContent=`已删除 ${r.deleted} 项，可撤销上次删除。`;toast('预设已批量删除','ok');});remove.disabled=!preview;};
  undo.onclick=async()=>{await run(async()=>{const r=await call(send,'undoPresetDeletion');await load();await refresh();status.textContent=`已恢复 ${r.restored} 项预设。`;});remove.disabled=!preview;};
  await run(load);remove.disabled=true;
 };
}
export function installPagePresetReplacement({send,getPages,saveCurrent,apply,toast,taskLabel}){
 const open=btn('批量替换页面预设');open.id='btn-page-preset-replace';document.getElementById('fleet-symbiosis-box').append(open);
 open.onclick=async()=>{try{
  if(await saveCurrent()===false)throw Error('当前页面尚未保存成功，请先重试保存');
  const pages=structuredClone(getPages()),baseline=JSON.stringify(pages);
  const {d,body,actions,status,run}=modal('批量替换共生页预设','勾选页面，分别替换统一选择、互动主副号或小号自主预设。账号、时间和模式开关保持原设置。','page-preset-dialog');
  const pageBox=node('section','','preset-bulk-pages'),all=btn('全选页面'),checks=new Map(),fields=new Map(),detail=node('div'),review=btn('预览替换'),confirm=btn('应用到所选页面');all.id='page-preset-all';review.id='page-preset-preview';confirm.id='page-preset-confirm';confirm.classList.add('primary');confirm.disabled=true;pageBox.append(all);
  for(const p of pages){const label=node('label','','bulk-page-chip'),c=node('input');c.type='checkbox';c.dataset.page=p.id;label.append(c,node('span',p.name));pageBox.append(label);checks.set(p.id,c);}body.append(pageBox);
  let plan=null,request=null,catalog=[];const result=node('div','','bulk-preview');result.hidden=true;
  function invalidate(){plan=null;request=null;confirm.disabled=true;result.hidden=true;}
  all.onclick=()=>{const value=![...checks.values()].every(c=>c.checked);for(const c of checks.values())c.checked=value;invalidate();};
  const roleGrid=node('div','','preset-bulk-role-grid');body.append(roleGrid);
  for(const slot of ['general','primary','secondary','solo']){const row=node('section','','bulk-time-group'),label=node('label'),c=node('input'),select=node('select');c.type='checkbox';c.id=`page-preset-${slot}-on`;select.id=`page-preset-${slot}`;select.disabled=true;label.append(c,node('span',labels[slot]));row.append(label,select);if(slot==='general')row.append(detail);roleGrid.append(row);fields.set(slot,{c,select});c.onchange=()=>{select.disabled=!c.checked;invalidate();};}
  function taskChoices(){detail.replaceChildren();const choice=fields.get('general').select.value,g=catalog.find(g=>g.id===choice);if(!g)return;for(const task of [...new Set(g.presets.map(p=>p.taskType))]){const items=g.presets.filter(p=>p.taskType===task);if(items.length<2)continue;const label=node('label',taskLabel(task)+' '),select=node('select');select.dataset.task=task;select.append(new Option('沿用相同标识；否则请指定',''));for(const p of items)select.append(new Option(p.name,p.id));label.append(select);detail.append(label);}}
  fields.get('general').select.onchange=taskChoices;
  body.append(result);actions.append(review,confirm);d.addEventListener('change',invalidate);
  review.onclick=async()=>{plan=null;await run(async()=>{const ids=[...checks].filter(([,c])=>c.checked).map(([id])=>id),replacements={};for(const [slot,{c,select}]of fields)if(c.checked){if(!select.value&&slot!=='general')throw Error('请选择'+labels[slot]+'预设');replacements[slot]=slot==='general'?{pageId:select.value,presetIds:Object.fromEntries([...detail.querySelectorAll('select')].filter(s=>s.value).map(s=>[s.dataset.task,s.value]))}:select.value;}request={pages,ids,replacements};plan=await call(send,'previewPagePresetReplacement',request);result.replaceChildren();for(const r of plan.rows){const section=node('section');section.append(node('strong',r.name));for(const c of r.changes)section.append(node('p',`${labels[c.slot]} → ${c.name} · ${c.tasks.map(taskLabel).join('、')}`));result.append(section);}result.hidden=false;status.textContent=`将修改 ${plan.rows.length} 个页面。已保存的整套方案如需同步，请应用后更新方案；已有预约、地区接力快照保持原值。`;status.dataset.error='false';});confirm.disabled=!plan;};
  confirm.onclick=async()=>{await run(async()=>{if(!plan)throw Error('请先预览');if(JSON.stringify(getPages())!==baseline)throw Error('共生页面已变化，请关闭后重新预览');const fresh=await call(send,'previewPagePresetReplacement',request);if(JSON.stringify(fresh)!==JSON.stringify(plan))throw Error('预设已变化，请重新预览');await apply(plan.pages);d.close();toast(`已替换 ${plan.rows.length} 个共生页的预设`,'ok');});confirm.disabled=!plan;};
  await run(async()=>{const [roles,saved,current]=await Promise.all(['listRolePresets','listPresetPages','listPresets'].map(cmd=>call(send,cmd)));catalog=[{id:'',name:'当前预设库',presets:current},...saved];for(const [slot,{select}]of fields){if(slot==='general'){for(const p of catalog)select.append(new Option(p.name,p.id));}else{select.append(new Option('请选择预设',''));for(const p of roles)select.append(new Option('角色预设 · '+p.name,'role:'+p.id));for(const p of saved)select.append(new Option('配置页 · '+p.name,'page:'+p.id));}}taskChoices();status.textContent='角色预设包含任务和顺序；配置页仅替换已勾选任务的参数。';});confirm.disabled=true;
 }catch(e){toast(e.message,'bad');}};
}
