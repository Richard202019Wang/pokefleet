import {MAX_TYPES} from '../lib/max_reference.js';
export function smartCandyControls(host,{prefix='smart',onChange=()=>{},includeAmounts=false,allowTraining=false}={}){
 const controls={},root=document.createElement('section');root.className='training-section';
 const title=document.createElement('h3');title.textContent='极巨输出 · 智能分配彩色糖果';root.append(title);
 const hint=document.createElement('p');hint.className='muted';hint.textContent='从实际持有的极巨化 / 超极巨化精灵及其进化形态中选择。先补目标家族缺口，再按设置储备。普通糖果和 XL 分开分配。';root.append(hint);
 const grid=document.createElement('div');grid.className='training-grid candy-topline';root.append(grid);
 function add(key,label,options,value){const l=document.createElement('label');l.className='training-field';const text=document.createElement('span');text.textContent=label;l.append(text);const n=document.createElement(Array.isArray(options)?'select':'input');n.id=prefix+'-'+key;n.name=prefix+'-'+key;
  if(Array.isArray(options))for(const[v,t]of options)n.append(new Option(t,v));else {n.type=options==='bool'?'checkbox':options==='text'?'text':'number';if(n.type==='number'){n.min=0;n.max=1000000;n.step=1;}}
  n.type==='checkbox'?n.checked=!!value:n.value=value;l.append(n);grid.append(l);controls[key]=n;n.addEventListener('change',onChange);return n;
 }
 add('type','输出属性',[['auto','自动补齐各属性主力'],['custom','自选多个属性 · 按我的顺序'],...Object.entries(MAX_TYPES).map(([k,v])=>[k,'只选'+v+'系'])],'auto');
 const typesInput=document.createElement('input');typesInput.type='hidden';typesInput.id=prefix+'-types';typesInput.name=prefix+'-types';typesInput.value='[]';controls.types=typesInput;root.append(typesInput);
 const typeBox=document.createElement('div');typeBox.className='smart-type-picker';typeBox.style.gridColumn='1 / -1';grid.append(typeBox);
 const typeHint=document.createElement('p');typeHint.className='muted';typeHint.textContent='按勾选顺序加入，可用上移 / 下移调整。先补前面属性的目标缺口；没有合适精灵则继续下一属性。同一只精灵只占一个属性名额。';typeBox.append(typeHint);
 const typeChecks=document.createElement('div');typeChecks.className='smart-type-checks';Object.assign(typeChecks.style,{display:'flex',flexWrap:'wrap',gap:'8px 14px'});typeBox.append(typeChecks);
 const ordered=document.createElement('ol');ordered.className='smart-type-order';ordered.setAttribute('aria-label','输出属性优先顺序');typeBox.append(ordered);
 const summary=document.createElement('p');summary.className='muted smart-type-summary';summary.setAttribute('aria-live','polite');typeBox.append(summary);
 const checks={};
 function readTypes(){try{const a=JSON.parse(typesInput.value);return Array.isArray(a)?[...new Set(a.filter(t=>Object.hasOwn(MAX_TYPES,t)))]:[];}catch{return [];}}
 function changeTypes(types){typesInput.value=JSON.stringify(types);refreshTypes();typesInput.dispatchEvent(new Event('change',{bubbles:true}));onChange();}
 for(const[type,label]of Object.entries(MAX_TYPES)){
  const l=document.createElement('label'),check=document.createElement('input');Object.assign(l.style,{display:'inline-flex',alignItems:'center',gap:'6px'});check.type='checkbox';check.id=prefix+'-pick-'+type;check.dataset.fleetTransient='true';check.dataset.smartType=type;check.setAttribute('aria-label',label+'系');Object.assign(check.style,{width:'17px',height:'17px'});checks[type]=check;l.append(check,document.createTextNode(label));typeChecks.append(l);
  check.addEventListener('change',()=>changeTypes(check.checked?[...readTypes(),type]:readTypes().filter(t=>t!==type)));
 }
 function refreshTypes(){
  typeBox.hidden=controls.type.value!=='custom';const types=readTypes();for(const[t,check]of Object.entries(checks))check.checked=types.includes(t);ordered.replaceChildren();
  types.forEach((type,index)=>{const row=document.createElement('li');row.dataset.smartOrder=type;Object.assign(row.style,{margin:'8px 0',padding:'4px 0'});const label=document.createElement('span');label.textContent=MAX_TYPES[type]+'系';label.style.marginRight='12px';row.append(label);
   for(const[delta,text]of [[-1,'上移'],[1,'下移']]){const b=document.createElement('button');b.type='button';b.className='ghost';b.textContent=text;b.setAttribute('aria-label',MAX_TYPES[type]+'系'+text);b.disabled=index+delta<0||index+delta>=types.length;b.style.marginRight='6px';b.addEventListener('click',()=>{const next=[...types];[next[index],next[index+delta]]=[next[index+delta],next[index]];changeTypes(next);ordered.querySelector(`[data-smart-order="${type}"] button[aria-label="${MAX_TYPES[type]}系${text}"]`)?.focus();});row.append(b);}ordered.append(row);
  });
  summary.textContent=types.length?'执行顺序：'+types.map(t=>MAX_TYPES[t]).join(' → ')+'。普通彩糖与 XL 各自按这个顺序分配，全部目标补足后才处理剩余储备。':'请至少勾选一个输出属性。';
 }
 controls.type.addEventListener('change',refreshTypes);typesInput.addEventListener('change',refreshTypes);
 add('maxPriority','极巨化类型优先顺序',[['none','不区分，按原排序'],['gigantamax','超极巨化优先'],['dynamax','极巨化优先']],'none');
 add('maxType','精灵类型',[['either','极巨化与超极巨化'],['dynamax','仅极巨化'],['gigantamax','仅超极巨化']],'either');
 add('nonShiny','只选非闪光','bool',false);add('targetLevel','规划到多少级','number',40);controls.targetLevel.min=1;controls.targetLevel.max=50;
 add('quantity','每属性规划主力数量','number',1);controls.quantity.min=1;controls.quantity.max=3;
 add('minPercent','最低输出参考比例 %','number',75);controls.minPercent.max=100;
 add('preferStronger','发现更强合格候选时，替换已达标主力','bool',true);
 add('overflow','指定数量 / 保留模式：补足后也将余量转给兜底','bool',true);
 const fallback=add('fallbackSpecies','清糖兜底编号（按顺序；留空使用默认名单）','text','');fallback.placeholder='例如 94, 890, 888, 889';
 const fallbackHint=document.createElement('p');fallbackHint.className='muted';fallbackHint.style.gridColumn='1 / -1';fallbackHint.textContent='全部用掉：先逐属性补缺口，再将剩余转给兜底。留空默认 无极汰那 #890 → 苍响 #888 → 藏玛然特 #889；填写后仅按你的名单。兜底只转糖，不受属性、极巨化类型或非闪光筛选限制，不会培养兜底对象。前者不在背包或被明确拒绝时顺位；全部不可用则报告剩余数量。';grid.append(fallbackHint);
 if(allowTraining){const concurrency=add('concurrency','并发账号数（1 = 串行）','number',1);concurrency.min=1;concurrency.removeAttribute('max');add('execution','账号处理方式',[['rotation','轮换账号'],['online','仅处理已在线账号']],'rotation');add('unattended','读取失败后自动恢复','bool',true);}
 if(allowTraining)add('continueTraining','转换后继续进化、强化和匹配输出属性的 Fast 技能','bool',false);
 if(includeAmounts)for(const[type,label]of [['regular','普通彩糖'],['xl','彩糖 XL']]){
  add(type+'Enabled',label+'启用','bool',type==='regular');
  add(type+'Mode',label+'使用方式',[['all','全部用掉'],['fixed','使用指定数量 / 清出指定格数'],['excess','使用超出保留量的部分']],'all');
  add(type+'Amount',label+'指定数量','number',100);add(type+'Reserve',label+'至少保留','number',0);
 }
 const note=document.createElement('p');note.className='muted';note.textContent='比例是同等级、攻击 IV 15、极巨攻击 3 级的中性输出模型；不计生存、充能和头目克制。精灵来源只认真实背包，资料中的兼容形态不代表已开放。极巨招式升级费用不计入缺口，也不会自动升级极巨招式。';root.append(note);host.append(root);
 function syncAmounts(){if(!includeAmounts)return;for(const t of ['regular','xl']){const on=controls[t+'Enabled'].checked,mode=controls[t+'Mode'].value;controls[t+'Mode'].disabled=!on;controls[t+'Amount'].disabled=!on||mode!=='fixed';controls[t+'Reserve'].disabled=!on||mode==='all';}}
 const refresh=()=>{syncAmounts();refreshTypes();};root.addEventListener('change',syncAmounts);refresh();
 const read=()=>Object.fromEntries(Object.entries(controls).map(([k,n])=>[k,k==='types'?readTypes():n.type==='checkbox'?n.checked:n.type==='number'?Number(n.value):n.value]));
 return {root,read,refresh,set:v=>{if(allowTraining)controls.concurrency.value=String(v?.concurrency??1);controls.fallbackSpecies.value=Array.isArray(v?.fallbackSpecies)?v.fallbackSpecies.join(', '):v?.fallbackSpecies||'';controls.preferStronger.checked=v?.preferStronger!==false;typesInput.value=JSON.stringify(Array.isArray(v?.types)?v.types:[]);for(const[k,n]of Object.entries(controls))if(k!=='types'&&v?.[k]!=null)n.type==='checkbox'?n.checked=!!v[k]:n.value=v[k];refresh();},config:()=>{const v=read();return {enabled:true,strategy:'smart',smart:v,...Object.fromEntries(['regular','xl'].map(t=>[t,{enabled:!!v[t+'Enabled'],mode:v[t+'Mode'],amount:v[t+'Amount'],reserve:v[t+'Reserve'],accountCap:1000000,budget:1000000}]))};}};
}

