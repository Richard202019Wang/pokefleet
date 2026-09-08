import { parseChineseConfig } from '../lib/chinese_config.js';
import { CONFIG_PATCH_KIND, assertConfigData, configFingerprint, previewConfigPatch } from '../lib/config_patch.js';

export function installConfigAssistant({ capture, apply, elements, fieldKey, accounts, validate, save, download, toast, tasks }) {
  const fingerprint = snapshot => configFingerprint({ snapshot, workspace: location.host + location.search, accounts: accounts().map(a => [a.id, a.label, a.auth_username]) });
  const schema = () => {
    const fields = {};
    for (const el of elements()) {
      const key = fieldKey(el); if (!key || el.type === 'file' || el.type === 'password') continue;
      const label = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.closest('label')?.textContent || el.previousElementSibling?.textContent || key).replace(/\s+/g,' ').trim().slice(0,90);
      fields[key] = { label, type: ['checkbox','radio'].includes(el.type) ? 'boolean' : el.type === 'number' ? 'number' : 'string' };
      if (el.type === 'number') Object.assign(fields[key], { min: el.min === '' ? null : Number(el.min), max: el.max === '' ? null : Number(el.max), integer: el.step !== 'any' && !String(el.step).includes('.') });
      if (el.type === 'radio') fields[key].radioGroup = el.name;
      if (el.tagName === 'SELECT') fields[key].options = [...el.options].map(o=>({ value:o.value,label:o.textContent }));
    }
    const snapshot = capture();
    const taskChoices = tasks.map(([value,label])=>({value,label}));
    const arrayLabels = { _taskOrder:'普通小号任务顺序',_checkedTasks:'普通小号任务',_leaderTaskOrder:'车头任务顺序',_leaderCheckedTasks:'车头任务',_soloTaskOrder:'独立小号任务顺序',_soloCheckedTasks:'独立小号任务',_selectedIds:'所选账号 CID' };
    for (const [key,label] of Object.entries(arrayLabels)) fields[key]={ label,type:'array',...(key==='_selectedIds'?{}:{options:taskChoices}) };
    for (const key of ['_anchorTaskOrderBySlot','_anchorCheckedTasksBySlot','_anchorBundleConfigsBySlot','_soloBundleConfigs','_leaderBundleConfigs']) if (key in snapshot) fields[key]={label:({'_anchorTaskOrderBySlot':'主副大号任务顺序','_anchorCheckedTasksBySlot':'主副大号任务','_anchorBundleConfigsBySlot':'主副大号独立配置','_soloBundleConfigs':'独立小号配置','_leaderBundleConfigs':'车头独立配置'})[key],type:'object', taskOptions:taskChoices.map(t=>t.value), shape:key.includes('BySlot')?(key.includes('Bundle')?'slotConfigs':'slotTasks'):'taskConfigs'};
    return fields;
  };
  const exportButton=document.getElementById('config-assistant-export'), importButton=document.getElementById('config-assistant-import'), file=document.getElementById('config-assistant-file');
  exportButton.onclick=async()=>{try{
    const snapshot=capture();assertConfigData(snapshot);
    const base=await fingerprint(snapshot);
    const bundle={kind:'pokefleet-config-context',version:1,base,scope:'当前任务页草稿',current:snapshot,fields:schema(),accounts:accounts().map((a,i)=>({id:a.id,index:i+1,label:a.label})),instructions:'只修改用户明确要求的字段。返回 kind=pokefleet-config-patch, version=1, base 保持本文件的值, changes 为字段和值的对象。无需修改的字段不输出；radio=true 自动关闭同组其他选项。不要添加密码、Token、启动指令、预约或 _resolvedCfg。不明确的先询问。',example:{kind:CONFIG_PATCH_KIND,version:1,base,changes:{'fleet-stamp-notification':true}}};
    download('PokeFleet-配置资料.json',JSON.stringify(bundle,null,2),'application/json');toast('配置资料已导出，可以和中文需求一起发给我','ok');
  }catch(e){toast(`导出失败：${e.message}`);}};
  importButton.onclick=()=>file.click();
  const previewChanges = async (patch, current, base, focusTarget = importButton) => {
    const preview=previewConfigPatch(patch,{current,base,fields:schema(),accountIds:accounts().map(a=>a.id)});
    // Validate using the real form builder, immediately restoring the original draft.
    try {apply(preview.snapshot);validate();} finally {apply(current);}
    const dialog=document.createElement('dialog');dialog.className='pf-dialog config-preview';
    dialog.innerHTML='<h2>检查配置改动</h2><p>确认后仅填入当前任务页草稿，再由你保存和启动。</p><table><thead><tr><th>设置</th><th>原值</th><th>新值</th></tr></thead><tbody></tbody></table><p class="dialog-error" role="alert"></p><div class="dialog-actions"><button data-cancel>取消</button><button class="primary" data-apply>确认填入</button></div>';
    const display=value=>typeof value==='boolean'?(value?'开启':'关闭'):typeof value==='object'?JSON.stringify(value):String(value??'');
    for(const change of preview.changes){const tr=document.createElement('tr');for(const value of [change.label,display(change.before),display(change.after)]){const td=document.createElement('td');td.textContent=value;tr.append(td);}dialog.querySelector('tbody').append(tr);}
    const close=()=>{dialog.close();dialog.remove();focusTarget.focus();};
    dialog.querySelector('[data-cancel]').onclick=close;dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.querySelector('[data-apply]').onclick=async()=>{try{
      if(await fingerprint(capture())!==base)throw Error('预览期间配置已改变，请重新生成预览');
      apply(preview.snapshot);save();close();toast(`已填入 ${preview.changes.length} 项改动，尚未启动任务`,'ok');
    }catch(e){dialog.querySelector('.dialog-error').textContent=e.message;}};
    document.body.append(dialog);dialog.showModal();
  };
  file.onchange=async()=>{const selected=file.files?.[0];file.value='';if(!selected)return;try{
    if(selected.size>2_000_000)throw Error('配置文件超过 2 MB');
    const current=capture(),base=await fingerprint(current);
    await previewChanges(JSON.parse(await selected.text()),current,base);
  }catch(e){toast(`配置未导入：${e.message}`);}};
  const input=document.getElementById('config-assistant-text'), generate=document.getElementById('config-assistant-generate'), error=document.getElementById('config-assistant-error');
  const recognized=document.createElement('div');recognized.className='quick-config-recognized';recognized.setAttribute('aria-label','已识别的配置预览');input.after(recognized);
  const hints=document.createElement('div');hints.className='quick-config-examples';input.before(hints);
  for(const [label,phrase]of [['车头集章','账号1-100，正序，车头模式运行盖章，没盖完的都盖章'],['按完成收队','集章按完成状态结束，上限20分钟'],['倒序执行','倒序'],['开启通知','开启集章通知']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;
    b.onclick=()=>{input.value=input.value.trim()?input.value.replace(/[，,；;\s]+$/,'')+'，'+phrase:phrase;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();};hints.append(b);
  }
  const showRecognized=changes=>{
    const fields=schema();recognized.replaceChildren();
    for(const [key,value]of Object.entries(changes??{})){
      if(key==='_taskOrder'||key==='fleet-pool=range'||key==='fleet-stamp-rally'&&!value)continue;
      const chip=document.createElement('span');const field=fields[key];
      const display=key==='_checkedTasks'?value.map(v=>tasks.find(t=>t[0]===v)?.[1]||v).join(' → '):field?.options?.find(o=>o.value===value)?.label??(typeof value==='boolean'?(value?'开启':'关闭'):String(value));
      chip.textContent=`${field?.label||key}：${display}`;recognized.append(chip);
    }
  };
  input.addEventListener('input',()=>{recognized.replaceChildren();error.textContent='';});
  generate.onclick=async()=>{error.textContent='';generate.disabled=true;try{
    const current=capture(),base=await fingerprint(current);
    const changes=parseChineseConfig(input.value,{current,tasks});
    showRecognized(changes);
    await previewChanges({kind:CONFIG_PATCH_KIND,version:1,base,changes},current,base,generate);
  }catch(e){showRecognized(e.changes);error.textContent=e.message;}finally{generate.disabled=false;}};
}
