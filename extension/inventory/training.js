import {parseBatchTargets,allocateBatchCandy} from '../lib/training_batch_targets.js';
import {smartCandyControls} from './smart-candy-controls.js';
import {normalizeTrainingGoals,goalDescription} from '../lib/training_goals.js';
import {createGoalReportView} from './training-goal-report.js';
import {createTrainingRecords} from './training-records.js';
import {installTrainingPicker} from './training-batch.js';
import {TRAINING_DEFAULTS,trainingOptions,moveLabel,speciesLabel,evolutionTargets,evolutionBranches,movePools} from '../lib/training_plan.js';

const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const button=(text,fn,cls='ghost')=>{const b=el('button',cls,text);b.type='button';b.onclick=fn;return b;};
const states={queued:'已排队',running:'培养中',waiting:'等待空闲',paused:'已暂停',review:'结果待核对',done:'已结束',closed:'已结束',failed:'未完成',partial:'部分完成',skipped:'已跳过'};
export function createTrainingUI({send,toast,container,getAccounts,getSnapshot}) {
  let catalog=null,rows=[],preview=null,job=null,busy=false,poll=null,picker=null,opened=false,draft=null,selectionRule=null,sourceAnchor=null,refreshTimer=null,refreshStamp=null;
  let renderedOptions=null,selectionPanel=null,preparedPlan=null;
  let batchLimits={regular:{reserve:0,budget:null},xl:{reserve:0,budget:null}},batchRules={regular:'',xl:''},skillParallel=true;
  let candyOnly=false,batchText="",batchReserve=0,batchCandyType="regular",batchUseAll=false;
  let goalDrafts=[],goalEdit=-1,quotaMode=true,smartMode=false,autoEvolveMode=false,loadingPreset=false;
  const css=el('link');css.rel='stylesheet';css.href=new URL('./training.css',import.meta.url).href;document.head.append(css);
  const dialog=el('div','training-dialog training-workspace');dialog.setAttribute('aria-labelledby','training-title');
  const header=el('header','training-header'),heading=el('div');heading.append(el('h2','','批量精灵培养'),el('p','muted','给糖 → 进化 → 强化 → 洗技能。批量添加目标后，可分别设置动作。'));heading.firstChild.id='training-title';
  header.append(heading);
  const main=el('div','training-main'),form=el('form','training-form'),progress=el('section','training-progress'),result=el('section','training-preview');form.onsubmit=e=>e.preventDefault();
  const message=el('p','training-message');message.setAttribute('role','status');
  const footer=el('footer','training-footer'),check=button('预览费用（可选）',()=>makePreview(),'primary'),start=button('开始轮换培养',()=>startPlan(),'primary');start.disabled=true;
  const settingsPanel=el('div','training-settings-panel');settingsPanel.append(form,result);progress.hidden=true;
  const tabs=el('div','training-page-tabs'),settingsTab=button('培养设置',()=>setPage('settings')),recordsTab=button('本次记录',()=>setPage('records'));
  settingsTab.dataset.trainingTab='settings';recordsTab.dataset.trainingTab='records';tabs.append(settingsTab,recordsTab);header.append(tabs);
  footer.append(message,check,start);main.append(settingsPanel,progress);dialog.append(header,main,footer);container.append(dialog);
  const modeBox=el('section','training-section training-mode-bar'),workMode=el('select');workMode.name='trainingWorkMode';workMode.append(new Option('培养精灵','manual'),new Option('只给糖','candy'),new Option('智能分配彩色糖果','smart'),new Option('自动挑一只进化（省糖优先）','autoEvolve'));modeBox.append(field('本次操作',workMode));settingsPanel.prepend(modeBox);const modeTabs=el('div','training-actions');workMode.hidden=true;for(const [value,label] of [['manual','培养精灵'],['candy','只给糖'],['autoEvolve','低耗糖进化'],['smart','智能分配']]){const b=button(label,()=>{workMode.value=value;workMode.dispatchEvent(new Event('change'));});b.dataset.mode=value;modeTabs.append(b);}modeBox.prepend(modeTabs);
  const smartUI=smartCandyControls(modeBox,{prefix:'trainingSmart',includeAmounts:true,allowTraining:true,onChange:()=>dirty()});smartUI.root.hidden=true;
  const referenceInfo=el('p','muted');smartUI.root.append(referenceInfo,button('刷新极巨输出资料',async()=>{try{const info=await call('maxReferenceStatus',{refresh:true});referenceInfo.textContent=`资料 ${info.version}${info.updateError?' · 更新失败，使用保留资料':''}`;}catch(e){setMessage(e.message,true);}}));
  const autoInfo=el('p','muted','每号进化一次：耗糖少 → IV 高 → CP 高。允许普通极巨化；保护闪光、百、亮晶晶、神兽、收藏、伙伴与超极巨化。不补彩糖、不用进化道具；无合适精灵则跳过。');autoInfo.hidden=true;modeBox.append(autoInfo);
  const autoConcurrency=number('autoEvolveConcurrency',1,1),autoConcurrencyField=field('并发账号数（1 = 串行）',autoConcurrency,'自行填写，实际并发按所选账号数与 LPM 可用会话名额安排。');autoConcurrencyField.hidden=true;modeBox.append(autoConcurrencyField);autoConcurrency.oninput=()=>dirty();
  workMode.onchange=()=>{for(const b of modeTabs.children)b.setAttribute('aria-pressed',String(b.dataset.mode===workMode.value));candyOnly=workMode.value==='candy';smartMode=workMode.value==='smart';autoEvolveMode=workMode.value==='autoEvolve';autoInfo.hidden=!autoEvolveMode;autoConcurrencyField.hidden=!autoEvolveMode;picker?.setSmartMode(smartMode||autoEvolveMode||candyOnly);form.hidden=smartMode||autoEvolveMode;smartUI.root.hidden=!smartMode;check.hidden=smartMode||autoEvolveMode||candyOnly;draft=form.elements.power?controls():draft;drawForm(draft);dirty();};
  const presetBar=el('section','training-section'),presetName=el('input'),presetSelect=el('select');presetName.placeholder='设置名称，例如地面主力或自动清彩糖';presetName.maxLength=80;presetName.name='trainingPresetName';presetSelect.name='trainingPresetSelect';
  const PRESETS='pokefleet_training_presets_v1',DRAFT='pokefleet_training_draft_v2';let presetItems=[],saveTimer=null;
  function saveDraft(){if(!picker||loadingPreset||!form.elements.power)return;clearTimeout(saveTimer);saveTimer=setTimeout(()=>{try{const value={picker:picker.getSettings(),draft:controls(),goalDrafts,batchText,batchReserve,batchCandyType,batchUseAll,batchLimits,batchRules,skillParallel,candyOnly,quotaMode,mode:workMode.value,autoConcurrency:autoConcurrency.value,smart:smartUI.read()};void chrome.storage.local.set({[DRAFT]:value}).catch(e=>setMessage('设置保存失败：'+e.message,true));}catch(e){setMessage(e.message,true);}},250);}
  async function refreshPresets(){presetItems=(await chrome.storage.local.get(PRESETS))[PRESETS]||[];presetSelect.replaceChildren(new Option('选择已保存的培养设置',''));for(const p of presetItems)presetSelect.append(new Option(p.name,p.id));}
  presetBar.append(el('h3','','保存与载入培养设置'),field('设置名称',presetName),field('已保存设置',presetSelect),button('保存当前培养设置',async()=>{try{const name=presetName.value.trim();if(!name)throw Error('请填写设置名称');if(!picker?.getRule().accountIds.length)throw Error('请先应用选号');const previous=presetItems.find(p=>p.name===name);const item={id:previous?.id||crypto.randomUUID(),name,version:1,updatedAt:Date.now(),picker:picker.getSettings(),draft:controls(),goalDrafts,batchText,batchReserve,batchCandyType,batchUseAll,batchLimits,batchRules,skillParallel,candyOnly,quotaMode,smartMode,autoEvolveMode,autoEvolveConcurrency:Number(autoConcurrency.value),smart:smartUI.read()};item.picker.pokemon.excludedKeys=[];if(!previous&&presetItems.length>=50)throw Error('最多保存 50 个设置');await chrome.storage.local.set({[PRESETS]:[...presetItems.filter(p=>p.id!==item.id),item]});await refreshPresets();presetSelect.value=item.id;setMessage('培养设置已保存；同名保存会更新该设置。');}catch(e){setMessage(e.message,true);}}),button('载入设置',async()=>{const p=presetItems.find(p=>p.id===presetSelect.value);if(!p)return;try{loadingPreset=true;await picker.setSettings(p.picker);goalDrafts=structuredClone(p.goalDrafts||[]);batchText=p.batchText||'';batchReserve=p.batchReserve||0;batchCandyType=["regular","xl","both"].includes(p.batchCandyType)?p.batchCandyType:(p.batchXL===true?"xl":"regular");batchUseAll=p.batchUseAll===true;batchLimits=p.batchLimits||{regular:{reserve:batchReserve,budget:null},xl:{reserve:batchReserve,budget:null}};batchRules=p.batchRules||{regular:"",xl:""};skillParallel=p.skillParallel!==false;candyOnly=p.candyOnly===true;quotaMode=p.quotaMode!==false;goalEdit=-1;draft=p.draft;drawForm(draft);smartUI.set(p.smart);autoConcurrency.value=String(p.autoEvolveConcurrency??1);workMode.value=p.candyOnly?'candy':p.autoEvolveMode?'autoEvolve':p.smartMode?'smart':'manual';workMode.dispatchEvent(new Event('change'));presetName.value=p.name;setMessage('已载入 '+p.name+'。账号按当前列表重新解析，请检查选号；尚未开始执行。');}catch(e){setMessage(e.message,true);}finally{loadingPreset=false;}}),button('删除选中设置',async()=>{if(!presetSelect.value)return;await chrome.storage.local.set({[PRESETS]:presetItems.filter(p=>p.id!==presetSelect.value)});await refreshPresets();setMessage('已删除选中的培养设置');}));const presetDetails=el('details'),presetSummary=el('summary','','保存 / 载入培养方案');presetDetails.append(presetSummary,presetBar);settingsPanel.append(presetDetails);
  function setPage(page){settingsPanel.hidden=page!=='settings';progress.hidden=page!=='records';footer.hidden=page!=='settings';settingsTab.setAttribute('aria-pressed',String(page==='settings'));recordsTab.setAttribute('aria-pressed',String(page==='records'));}
  setPage('settings');

  const call=async(cmd,args={})=>{const r=await send({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;};
  async function ensureCatalog(){return catalog??=await call('trainingCatalog');}
  function setMessage(text,error=false){message.textContent=text;message.classList.toggle('error',error);}
  const recordView=createTrainingRecords({onRetry:retryGoals,host:progress,getCatalog:()=>catalog,onAction:action,onSettings:()=>setPage('settings'),onClear:async args=>{
    try{await call('trainingClearRecords',args);preview=null;result.replaceChildren();receiveJob(null);setMessage('培养记录已清空，可以开始新的批次。');}catch(e){setMessage(e.message,true);toast?.(e.message);}
  }});
  function dirty(){preparedPlan=null;saveDraft();preview=null;result.replaceChildren();start.disabled=!selectionRule||!!job?.pending&&!job?.stoppedAt||['queued','running','waiting'].includes(job?.state);start.textContent=autoEvolveMode?'开始轮换：每号进化一只':smartMode?'开始轮换智能分配':'按规则开始培养';check.hidden=smartMode||autoEvolveMode||candyOnly||!!batchText;setMessage('按当前设置直接开始；也可先预览费用。');}
  function field(label,control,hint=''){const wrap=el('label','training-field');wrap.append(el('span','',label),control);if(hint)wrap.append(el('small','muted',hint));return wrap;}
  function select(name,options,value){const s=el('select');s.name=name;for(const [v,label] of options){const o=el('option','',label);o.value=v;s.append(o);}s.value=String(value);return s;}
  function number(name,value,min=0,step=1){const n=el('input');n.type='number';n.name=name;n.min=min;n.step=step;n.value=value??'';if(value===null)n.placeholder='不限';return n;}
  function toggle(name,label,checked=false){const n=el('input');n.type='checkbox';n.name=name;n.checked=checked;const l=el('label','training-toggle');l.append(n,el('span','',label));return l;}
  function section(title){const s=el('section','training-section');s.append(el('h3','',title));form.append(s);return s;}
  function controls(){const data=new FormData(form),o={...TRAINING_DEFAULTS};for(const k of Object.keys(o)){
    if(['fastTargets','chargedTargets','secondTargets'].includes(k)){const input=form.querySelector(`[name=${k}]`);if(!input)throw Error('培养表单不完整：缺少 '+k+'，请重新打开培养设置；未提交任何操作');o[k]=[...input.selectedOptions].map(x=>Number(x.value));}
    else if(typeof o[k]==='boolean')o[k]=data.has(k);
    else if(data.has(k))o[k]=data.get(k);
  }
    o.quotaMode=quotaMode;o.goalMaxType=data.get('goalMaxType')||'';o.skillParallel=skillParallel;o.trainSecond=data.has('trainSecond');o.secondUnlockedOnly=true;if(!o.trainSecond)o.secondTargets=[];
    const choice=String(data.get('targetIdentity')||'').split(':');o.targetDex=Number(choice[0])||0;o.targetForm=Number(choice[1])||0;return o;
  }
  function populateMoves(){
    let options;try{options=controls();}catch(e){setMessage(e.message,true);start.disabled=true;return;}const first=sourceAnchor||rows[0];if(!first)return;let r=options.evolve==='target'?{...first,speciesId:options.targetDex,form:options.targetForm}:first;
    if(options.evolve==='highest')for(let i=0;i<4;i++){const branches=evolutionBranches(catalog,r);if(branches.length!==1)break;r={...r,speciesId:branches[0].target_dex_id,form:branches[0].target_form||0};}
    const sources=options.evolve==='keep'&&selectionRule?.form==null
      ? [...new Set([0,...Object.keys(catalog.pokemon?.[r.speciesId]?.forms||{}).map(Number)])].map(form=>({...r,form})) : [r];
    const pools=sources.map(mon=>movePools(catalog,mon)).filter(Boolean);
    const pool=Object.fromEntries(['fast','charged','eliteFast','eliteCharged'].map(k=>[k,[...new Set(pools.flatMap(p=>p[k]||[]))]])); const elite=form.elements.elite.checked;
    for(const [name,ids,extras]of [['fastTargets',pool?.fast,pool?.eliteFast],['chargedTargets',pool?.charged,pool?.eliteCharged],['secondTargets',pool?.charged,pool?.eliteCharged]]){
      const select=form.elements[name],chosen=new Set([...select.selectedOptions].map(x=>Number(x.value)));select.replaceChildren();
      for(const id of [...new Set([...(ids??[]),...(extras??[])])]){const o=el('option','',`${moveLabel(catalog,id)}${!ids?.includes(id)?' · 厉害学习器限定':''}`);o.value=id;o.disabled=!elite&&!ids?.includes(id);o.selected=chosen.has(id)&&!o.disabled;select.append(o);}
    }
  }
  function drawForm(saved=null){
    const expanded=new Set([...form.querySelectorAll('details[open]')].map(d=>d.querySelector('summary')?.textContent));
    form.replaceChildren();if(!sourceAnchor){form.append(el('p','muted','请先应用选号，再批量添加目标；无需扫描库存。'));check.hidden=true;start.hidden=true;return;}
    check.hidden=smartMode||autoEvolveMode||candyOnly||!!batchText;start.hidden=false;form.hidden=smartMode||autoEvolveMode;start.disabled=!selectionRule||!!job?.pending&&!job?.stoppedAt||['queued','running','waiting'].includes(job?.state);
    const summary=el('div','training-picked');summary.append(el('strong','',`${selectionRule?.accountIds.length||0} 个账号 · 每号 ${selectionRule?.policy==='all'?'全部匹配精灵':(selectionRule?.perAccount||1)+' 只'} · 当前优先候选 ${rows.length} 只`),el('p','muted',rows.slice(0,5).map(r=>`${r.name} · CID ${r.credentialId} · Lv.${r.level??'?'}`).join('；')+(rows.length>5?'…':'')));
    if(selectionRule)summary.append(el('p','muted','执行时读取最新背包并自动补选，已达标精灵不重复培养。预算按每只精灵设置，同账号资源共享。'));
    summary.hidden=!!batchText;form.append(summary);
    drawBatchEditor();
    const mode=section('执行设置');mode.append(field('账号处理方式',select('execution',[['online','仅培养已在线账号'],['rotation','账号轮换培养（上线、完成后下线）']],'rotation')),el('p','muted','轮换按账号分组，同账号精灵连续培养。直接开始时只轮换一遍；每个账号上线后核对资源，能培养就立即执行，资源不足则跳过。可选费用预览会额外轮换读取一遍。保留原本在线的账号，不挤占已有会话。'));
    mode.append(field('并发账号数（1 = 串行）',number('concurrency',1,1)),el('p','muted','不同账号并发，同账号仍按进化 → 强化 → 技能顺序执行；并发数受可用登录名额限制。'));
    mode.append(toggle('unattended','值守模式：状态读取失败后自动恢复',true),el('p','muted','读取失败会从 5 秒起逐步延长重试间隔，最长 60 秒。恢复后继续断点；请求结果不确定时只核对，不重复消耗。手动停止后不会自动重启。'));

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
    evo.append(grid,route,toggle('partial','资源不足时做到可达部分（未到目标进化阶段，不强化、不洗技能）'),el('p','muted','关闭时，达不到指定目标的精灵跳过。“最高阶段”遇到多分支会要求指定目标；临时形态、Mega 与随机进化不混入普通进化。'));
    const budget=section('3. 糖果与资源限额'),resources=el('div','training-grid');
    for(const [k,label]of [['dust','星尘'],['candy','同族糖果'],['xl','XL 糖果']])resources.append(field(`${label}最多消耗`,number(k+'Budget',null)),field(`${label}至少保留`,number(k+'Reserve',0)));
    const budgetDetails=el('details'),budgetSummary=el('summary','','更多资源预算与保留量');budgetDetails.append(budgetSummary,resources);
    budget.append(toggle('allowCandy','使用现有同族糖果（强化、进化通常需要）',true),toggle('allowXL','允许使用 XL 糖果（高等级强化需要）'),toggle('useRareCandy','同族糖果不足时，使用神奇糖果补足'),toggle('useRareXL','XL 糖果不足时，使用神奇糖果 XL 补足'),budgetDetails);
    const rare=el('div','training-grid');for(const[k,label]of [['rare','神奇糖果'],['rareXL','神奇糖果 XL']])rare.append(field(`${label}每只最多使用`,number(k+'Budget',null)),field(`${label}账号至少保留`,number(k+'Reserve',0)));budgetDetails.append(rare);budget.append(el('p','muted','神奇糖果默认关闭，开启后只补足计划所需的差额；预览不消耗资源。预算按每只精灵计算，账号资源共享。'));
    const moves=section('4. 统一目标技能'),moveGrid=el('div','training-grid');
    moves.append(button('仅替换技能（不进化、不强化）',()=>{target.value='keep';power.value='keep';syncTarget();syncPower();dirty();}),el('p','muted','支持当前精灵及其形态，无需进化。选择全部形态时列出各形态技能，执行时逐只校验可学技能；不可学习的目标会说明原因。'));
    const unlocked=rows.filter(r=>Number(r.moveCharged2)>0).length;
    const secondToggle=toggle('trainSecond',`同时培养已解锁的第二 Charge（执行时检查）`);secondToggle.firstChild.disabled=false;
    for(const [name,label]of [['fastTargets','Fast · 普通招式'],['chargedTargets','Charge · 第一蓄力槽'],['secondTargets','Charge · 第二蓄力槽']]){
      const s=select(name,[],'');s.multiple=true;s.size=5;const search=el('input');search.type='search';search.placeholder='搜索名称 / 编号';search.setAttribute('aria-label','搜索'+label);
      search.oninput=()=>{const q=search.value.toLowerCase();for(const o of s.options)o.hidden=!o.textContent.toLowerCase().includes(q);};
      const f=field(label,s,'不选则保留。可按 Ctrl / ⌘ 多选，命中任意一个就停止。');if(name==='secondTargets'){f.dataset.secondSlot='true';f.hidden=true;s.disabled=true;}f.insertBefore(search,s);f.append(button('清除此槽目标',()=>{for(const o of s.options)o.selected=false;dirty();}));moveGrid.append(f);
    }
    const syncSecond=()=>{const enabled=form.elements.trainSecond.checked;form.elements.trainSecond.checked=enabled;const f=moveGrid.querySelector('[data-second-slot]');f.hidden=!enabled;form.elements.secondTargets.disabled=!enabled;if(!enabled)for(const o of form.elements.secondTargets.options)o.selected=false;};
    secondToggle.firstChild.onchange=syncSecond;
    const parallel=toggle('skillParallel','允许不同账号同时洗技能（同一账号始终排队）',skillParallel);parallel.firstChild.onchange=()=>{skillParallel=parallel.firstChild.checked;dirty();};moves.append(parallel);
    moves.append(secondToggle,moveGrid,toggle('elite','使用厉害学习器定向学习（稀有道具，默认关闭）'));
    form.elements.elite.onchange=populateMoves;
    const caps=el('div','training-grid');for(const[k,label,val]of [['maxFast','普通招式学习器最多使用',20],['fastReserve','普通招式学习器至少保留',0],['maxCharged','蓄力学习器最多使用',20],['chargedReserve','蓄力学习器至少保留',0]])caps.append(field(label,number(k,val)));
    moves.append(caps,el('p','muted','进化后重新检查技能。默认仅培养 Fast 和第一 Charge。第二 Charge 只处理已解锁的精灵，不会自动开槽。已有目标技能保留。达到上限或道具保留量就停止，不保证随机学习器一定命中。'));
    drawGoalEditor();
    for(const section of [evo,budget,moves]){if(candyOnly){section.hidden=true;continue;}const title=section.querySelector('h3'),details=el('details'),summary=el('summary','',title.textContent);title.remove();details.append(summary,...section.childNodes);section.append(details);}
    const meta=section('资料');meta.hidden=true;const update=button('更新技能与进化资料',async()=>{update.disabled=true;try{const r=await call('trainingRefreshMetadata');catalog=null;await ensureCatalog();picker?.updateCatalog(catalog);dirty();setMessage('已更新资料：'+r.version);}catch(e){setMessage(e.message,true);}finally{update.disabled=false;}});meta.append(el('p','muted','当前资料：'+catalog.version),update);
    form.oninput=e=>{if(e.target.type!=='search')dirty();};form.onchange=e=>{if(e.target.type==='search')return;try{syncCommon();dirty();draft=controls();picker?.setGoal(draft);}catch(error){setMessage(error.message,true);}};
    if(saved){for(const[k,v]of Object.entries(saved)){const input=form.elements[k];if(!input||k.endsWith('Targets'))continue;if(input.type==='checkbox')input.checked=!!v;else if(v!=null)input.value=v;}
      const value=saved.evolve==='target'?`${saved.targetDex}:${saved.targetForm}`:saved.evolve;target.value=[...target.options].some(o=>o.value===value)?value:'';}
    if(quotaMode){form.elements.partial.checked=true;form.elements.partial.disabled=true;}
    syncTarget();syncPower();
    syncSecond();
    if(saved&&target.value!=='')for(const k of ['fastTargets','chargedTargets','secondTargets']){const select=form.elements[k];for(const id of saved[k]||[])if(![...select.options].some(o=>Number(o.value)===id)){const missing=el('option','',moveLabel(catalog,id)+' · 当前形态不可用');missing.value=id;select.append(missing);}for(const o of select.options)o.selected=saved[k]?.includes(Number(o.value))===true;}
    syncSecond();
    renderedOptions=structuredClone(controls());
    for(const d of form.querySelectorAll('details'))if(expanded.has(d.querySelector('summary')?.textContent))d.open=true;
  }

  function drawBatchEditor(){
    const box=section('批量目标'),details=el('details'),summary=el('summary','','批量粘贴 / 替换目标');
    const input=el('textarea');input.rows=4;input.value=batchText||'888, 1, 350\n889, 2, 350\n900, 3, 10%';
    details.append(summary,el('p','muted','每行：精灵编号，选择数量，给糖颗数或百分比。给糖按种类总额计算，不乘数量。'),input);
    details.append(button('解析并替换清单',()=>{try{const targets=parseBatchTargets(input.value);for(const t of targets)if(!catalog.pokemon[t.speciesId])throw Error('未知精灵编号 '+t.speciesId);syncGoalEditor();const common=controls(),previous=new Map(goalDrafts.map(g=>[g.selection.speciesId,g]));goalDrafts=targets.map(t=>{const old=previous.get(t.speciesId);return {skillsEnabled:old?.skillsEnabled!==false,candyEnabled:old?.candyEnabled!==false,selection:{...(old?.selection||selectionRule),speciesId:t.speciesId,form:old?.selection.form??null,perAccount:t.quantity,policy:old?.selection.policy||'iv'},quantity:t.quantity,maxType:old?.maxType||(selectionRule.maxOnly?'either':'any'),options:old?structuredClone(old.options):{...common,evolve:'keep',targetDex:0,targetForm:0,fastTargets:[],chargedTargets:[],secondTargets:[]}};});batchText=targets.map(t=>[t.speciesId,t.quantity,t.amount+(t.mode==='percent'?'%':'')].join(', ')).join('\n');quotaMode=true;goalEdit=-1;draft=common;drawForm(draft);dirty();}catch(e){setMessage(e.message,true);}}));box.append(details);
    if(batchText){const table=el('table');const head=el('tr');for(const h of ['精灵编号','每号数量','给糖总额','培养设置'])head.append(el('th','',h));table.append(head);for(const t of parseBatchTargets(batchText)){const row=el('tr');for(const v of ['#'+t.speciesId,candyOnly?'不适用':t.quantity+' 只',t.amount+(t.mode==='percent'?'%':' 颗')])row.append(el('td','',v));const td=el('td'),i=parseBatchTargets(batchText).findIndex(x=>x.speciesId===t.speciesId),g=goalDrafts[i];if(!candyOnly&&g){const gift=toggle('gift-'+i,'给糖',g.candyEnabled!==false);gift.firstChild.onchange=()=>{goalDrafts[i].candyEnabled=gift.firstChild.checked;dirty();};td.append(gift,skillToggle(g,i),el('div','muted',goalDescription(catalog,{...g,id:'goal-'+i})),button('具体设置',()=>{syncGoalEditor();goalEdit=i;draft={...g.options,goalMaxType:g.maxType};picker.setPokemonSelection({...g.selection,maxOnly:!!(selectionRule.maxOnly||g.selection.maxOnly),nonShinyOnly:!!(selectionRule.nonShinyOnly||g.selection.nonShinyOnly)});draft={...g.options,goalMaxType:g.maxType};drawForm(draft);for(const d of form.querySelectorAll('details'))d.open=true;setMessage('正在编辑 #'+g.selection.speciesId+'，修改后保存此目标');}));}else td.textContent='只给糖';row.append(td);table.append(row);}box.append(table);}
    const candyType=select('batchCandyType',[['regular','普通彩色糖'],['xl','XL 彩色糖'],['both','普通 + XL 两种都用']],batchCandyType),useAll=toggle('batchUseAll','用完可用糖果（扣除保留量与整批预算）',batchUseAll);candyType.onchange=()=>{batchCandyType=candyType.value;dirty();};useAll.firstChild.onchange=()=>{batchUseAll=useAll.firstChild.checked;dirty();};box.append(field('使用哪种彩色糖',candyType),useAll);
    const limits=el('div','training-grid');for(const [type,label] of [['regular','普通彩糖'],['xl','XL 彩糖']]){
      const reserve=number('batchReserve-'+type,batchLimits[type].reserve),budget=number('batchBudget-'+type,batchLimits[type].budget,1),rules=el('textarea');rules.value=batchRules[type];rules.rows=3;rules.placeholder='留空沿用上面的清单；可另填相同编号的数量 / 百分比';
      reserve.onchange=()=>{batchLimits[type].reserve=Number(reserve.value);dirty();};budget.onchange=()=>{batchLimits[type].budget=budget.value===''?null:Number(budget.value);dirty();};rules.onchange=()=>{batchRules[type]=rules.value.trim();dirty();};
      const details=el('details');details.append(el('summary','',label+' 独立分配规则'),field(label+' 每账号保留量',reserve),field(label+' 整批最多使用',budget),field(label+' 分配清单（可选）',rules));limits.append(details);
    }box.append(limits,el('p','muted','两种糖分别按清单从上到下分配；不足时给剩余可用数量。用完模式把分配后的余量补给第一个可接收目标；保留量为 0 且预算足够时耗尽库存。给糖关闭的行不接收任何彩糖。'));
    const sample=number('batchSample',1000),calculation=el('p','muted');box.append(field('分配试算：单种糖果库存（两种分别计算）',sample),button('试算（不读取账号）',()=>{try{calculation.textContent=allocateBatchCandy(parseBatchTargets(batchText||input.value),Number(sample.value),batchReserve,batchUseAll).map(t=>'#'+t.speciesId+' → '+t.count+' 颗').join('；');}catch(e){calculation.textContent=e.message;}}),calculation);
    if(candyOnly)box.append(el('p','muted','只转换糖果，不执行进化、强化或洗技能。'));
  }
  function currentGoal(){
    if(!selectionRule)throw Error('请先应用账号范围并选择精灵');
    const options=controls(),maxType=options.goalMaxType||(selectionRule.maxOnly?'either':'any');
    return {selection:{...structuredClone(selectionRule),maxOnly:maxType!=='any',policy:selectionRule.policy==='all'?'attack':selectionRule.policy},options:{...options,partial:true},maxType,quantity:Number(selectionRule.perAccount)};
  }
  function readConcurrency(value){const n=Number(value);if(!Number.isSafeInteger(n)||n<1)throw Error('并发账号数必须为正整数');return n;}
  function syncGoalEditor(){
    if(!selectionRule||!form.elements.power||!goalDrafts.length)return;
    if(goalEdit<0){syncCommon();return;}
    const i=goalEdit;
    if(i<0)return;
    const previous=goalDrafts[i],next=currentGoal();
    goalDrafts[i]={...previous,...next,skillsEnabled:previous.skillsEnabled!==false,candyEnabled:previous.candyEnabled!==false};
  }
  function syncCommon(){
    if(goalEdit>=0||!renderedOptions)return;
    const current=controls(),ignored=new Set(['concurrency','execution','unattended','goalMaxType','quotaMode','skillParallel']);
    const changed=Object.keys(current).filter(k=>!ignored.has(k)&&JSON.stringify(current[k])!==JSON.stringify(renderedOptions[k]));
    for(const g of goalDrafts)for(const k of changed)g.options[k]=structuredClone(current[k]);
    renderedOptions=structuredClone(current);
  }
  function finalGoals(){
    syncGoalEditor();
    return goalDrafts.map(g=>{
      const next=structuredClone(g);
      next.selection.nonShinyOnly=!!(selectionRule.nonShinyOnly||next.selection.nonShinyOnly);
      next.selection.maxOnly=!!(selectionRule.maxOnly||next.selection.maxOnly);
      if(selectionRule.maxOnly&&next.maxType==='any')next.maxType='either';
      if(next.skillsEnabled===false)for(const k of ['fastTargets','chargedTargets','secondTargets'])next.options[k]=[];
      return next;
    });
  }
  function skillToggle(g,i){
    const label=el('label','training-toggle'),input=el('input');input.type='checkbox';input.checked=g.skillsEnabled!==false;input.dataset.goalSkills=String(i);
    input.onchange=e=>{e.stopPropagation();goalDrafts[i].skillsEnabled=input.checked;dirty();};
    label.append(input,el('span','','洗技能（只影响此目标）'));return label;
  }
  function requestPlan(){if(batchText&&!autoEvolveMode&&!smartMode){const targets=parseBatchTargets(batchText);for(const t of targets)if(!catalog.pokemon[t.speciesId])throw Error('未知精灵编号 '+t.speciesId);const options=controls(),goals=candyOnly?[]:finalGoals();if(!candyOnly&&(goals.length!==targets.length||goals.some((g,i)=>g.selection.speciesId!==targets[i].speciesId||g.selection.perAccount!==targets[i].quantity)))throw Error('目标清单与给糖清单不一致，请重新应用批量输入');const cfg={enabled:true,mode:'fixed',amount:1,reserve:0,accountCap:1000000,budget:1000000};return {selection:{...selectionRule,speciesId:targets[0].speciesId},options:{...options,concurrency:readConcurrency(options.concurrency)},smart:{regular:{...cfg,...batchLimits.regular,enabled:batchCandyType!=='xl'},xl:{...cfg,...batchLimits.xl,enabled:batchCandyType!=='regular'},smart:{continueTraining:!candyOnly,batch:{text:batchText,goals,useAll:batchUseAll,rules:batchRules,disabledSpecies:goals.filter(g=>g.candyEnabled===false).map(g=>g.selection.speciesId)}}}};}if(candyOnly)throw Error('请先批量添加给糖目标');if(autoEvolveMode)return {selection:{...selectionRule,autoEvolve:true,policy:'iv',perAccount:1},options:{...TRAINING_DEFAULTS,execution:'rotation',concurrency:readConcurrency(autoConcurrency.value),evolve:'target'}};if(smartMode)return {selection:{...selectionRule,nonShinyOnly:smartUI.read().nonShiny,maxOnly:true},options:{...TRAINING_DEFAULTS,execution:smartUI.read().execution,concurrency:readConcurrency(smartUI.read().concurrency),unattended:smartUI.read().unattended,partial:true},smart:smartUI.config()};return {selection:selectionRule,options:controls(),...(quotaMode?{goals:goalDrafts.length?finalGoals():[currentGoal()]}:{})};}
  function drawGoalEditor(){
    if(candyOnly)return;
    const box=section('目标清单 · 从上到下依次执行'),enable=toggle('quotaMode','按持有数量补足目标（已有达标精灵计入数量）',quotaMode);
    enable.firstChild.onchange=()=>{quotaMode=enable.firstChild.checked;dirty();draft=controls();drawForm(draft);};box.append(enable);
    if(!quotaMode){box.append(el('p','muted','当前使用原培养模式：每号数量表示本次要处理的数量。'));return;}
    box.append(el('p','muted','数量不够也尽量完成可做的部分。必须先达到指定进化阶段，才强化和洗技能；等级不足就升到资源、预算及开关允许的最高等级，并报告原因。等级目标表示至少达到。'));
    box.append(field('本条目标的极巨化类型',select('goalMaxType',[['','沿用上方极巨化筛选'],['any','不限类型'],['either','极巨化或超极巨化均可'],['dynamax','仅极巨化（不含超极巨化）'],['gigantamax','仅超极巨化']],draft?.goalMaxType||'')));
    if(goalEdit>=0)box.append(el('p','training-warning','正在编辑第 '+(goalEdit+1)+' 行，仅修改此目标'),button('返回统一设置',()=>{syncGoalEditor();goalEdit=-1;draft=controls();drawForm(draft);}));
    if(batchText){box.append(button('将当前强化与预算应用到全部目标',()=>{const common=controls();for(const g of goalDrafts){for(const key of ['power','targetLevel','allowCandy','allowXL','useRareCandy','useRareXL','dustBudget','dustReserve','candyBudget','candyReserve','xlBudget','xlReserve','rareBudget','rareReserve','rareXLBudget','rareXLReserve'])g.options[key]=common[key];}draft=common;drawForm(draft);dirty();}));}
    const add=button(goalEdit<0?'把当前设置加入目标清单':'保存这条目标的修改',()=>{try{if(!form.reportValidity())return;const g=currentGoal();if(goalEdit<0){if(batchText)throw Error('批量模式请通过批量粘贴添加目标，或先选择编辑某一条');goalDrafts.push(g);}else goalDrafts[goalEdit]={...g,skillsEnabled:goalDrafts[goalEdit].skillsEnabled!==false,candyEnabled:goalDrafts[goalEdit].candyEnabled!==false};dirty();draft=controls();drawForm(draft);}catch(e){setMessage(e.message,true);}});add.hidden=!!batchText&&goalEdit<0;box.append(add);
    box.append(el('p','muted',goalDrafts.length?'每账号按清单顺序执行。每行可独立关闭洗技能；目标技能请点该行具体设置。正在编辑的设置会在开始时自动保存，非闪光与仅极巨化筛选作为全局限制。':'清单为空时，直接把当前设置作为一个目标。不同等级 / 种类可分别加入多条，总数每账号最多 100 只。'));
    for(const [i,g] of (batchText?[]:goalDrafts).entries()){
      const card=el('article','training-plan-card');card.append(el('strong','',`${i+1}. ${goalDescription(catalog,{...g,id:'goal-'+(i+1)})}`));
      card.append(skillToggle(g,i));card.append(el('p','muted',['fastTargets','chargedTargets','secondTargets'].filter(k=>g.options[k].length).map(k=>`${{fastTargets:'Fast',chargedTargets:'Charge 1',secondTargets:'Charge 2'}[k]}：${g.options[k].map(id=>moveLabel(catalog,id)).join(' 或 ')}`).join('；')||'技能保持不变'));
      const actions=el('div','training-actions');actions.append(button('具体设置：进化 / 强化 / 技能',()=>{syncGoalEditor();goalEdit=i;draft={...g.options,goalMaxType:g.maxType};picker.setPokemonSelection({...g.selection,maxOnly:!!(selectionRule.maxOnly||g.selection.maxOnly),nonShinyOnly:!!(selectionRule.nonShinyOnly||g.selection.nonShinyOnly)});draft={...g.options,goalMaxType:g.maxType};drawForm(draft);for(const d of form.querySelectorAll('details'))d.open=true;setMessage('正在编辑目标 #'+g.selection.speciesId+'，修改后点击保存这条目标的修改');}),button('移除此目标',()=>{goalDrafts.splice(i,1);if(batchText){const lines=batchText.split('\n');lines.splice(i,1);batchText=lines.join('\n');}goalEdit=-1;dirty();draft=controls();drawForm(draft);}));card.append(actions);box.append(card);
    }
  }
  async function retryGoals(accountIds){
    if(busy||(!job?.goals&&!job?.smart)||!['done','closed'].includes(job.state)||job.pending)return;
    busy=true;
    try{receiveJob(await call('trainingQueue',{selection:{...job.selection,accountIds},options:job.options,...job.smart?{smart:job.smart}:{goals:job.goals}}));setPage('records');}
    catch(e){toast?.(e.message);setMessage(e.message,true);}finally{busy=false;}
  }
  function costText(cost){return `星尘 ${Number(cost?.dust||0).toLocaleString()} · 糖果 ${cost?.candy||0} · XL ${cost?.xl||0}${Object.entries(cost?.items??{}).map(([id,n])=>` · 道具 #${id} ×${n}`).join('')}`;}
  function drawPreview(){result.replaceChildren();if(!preview)return;result.append(el('h3','','执行预览'));
    if(preview.goalReports){createGoalReportView({host:result.appendChild(el('section','training-goal-reports')),getCatalog:()=>catalog}).render(preview.goalReports);start.disabled=!selectionRule;setMessage('已核对当前目标缺口；未消耗资源。开始时重新读取，进化完成后再计算强化费用。');return;}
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
    const ready=preview.rows.filter(r=>!r.error).length;start.disabled=!selectionRule;start.textContent=autoEvolveMode?'开始轮换：每号进化一只':smartMode?'开始轮换智能分配':'按规则开始培养';check.hidden=smartMode||autoEvolveMode||candyOnly||!!batchText;setMessage(`当前参考 ${ready} 只。开始后按最新背包重新选择并自动补选，进化后再计算强化费用。`);
  }
  async function makePreview(){if(busy)return;if(!autoEvolveMode&&!smartMode&&!(quotaMode&&goalDrafts.length)&&!form.reportValidity()){setMessage('请修正已标出的输入项，再预览。',true);return;}busy=true;check.disabled=true;start.disabled=true;setMessage('正在读取最新库存、资源和费用…');try{preview=await call('trainingPreview',requestPlan());drawPreview();}catch(e){setMessage(e.message,true);job=await call('trainingStatus').catch(()=>null);drawProgress();}finally{busy=false;check.disabled=false;}}
  async function startPlan(){
    if(busy||!selectionRule)return;
    try{
      if(!form.reportValidity())throw Error('请修正已标出的输入项');
      const payload=requestPlan();payload.options=trainingOptions(payload.options);const sourceGoals=payload.smart?.smart?.batch?.goals||payload.goals;
      if(sourceGoals?.length){const normalized=normalizeTrainingGoals(sourceGoals,payload.selection,payload.options,catalog,60);for(const [i,g] of normalized.entries()){const o=g.options,dex=o.evolve==='target'?o.targetDex:g.selection.speciesId,forms=o.evolve==='target'?[o.targetForm]:g.selection.form==null?[0,...Object.keys(catalog.pokemon[dex].forms||{}).map(Number)]:[g.selection.form];const pools=forms.map(form=>movePools(catalog,{speciesId:dex,form})).filter(Boolean);if(o.evolve!=='highest')for(const [key,pool,elite] of [['fastTargets','fast','eliteFast'],['chargedTargets','charged','eliteCharged'],['secondTargets','charged','eliteCharged']])if(o[key].length&&!o[key].some(id=>pools.some(p=>(p[pool]||[]).includes(id)||o.elite&&(p[elite]||[]).includes(id))))throw Error('第 '+(i+1)+' 行 #'+g.selection.speciesId+'：'+key+' 目标不适用于所选形态，请修改目标技能');}if(payload.goals)payload.goals=normalized;else payload.smart.smart.batch.goals=normalized;}
      preparedPlan=structuredClone(payload);result.replaceChildren(el('h3','','最终执行预览（与提交配置一致）'));
      const goals=payload.smart?.smart?.batch?.goals||payload.goals||[{selection:payload.selection,options:payload.options}],batch=payload.smart?.smart?.batch;
      const entries=batch?parseBatchTargets(batch.text):goals.map(g=>({speciesId:g.selection.speciesId,quantity:g.selection.perAccount}));
      for(const [i,t] of entries.entries()){
        const g=goals.find(g=>g.selection.speciesId===t.speciesId),o=g?.options||{},rule=type=>{if(!batch||!payload.smart[type].enabled||batch.disabledSpecies?.includes(t.speciesId))return '关闭';const r=(batch.rules?.[type]?parseBatchTargets(batch.rules[type]):entries).find(r=>r.speciesId===t.speciesId);if(!r)throw Error('第 '+(i+1)+' 行：独立糖果清单缺少 #'+t.speciesId);return r.amount+(r.mode==='percent'?'%':'颗')+(batch.useAll?' + 分配余量':'')+'，保留 '+payload.smart[type].reserve;};
        const text=`${i+1}. #${t.speciesId} × ${t.quantity}｜普通彩糖 ${rule('regular')}｜XL 彩糖 ${rule('xl')}｜进化 ${o.evolve==='target'?'#'+o.targetDex:o.evolve==='highest'?'最高阶段':'关闭'}｜强化 ${o.power==='level'?'Lv.'+o.targetLevel:o.power==='max'?'最高可达':'关闭'}｜Fast ${(o.fastTargets||[]).map(id=>moveLabel(catalog,id)).join(' / ')||'关闭'}｜Charge 1 ${(o.chargedTargets||[]).map(id=>moveLabel(catalog,id)).join(' / ')||'关闭'}｜Charge 2 ${(o.secondTargets||[]).map(id=>moveLabel(catalog,id)).join(' / ')||'关闭'}｜${({dynamax:'仅 JJH（不含 CJJH）',gigantamax:'仅 CJJH',either:'仅 JJH/CJJH'})[g?.maxType]||(g?.selection.maxOnly||payload.selection.maxOnly?'仅 JJH/CJJH':'不限极巨化')}｜${g?.selection.nonShinyOnly||payload.selection.nonShinyOnly?'仅非闪光':'不限闪光'}`;
        result.append(el('p','training-plan-card',text));
      }
      result.append(button('确认执行以上配置',submitPrepared,'primary'));result.scrollIntoView({block:'start'});setMessage('请检查最终动作清单，确认后执行。');
    }catch(e){preparedPlan=null;result.replaceChildren();setMessage(e.message,true);}
  }
  async function submitPrepared(){
    if(busy||!preparedPlan)return;busy=true;start.disabled=true;check.disabled=true;
    const payload=preparedPlan;preparedPlan=null;
    try{job=await call('trainingQueue',payload);preview=null;result.replaceChildren();setMessage('已按确认的配置加入培养队列。');drawProgress();setPage('records');progress.scrollIntoView({block:'start'});}
    catch(e){setMessage(e.message,true);start.disabled=false;}finally{busy=false;check.disabled=false;}
  }
  async function action(cmd,args={}){try{receiveJob(await call(cmd,args));}catch(e){setMessage(e.message,true);toast?.(e.message);}}
  function drawProgress(){recordView.render(job);recordsTab.textContent='本次记录'+(job?' · '+job.rows.filter(r=>['done','partial','failed','skipped'].includes(r.state)).length:'');}
  let opening=null;
  function open(){if(opening)return opening;opening=openInner().finally(()=>{opening=null;});return opening;}
  async function openInner(){
    if(opened){picker?.refresh();job=await call('trainingStatus').catch(()=>job);drawProgress();return;}
    opened=true;form.replaceChildren(el('p','muted','正在载入培养资料…'));
    try{await ensureCatalog();await refreshPresets();void call('maxReferenceStatus').then(info=>{referenceInfo.textContent=`资料 ${info.version}${info.updateError?' · 使用保留资料':''}`;}).catch(()=>{});
      selectionPanel?.remove();const selection=selectionPanel=el('details');selection.open=true;selection.append(el('summary','','选择账号（沿用轮换选号）'));settingsPanel.insertBefore(selection,modeBox.nextSibling);
      picker=installTrainingPicker({host:selection,catalog,getAccounts,getSnapshot,getSelection:()=>call('trainingAccounts'),readLive:args=>call('trainingReadAccounts',args),listDynamic:()=>call('rosterLists'),resolveDynamic:id=>call('rosterAnalyze',{id}),onChange:(next,context={})=>{
        const previousAnchor=sourceAnchor,previousSelection=selectionRule,hadForm=!!form.elements.power;
        if(hadForm)draft=controls();rows=next;selectionRule=context.selection||null;if(selectionRule?.accountIds.length){if(!previousSelection)selection.open=false;selection.querySelector('summary').textContent='已选 '+selectionRule.accountIds.length+' 个账号 · 修改选号';}sourceAnchor=context.anchor||null;dirty();
        if(!hadForm||!sourceAnchor||previousAnchor?.speciesId!==sourceAnchor.speciesId||previousAnchor?.form!==sourceAnchor.form)drawForm(draft);
        else {const summary=form.querySelector('.training-picked strong');if(summary)summary.textContent=`${selectionRule?.accountIds.length||0} 个账号 · 每号 ${selectionRule?.perAccount||1} 只 · 当前优先候选 ${rows.length} 只`;form.elements.trainSecond.disabled=false;}
      }});
      drawForm();const savedDraft=(await chrome.storage.local.get(DRAFT))[DRAFT];if(savedDraft){loadingPreset=true;try{await picker.setSettings(savedDraft.picker);goalDrafts=savedDraft.goalDrafts||[];batchText=savedDraft.batchText||'';batchReserve=savedDraft.batchReserve||0;batchCandyType=["regular","xl","both"].includes(savedDraft.batchCandyType)?savedDraft.batchCandyType:(savedDraft.batchXL===true?"xl":"regular");batchUseAll=savedDraft.batchUseAll===true;batchLimits=savedDraft.batchLimits||{regular:{reserve:batchReserve,budget:null},xl:{reserve:batchReserve,budget:null}};batchRules=savedDraft.batchRules||{regular:"",xl:""};skillParallel=savedDraft.skillParallel!==false;quotaMode=savedDraft.quotaMode!==false;draft=savedDraft.draft;drawForm(draft);smartUI.set(savedDraft.smart);autoConcurrency.value=savedDraft.autoConcurrency||1;workMode.value=savedDraft.mode||'manual';workMode.dispatchEvent(new Event('change'));}finally{loadingPreset=false;}}const handoff=(await chrome.storage.local.get('pokefleet_roster_handoff')).pokefleet_roster_handoff;if(handoff?.powerId){await chrome.storage.local.remove('pokefleet_roster_handoff');await picker.useDynamic(handoff.powerId);setMessage('已载入动态名单；检查培养设置后开始。');}job=await call('trainingStatus');drawProgress();if(job&&['queued','running','waiting','review'].includes(job.state))setPage('records');
      poll=setInterval(async()=>{if(container.hidden)return;try{const latest=await call('trainingStatus');if(JSON.stringify(latest)!==JSON.stringify(job)){receiveJob(latest);}}catch{}},2000);
    }catch(e){opened=false;selectionPanel?.remove();selectionPanel=null;picker=null;clearInterval(poll);setMessage(e.message,true);}
  }
  function receiveJob(next){job=next;if(catalog)drawProgress();if(job&&['done','closed'].includes(job.state)&&refreshStamp!==job.id){refreshStamp=job.id;clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>void picker?.refreshLocal().catch(e=>setMessage(e.message,true)),100);}start.disabled=busy||!selectionRule||!!job?.pending&&!job?.stoppedAt||['queued','running','waiting'].includes(job?.state);}
  chrome.runtime.onMessage.addListener(m=>{if(m?.evt==='trainingProgress')receiveJob(m.job);});
  return {open,useDynamic:async id=>{await open();if(!picker)throw Error('培养资料加载失败，请重试');await picker.useDynamic(id);setMessage('已载入动态名单；检查培养设置后开始。');},refresh:()=>picker?.refresh()};
}


