const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const phaseNames={connect:'上号',await_window:'待开工',onboard:'初始化',candy:'喂糖果',tether:'编队',dispatch:'派发',soak:'执行',teardown:'下号',gap:'换批'};
const stateNames={done:'已满足',battle:'战斗中',catching:'抓奖励',active:'进行中',error:'异常',unknown:'待确认',waiting:'待执行',connecting:'上号中',online:'已上线',initializing:'初始化',forming:'编队中',dispatching:'派发中',following:'跟随中',retry:'待复查',recovering:'恢复中',stopping:'收队中',offline:'已下线'};
const glyphs={online:'◎',done:'✓',battle:'⚔',catching:'◇'};
const terminal=new Set(['done','stopped','error']);
export function createLiveBoard(host,{compact=false}={}){
  host.classList.add('live-board');if(compact)host.classList.add('compact-board');
  const heading=node('div','live-heading'),title=node('h2',null,'本批运行'),phase=node('span','live-phase','准备就绪');heading.append(title,phase);
  const metrics=node('div','live-metrics'),values={},metricLabels={};
  for(const [key,label]of [['online','在线'],['done','已满足'],['battle','战斗中'],['catching','抓奖励']]){
    const card=node('div','live-metric metric-'+key);card.append(node('span','metric-icon',glyphs[key]));const copy=node('div');values[key]=node('strong',null,'—');metricLabels[key]=node('span',null,label);copy.append(metricLabels[key],values[key]);card.append(copy);metrics.append(card);
  }
  const pool=node('div','live-pool'),poolText=node('span'),progress=node('progress');progress.max=100;pool.append(node('span',null,'账号池已处理'),poolText,progress);
  const banner=node('div','live-banner'),bannerText=node('strong'),countdown=node('span');banner.append(bannerText,countdown);
  const layout=node('div','live-layout'),accountPanel=node('section','live-accounts'),head=node('div','live-section-heading'),accountTitle=node('h3',null,'账号状态'),details=node('span','muted');head.append(accountTitle,details);const tiles=node('div','live-tiles');accountPanel.append(head,tiles);
  const timeline=node('ol','live-timeline');for(const [key,label]of [['connect','上号'],['tether','编队'],['dispatch','派发'],['soak','执行'],['tail','收尾'],['teardown','下号']]){const li=node('li',null,label);li.dataset.phase=key;timeline.append(li);}layout.append(accountPanel,timeline);
  const check=node('div','live-check');host.append(heading,metrics,pool,banner,layout,check);
  let current=null,signature='',generation='';const tileMap=new Map();
  const timer=()=>{if(!current)return;const bp=current.battleProgress,tail=bp?.tail,until=tail?.deadline??current.soakUntil;
    countdown.textContent=until?`${tail?'收尾上限':'剩余时间'} ${Math.max(0,Math.ceil((until-Date.now())/1000))} 秒`:'';
    if(terminal.has(current.state))countdown.textContent='';
  };setInterval(()=>{if(!document.hidden)timer();},1000);
  return f=>{
    current=f;host.hidden=!f;if(!f)return;
    const bp=f.battleProgress,tail=bp?.tail,finished=terminal.has(f.state);title.textContent=`第 ${f.batchNo} 批 · ${f.group?.name||f.taskSummary||'轮换'}`;
    phase.textContent=finished?({done:'已结束',stopped:'已停止',error:'需处理'}[f.state]):tail?'收尾中':phaseNames[f.phase]||f.phase;
    const ar=f.accountProgress?.rows??[],count=states=>ar.filter(r=>states.includes(r.state)).length;
    host.dataset.running=String(!finished);values.online.textContent=`${f.accountProgress?.onlineCount??(finished?0:f.batch.activatedCount)}/${f.batch.size}`;
    metricLabels.done.textContent=bp?'已满足':'已完成';metricLabels.battle.textContent=bp?'战斗中':'执行中';metricLabels.catching.textContent=bp?'抓奖励':'待确认';
    values.done.textContent=bp?`${bp.done}/${bp.total}`:`${count(['done'])}/${f.batch.size}`;values.battle.textContent=bp?.battling??count(['active','following']);values.catching.textContent=bp?.type==='max_battler'?'待识别':bp?.catching??count(['unknown','retry','recovering']);
    const processed=Math.max(0,Math.min(f.poolTotal??0,(f.cursor??0)-(finished||f.phase==='gap'?0:f.batch.size??0)));
    poolText.textContent=`${processed} / ${f.poolTotal} · 第 ${f.loop}/${f.loops} 轮`;progress.value=f.poolTotal?processed/f.poolTotal*100:0;
    banner.dataset.tail=String(!!tail&&!finished);bannerText.textContent=finished?phase.textContent:tail?`已到时 · 等待 ${tail.targets?.filter(r=>!r.released).length??'—'} 个账号收尾`:bp?.waitingForBattle?'已达门槛 · 等待战斗与抓奖励':f.message||'任务运行中';
    bannerText.title=f.message||'';timer();
    details.textContent=bp?`已满足门槛 ${bp.required} · 异常 ${bp.errors} · 待确认 ${bp.unknown}`:`${f.batch.taskCount} 个任务 · ${f.batch.tetheredCount} 个跟随`;
    const byId=new Map((ar.length?ar:bp?.rows??[]).map(r=>[String(r.cid),r]));
    const accounts=f.batch.accounts??[],sig=JSON.stringify([f.state,f.phase,accounts,ar,bp?.rows,tail?.targets]);
    const nextGeneration=`${f.id}:${f.batchNo}:${f.loop}`;if(generation!==nextGeneration){generation=nextGeneration;tileMap.clear();tiles.replaceChildren();}
    if(sig!==signature){signature=sig;const live=new Set(accounts.map(a=>String(a.id)));for(const [id,tile]of tileMap)if(!live.has(id)){tile.remove();tileMap.delete(id);}
      for(const a of accounts){const id=String(a.id),row=byId.get(id);const state=row?.state==='active'?(['battle','catching'].includes(row.activity)?row.activity:'active'):row?.state||'unknown';
        let tile=tileMap.get(id);if(!tile){tile=node('details','account-tile');tile.dataset.cid=id;const summary=node('summary');summary.append(node('span','account-index'),node('span','account-name'),node('span','account-state'),node('span','account-progress'));tile.append(summary,node('div','account-detail'));tileMap.set(id,tile);tiles.append(tile);}
        tile.dataset.state=state;tile.querySelector('.account-index').textContent=`#${a.index??a.id}${String(a.id)===String(f.batch.leaderId)?' · 车头':''}`;
        const name=tile.querySelector('.account-name');name.textContent=a.username||a.label||id;name.title=a.display||a.label||a.username||id;
        tile.querySelector('.account-state').textContent=stateNames[state]||'待确认';
        tile.querySelector('.account-progress').textContent=row?.reason||'等待本批任务状态';
        tile.querySelector('.account-detail').textContent=`${a.display||a.username||id}\n${row?.name?row.name+'\n':''}${row?.rallyId?'活动 '+row.rallyId+'\n':''}${row?.reason||'等待状态'}${row?.checkedAt?'\n最近读取 '+new Date(row.checkedAt).toLocaleTimeString():''}`;
      }
    }
    const phases=['connect','tether','dispatch','soak','tail','teardown'];
    const mapped=tail?'tail':({onboard:'connect',candy:'connect',await_window:'connect',gap:'teardown'}[f.phase]||f.phase);
    const activeIndex=phases.indexOf(mapped);
    for(const [index,li]of [...timeline.children].entries()){
      const skipped=li.dataset.phase==='tail'&&!tail&&activeIndex>4;
      const complete=!skipped&&(f.state==='done'||f.phase==='gap'||activeIndex>=0&&index<activeIndex);
      const active=index===activeIndex&&!finished&&f.phase!=='gap';
      li.dataset.current=String(active);li.dataset.complete=String(complete);li.dataset.skipped=String(skipped);
      li.setAttribute('aria-label',`${li.textContent}：${active?'进行中':skipped?'未进入':complete?'已完成':finished?'未执行':'等待中'}`);
    }
    const last=bp?.lastSuccessAt??f.accountProgress?.checkedAt;
    check.textContent=`${bp?'已检查 '+(bp.checkCount??0)+' 次 · ':''}最近读取 ${last?new Date(last).toLocaleTimeString():'等待状态'} · 点击账号展开详情${bp?.type==='max_battler'?' · Max 抓奖励状态待识别':''}`;
  };
}
export function installLiveDashboard(){
  const groupSelect=node('select');groupSelect.id='run-group-select';groupSelect.setAttribute('aria-label','当前工作组');
  const initial=node('option',null,'默认组');initial.value='default';groupSelect.append(initial);$('run-edit').before(groupSelect);
  document.addEventListener('pokefleet:groups',e=>{const {current,groups}=e.detail;const signature=JSON.stringify(groups.map(g=>[g.id,g.name]));if(groupSelect.dataset.signature!==signature){groupSelect.dataset.signature=signature;groupSelect.replaceChildren(...groups.map(g=>{const option=node('option',null,g.name);option.value=g.id;return option;}));}groupSelect.value=current;});
  groupSelect.onchange=()=>pfDesktop.call('groups.select',{id:groupSelect.value});

  const host=node('section');host.id='live-dashboard';$('run-current').prepend(host);const update=createLiveBoard(host);
  document.addEventListener('pokefleet:fleet',e=>update(e.detail));
  const original=$('fleet-status'),fold=node('details','run-technical');fold.append(node('summary',null,'批次详情与完整诊断'));original.before(fold);fold.append(original);
  const events=node('section','workbench-card live-events');events.innerHTML='<div class="live-section-heading"><h2>运行事件</h2><button type="button" class="btn" id="live-events-export">导出日志</button></div><nav class="event-filters" aria-label="事件筛选"><button type="button" data-events="key" aria-pressed="true">关键事件</button><button type="button" data-events="error" aria-pressed="false">异常</button><button type="button" data-events="all" aria-pressed="false">完整日志</button></nav><div id="live-events-list"></div>';
  $('run-current').after(events);$('live-events-export').onclick=()=>$('btn-export-log').click();let logs=[],mode='key';
  function render(){
    const list=$('live-events-list'),atBottom=list.scrollHeight-list.scrollTop-list.clientHeight<40,oldScroll=list.scrollTop;
    const rows=mode==='error'?logs.filter(l=>['warn','error'].includes(l.level)):logs;
    const merged=[];for(const l of rows){if(mode!=='all'&&/^(战斗状态：|到时收尾：)/.test(l.text??'')){let prior=merged.at(-1);if(prior?.poll){prior.line=l;prior.count++;continue;}merged.push({line:l,count:1,poll:true});}else merged.push({line:l,count:1});}
    list.replaceChildren(...merged.slice(-120).map(({line,count,poll})=>{const d=node('details','event-row');d.dataset.level=line.level||'info';const s=node('summary');const time=node('time',null,new Date(line.ts||Date.now()).toLocaleTimeString());const text=String(line.text||'');
      const brief=poll?`战斗状态检查 · ${count} 次`:text.length>100?text.slice(0,100)+'…':text;s.append(time,node('span','event-dot',line.level==='error'?'!':line.level==='warn'?'!':'·'),node('span','event-title',brief));d.append(s,node('p',null,text));return d;}));
    if(!merged.length)list.append(node('p','event-empty',mode==='error'?'当前没有异常':'运行后显示关键事件'));
    list.scrollTop=atBottom?list.scrollHeight:oldScroll;
  }
  events.querySelectorAll('[data-events]').forEach(b=>b.onclick=()=>{mode=b.dataset.events;events.querySelectorAll('[data-events]').forEach(n=>n.setAttribute('aria-pressed',String(n===b)));render();});
  document.addEventListener('pokefleet:logs',e=>{logs=e.detail;render();});
  const head=$('tab-jobs').querySelector('.section-head');head.classList.add('jobs-heading');
  const goto=node('button','btn','运行总览');goto.onclick=()=>document.querySelector('[data-tab="run"]').click();head.append(goto);
}
export function installWarehouseConsole(){
  const main=document.querySelector('main'),heading=main.querySelector('.desktop-page-heading');const controls=node('div','heading-actions');const button=node('button','btn','控制台分屏'),separate=node('button','btn','独立窗口 ↗');button.id='warehouse-split-toggle';button.setAttribute('aria-pressed','false');controls.append(separate,button);heading.append(controls);
  separate.onclick=()=>pfDesktop.call('inventory.openWindow');
  const side=node('aside','warehouse-console');side.hidden=true;side.id='warehouse-console';const top=node('div','live-section-heading');top.append(node('h2',null,'控制台'));const close=node('button','btn','关闭');top.append(close);const groups=node('select');groups.setAttribute('aria-label','查看工作组');const board=node('div'),error=node('p','warn-text');side.append(top,groups,board,error);main.after(side);const update=createLiveBoard(board,{compact:true});
  let selected='default',loading=false,catalog=null;
  async function refresh(){if(side.hidden||loading)return;loading=true;try{
    if(!catalog){catalog=await chrome.runtime.sendMessage({cmd:'listFleetGroups'});if(!catalog.ok)throw Error(catalog.error);}
    const snapshots=await chrome.runtime.sendMessage({cmd:'getAllFleets'});if(!snapshots.ok)throw Error(snapshots.error);
    const result={ok:true,data:{groups:catalog.data.groups.map(group=>({...group,fleet:snapshots.data.find(row=>row.id===group.id)?.fleet}))}};
    if(result.ok){const entries=result.data.groups??result.data;if(Array.isArray(entries)){const sig=JSON.stringify(entries.map(g=>[g.id,g.name]));if(groups.dataset.sig!==sig){groups.dataset.sig=sig;groups.replaceChildren(...entries.map(g=>{const o=node('option',null,g.name||g.id);o.value=g.id;return o;}));if(!entries.some(g=>g.id===selected))selected=entries[0]?.id??'default';groups.value=selected;}}}
    if(!result.ok)throw Error(result.error);const f=result.data.groups?.find(g=>g.id===selected)?.fleet;update(f);error.textContent=f?'':'该工作组尚未运行';
  }catch(e){error.textContent=e.message;}finally{loading=false;}}
  const toggle=on=>{side.hidden=!on;document.body.classList.toggle('warehouse-split',on);button.setAttribute('aria-pressed',String(on));void refresh();};button.onclick=()=>toggle(side.hidden);close.onclick=()=>toggle(false);groups.onchange=()=>{selected=groups.value;void refresh();};setInterval(()=>{if(!document.hidden)void refresh();},3000);
}
