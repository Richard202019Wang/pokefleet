import {taskIcon} from './task-icons.js';

const $ = id => document.getElementById(id);
const make = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};
const emit = (name, detail) => document.dispatchEvent(new CustomEvent(name, {detail}));
const common = ['item_cleanup', 'raider', 'stamp_rally', 'max_battler', 'box_cleanup', 'routing'];
const option = id => $(id)?.selectedOptions?.[0]?.textContent || '—';

export function installGuidedPlan() {
  const host = $('tab-fleet'), form = $('fleet-form'), taskBox = $('fleet-tasks');
  host.classList.add('guided-plan');
  const taskCard = $('plan-task-card');
  taskCard.querySelector('h3').textContent = '任务与配置';
  taskCard.querySelector('.card-description').textContent = '勾选任务，选择预设，调整启动顺序。';
  const source = $('plan-source');
  const sourceRow = source.querySelector('[name="fleet-cfg-src"]').closest('.dp-row');
  sourceRow.classList.add('guided-source');taskBox.after(sourceRow);
  const orderTitle = make('h3', 'guided-order-title', '启动顺序');sourceRow.after(orderTitle);
  const order = make('div', 'guided-order');order.id = 'guided-task-order';orderTitle.after(order);
  const behavior = make('p', 'guided-order-help', '按此顺序启动任务；等待完成后再执行下一个任务，请使用共生任务页。');order.after(behavior);
  const rolePanel=make('section','workbench-card guided-role-panel');rolePanel.id='guided-role-settings';$('plan-tasks').append(rolePanel);
  rolePanel.append(make('h3',null,'角色任务与配置'),make('p','card-description','账号和人数在「编队与角色」选择；这里决定各角色执行什么任务、使用哪套配置。'));
  const anchorToggle=$('fleet-anchor-own').closest('.dp-row');rolePanel.append(anchorToggle,$('fleet-anchor-task-box'));
  const soloToggle=$('fleet-solo-on').closest('.dp-row'),soloPlan=$('fleet-role-solo-preset').closest('.anchor-plan-box');
  rolePanel.append(soloToggle,soloPlan,$('plan-leader'));
  const syncRoles=()=>{soloPlan.hidden=!$('fleet-solo-on').checked;};
  $('fleet-solo-on').addEventListener('change',syncRoles);
  // Keep original IDs and form bindings while moving task configuration out of formation.
  for(const card of [$('plan-anchors'),$('plan-solo')]) {
    const jump=make('button','btn','设置角色任务 →');jump.type='button';jump.onclick=()=>{go('tasks');requestAnimationFrame(()=>rolePanel.scrollIntoView({block:'start'}));};card.append(jump);
  }
  $('plan-tasks').append(rolePanel);
  const previousSym=$('fleet-symbiosis-box'),sym=make('section','fleet-sym-box');sym.id=previousSym.id;
  const symHead=previousSym.querySelector('summary');
  if(symHead){const heading=make('div',symHead.className);heading.append(...symHead.childNodes);symHead.replaceWith(heading);}
  sym.append(...previousSym.childNodes);previousSym.replaceWith(sym);
  const files=make('section','workbench-card guided-files');files.id='guided-advanced';files.append(make('h3',null,'配置文件'));
  const assistant=$('config-assistant');
  files.append(assistant);
  source.querySelector('h3').textContent='预设库来源';
  taskCard.before(source,sym);$('plan-tasks').append(files);
  const taskNav=make('nav','guided-task-nav');taskNav.id='guided-task-nav';taskNav.setAttribute('aria-label','任务配置区域');
  const jumpLabel=make('label',null,'任务设置'),jumpSelect=make('select');
  jumpSelect.dataset.fleetTransient='true';jumpSelect.setAttribute('aria-label','定位任务设置');
  jumpSelect.add(new Option('前往设置区域…',''));
  for (const [target,label] of [[taskCard,'通用任务与预设'],[rolePanel,'角色任务'],[source,'预设库来源'],[sym,'共生任务页'],[files,'导入或导出配置']]) {
    jumpSelect.add(new Option(label,target.id));
  }
  jumpSelect.onchange=()=>{
    const target=$(jumpSelect.value);
    if (!target) return;
    if (target===files && assistant.tagName==='DETAILS') assistant.open=true;
    target.scrollIntoView({block:'start'});jumpSelect.value='';
  };
  jumpLabel.append(jumpSelect);taskNav.append(jumpLabel);
  document.querySelector('.plan-steps').after(taskNav);
  // The original selectors remain in the form for serialization; visible selects
  // send their changes back to them and never create another saved config layer.
  $('fleet-preset-rows').classList.add('guided-native-presets');
  const scheme = form.querySelector('.scheme-bar');form.before(scheme);
  const schemeTools = make('details', 'guided-scheme-tools');schemeTools.append(make('summary', null, '方案工具'));
  const utilities=make('div','guided-utility-menu');
  for (const id of ['scheme-export','scheme-import','scheme-file','scheme-default','scheme-del']) utilities.append($(id));
  schemeTools.append(utilities);scheme.append($('btn-schedule'),schemeTools);
  $('scheme-select').setAttribute('aria-label','已保存的轮换方案');
  $('scheme-load').textContent='载入方案';$('scheme-save').textContent='保存修改';$('btn-schedule').textContent='预约启动';
  document.addEventListener('click',event=>{if(schemeTools.open&&!schemeTools.contains(event.target))schemeTools.open=false;});
  schemeTools.addEventListener('keydown',event=>{if(event.key==='Escape'){schemeTools.open=false;schemeTools.querySelector('summary').focus();}});


  const summary = document.querySelector('.plan-summary');summary.classList.add('guided-summary');
  const compatibility = $('plan-summary-check');compatibility.hidden = true;
  summary.replaceChildren();
  const sh = make('div', 'guided-summary-heading');sh.append(make('h2', null, '执行预览'));summary.append(sh);
  const summaryBody = make('div');summaryBody.id = 'guided-summary-body';summary.append(summaryBody);
  const status = make('button', 'guided-status');status.type='button';status.id = 'guided-plan-status';status.setAttribute('aria-live', 'polite');summary.append(status, compatibility);
  const footer = form.querySelector('.fleet-actions');
  const prev = make('button', 'btn guided-prev', '‹ 上一步'), next = make('button', 'btn guided-next');prev.type = next.type = 'button';
  const pageSave=make('button','btn primary','保存当前共生页');pageSave.id='guided-save-page';pageSave.type='button';
  pageSave.onclick=()=>$('btn-fleet-sym-save').click();
  const saveStatus=make('span','guided-save-status','当前页自动保存');saveStatus.id='guided-save-status';saveStatus.setAttribute('role','status');
  document.addEventListener('pokefleet:page-save',event=>{const s=event.detail;saveStatus.textContent=s.state==='pending'?'当前页有未保存修改…':s.state==='saved'?'当前页已保存':`当前页保存失败：${s.error}`;saveStatus.dataset.state=s.state;});
  footer.prepend(prev, next, pageSave, saveStatus);
  const save = $('scheme-saveas');save.textContent = '保存为新方案';save.classList.add('guided-save');$('btn-fleet-start').before(save);
  $('btn-fleet-start').textContent = '检查并启动';
  const stepKeys = ['accounts','formation','tasks','finish'], stepNames = ['账号范围','编队与角色','任务与配置','收队规则'];
  const stepbar=document.querySelector('.plan-steps');
  stepKeys.forEach((key,i)=>{const b=stepbar.querySelector('[data-plan-step="'+key+'"]');b.querySelector('span').textContent=String(i+1).padStart(2,'0');b.querySelector('b').textContent=stepNames[i];stepbar.append(b);});
  let active = sessionStorage.getItem('pf-plan-step') || 'accounts';
  function go(key) {document.querySelector(`[data-plan-step="${key}"]`)?.click();}
  function navigation() {pageSave.hidden=active!=='tasks';saveStatus.hidden=active!=='tasks';taskNav.hidden=active!=='tasks';const i = stepKeys.indexOf(active);prev.disabled = i <= 0;next.hidden = i === 3;next.textContent = i < 3 ? '下一步 · ' + stepNames[i + 1] : '下一步';}
  prev.onclick = () => go(stepKeys[Math.max(0, stepKeys.indexOf(active) - 1)]);
  next.onclick = () => go(stepKeys[Math.min(3, stepKeys.indexOf(active) + 1)]);
  document.addEventListener('pokefleet:plan-step', e => {active = e.detail;navigation();refresh();});navigation();

  let facts = {count:0, tasks:[], error:'请选择任务并检查设置'}, refreshing = false;
  document.addEventListener('pokefleet:plan-facts', e => {facts = e.detail;renderSummary();});
  function refresh() {
    if (refreshing) return;refreshing = true;
    requestAnimationFrame(() => {
      refreshing = false;if(document.hidden||host.hidden)return;syncRoles();
      for(const row of rolePanel.querySelectorAll('.task-grid label')){const cb=row.querySelector('input[type=checkbox]');if(cb&&!row.querySelector('.guided-task-icon'))row.append(taskIcon(cb.value));}
      for (const row of taskBox.children) {
        const cb = row.querySelector('input[type="checkbox"]');if (!cb) continue;
        row.style.order = String(common.includes(cb.value) ? common.indexOf(cb.value) : 100);
        if (!row.querySelector('.guided-task-icon')) row.querySelector('label').append(taskIcon(cb.value));
      }
      const selected = [...taskBox.querySelectorAll('.fleet-task-row')].filter(r => r.querySelector('input').checked);
      const src = document.querySelector('[name="fleet-cfg-src"]:checked')?.value;
      const state = selected.map(r => {
        const type = r.dataset.taskRow, native = $('fleet-preset-rows').querySelector(`select[data-task="${type}"]`);
        return {type, label:r.querySelector('label').childNodes[1]?.textContent || type,
          value:native?.value, disabled:!native || native.disabled,
          options:native ? [...native.options].map(o => [o.value, o.textContent]) : []};
      });
      const signature = JSON.stringify([state, src]);
      if (order.dataset.signature !== signature) {
        order.dataset.signature = signature;order.replaceChildren();
        if (!state.length) order.append(make('p','guided-empty','从上方勾选任务，已选任务会出现在这里。'));
        for (const [i, row] of state.entries()) {
          const card = make('div', 'guided-task-card');card.dataset.guidedTask = row.type;
          card.append(make('span','guided-task-number',String(i+1)),taskIcon(row.type),make('strong',null,row.label));
          const moves = make('div','guided-moves');
          for (const [direction,text] of [['up','↑'],['down','↓']]) {
            const b=make('button','btn',text);b.type='button';b.dataset.guidedMove=direction;b.setAttribute('aria-label',(direction==='up'?'提前':'延后')+'启动'+row.label);b.disabled=direction==='up'?i===0:i===state.length-1;
            b.onclick=()=>{emit('pokefleet:plan-move',{task:row.type,direction});refresh();};moves.append(b);
          }card.append(moves);
          if(src==='preset') {
            const label=make('label','guided-preset','使用预设'),select=make('select');select.dataset.fleetTransient='true';select.setAttribute('aria-label',row.label+'使用预设');
            for(const [value,text] of row.options){const opt=make('option',null,text);opt.value=value;select.append(opt);}if(!row.options.length)select.append(make('option',null,'无该类型的预设'));
            select.value=row.value||'';select.disabled=row.disabled;select.onchange=()=>{const native=$('fleet-preset-rows').querySelector(`select[data-task="${row.type}"]`);if(native){native.value=select.value;native.dispatchEvent(new Event('change',{bubbles:true}));}refresh();};label.append(select);card.append(label);
            const view=make('button','guided-preset-view','查看预设');view.type='button';view.disabled=row.disabled||!row.value;view.onclick=()=>emit('pokefleet:plan-preset',row.type);card.append(view);
          } else card.append(make('span','guided-task-source',src==='assigned'?'使用各号已分配预设':'使用服务端配置'));
          order.append(card);
        }
      }
      // Empty sections do not leave blank cards when Stamp Rally is disabled.
      $('plan-stamps').hidden=![...$('plan-stamps').children].some(n=>n.id?.startsWith('fleet-stamp-')&&!n.hidden);
      emit('pokefleet:plan-request');
    });
  }
  function renderSummary() {
    const mode=document.querySelector('[name="fleet-pool"]:checked')?.value;
    const range=mode==='range'?`#${$('fleet-range-from').value}–#${$('fleet-range-to').value}`:mode==='names'?'名字名单（启动前逐项核对）':mode==='selected'?'已选账号':'全部非保留账号';
    const batch=Math.max(0,Number($('fleet-batch-size').value)||0),smart=$('fleet-auto-size').checked;
    const formation=[$('fleet-tether').checked?'车头带队':'逐号独立',`每批${smart?'当前预计 ':''}${batch} 个${smart?' · 随可用名额调整':''}`];
    const extra=[];if($('fleet-solo-on').checked)extra.push('独立小号已开启');if($('fleet-leader-own').checked)extra.push('车头使用独立方案');if($('fleet-anchor-own').checked)extra.push('主副大号使用独立任务');
    if(extra.length)formation.push(...extra);else if($('fleet-tether').checked&&batch)formation.push(`1 个车头 + ${Math.max(0,batch-1)} 个跟随`);
    const refill=$('fleet-refill-mode').value==='individual';
    if(refill)formation.splice(0,formation.length,`独立账号 · 单号完成即补位`,`同时最多 ${$('fleet-refill-concurrency').value} 个，受可用名额限制`);
    const raidCount=$('fleet-battle-raid-count').checked && ($('fleet-anchor-own').checked || $('fleet-solo-on').checked);
    const battle=$('fleet-battle-mode').value==='status'||raidCount,stamp=facts.tasks.some(t=>t.type==='stamp_rally');
    let end=[];
    if(raidCount)end.push(`互动场次：${option('fleet-battle-raid-kind')} · 目标来自各任务 max_raids`, '达标后等待战斗与捕捉结束');
    if(battle){end.push($('fleet-battle-observe').checked?'战斗状态仅观察':$('fleet-battle-threshold').checked?`战斗达标门槛：${$('fleet-battle-value').value}${option('fleet-battle-kind')}`:'整组战斗任务达到完成条件');end.push($('fleet-battle-timeout').checked?`战斗上限 ${$('fleet-battle-max-min').value} 分钟`:'战斗不设时间上限');if($('fleet-battle-wait').checked)end.push('提前达标后保护战斗与抓奖励');if($('fleet-battle-tail-on').checked)end.push(`到时保护收尾 · 最长 ${$('fleet-battle-tail-min').value} 分钟`);}
    if(stamp){end.push(`集章：${option('fleet-stamp-end')}`,`每轮读完等待 ${$('fleet-stamp-poll').value} 秒 · 并发 ${$('fleet-stamp-concurrency').value}`);}
    if(!battle||stamp||$('fleet-battle-observe').checked)end.push(`Timer ${$('fleet-soak-min').value} 分钟${$('fleet-early-exit').checked?' · 允许提前收工':''}`);
    if(refill)end=[$('fleet-onboard').checked?`先初始化（最多 ${$('fleet-refill-onboard').value} 分钟），读回确认后开战`:'跳过初始化',`单号上限 ${$('fleet-refill-max').value} 分钟`,`无进展 ${$('fleet-refill-idle').value} 分钟复核`,`保护收尾 ${$('fleet-refill-protect').value} 分钟 · ${option('fleet-refill-action')}`,option('fleet-refill-completion'),`启动失败重试 ${$('fleet-refill-retry-startup').value} 次 · 超时 ${$('fleet-refill-retry-timeout').value} 次 · 无进展 ${$('fleet-refill-retry-idle').value} 次`];
    const blocks=[['账号','accounts',[`${range} · 可用 ${facts.count} 个`,option('fleet-account-order')]],['编队','formation',formation],['任务启动顺序','tasks',facts.tasks.length?facts.tasks.map((t,i)=>`${i+1}. ${t.label} · ${t.preset}`):['尚未选择通用任务']],['结束条件','finish',end]];
    if($('fleet-sym-enabled').checked)blocks[2][2].push('共生已开启 · 此处仅显示当前任务页');
    const signature=JSON.stringify(blocks);
    if(summaryBody.dataset.signature!==signature){summaryBody.dataset.signature=signature;summaryBody.replaceChildren();for(const [title,step,lines]of blocks){const box=make('section','guided-summary-block'),head=make('div');head.append(make('h3',null,title));const edit=make('button',null,'编辑');edit.type='button';edit.onclick=()=>go(step);head.append(edit);box.append(head);for(const line of lines)box.append(make('p',null,line));summaryBody.append(box);}}
    status.disabled=!facts.error;const statusText=facts.error?'有设置需要修改，点击定位：'+facts.error:'草稿已填写 · 启动时检查账号与任务';if(status.textContent!==statusText)status.textContent=statusText;status.style.cursor=facts.error?'pointer':'';status.onclick=()=>{document.getElementById('plan-check-panel')?.setAttribute('open','');document.getElementById('plan-check-panel')?.scrollIntoView({block:'start'});};status.dataset.valid=String(!facts.error);
  }
  let typingTimer;
  function changed(event) {
    if (event.target.dataset.fleetTransient || event.isComposing) return;
    clearTimeout(typingTimer);
    if (event.type==='input' && event.target.matches('textarea,input[type=text],input[type=search]')) {
      typingTimer=setTimeout(refresh,160);
    } else refresh();
  }
  form.addEventListener('input',changed);form.addEventListener('change',changed);
  form.addEventListener('compositionend',changed);
  new MutationObserver(refresh).observe(taskBox,{childList:true});
  new MutationObserver(refresh).observe($('fleet-preset-rows'),{childList:true,subtree:true});
  new MutationObserver(refresh).observe($('fleet-pool-selected-n'),{childList:true,characterData:true,subtree:true});
  new MutationObserver(refresh).observe(host,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('pokefleet:refresh',refresh);
  document.addEventListener('visibilitychange',refresh);refresh();
}
