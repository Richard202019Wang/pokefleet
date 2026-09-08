// Browser prompt() is unsupported by Electron. These dialogs work in both runtimes.
export function askName(title, initial = '') {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'pf-dialog';
    dialog.innerHTML = '<form><h2></h2><label>名称<input name="name" autocomplete="off" maxlength="120" required></label><p class="dialog-error" role="alert"></p><div class="dialog-actions"><button type="button" data-cancel>取消</button><button type="submit" class="primary">保存</button></div></form>';
    dialog.querySelector('h2').textContent = title;
    const input = dialog.querySelector('input'); input.value = initial;
    const finish = value => { dialog.close(); dialog.remove(); previous?.focus(); resolve(value); };
    dialog.querySelector('[data-cancel]').onclick = () => finish(null);
    dialog.oncancel = event => { event.preventDefault(); finish(null); };
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault(); const value = input.value.trim();
      if (!value) { dialog.querySelector('.dialog-error').textContent = '请输入名称'; input.focus(); return; }
      finish(value);
    };
    document.body.append(dialog); dialog.showModal(); input.focus(); input.select();
  });
}

export async function withButtons(ids, operation, onError) {
  const buttons = ids.map(id => document.getElementById(id)).filter(Boolean);
  if (buttons.some(button => button.dataset.saving === 'true')) return;
  const disabled = buttons.map(button => button.disabled);
  buttons.forEach(button => { button.disabled = true; button.dataset.saving = 'true'; });
  try { return await operation(); } catch (error) { onError(error?.message ?? String(error)); }
  finally { buttons.forEach((button, i) => { button.disabled = disabled[i]; delete button.dataset.saving; }); }
}

export function reviewStart(pages, accountLabel, taskLabels = new Map()) {
  return new Promise(resolve => {
    const dialog=document.createElement('dialog');dialog.className='pf-dialog start-dialog';
    dialog.innerHTML='<h2>检查并启动</h2><p>确认这次要执行的账号、角色和结束规则。</p><div class="start-pages"></div><div class="dialog-actions"><button data-cancel>返回修改</button><button class="primary" data-start>确认启动</button></div>';
    for(const page of pages){
      const c=page.cfg,section=document.createElement('section');section.className='start-review';
      const heading=document.createElement('h3');heading.textContent=page.name;section.append(heading);
      const taskNames=types=>(types??[]).map(t=>taskLabels.get(t)||t).join(' → ');
      const ids=[...(c.poolIds??[])];if(c.accountOrder==='reverse')ids.reverse();
      const lines=[`账号：${ids.length} 个 · ${c.accountOrder==='reverse'?'倒序':'正序'} · 每批 ${c.autoBatchSize?'按会话名额自动计算':c.batchSize}`,
        `首个：${ids.length?accountLabel(ids[0]):'无'}；末个：${ids.length?accountLabel(ids.at(-1)):'无'}`,
        `编队：${c.tether?'车头带队':'逐号独立'}${c.soloEnabled?' · 含独立小号':''}${c.anchorIds?.length?' · 大号 '+c.anchorIds.map(accountLabel).join('、'):''}`,
        `通用任务：${taskNames(c.taskTypes)||'无'}${c.leaderTaskTypes?.length?'\n车头独立任务：'+taskNames(c.leaderTaskTypes):''}${c.soloTaskTypes?.length?'\n独立小号任务：'+taskNames(c.soloTaskTypes):''}`,
        `集章：${c.stampEndMode==='timer'?'按 Timer':'按完成状态'} · ${c.stampScope==='all'?'盖满站点':'领取奖励'} · Timer 上限 ${Math.round(c.soakMs/60000*100)/100} 分钟`,
        `Raid / Max：${c.battleFinish?.mode==='status'?'按完成状态'+(c.battleFinish.waitForBattle?'，等待战斗及抓奖励结束':''):'按 Timer'}；异常后${c.onBatchFailure==='skip'?'记录并跳过继续':'停下等待处理'}`];
      for(const plan of c.anchorPlans??[])lines.push(`${plan.slot==='primary'?'主':'副'}大号任务：${taskNames(plan.taskTypes)} · ${plan.configSource}`);
      if(c.candy?.enabled){lines.push(c.candy.preview?'Candy：仅预览，不消耗':'Candy：实际喂糖果');for(const [name,rule]of [['普通',c.candy.regular],['XL',c.candy.xl]])if(rule.enabled)lines.push(`${name}每号≤${rule.accountCap}，每批≤${rule.budget}，每号保留 ${rule.reserve}`);}
      for(const line of lines){const p=document.createElement('p');p.textContent=line;section.append(p);}dialog.querySelector('.start-pages').append(section);
    }
    const finish=value=>{dialog.close();dialog.remove();resolve(value);};
    dialog.querySelector('[data-cancel]').onclick=()=>finish(false);dialog.querySelector('[data-start]').onclick=()=>finish(true);dialog.oncancel=e=>{e.preventDefault();finish(false);};
    document.body.append(dialog);dialog.showModal();
  });
}
