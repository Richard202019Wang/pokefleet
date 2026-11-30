const element=(tag,text,cls)=>{
  const e=document.createElement(tag);
  if(text!=null)e.textContent=text;
  if(cls)e.className=cls;
  return e;
};
const versionName=n=>n===0?'原版':'修改版 '+n;
export async function openRunPresets(run,command) {
  const request=args=>command(run,'runPresetVersions',{id:run.id,...args});
  let view=await request({library:true});
  const dialog=element('dialog',null,'pf-dialog report-dialog');
  dialog.setAttribute('aria-label','下批预设');
  const head=element('header',null,'report-heading'),close=element('button','关闭','btn');
  head.append(element('h2','下批预设'),close);close.onclick=()=>dialog.close();
  const slot=document.createElement('select'),version=document.createElement('select'),source=document.createElement('select');
  const config=element('textarea');config.rows=10;config.spellcheck=false;config.style.width='100%';
  const label=(title,control)=>{const l=element('label',title);l.append(control);return l;};
  const controls=element('div',null,'report-controls');
  controls.append(label('任务预设',slot),label('已保存版本',version));
  const status=element('p',null,'report-note'),feedback=element('p',null,'muted');
  feedback.setAttribute('role','status');
  const actions=element('div',null,'report-actions');
  const button=(text,fn,cls='btn')=>{const b=element('button',text,cls);b.type='button';b.onclick=fn;return b;};
  const selected=()=>view.slots.find(s=>s.key===slot.value);
  const save=button('仅保存新版',()=>submit('save'));
  const use=button('下批使用此版本',()=>submit('use'),'btn primary');
  const saveUse=button('保存新版并从下批使用',()=>submit('saveAndUse'),'btn primary');
  const undo=button('撤销下批切换',()=>submit('use',selected().active));
  actions.append(use,saveUse,save,undo);
  const load=button('载入这份配置',()=>{
    const p=view.library.find(p=>p.id===source.value && p.taskType===selected().task);
    if(p){config.value=JSON.stringify(p.config,null,2);update();}
  });
  const library=element('div',null,'report-controls');library.append(label('从预设库载入',source),load);
  const textOf=n=>JSON.stringify(selected().versions[n],null,2);
  let busy=false;
  function update(){
    const s=selected(),dirty=s && config.value!==textOf(Number(version.value));
    use.disabled=busy||!s||dirty||s.next===Number(version.value);
    save.disabled=saveUse.disabled=busy||!dirty;
    undo.disabled=busy||!s||s.active===s.next;
    slot.disabled=version.disabled=config.disabled=busy;load.disabled=busy||!source.value;
  }
  function draw(key,preferred){
    slot.replaceChildren(...view.slots.map(s=>new Option(s.label,s.key)));
    if(view.slots.some(s=>s.key===key))slot.value=key;
    const s=selected();if(!s)return;
    version.replaceChildren(...s.versions.map((_,i)=>new Option(versionName(i),String(i))));
    version.value=String(preferred??s.next);
    source.replaceChildren(...(view.library??[]).filter(p=>p.taskType===s.task && p.config).map(p=>new Option(p.name,p.id)));
    if(s.presetId && [...source.options].some(o=>o.value===s.presetId))source.value=s.presetId;
    config.value=textOf(Number(version.value));
    status.textContent=[view.pageName,view.batchNo?'本批：'+versionName(s.active):'首批尚未开始','本页下个新批次：'+versionName(s.next)].filter(Boolean).join(' · ');
    update();
  }
  async function submit(action,number=Number(version.value)){
    const key=slot.value;
    try{
      busy=true;update();
      const edit={action,version:number,key,batchNo:view.batchNo,page:view.page,revision:view.revision};
      if(action!=='use')edit.config=JSON.parse(config.value);
      const result=await request({edit});
      view={...result,library:view.library};
      const s=view.slots.find(x=>x.key===key);
      draw(key,action==='use'?number:s?.versions.length-1);
      feedback.textContent=action==='save'?'新版已保存，原来的下批安排继续生效。':'下批安排已更新。';
    }catch(e){feedback.textContent=e.message;}finally{busy=false;update();}
  }
  slot.onchange=()=>{feedback.textContent='';draw(slot.value);};
  version.onchange=()=>{config.value=textOf(Number(version.value));feedback.textContent='';update();};
  config.oninput=update;
  dialog.append(head);
  if(view.slots.length){
    dialog.append(controls,status,library,label('任务配置（JSON）',config),actions,feedback);
    draw();
  }else dialog.append(element('p','当前任务页没有可切换的指定预设或任务 Bundle。'));
  dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
}
