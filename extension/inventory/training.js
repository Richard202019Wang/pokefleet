import {SHEET_LIMITS} from '../lib/training_limits.js';
import {createGoalReportView} from './training-goal-report.js';
import {pokemonArtUrls} from './assets.js';
import {installTrainingPicker} from './training-batch.js';
import {smartCandyControls} from './smart-candy-controls.js';
import {createTrainingRecords} from './training-records.js';
import {speciesLabel} from '../lib/training_plan.js';
import {formPlan,currentForm,formCostLabel} from '../lib/training_form.js';
import {allocateGoalSlots,assignGoalCandidates} from '../lib/training_goals.js';
import {hasTrainingAction,compileSheet,compileTarget,describeTarget,migrateDraft,modes,parseTargets,inspectTargetPaste,sheetUsage} from '../lib/training_sheet_plan.js';
import {node,button,field,input,list,toggle,disclosure,editTarget} from './training-target-editor.js';

const DRAFT='pokefleet_training_sheet_v1', OLD='pokefleet_training_draft_v2', PRESETS='pokefleet_training_presets_v1';
const maxTypes=[['any','不限极巨化类型'],['either','仅极巨化 / 超极巨化'],['dynamax','仅极巨化'],['gigantamax','仅超极巨化']];
const shine=[['any','不限闪光'],['normal','仅非闪光'],['shiny','仅闪光']];
const label=(opts,key)=>opts.find(([v])=>v===key)?.[1]||key;
const fmt=n=>Number(n).toLocaleString('en-US');
const clone=structuredClone;

export function createTrainingUI({send,container,getAccounts,getSnapshot}){
  let state=migrateDraft(),catalog,accounts,picker,smart,job=null,view='settings',ready,visible=false,submitting=false;
  let pollBusy=false,saveTimer,loading=false,stamp=0,write=Promise.resolve();
  let savedTargets;
  const clearedJobs=new Set();
  const call=async(cmd,args={})=>{const r=await send({cmd,...args});if(!r.ok)throw Error(r.error);return r.data;};
  for(const file of ['./training.css','./training-validation.css']){const css=node('link');css.rel='stylesheet';css.href=new URL(file,import.meta.url).href;document.head.append(css);}
  const shell=node('div','pf-training'),tabs=node('nav','training-page-tabs'),head=node('div','sheet-title'),title=node('h2','','精灵培养');
  const controls=node('section','sheet-config'),records=node('section','training-progress'),settingsNotice=node('section','sheet-status'),recordNotice=node('section','sheet-status');
  const summary=node('div','sheet-validation-summary');
  summary.setAttribute('aria-live','polite');
  for(const [box,scope] of [[settingsNotice,'settings'],[recordNotice,'records']]){
    box.dataset.noticeScope=scope;box.setAttribute('aria-live','polite');
  }
  let settingsIssue=null;
  const settingsTab=button('培养设置',()=>page('settings')),recordsTab=button('运行记录',()=>{page('records');void poll();});
  settingsTab.dataset.trainingTab='settings';recordsTab.dataset.trainingTab='records';tabs.append(settingsTab,recordsTab);
  const mode=list(Object.entries(modes),state.mode,v=>{state.mode=v;render();save();});mode.name='trainingWorkMode';mode.setAttribute('aria-label','培养方式');
  tabs.setAttribute('aria-label','精灵培养页面');head.append(title);shell.append(head,tabs,controls,recordNotice,records);container.append(shell);
  const modal=node('dialog','pf-training-modal'),dialogTitle=node('h3'),body=node('div','sheet-dialog-body'),error=node('p','sheet-error'),actions=node('div','sheet-actions');
  for(const event of ['input','change'])modal.addEventListener(event,()=>{error.textContent='';});
  error.setAttribute('role','alert');modal.setAttribute('aria-labelledby','pf-training-dialog-title');dialogTitle.id='pf-training-dialog-title';
  const modalHead=node('header');modalHead.append(dialogTitle,button('关闭',()=>modal.close(),'sheet-link'));modal.append(modalHead,body,error,actions);shell.append(modal);
  const pickerHost=node('div'),smartHost=node('div'),advancedSmart=node('div'),pickerHint=node('p','muted');
  const countBtn=button('选择账号',()=>show('选择账号',pickerHost));const parallel=input(1,v=>{state.concurrency=v;save();},{type:'number',min:1});parallel.name='concurrency';parallel.setAttribute('aria-label','并发账号数');
  const strip=node('div','sheet-strip');strip.append(field('培养方式',mode),field('作用账号',countBtn),field('账号并发上限',parallel));
  const content=node('div'),footer=node('div','sheet-bottom'),batchSummary=node('span','sheet-batch-summary');
  const policy=disclosure('仓库读取策略',node('p','muted','预览在本地生成。账号上线后同时读取精灵和道具，按清单连续培养。回执足够就更新本次余额和个体；缺少技能或形态结果时补读。'));
  const runBtn=button('预览本批 →',preview,'primary');footer.append(batchSummary,button('培养方案',presets,'sheet-link'),runBtn);controls.append(settingsNotice,strip,summary,content,footer,policy);
  const recordView=createTrainingRecords({host:records,getAccounts,getCatalog:()=>catalog,onSettings:()=>page('settings'),onAction:async(cmd,args)=>{
    const id=job?.id;notice('',false,'records');
    try{const next=await call(cmd,args);if(job?.id===id||next?.id===job?.id)receive(next);}
    catch(e){if(job?.id===id)notice(e.message,true,'records');}
  },onClear:async args=>{
    const id=job?.id;notice('',false,'records');
    try{
      await call('trainingClearRecords',args);
      if(id){
        clearedJobs.add(id);
        if(clearedJobs.size>32)clearedJobs.delete(clearedJobs.values().next().value);
      }
      if(job&&job.id!==id)return;
      receive(null);page('settings');settingsIssue=null;notice('本批已结束，运行记录已清空。');
    }
    catch(e){if(job?.id===id)notice(e.message,true,'records');}
  },onRetry:retryMissing});

  function notice(message,bad=false,scope='settings',source=''){
    const box=scope==='records'?recordNotice:settingsNotice;
    if(box.dataset.message===message&&box.dataset.source===source)return;
    box.dataset.message=message||'';box.dataset.source=source;
    box.replaceChildren();box.classList.toggle('sheet-error',bad);
    if(!message)return;
    const line=node('div','sheet-notice-line'),long=message.length>230;
    const text=long?message.slice(0,110)+'…':message;
    line.append(node('span','',text),button('关闭提示',()=>notice('',false,scope),'sheet-link'));box.append(line);
    if(long){const detail=node('p','sheet-notice-detail',message);box.append(disclosure('查看完整原因',detail));}
  }
  function flagInvalid(e){
    notice('');
    if(Number.isInteger(e.rowIndex)){
      const row=content.querySelector('[data-training-target-row="'+(e.rowIndex+1)+'"]');
      row?.querySelector('button')?.focus();
      return;
    }
    settingsIssue=e;showSettingsIssue(e);
  }
  function showSettingsIssue(e){
    const destinations={
      accounts:['选择账号',()=>countBtn.click()],concurrency:['修改并发数',()=>parallel.focus()],
      targets:['添加目标',()=>rowEditor()],rules:['打开培养规则',rulesDialog],
      smart:['修改分糖预算',()=>content.querySelector('input')?.focus()]
    };
    settingsNotice.replaceChildren();settingsNotice.dataset.message='';settingsNotice.dataset.source='validation';
    settingsNotice.classList.add('sheet-error');
    settingsNotice.append(node('span','',e.message));
    const destination=destinations[e.field];
    if(destination)settingsNotice.append(button(...destination,'sheet-link'));
  }
  function show(name,contents,confirm,fn){
    if(dialogTitle.textContent!==name)body.scrollTop=0;
    dialogTitle.textContent=name;body.replaceChildren(contents);error.textContent='';actions.replaceChildren();
    if(confirm){const ok=button(confirm,async()=>{if(ok.disabled)return;ok.disabled=true;try{await fn();}catch(e){error.textContent=e.message;}finally{ok.disabled=false;}},'primary');actions.append(button('取消',()=>modal.close()),ok);}
    if(!modal.open)modal.showModal();
  }
  function page(v){
    view=v;recordNotice.hidden=v!=='records';controls.hidden=v!=='settings';records.hidden=v!=='records';mode.hidden=v!=='settings';title.textContent='精灵培养';
    settingsTab.setAttribute('aria-pressed',String(v==='settings'));recordsTab.setAttribute('aria-pressed',String(v==='records'));if(v==='records')recordView.render(job);
  }
  function value(){
    return {...state,picker:picker?.getSettings()||state.picker,smart:smart?.read()||state.smart};
  }
  function save(){
    if(loading||!visible)return;
    if(settingsIssue&&smart){
      try{compileSheet(state,accounts,catalog,smart.config());settingsIssue=null;notice('');}
      catch(e){
        if(Number.isInteger(e.rowIndex)){settingsIssue=null;notice('');}
        else if(e.message!==settingsIssue.message){settingsIssue=e;showSettingsIssue(e);}
      }
    }
    clearTimeout(saveTimer);saveTimer=setTimeout(saveDraft,160);
  }
  function saveDraft(){
    const snapshot=clone(value());
    write=write.catch(()=>{}).then(async()=>{
      await chrome.storage.local.set({[DRAFT]:snapshot});
      savedTargets=JSON.stringify(snapshot.targets);
    }).catch(e=>notice('培养设置保存失败 · '+e.message,true));
    return write;
  }
  // Add one unconfigured row through the same quota checks as a paste. Never
  // enable a resource-spending action or submit a job from the lookup dialog.
  async function addFromDex({id,form,shiny}){
    await open();
    if(!visible||!catalog||loading||submitting||modal.open||container.hidden)
      throw Error('培养页面暂时无法添加，请完成当前编辑后重试。');
    const species=catalog.pokemon[id];
    if(!species||form!=null&&!species.forms?.[form])throw Error('培养资料暂未收录这个编号或形态，未修改清单。');
    page('settings');
    const modeChange=!['manual','candy'].includes(state.mode);
    async function append(){
      await write;
      const current=(await chrome.storage.local.get(DRAFT))[DRAFT];
      const saved=JSON.stringify(current?.targets);
      if(saved!==savedTargets&&saved!==JSON.stringify(state.targets))
        throw Error('另一个窗口已修改培养清单，请重新打开培养页面后再添加。');
      if(shiny&&state.rules.shiny==='normal')throw Error('培养规则只允许非闪光，请先调整规则。');
      const index=state.targets.findIndex(r=>Number(r.id)===id&&(r.form??null)===form&&!!r.selection?.shinyOnly===shiny);
      if(index>=0){
        if(!modeChange)content.querySelector('[data-training-target-row="'+(index+1)+'"]')?.scrollIntoView?.({block:'center'});
        throw Error('清单中已有相同目标（第 '+(index+1)+' 行），保留原配置。');
      }
      const nextMode=modeChange?'manual':state.mode;
      const [target]=parseTargets(id+',1',catalog,{...state,mode:nextMode});
      target.form=form;
      if(shiny)target.selection={shinyOnly:true};
      if(modeChange)modal.close();
      state.mode=nextMode;state.targets.push(target);
      settingsIssue=null;render();
      notice('已将 #'+id+' 添加到培养草稿，请设置本行培养动作。');
      content.querySelector('[data-training-target-row="'+state.targets.length+'"]')?.scrollIntoView?.({block:'center'});
      clearTimeout(saveTimer);await saveDraft();
    }
    if(modeChange){
      show('切换培养方式',node('p','','当前使用「'+modes[state.mode]+'」。切换至指定培养后会保留原清单并追加 #'+id+'，不会启动培养。'),'切换并添加',append);
    }else await append();
  }
  function syncAccount(){
    const n=accounts?.accountIds.length||0;
    countBtn.textContent=n?'修改选号 · '+fmt(n)+' 个账号':'选择账号';
    batchSummary.textContent=[n?fmt(n)+' 个账号':'尚未选号',state.mode==='smart'||state.mode==='autoEvolve'?modes[state.mode]:state.targets.length+' 项培养目标'].join(' · ');
  }
  function rowEditor(i=-1){
    function commit(r,all,dest=i){
      if(i<0&&state.targets.length>=SHEET_LIMITS.rows)throw Error('单个方案最多 '+SHEET_LIMITS.rows+' 行');
      if(i<0)state.targets.push(r);else state.targets[i]=r;
      if(all)for(const target of state.targets)for(const [k,v] of Object.entries(r.options)){
        if(['power','targetLevel','allowCandy','allowXL','useRareCandy','useRareXL'].includes(k)||k.endsWith('Budget')||k.endsWith('Reserve'))target.options[k]=v;
      }
      if(dest!==i)state.targets.splice(dest,0,state.targets.splice(i,1)[0]);
      render();save();
    }
    editTarget({catalog,getSnapshot,accountIds:accounts?.accountIds||[],current:state.targets[i],mode:state.mode,rules:state.rules,open:show,close:()=>modal.close(),commit,remove:()=>{state.targets.splice(i,1);modal.close();render();save();},move:(n,r,all)=>{
      const dest=i+n;if(dest<0||dest>=state.targets.length){error.textContent='已到清单边界';return;}
      commit(r,all,dest);modal.close();
    }});
  }
  function usageText(usage,rows=usage.rows){
    return ['清单 '+rows+'/'+SHEET_LIMITS.rows+' 行',
      state.mode==='manual'&&'培养目标 '+usage.goals+'/'+SHEET_LIMITS.goals+' 项',
      state.mode==='manual'&&'每号 '+usage.perAccount+'/'+SHEET_LIMITS.perAccount+' 只'
    ].filter(Boolean).join(' · ');
  }
  function paste(){
    const box=node('div'),text=node('textarea'),counter=node('p','sheet-import-count');
    const details=node('div','sheet-import-errors'),note=node('p','muted');
    text.rows=7;text.placeholder='529,2\n884,1,100,全部';
    text.setAttribute('aria-describedby','sheet-paste-count sheet-paste-errors');
    counter.id='sheet-paste-count';details.id='sheet-paste-errors';details.setAttribute('aria-live','polite');
    box.append(field('每行填写精灵编号、每号数量、普通彩糖和 XL 彩糖。用逗号或制表符分隔，彩糖可留空。',text),counter,note,details);
    function validate(){
      const {count,usage,issues}=inspectTargetPaste(text.value,catalog,state);
      counter.textContent='本次 '+count+' 行 · '+usageText(usage,state.targets.length+count);
      note.textContent=usage.pending?'有 '+usage.pending+' 行待设置动作，已计入培养额度。只给糖的行不占培养额度。':
        state.mode==='manual'?'只给糖的行不占培养额度。':'只给糖时，每行的彩糖总额不会乘以精灵数量。';
      details.replaceChildren();
      for(const issue of issues.slice(0,5)){
        const row=node('div','sheet-import-issue');
        if(issue.line)row.append(button('第 '+issue.line+' 行',()=>{
          const lines=text.value.split('\n');
          const start=lines.slice(0,issue.line-1).reduce((n,line)=>n+line.length+1,0);
          text.focus();text.setSelectionRange(start,start+lines[issue.line-1].length);
        },'sheet-link'));
        row.append(node('span','',issue.message));details.append(row);
      }
      if(issues.length>5)details.append(node('p','','另有 '+(issues.length-5)+' 行需要修改。'));
      text.setAttribute('aria-invalid',String(!!issues.length));
      actions.querySelector('.primary').disabled=!!issues.length;
    }
    show('批量粘贴目标',box,'添加到清单',()=>{
      state.targets.push(...parseTargets(text.value,catalog,state));modal.close();render();save();
    });
    text.oninput=validate;validate();text.focus();
  }
  function rulesDialog(){
    const r=clone(state.rules),budgets=clone(state.budgets||{}),grid=node('div','training-grid');
    const choice=(name,key,opts)=>grid.append(field(name,list(opts,r[key],v=>r[key]=v)));
    choice('账号处理','execution',[['rotation','逐号上线和收队'],['online','仅已在线账号']]);
    choice('同种精灵优先顺序','policy',[['iv','最高 IV'],['attack','最高攻击 IV'],['cp','最高 CP'],['all','全部候选，按目标数量']]);
    choice('极巨化类型','maxType',maxTypes);choice('闪光筛选','shiny',shine);
    choice('类型优先级','maxPriority',[['none','不区分'],['gigantamax','超极巨化优先'],['dynamax','极巨化优先']]);
    for(const [k,t] of [['preferShundo','优先使用百闪'],['preferAdvanced','优先已有较高进化阶段'],['countExisting','已有达标精灵计入数量'],['skillParallel','允许不同账号同时洗技能'],['unattended','读取失败自动恢复']])grid.append(toggle(t,r[k],v=>r[k]=v));
    for(const [k,t] of [['regular','整批普通彩糖上限'],['xl','整批 XL 彩糖上限']]){const n=input(budgets[k],v=>budgets[k]=v===''?null:+v,{type:'number'});n.placeholder='不限';grid.append(field(t,n));}
    let useAll=state.useAll;grid.append(toggle('分配后余量给首个可接收目标',useAll,v=>useAll=v));
    show('培养规则',grid,'应用规则',()=>{if(Object.values(budgets).some(v=>v!=null&&(!Number.isSafeInteger(v)||v<1)))throw Error('整批预算请填正整数或留空');
      state.rules=r;state.budgets=budgets;state.useAll=useAll;modal.close();render();save();});
  }
  function section(titleText){
    const card=node('section','sheet-card'),bar=node('div','sheet-card-head'),name=node('h3','',titleText);
    bar.append(name);card.append(bar);content.append(card);return {card,bar,name};
  }
  function render(){
    if(!catalog)return;summary.replaceChildren();mode.value=state.mode;parallel.value=state.concurrency;syncAccount();content.replaceChildren();
    if(state.mode==='smart'){
      const {card}=section('分糖预算');
      if(smart){const grid=node('div','training-grid sheet-inset');const values=smart.read();
        for(const [k,t] of [['regular','普通彩糖'],['xl','XL 彩糖']]){
          const group=node('div');group.append(toggle(t,values[k+'Enabled'],v=>{smart.set({...smart.read(),[k+'Enabled']:v});render();save();}));
          const n=input(values[k+'Reserve'],v=>{const qty=Number(v);smart.set({...smart.read(),[k+'Reserve']:qty,[k+'Mode']:qty?'excess':'all'});save();},{type:'number'});n.disabled=!values[k+'Enabled'];group.append(field('至少保留',n));grid.append(group);
        }
        card.append(grid,disclosure('属性、兜底与培养设置',advancedSmart));
      }
    }else if(state.mode==='autoEvolve'){
      const {card}=section('每号低耗进化 1 只');card.append(node('p','sheet-inset','优先耗糖少，再按 IV、CP 选取。'),disclosure('个体保护',node('p','muted','跳过闪光、满 IV、亮晶晶、神兽、收藏、伙伴及超极巨化精灵。')));
    }else{
      const {card,bar,name}=section('目标清单'),usage=sheetUsage(state.targets,state.mode);
      name.append(node('small','',usageText(usage)));
      const tools=node('div','sheet-links');tools.append(button('批量粘贴',paste),button('＋ 添加目标',()=>rowEditor(),'sheet-add'));bar.append(tools);
      const table=node('table','sheet-table'),thead=table.createTHead().insertRow();
      for(const t of ['精灵','每号数量','培养动作',''])thead.append(node('th','',t));
      const issues=[];const tbody=table.createTBody();for(const [i,r] of state.targets.entries()){
        const tr=tbody.insertRow(),mon=node('div','sheet-mon'),details=node('div'),badge=node('span','sheet-dex',String(r.id));
        const image=node('img');image.alt='';image.loading='lazy';image.decoding='async';image.src=pokemonArtUrls({speciesId:r.id,form:r.form})[0];image.onerror=()=>image.remove();badge.append(image);
        details.append(node('strong','',speciesLabel(catalog,r.id,r.form).split(' · ')[0]),node('small','','#'+r.id));mon.append(badge,details);
        tr.insertCell().append(mon);tr.insertCell().textContent=r.qty+' 只';const cell=tr.insertCell(),edit=button('编辑',()=>rowEditor(i),'sheet-link');
        tr.dataset.trainingTargetRow=String(i+1);
        try{if(usage.issues.has(i))throw Error(usage.issues.get(i));compileTarget(r,state.mode,state.rules,catalog);cell.textContent=describeTarget(r,catalog,state.mode==='candy');}
        catch(e){
          const hint=node('span','sheet-row-issue',e.message);hint.dataset.trainingRowIssue='';hint.id='training-row-issue-'+(i+1);
          edit.setAttribute('aria-describedby',hint.id);edit.setAttribute('aria-label','修改第 '+(i+1)+' 行 #'+r.id);
          tr.className='sheet-row-invalid';cell.append(hint);issues.push(i);
        }
        tr.insertCell().append(edit);
      }
      if(issues.length){
        const first=issues[0];summary.append(node('strong','',issues.length+' 行培养目标需要修改'),button('修改第 '+(first+1)+' 行 #'+state.targets[first].id,()=>rowEditor(first),'sheet-link'));
      }
      card.append(table);if(!state.targets.length)card.append(node('p','sheet-empty','添加第一只精灵，或粘贴你的目标清单。'));
      const sub=node('div','sheet-subbar');sub.append(button('培养规则　›',rulesDialog,'sheet-link'),node('small','muted',[label(maxTypes,state.rules.maxType),label(shine,state.rules.shiny),state.rules.countExisting?'已有达标计入':'仅计本批培养'].join(' · ')));card.append(sub);
    }
    runBtn.textContent=job&&['queued','running','waiting','review'].includes(job.state)?'查看运行 →':'预览本批 →';
  }
  function preview(){
    if(job&&['queued','running','waiting','review'].includes(job.state)){page('records');return;}
    try{
      settingsIssue=null;notice('');
      const payload=compileSheet(state,accounts,catalog,smart.config()),box=node('div','sheet-confirm');
      box.append(node('strong','',fmt(payload.selection.accountIds.length)+' 个账号 · 并发上限 '+payload.options.concurrency));
      if(state.mode==='manual'||state.mode==='candy'){
        const entries=payload.smart?.smart.batch.entries,goals=payload.goals||payload.smart?.smart.batch.goals;
        if(entries){
          const cap=key=>payload.smart[key].budget==null?'不限':fmt(payload.smart[key].budget)+' 颗';
          const limits=[['regular','普通彩糖'],['xl','XL 彩糖']].filter(([key])=>payload.smart[key].enabled).map(([key,label])=>label+' '+cap(key));
          box.append(node('p','sheet-batch-limits','整批上限 · '+limits.join(' · ')));
          if(payload.smart.smart.batch.useAll)box.append(node('strong','sheet-remainder-note','清单分配后，剩余可用彩糖会继续给首个可接收目标。'));
        }
        let index=0;
        for(const [i,r] of state.targets.entries()){
          const entry=entries?.[i],opts=state.mode==='candy'?null:r.options;
          const training=opts&&hasTrainingAction(opts);
          const goal=training?goals[index++]:null;
          const text=k=>{const v=entry?.[k];return !v?'':v.mode==='all'?'全部':String(v.amount)+(v.mode==='percent'?'%':'');};
          const actual={id:entry?.speciesId??goal.selection.speciesId,qty:entry?.quantity??goal.quantity,options:goal?.options,regular:text('regular'),xl:text('xl'),regularReserve:entry?.regularReserve,xlReserve:entry?.xlReserve};
          const row=node('div','sheet-preview-row');row.append(node('strong','',speciesLabel(catalog,actual.id).split(' · ')[0]+' × '+actual.qty),node('p','',describeTarget(actual,catalog,!goal)),
            node('small','muted',[label(maxTypes,entry?.maxType||goal?.maxType),(entry?.selection||goal?.selection)?.nonShinyOnly?'仅非闪光':(entry?.selection||goal?.selection)?.shinyOnly?'仅闪光':'不限闪光',goal?.options.countExisting===false?'仅计本批培养':''].filter(Boolean).join(' · ')));box.append(row);
        }
        if(goals?.some(g=>g.options.changeForm)){
          const account=list([['','选择账号查看仓库预览'],...payload.selection.accountIds.map(cid=>[cid,'CID '+cid])],'',readFormPreview);
          const details=node('div');box.append(field('变形对象与融合伙伴',account),details);
          async function readFormPreview(cid){
            details.replaceChildren();if(!cid)return;
            try{
              const snapshot=await getSnapshot(cid);if(account.value!==cid)return;
              if(!snapshot?.account){details.textContent='尚无本地快照，执行时会读取这个账号。';return;}
              const rows=snapshot.pokemon||[],used=new Set();
              const allocation=allocateGoalSlots(catalog,rows,goals,snapshot.account.level);
              const open=allocation.slots.filter(s=>!s.mon),lists=new Map(open.map(s=>[s.id,allocation.lists.get(s.goal.id).filter(p=>!allocation.used.has(p.key))]));
              const assigned=assignGoalCandidates(open,lists);
              for(const slot of allocation.slots){
                const o=slot.goal.options;if(!o.changeForm)continue;
                const mon=slot.mon||assigned.get(slot.id);
                if(!mon){details.append(node('p','','无匹配精灵'));continue;}
                const plan=formPlan(mon,rows,o,used);
                if(plan.partner)used.add(plan.partner.instanceId);
                const partner=plan.partner?' · '+plan.partner.name+' CP '+plan.partner.cp+' · '+plan.partner.instanceId:'';
                details.append(node('p','',mon.name+' CP '+mon.cp+' · '+mon.instanceId+' → '+(plan.reason||(currentForm(mon)===o.changeForm?'已是目标形态':formCostLabel(o.changeForm,mon.speciesId)+partner))));
              }
            }catch(e){if(account.value===cid)details.textContent=e.message;}
          }
        }
      }else if(state.mode==='smart'){
        for(const [k,t] of [['regular','普通彩糖'],['xl','XL 彩糖']]){const l=payload.smart[k];box.append(node('p','',t+' · '+(!l.enabled?'关闭':l.mode==='all'?'全部用完':l.mode==='fixed'?'使用 '+l.amount:'保留 '+l.reserve)));}
        box.append(node('p','',payload.smart.smart.continueTraining?'分糖后继续培养':'仅分糖'));
      }else box.append(node('p','','每号按保护规则选择 1 只低耗精灵进化'));
      show('本批执行清单',box,'开始培养',async()=>{if(submitting)return;submitting=true;try{const next=await call('trainingQueue',payload);modal.close();receive(next);page('records');}finally{submitting=false;}});
    }catch(e){flagInvalid(e);}
  }
  async function restore(raw){
    const next=migrateDraft(raw);settingsIssue=null;notice('');loading=true;try{
      if(next.picker)await picker.setSettings(next.picker);
      state=next;smart.set(state.smart||{});smart.refresh();render();
    }finally{loading=false;}
  }
  async function presets(){
    try{
      const items=(await chrome.storage.local.get(PRESETS))[PRESETS]||[],wrap=node('div','sheet-preset'),name=input('',()=>{});name.maxLength=80;name.placeholder='方案名称';
      let id='';const saved=list([['','选择已保存方案'],...items.map(x=>[x.id,x.name])],'',v=>{id=v;name.value=items.find(x=>x.id===v)?.name||'';});
      wrap.append(field('已保存方案',saved),field('名称',name),button('载入',async()=>{const p=items.find(x=>x.id===id);if(!p){error.textContent='请先选择要载入的方案';return;}try{await restore(p);save();modal.close();notice('已载入 '+p.name);}catch(e){error.textContent=e.message;}}),
        button('删除所选方案',async()=>{if(!id){error.textContent='请先选择要删除的方案';return;}if(!confirm('删除培养方案「'+saved.selectedOptions[0].textContent+'」？'))return;try{await chrome.storage.local.set({[PRESETS]:items.filter(p=>p.id!==id)});await presets();}catch(e){error.textContent=e.message;}}));
      show('培养方案',wrap,'保存当前方案',async()=>{const title=name.value.trim();if(!title)throw Error('请填写名称');const previous=items.find(p=>p.name===title);if(previous&&!confirm('覆盖已保存的培养方案「'+title+'」？'))return;if(!previous&&items.length>=50)throw Error('最多保存 50 个方案');await chrome.storage.local.set({[PRESETS]:[...items.filter(p=>p.id!==previous?.id),{...value(),name:title,id:previous?.id||crypto.randomUUID(),updatedAt:Date.now()}]});modal.close();notice('已保存 '+title);});
    }catch(e){notice(e.message,true);}
  }
  async function retryMissing(ids){
    if(submitting||!job||job.pending||!['done','closed'].includes(job.state))return;
    const goals=job.smart?.smart.batch?.goals||(!job.smart?job.goals:null);
    if(!goals?.length){notice('这个方案按账号自动选目标，请从培养设置重新预览。',true,'records');return;}
    const distinct=[...new Set(ids.map(String))];const box=node('p','',distinct.length+' 个账号将按原目标补足缺口。已完成的名额计入，已分配的彩糖保留。');
    show('补足未达目标',box,'开始补足',async()=>{submitting=true;try{const next=await call('trainingQueue',{selection:{...job.selection,accountIds:distinct,dynamicPowerListId:null},options:job.options,goals:goals.map(g=>({...g,options:{...g.options,countExisting:true}}))});modal.close();receive(next);page('records');}finally{submitting=false;}});
  }
  function receive(next){if(next?.id&&clearedJobs.has(next.id))return;if(job?.id!==next?.id)notice('',false,'records');job=next;stamp++;if(view==='records'&&!container.hidden&&catalog)recordView.render(job);runBtn.textContent=job&&['queued','running','waiting','review'].includes(job.state)?'查看运行 →':'预览本批 →';}
  async function poll(){
    if(pollBusy||container.hidden||!visible)return;pollBusy=true;const before=stamp;
    try{const known=job?.id?{id:job.id,updatedAt:job.updatedAt,state:job.state,cleanupAt:job.cleanup?.updatedAt??null}:null;
      const next=await call('trainingStatus',{known});
      if(stamp!==before)return;
      if(recordNotice.dataset.source==='poll')notice('',false,'records');
      if(next?.unchanged){if(next.id===job?.id&&next.performance&&JSON.stringify(next.performance)!==JSON.stringify(job.performance))receive({...job,performance:next.performance});}
      else receive(next);}
    catch(e){if(stamp===before)notice(e.message,true,'records','poll');}finally{pollBusy=false;}
  }
  async function init(){
    const [cat,storage]=await Promise.all([call('trainingCatalog'),chrome.storage.local.get([DRAFT,OLD,'pokefleet_roster_handoff'])]);catalog=cat;
    picker=installTrainingPicker({host:pickerHost,compact:true,catalog,getAccounts,getSnapshot,getSelection:()=>call('trainingAccounts'),readLive:a=>call('trainingReadAccounts',a),cancelLive:id=>call('trainingCancelRead',{id}),listDynamic:()=>call('rosterLists'),resolveDynamic:id=>call('rosterAnalyze',{id}),onChange:(_,context)=>{accounts=context.selection;syncAccount();save();}});
    pickerHint.textContent='应用选号后可关闭此窗口。';pickerHost.append(pickerHint);
    smart=smartCandyControls(smartHost,{prefix:'trainingSmart',includeAmounts:true,allowTraining:true,onChange:save});advancedSmart.append(smartHost);
    advancedSmart.append(button('刷新极巨输出资料',async()=>{try{const info=await call('maxReferenceStatus',{refresh:true});notice('资料版本 '+info.version);}catch(e){notice(e.message,true);}}));
    policy.append(button('读取当前目标缺口',async()=>{
      try{
        notice('');settingsIssue=null;
        const plan=compileSheet(state,accounts,catalog,smart.config()),goals=plan.goals||plan.smart?.smart?.batch?.goals;
        if(!goals?.length)throw Error('指定培养目标后可检查当前缺口。');
        const info=node('p','',`将按当前设置读取 ${plan.selection.accountIds.length} 个账号的精灵与资源，每个账号都会单独访问 LPM。`);
        show('读取当前目标缺口',info,'开始读取',async()=>{
          const res=await call('trainingPreview',{selection:plan.selection,options:plan.options,goals});
          const host=node('section','training-goal-reports');createGoalReportView({host,getCatalog:()=>catalog}).render(res.goalReports||[]);
          show('当前目标缺口',host);
        });
      }catch(e){flagInvalid(e);}
    }),button('刷新培养资料',async()=>{try{await call('trainingRefreshMetadata');catalog=await call('trainingCatalog');picker.updateCatalog(catalog);render();notice('培养资料已更新');}catch(e){notice(e.message,true);}}));
    smartHost.addEventListener('change',()=>{save();if(state.mode==='smart'&&!modal.open){
      const d=advancedSmart.closest('details'),opened=d?.open;render();if(opened)advancedSmart.closest('details').open=true;
    }});
    savedTargets=JSON.stringify(storage[DRAFT]?.targets);
    await restore(storage[DRAFT]||storage[OLD]);const handoff=storage.pokefleet_roster_handoff;if(handoff?.powerId){await picker.useDynamic(handoff.powerId);await chrome.storage.local.remove('pokefleet_roster_handoff');}
    visible=true;receive(await call('trainingStatus'));page(new URLSearchParams(globalThis.location?.search).get('overview')==='records'||job&&['running','queued','waiting','review'].includes(job.state)?'records':'settings');
    setInterval(()=>{if(view==='records'||job&&['running','queued','waiting'].includes(job.state))void poll();},2500);
  }
  chrome.runtime.onMessage.addListener(m=>{if(m?.evt==='trainingProgress'&&visible)receive(m.job);});
  async function open(){if(!ready){ready=init().catch(e=>{ready=null;visible=false;pickerHost.replaceChildren();advancedSmart.replaceChildren();smartHost.replaceChildren();notice(e.message,true);});}await ready;if(visible)await poll();}
  page('settings');return {open,addFromDex,refresh:()=>picker?.refresh(),useDynamic:async id=>{await open();await picker.useDynamic(id);save();}};
}
