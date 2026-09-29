import {EFFECTS,adventureConfig} from '../lib/adventure_effect.js';
const el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(tag==='button'){e.type='button';e.className='btn ghost';}return e;};
export function adventureForm(value={bonus_type:1,mode:'once',times:3}){
 const box=el('div'),grid=el('div');grid.className='roster-grid';box.append(grid);
 const field=(text,control)=>{const label=el('label',text);label.className='roster-field';control.setAttribute('aria-label',text);label.append(control);grid.append(label);return control;};
 const effect=field('冒险效果',el('select'));for(const [id,name]of EFFECTS)effect.append(new Option(name,id));
 const mode=field('开启方式',el('select'));for(const [id,name]of [['once','开启一次 · Activate Once'],['times','开启指定次数 · Activate x Times'],['auto','持续开启 · Switch On']])mode.append(new Option(name,id));
 const count=field('总开启次数',el('input'));count.type='number';count.min=1;count.max=100;count.step=1;
 const note=el('p','每个号实时匹配精灵及第一蓄力招式。没有匹配精灵、效果不可用或资源不足则跳过。自动开启会消耗星尘和糖果；指定次数由 LPM 续开，仍受每批运行时长限制；停止任务或轮换收队时关闭续开，已生效效果自然到期。');note.className='muted';box.append(note);
 const read=()=>adventureConfig({bonus_type:Number(effect.value),mode:mode.value,times:Number(count.value)});
 const set=v=>{effect.value=String(v.bonus_type??1);mode.value=v.mode||'once';count.value=v.times||3;count.disabled=mode.value!=='times';};set(value);mode.onchange=()=>{count.disabled=mode.value!=='times';};
 return {element:box,read,set};
}
export function installAdventureConfig({call,toast,onSaved=()=>{}}){
 const target=document.getElementById('fleet-tasks');if(!target)return;
 const panel=el('details');panel.id='adventure-config-panel';panel.append(el('summary','冒险效果设置（选用时展开）'));const form=adventureForm(),actions=el('div');actions.className='roster-actions';
 const save=el('button','保存为冒险效果默认配置'),preset=el('button','另存为冒险效果预设'),name=el('input');name.placeholder='预设名称';name.setAttribute('aria-label','冒险效果预设名称');
 save.className='btn primary';
 const status=el('p');status.setAttribute('role','status');
 save.onclick=async()=>{try{await call('adventureSaveConfig',{config:form.read()});status.textContent='默认配置已保存；选中冒险效果任务后生效。';toast(status.textContent,'ok');}catch(e){status.textContent=e.message;}};
 preset.onclick=async()=>{try{if(!name.value.trim())throw Error('请填写预设名称');await call('savePreset',{preset:{name:name.value.trim(),taskType:'adventure_effect',config:form.read()}});status.textContent='预设已保存，可分别分配给普通号、车头、主副大号及自主小号。';await onSaved();}catch(e){status.textContent=e.message;}};
 const stop=el('button','停止当前空间的冒险效果续开');stop.onclick=async()=>{try{await call('adventureStop');status.textContent='已停止自动续开；现有效果自然到期。';}catch(e){status.textContent=e.message;}};
 const review=el('button','查看冒险效果结果');review.onclick=async()=>{try{const rows=await call('adventureStatus');status.replaceChildren();for(const row of rows.slice(-100).reverse()){const p=el('p',row.account+' · '+(row.message||row.status));status.append(p);}const uncertain=rows.filter(r=>r.reviewActivation);if(uncertain.length){const ack=el('button','我已在 LPM 核对这些不确定结果，允许以后重新开启');ack.onclick=async()=>{await call('adventureAcknowledge',{ids:uncertain.map(r=>r.id)});status.textContent='核对记录已确认；未启动任何效果。';};status.append(ack);}}catch(e){status.textContent=e.message;}};
 actions.append(save,name,preset,stop,review);panel.append(form.element,actions,status);target.after(panel);
 void call('adventureConfig').then(v=>{if(v)form.set(v);}).catch(e=>{status.textContent=e.message;});
 return panel;
}
