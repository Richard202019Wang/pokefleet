import {installTrainingPicker} from './training-batch.js';
import {TRAINING_DEFAULTS,moveLabel,speciesLabel,evolutionTargets,evolutionBranches,movePools} from '../lib/training_plan.js';

const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const button=(text,fn,cls='ghost')=>{const b=el('button',cls,text);b.type='button';b.onclick=fn;return b;};
const states={queued:'已排队',running:'培养中',waiting:'等待空闲',paused:'已暂停',review:'结果待核对',done:'已结束',closed:'已结束',failed:'未完成',partial:'部分完成',skipped:'已跳过'};
export function createTrainingUI({send,toast,container,getAccounts,getSnapshot}) {
  let catalog=null,rows=[],preview=null,job=null,busy=false,poll=null,picker=null,opened=false,draft=null,selectionRule=null,sourceAnchor=null,refreshTimer=null,refreshStamp=null;
  const css=el('link');css.rel='stylesheet';css.href=new URL('./training.css',import.meta.url).href;document.head.append(css);
  const dialog=el('div','training-dialog training-workspace');dialog.setAttribute('aria-labelledby','training-title');
  const header=el('header','training-header'),heading=el('div');heading.append(el('h2','','批量精灵培养'),el('p','muted','进化 → 强化 → 技能。可直接开始轮换，账号上线后核对资源并连续培养。'));heading.firstChild.id='training-title';
  header.append(heading);
  const main=el('div','training-main'),form=el('form','training-form'),progress=el('section','training-progress'),result=el('section','training-preview');form.onsubmit=e=>e.preventDefault();
  const message=el('p','training-message');message.setAttribute('role','status');
  const footer=el('footer','training-footer'),check=button('预览费用（可选）',()=>makePreview(),'primary'),start=button('开始轮换培养',()=>startPlan(),'primary');start.disabled=true;
  footer.append(message,check,start);main.append(form,result,progress);dialog.append(header,main,footer);container.append(dialog);

  const call=async(cmd,args={})=>{const r=await send({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;};
  async function ensureCatalog(){return catalog??=await call('trainingCatalog');}
  function setMessage(text,error=false){message.textContent=text;message.classList.toggle('error',error);}
  function dirty(){preview=null;result.replaceChildren();start.disabled=!selectionRule||!!job?.pending||['queued','running','waiting'].includes(job?.state);start.textContent='按规则开始培养';setMessage('按当前设置直接开始；也可先预览费用。');}
  function field(label,control,hint=''){const wrap=el('label','training-field');wrap.append(el('span','',label),control);if(hint)wrap.append(el('small','muted',hint));return wrap;}
  function select(name,options,value){const s=el('select');s.name=name;for(const [v,label] of options){const o=el('option','',label);o.value=v;s.append(o);}s.value=String(value);return s;}
  function number(name,value,min=0,step=1){const n=el('input');n.type='number';n.name=name;n.min=min;n.step=step;n.value=value??'';if(value===null)n.placeholder='不限';return n;}
  function toggle(name,label,checked=false){const n=el('input');n.type='checkbox';n.name=name;n.checked=checked;const l=el('label','training-toggle');l.append(n,el('span','',label));return l;}
  function section(title){const s=el('section','training-section');s.append(el('h3','',title));form.append(s);return s;}
  function controls(){const data=new FormData(form),o={...TRAINING_DEFAULTS};for(const k of Object.keys(o)){
    if(['fastTargets','chargedTargets','secondTargets'].includes(k))o[k]=[...form.querySelector(`[name=${k}]`).selectedOptions].map(x=>Number(x.value));
    else if(typeof o[k]==='boolean')o[k]=data.has(k);
    else if(data.has(k))o[k]=data.get(k);
  }
    o.trainSecond=data.has('trainSecond');o.secondUnlockedOnly=true;if(!o.trainSecond)o.secondTargets=[];
    const choice=String(data.get('targetIdentity')||'').split(':');o.targetDex=Number(choice[0])||0;o.targetForm=Number(choice[1])||0;return o;
  }
  function populateMoves(){
    const options=controls(),first=sourceAnchor||rows[0];if(!first)return;let r=options.evolve==='target'?{...first,speciesId:options.targetDex,form:options.targetForm}:first;
    if(options.evolve==='highest')for(let i=0;i<4;i++){const branches=evolutionBranches(catalog,r);if(branches.length!==1)break;r={...r,speciesId:branches[0].target_dex_id,form:branches[0].target_form||0};}
    const pool=movePools(catalog,r); const elite=form.elements.elite.checked;
    for(const [name,ids,extras]of [['fastTargets',pool?.fast,pool?.eliteFast],['chargedTargets',pool?.charged,pool?.eliteCharged],['secondTargets',pool?.charged,pool?.eliteCharged]]){
      const select=form.elements[name],chosen=new Set([...select.selectedOptions].map(x=>Number(x.value)));select.replaceChildren();
      for(const id of [...new Set([...(ids??[]),...(extras??[])])]){const o=el('option','',`${moveLabel(catalog,id)}${!ids?.includes(id)?' · 厉害学习器限定':''}`);o.value=id;o.disabled=!elite&&!ids?.includes(id);o.selected=chosen.has(id)&&!o.disabled;select.append(o);}
    }
  }
  function drawForm(saved=null){
    form.replaceChildren();if(!sourceAnchor){form.append(el('p','muted','请在上方选择账号范围并读取精灵，再设置培养数量。'));check.hidden=true;start.hidden=true;return;}
    check.hidden=false;start.hidden=false;start.disabled=!selectionRule||!!job?.pending||['queued','running','waiting'].includes(job?.state);
    const summary=el('div','training-picked');summary.append(el('strong','',`${selectionRule?.accountIds.length||0} 个账号 · 每号 ${selectionRule?.policy==='all'?'全部匹配精灵':(selectionRule?.perAccount||1)+' 只'} · 当前优先候选 ${rows.length} 只`),el('p','muted',rows.slice(0,5).map(r=>`${r.name} · CID ${r.credentialId} · Lv.${r.level??'?'}`).join('；')+(rows.length>5?'…':'')));
    if(selectionRule)summary.append(el('p','muted','执行时读取最新背包并自动补选，已达标精灵不重复培养。预算按每只精灵设置，同账号资源共享。'));
    form.append(summary);
    const mode=section('执行模式');mode.append(field('账号处理方式',select('execution',[['online','仅培养已在线账号'],['rotation','账号轮换培养（逐个上线、完成后下线）']],'rotation')),el('p','muted','轮换按账号分组，同账号精灵连续培养。直接开始时只轮换一遍；每个账号上线后核对资源，能培养就立即执行，资源不足则跳过。可选费用预览会额外轮换读取一遍。保留原本在线的账号，不挤占已有会话。'));

    const evo=section('2. 统一进化与强化目标'),grid=el('div','training-grid');
    const evolution=select('evolve',[['keep','保持当前阶段'],['target','指定进化阶段'],['highest','最高可达阶段']], 'keep');
    const targets=[...new Map([sourceAnchor].flatMap(r=>evolutionTargets(catalog,r)).map(t=>[`${t.dex}:${t.form}`,t])).values()];
    const target=select('targetIdentity',[['','请选择目标阶段'],['keep','保持当前进化阶段'],['highest','沿唯一分支进化到最高阶段'],...targets.map(t=>[`${t.dex}:${t.form}`,`${t.label}${t.block?' · 需核实条件':''}`])],'keep');
    evolution.hidden=true;target.required=true;
    const route=el('p','muted training-route');
    const syncTarget=()=>{evolution.value=['keep','highest'].includes(target.value)?target.value:'target';const t=targets.find(t=>`${t.dex}:${t.form}`===target.value);route.textContent=t?'完整路线：'+t.path.map(p=>speciesLabel(catalog,p.dex,p.form)).join(' → '):target.value==='highest'?'存在多个分支时请选明确目标。':target.value===''?'请为当前精灵选择进化目标。':'保持每只精灵当前阶段。';populateMoves();};
    const power=select('power',[['keep','不强化'],['level','指定等级'],['max','最高可达等级（自动计算）']],'keep'),level=number('targetLevel',40,1,.5);level.disabled=true;
    const levelField=field('目标等级',level),maxHint=el('p','muted','目标等级：自动计算训练师、游戏和资源允许的最高等级；超过 40 级需允许 XL 糖果。');maxHint.dataset.maxLevelHint='true';
    const syncPower=()=>{level.disabled=power.value!=='level';levelField.hidden=power.value!=='level';maxHint.hidden=power.value!=='max';};
    grid.append(evolution,field('进化到哪个阶段 / 分支',target),field('强化方式',power),levelField,maxHint);
    target.onchange=syncTarget;
    power.onchange=syncPower;
    evo.append(grid,route,toggle('partial','资源不足时做到可达部分（关闭时，达不到指定目标的精灵跳过）'),el('p','muted','“最高阶段”遇到多分支会要求指定目标；临时形态、Mega 与随机进化不混入普通进化。'));
    const budget=section('3. 糖果与资源限额'),resources=el('div','training-grid');
    for(const [k,label]of [['dust','星尘'],['candy','同族糖果'],['xl','XL 糖果']])resources.append(field(`${label}最多消耗`,number(k+'Budget',null)),field(`${label}至少保留`,number(k+'Reserve',0)));
    const budgetDetails=el('details'),budgetSummary=el('summary','','更多资源预算与保留量');budgetDetails.append(budgetSummary,resources);
    budget.append(toggle('allowCandy','使用现有同族糖果（强化、进化通常需要）',true),toggle('allowXL','允许使用 XL 糖果（高等级强化需要）'),toggle('useRareCandy','同族糖果不足时，使用神奇糖果补足'),toggle('useRareXL','XL 糖果不足时，使用神奇糖果 XL 补足'),budgetDetails);
    const rare=el('div','training-grid');for(const[k,label]of [['rare','神奇糖果'],['rareXL','神奇糖果 XL']])rare.append(field(`${label}每只最多使用`,number(k+'Budget',null)),field(`${label}账号至少保留`,number(k+'Reserve',0)));budgetDetails.append(rare);budget.append(el('p','muted','神奇糖果默认关闭，开启后只补足计划所需的差额；预览不消耗资源。预算按每只精灵计算，账号资源共享。'));
    const moves=section('4. 统一目标技能'),moveGrid=el('div','training-grid');
    const unlocked=rows.filter(r=>Number(r.moveCharged2)>0).length;
    const secondToggle=toggle('trainSecond',`同时培养已解锁的第二 Charge（当前 ${unlocked} 只已解锁）`);secondToggle.firstChild.disabled=!unlocked;
    for(const [name,label]of [['fastTargets','Fast · 普通招式'],['chargedTargets','Charge · 第一蓄力槽'],['secondTargets','Charge · 第二蓄力槽']]){
      const s=select(name,[],'');s.multiple=true;s.size=5;const search=el('input');search.type='search';search.placeholder='搜索名称 / 编号';search.setAttribute('aria-label','搜索'+label);
      search.oninput=()=>{const q=search.value.toLowerCase();for(const o of s.options)o.hidden=!o.textContent.toLowerCase().includes(q);};
      const f=field(label,s,'不选则保留。可按 Ctrl / ⌘ 多选，命中任意一个就停止。');if(name==='secondTargets'){f.dataset.secondSlot='true';f.hidden=true;s.disabled=true;}f.insertBefore(search,s);f.append(button('清除此槽目标',()=>{for(const o of s.options)o.selected=false;dirty();}));moveGrid.append(f);
    }
    const syncSecond=()=>{const enabled=!!unlocked&&form.elements.trainSecond.checked;form.elements.trainSecond.checked=enabled;const f=moveGrid.querySelector('[data-second-slot]');f.hidden=!enabled;form.elements.secondTargets.disabled=!enabled;if(!enabled)for(const o of form.elements.secondTargets.options)o.selected=false;};
    secondToggle.firstChild.onchange=syncSecond;
    moves.append(secondToggle,moveGrid,toggle('elite','使用厉害学习器定向学习（稀有道具，默认关闭）'));
    form.elements.elite.onchange=populateMoves;
    const caps=el('div','training-grid');for(const[k,label,val]of [['maxFast','普通招式学习器最多使用',20],['fastReserve','普通招式学习器至少保留',0],['maxCharged','蓄力学习器最多使用',20],['chargedReserve','蓄力学习器至少保留',0]])caps.append(field(label,number(k,val)));
    moves.append(caps,el('p','muted','进化后重新检查技能。默认仅培养 Fast 和第一 Charge。第二 Charge 只处理已解锁的精灵，不会自动开槽。已有目标技能保留。达到上限或道具保留量就停止，不保证随机学习器一定命中。'));
    const meta=section('资料');const update=button('更新技能与进化资料',async()=>{update.disabled=true;try{const r=await call('trainingRefreshMetadata');catalog=null;await ensureCatalog();picker?.updateCatalog(catalog);dirty();setMessage('已更新资料：'+r.version);}catch(e){setMessage(e.message,true);}finally{update.disabled=false;}});meta.append(el('p','muted','当前资料：'+catalog.version),update);
    form.oninput=e=>{if(e.target.type!=='search')dirty();};form.onchange=e=>{if(e.target.type==='search')return;dirty();draft=controls();picker?.setGoal(draft);};
    if(saved){for(const[k,v]of Object.entries(saved)){const input=form.elements[k];if(!input||k.endsWith('Targets'))continue;if(input.type==='checkbox')input.checked=!!v;else if(v!=null)input.value=v;}
      const value=saved.evolve==='target'?`${saved.targetDex}:${saved.targetForm}`:saved.evolve;target.value=[...target.options].some(o=>o.value===value)?value:'';}
    syncTarget();syncPower();
    syncSecond();
    if(saved&&target.value!=='')for(const k of ['fastTargets','chargedTargets','secondTargets'])for(const o of form.elements[k].options)o.selected=!o.disabled&&saved[k]?.includes(Number(o.value));
    syncSecond();
  }
  function costText(cost){return `星尘 ${Number(cost?.dust||0).toLocaleString()} · 糖果 ${cost?.candy||0} · XL ${cost?.xl||0}${Object.entries(cost?.items??{}).map(([id,n])=>` · 道具 #${id} ×${n}`).join('')}`;}
  function drawPreview(){result.replaceChildren();if(!preview)return;result.append(el('h3','','执行预览'));
    for(const r of preview.rows){const card=el('article','training-plan-card');card.append(el('strong','',`${r.name||r.key} · CID ${r.credentialId||'?'}`));
      if(r.error)card.append(el('p','error','跳过：'+r.error));else{
        card.append(el('p','',`${speciesLabel(catalog,r.original.speciesId,r.original.form)} · Lv.${r.original.level} → ${speciesLabel(catalog,r.target.speciesId,r.target.form)} · Lv.${r.target.level}`),el('p','muted','进化与强化费用：'+costText(r.cost)));
        if(r.powerPending)card.append(el('p','training-warning','强化目标：'+(r.options.power==='max'?'最高可达等级':r.options.targetLevel+' 级')+'，进化后读取真实费用。'));
        for(const warning of r.warnings||[])card.append(el('p','muted',warning));
        card.append(el('p','muted',`当前余额：星尘 ${r.resources.dust??'未读到'} · 糖果 ${r.resources.candy??'未读到'} · XL ${r.resources.xl??'未读到'}`));
        for(const [key,label,current]of [['fastTargets','Fast',r.original.moveFast],['chargedTargets','Charge 1',r.original.moveCharged1],['secondTargets','Charge 2',r.original.moveCharged2]]){
          const targets=r.options[key];if(key==='secondTargets'&&!current&&!targets.length)continue;card.append(el('p','muted',`${label}：${current?moveLabel(catalog,current):'未解锁 / 未提供'} → ${targets.length?targets.map(id=>moveLabel(catalog,id)).join(' 或 '):r.path.length?'不使用学习器（进化可能改变技能）':'保留'}`));
        }
        if(r.conversions?.candy||r.conversions?.xl)card.append(el('p','training-warning',`计划补足：神奇糖果 ${r.conversions.candy} 个 · 神奇糖果 XL ${r.conversions.xl} 个`));
        if(Object.keys(r.tmReservations).length)card.append(el('p','muted','学习器预算预留：'+Object.entries(r.tmReservations).map(([id,n])=>`#${id} 最多 ${n} 个`).join(' · ')+'；随机次数不能预先确定。'));
        if(r.reason)card.append(el('p','training-warning',r.reason));
      }result.append(card);
    }
    const ready=preview.rows.filter(r=>!r.error).length;start.disabled=!selectionRule;start.textContent='按规则开始培养';setMessage(`当前参考 ${ready} 只。开始后按最新背包重新选择并自动补选，进化后再计算强化费用。`);
  }
  async function makePreview(){if(busy)return;if(!form.reportValidity()){setMessage('请修正已标出的输入项，再预览。',true);return;}busy=true;main.inert=true;check.disabled=true;start.disabled=true;setMessage('正在读取最新库存、资源和费用…');try{preview=await call('trainingPreview',{selection:selectionRule,options:controls()});drawPreview();}catch(e){setMessage(e.message,true);job=await call('trainingStatus').catch(()=>null);drawProgress();}finally{busy=false;main.inert=false;check.disabled=false;}}
  async function startPlan(){if(busy||!selectionRule)return;if(!form.reportValidity()){setMessage('请修正已标出的输入项。',true);return;}busy=true;start.disabled=true;check.disabled=true;main.inert=true;
    try{job=await call('trainingQueue',{selection:selectionRule,options:controls()});preview=null;result.replaceChildren();setMessage('已加入培养队列，账号上线后核对资源并连续培养。');drawProgress();progress.scrollIntoView({block:'nearest'});}
    catch(e){setMessage(e.message,true);start.disabled=false;}finally{busy=false;check.disabled=false;main.inert=false;}}
  async function action(cmd,args={}){try{job=await call(cmd,args);drawProgress();}catch(e){setMessage(e.message,true);}}
  function drawProgress(){progress.replaceChildren();if(!job)return;progress.append(el('h3','',`${job.options?.execution==='rotation'?'轮换培养':'培养队列'} · ${states[job.state]||job.state}`),el('p','',job.message||''));
    const complete=job.rows.filter(r=>['done','partial','failed','skipped'].includes(r.state)).length;
    progress.append(el('p','muted',`${job.selection?'账号 '+job.accountIndex+' / '+job.selection.accountIds.length+' · ':''}已处理 ${complete} 只 · ${new Date(job.createdAt).toLocaleString()} · 资料 ${job.metadataVersion}`));
    const actions=el('div','training-actions');
    if(['running','queued','waiting'].includes(job.state))actions.append(button('停止后续培养',()=>action('trainingStop')));
    if(job.id&&['paused','waiting'].includes(job.state)&&!job.pending)actions.append(button('继续剩余计划',()=>action('trainingResume')));
    if(job.pending)actions.append(button('重新读取并核对结果',()=>action('trainingReconcile')));
    if(job.pending?.checkedAt){const ack=toggle('reviewAck','我已在 LPM 核对本次结果');const close=button('结束此计划',()=>action('trainingCloseReviewed',{acknowledge:true}));close.disabled=true;ack.firstChild.onchange=()=>{close.disabled=!ack.firstChild.checked;};actions.append(ack,close);}
    if(job.session){actions.append(button('清理培养会话',()=>action('trainingCleanup')));if(job.session.phase==='activating'){const ack=toggle('sessionAck','我已在 LPM 确认该账号离线');const clear=button('解除会话待核对',()=>action('trainingCleanup',{acknowledge:true}));clear.disabled=true;ack.firstChild.onchange=()=>clear.disabled=!ack.firstChild.checked;actions.append(ack,clear);}}
    progress.append(actions);
    for(const a of (job.accountResults||[]).slice(-20))progress.append(el('p','muted',`CID ${a.credentialId} · 已培养 ${a.completed} 只 · ${a.reason}`));
    for(const r of job.rows.slice(-200)){const c=el('article','training-plan-card');c.append(el('strong','',`${r.name||r.key} · ${states[r.state]||r.state}`),el('p','',r.message||r.error||''));
      if(r.current)c.append(el('p','muted',`${speciesLabel(catalog,r.current.speciesId,r.current.form)} · Lv.${r.current.level} · CP ${r.current.cp} · ${moveLabel(catalog,r.current.moveFast)} / ${moveLabel(catalog,r.current.moveCharged1)}${r.current.moveCharged2?' / '+moveLabel(catalog,r.current.moveCharged2):''}`));
      c.append(el('p','muted',`本计划已提交：${costText(r.spent)} · Fast ${r.used?.fast||0} 次 · Charge ${r.used?.charged||0} 次${job.pending?.key===r.key?'（含待核对请求，不会重复发送）':''}`));progress.append(c);
    }
    const details=el('details'),summary=el('summary','','操作记录');details.append(summary);for(const entry of (job.log??[]).slice(-35))details.append(el('p','muted',`${new Date(entry.at).toLocaleTimeString()} ${entry.text}`));progress.append(details);
  }
  async function open(){
    if(opened){picker?.refresh();job=await call('trainingStatus').catch(()=>job);drawProgress();return;}
    opened=true;form.replaceChildren(el('p','muted','正在载入培养资料…'));
    try{await ensureCatalog();
      const selection=el('div');main.prepend(selection);
      picker=installTrainingPicker({host:selection,catalog,getAccounts,getSnapshot,getSelection:()=>call('trainingAccounts'),readLive:args=>call('trainingReadAccounts',args),onChange:(next,context={})=>{
        if(form.elements.power)draft=controls();rows=next;selectionRule=context.selection||null;sourceAnchor=context.anchor||null;dirty();drawForm(draft);
      }});
      drawForm();job=await call('trainingStatus');drawProgress();
      poll=setInterval(async()=>{if(container.hidden)return;try{const latest=await call('trainingStatus');if(JSON.stringify(latest)!==JSON.stringify(job)){receiveJob(latest);}}catch{}},2000);
    }catch(e){opened=false;setMessage(e.message,true);}
  }
  function receiveJob(next){job=next;if(catalog)drawProgress();if(job&&['done','closed'].includes(job.state)&&refreshStamp!==job.id){refreshStamp=job.id;clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>void picker?.refreshLocal().catch(e=>setMessage(e.message,true)),100);}start.disabled=busy||!selectionRule||!!job?.pending||['queued','running','waiting'].includes(job?.state);}
  chrome.runtime.onMessage.addListener(m=>{if(m?.evt==='trainingProgress')receiveJob(m.job);});
  return {open,refresh:()=>picker?.refresh()};
}
