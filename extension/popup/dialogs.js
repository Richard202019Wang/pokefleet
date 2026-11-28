import {refillRuleText} from '../lib/run_insights.js';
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

export function reviewStart(pages, accountLabel, taskLabels = new Map(), options = {}) {
  return new Promise(resolve => {
    const dialog=document.createElement('dialog');dialog.className='pf-dialog start-dialog';
    dialog.innerHTML='<h2>这次会执行什么</h2><p>检查账号、每页任务、时间和重试规则，确认后才开始上号。</p><div class="start-pages"></div><div class="dialog-actions"><button data-cancel>返回修改</button><button class="primary" data-start>确认启动</button></div>';
    const intro=document.createElement('p');
    const unique=new Set(pages.flatMap(p=>p.cfg.poolIds??[]));
    intro.textContent=`${pages.length} 个任务页，账号池合计 ${unique.size} 个不同账号；共生整体 ${options.outerLoops??1} 轮。启动前清理本工作组可管理的非保留账号，互动大号单独管理。保留账号 ${(options.keepIds??[]).length} 个。`;
    dialog.querySelector('.start-pages').before(intro);
    if(options.keepIds?.length){const keep=document.createElement('details');const sum=document.createElement('summary');sum.textContent='查看保留账号';keep.append(sum);const names=document.createElement('p');names.textContent=options.keepIds.map(accountLabel).join('、');keep.append(names);intro.after(keep);}
    for(const page of pages){
      const c=page.cfg,section=document.createElement('section');section.className='start-review';
      const heading=document.createElement('h3');heading.textContent=page.name;section.append(heading);
      const taskNames=types=>(types??[]).map(t=>taskLabels.get(t)||t).join(' → ');
      const ids=[...(c.poolIds??[])];if(c.accountOrder==='reverse')ids.reverse();
      const lines=[`账号：${ids.length} 个 · ${c.accountOrder==='reverse'?'倒序':'正序'} · ${c.refill?.enabled?'同时最多 '+c.refill.concurrency+' 个（受可用名额限制）':'每批 '+(c.autoBatchSize?'按会话名额自动计算':c.batchSize)} · 本页循环 ${c.loops??1} 次`,
        `首个：${ids.length?accountLabel(ids[0]):'无'}；末个：${ids.length?accountLabel(ids.at(-1)):'无'}`,
        `编队：${c.tether?'车头带队':'逐号独立'}${c.soloEnabled?' · 含独立小号':''}${c.anchorIds?.length?' · 大号 '+c.anchorIds.map(accountLabel).join('、'):''}`,
        `通用任务：${taskNames(c.taskTypes)||'无'}${c.leaderTaskTypes?.length?'\n车头独立任务：'+taskNames(c.leaderTaskTypes):''}${c.soloTaskTypes?.length?'\n独立小号任务：'+taskNames(c.soloTaskTypes):''}`,
        `集章：${c.stampEndMode==='timer'?'按 Timer':'按完成状态'} · ${c.stampScope==='all'?'盖满站点':'领取奖励'} · Timer 上限 ${Math.round(c.soakMs/60000*100)/100} 分钟`,
        `Raid / Max：${c.battleFinish?.mode==='status'?'按完成状态'+(c.battleFinish.waitForBattle?'，等待战斗及抓奖励结束':''):'按 Timer'}；异常后${c.onBatchFailure==='skip'?'记录并跳过继续':'停下等待处理'}`];
      if(c.refill?.enabled){
        lines.splice(4,2,`完成方式：${c.refill.completion==='task'?'任务结束／没票／没粒子，不要求有限场次':c.refill.completion==='wins'?'只算胜利，目标取各号 max_raids':'胜负都算，目标取各号 max_raids'}`,refillRuleText(c.refill));
        lines.push('重试在本页待执行账号派发完后安排；重新派发任务，不接着上次战斗。');
      }
      if (c.coordEnabled && c.coordPoints?.length) {
        const first=c.coordPoints[0],last=c.coordPoints.at(-1),index=pages.indexOf(page);
        const previous=options.previousRoutes?.[index],now=options.routeSummary?.[index];
        lines.push((c.coordRouteName||'当前任务坐标')+' · 末站 '+last.lat+', '+last.lon);
        if(previous&&now&&previous.name===page.name)lines.push(now.hash===previous.hash?'坐标与上次启动相同':'坐标已更换 · 上次 '+previous.count+' 站 → 本次 '+now.count+' 站');
        const mode = { tour: '每号走完全部站', per_batch: '每批换一站', per_loop: '每轮换一站', fixed: '固定用首站' }[c.coordMode];
        lines.push(`坐标路线：${c.coordPoints.length} 站 · 首站 ${first.lat}, ${first.lon} · ${mode} · 并发 ${c.coordConcurrency} 个账号 · 每站 ${c.coordDwellMs / 1000} 秒 · 扫描${c.coordScan ? '开启' : '关闭'} · Researcher ${c.coordResearcher ? '开启' : '关闭'}`);
      }
      if(c.tether)lines.push('车头按本批已上线账号的冷却时间选择，其余编队成员跟随。');
      if(c.soloEnabled)lines.push('独立小号：'+(c.soloIds?.length?c.soloIds.map(accountLabel).join('、'):'按批次顺序取前 '+(c.soloCount||1)+' 个'));
      const finite=c.bundleConfigs?.raider?.max_raids;
      if(c.taskTypes?.includes('raider'))lines.push(c.configSource==='bundle'?`团战场次目标：${finite>0?finite:'未设置有限上限；以任务完成条件及时间限制为准'}`:'团战目标来自所选预设／账号配置；按场次模式会在上号前校验。');
      lines.push(`预设来源：${({bundle:'导入配置',preset:'指定预设',assigned:'账号分配',server:'服务端配置'})[c.configSource]??c.configSource??'默认'}；任务启动间隔 ${Math.round((c.taskGapMs??0)/1000)} 秒；批间隔 ${Math.round((c.batchGapMs??0)/1000)} 秒`);
      for(const plan of c.anchorPlans??[])lines.push(`${plan.slot==='primary'?'主':'副'}大号任务：${taskNames(plan.taskTypes)} · ${plan.configSource}`);
      if(c.candy?.enabled){lines.push(c.candy.preview?'Candy：仅预览，不消耗':'Candy：实际喂糖果');for(const [name,rule]of [['普通',c.candy.regular],['XL',c.candy.xl]])if(rule.enabled)lines.push(`${name}每号≤${rule.accountCap}，每批≤${rule.budget}，每号保留 ${rule.reserve}`);}
      for(const line of lines){const p=document.createElement('p');p.textContent=line;section.append(p);}dialog.querySelector('.start-pages').append(section);
    }
    const finish=value=>{dialog.close();dialog.remove();resolve(value);};
    dialog.querySelector('[data-cancel]').onclick=()=>finish(false);dialog.querySelector('[data-start]').onclick=()=>finish(true);dialog.oncancel=e=>{e.preventDefault();finish(false);};
    document.body.append(dialog);dialog.showModal();
  });
}
