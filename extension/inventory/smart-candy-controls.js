import {MAX_TYPES} from '../lib/max_reference.js';
export function smartCandyControls(host,{prefix='smart',onChange=()=>{},includeAmounts=false,allowTraining=false}={}){
 const controls={},root=document.createElement('section');root.className='training-section';
 const title=document.createElement('h3');title.textContent='极巨输出 · 智能分配彩色糖果';root.append(title);
 const hint=document.createElement('p');hint.className='muted';hint.textContent='从实际持有的极巨化 / 超极巨化精灵及其进化形态中选择。先补目标家族缺口，再按设置储备。普通糖果和 XL 分开分配。';root.append(hint);
 const grid=document.createElement('div');grid.className='training-grid candy-topline';root.append(grid);
 function add(key,label,options,value){const l=document.createElement('label');l.className='training-field';const text=document.createElement('span');text.textContent=label;l.append(text);const n=document.createElement(Array.isArray(options)?'select':'input');n.id=prefix+'-'+key;n.name=prefix+'-'+key;
  if(Array.isArray(options))for(const[v,t]of options)n.append(new Option(t,v));else {n.type=options==='bool'?'checkbox':'number';if(n.type==='number'){n.min=0;n.max=1000000;n.step=1;}}
  n.type==='checkbox'?n.checked=!!value:n.value=value;l.append(n);grid.append(l);controls[key]=n;n.addEventListener('change',onChange);return n;
 }
 add('type','输出属性',[['auto','自动补齐各属性主力'],...Object.entries(MAX_TYPES)],'auto');
 add('maxType','精灵类型',[['either','极巨化与超极巨化'],['dynamax','仅极巨化'],['gigantamax','仅超极巨化']],'either');
 add('nonShiny','只选非闪光','bool',false);add('targetLevel','规划到多少级','number',40);controls.targetLevel.min=1;controls.targetLevel.max=50;
 add('quantity','每属性规划主力数量','number',1);controls.quantity.min=1;controls.quantity.max=3;
 add('minPercent','最低输出参考比例 %','number',75);controls.minPercent.max=100;
 add('overflow','目标补足后，剩余存给高排名家族','bool',true);
 if(allowTraining){add('execution','账号处理方式',[['rotation','逐个轮换账号'],['online','仅处理已在线账号']],'rotation');add('unattended','读取失败后自动恢复','bool',true);}
 if(allowTraining)add('continueTraining','转换后继续进化、强化和匹配输出属性的 Fast 技能','bool',false);
 if(includeAmounts)for(const[type,label]of [['regular','普通彩糖'],['xl','彩糖 XL']]){
  add(type+'Enabled',label+'启用','bool',type==='regular');
  add(type+'Mode',label+'使用方式',[['all','全部用掉'],['fixed','使用指定数量 / 清出指定格数'],['excess','使用超出保留量的部分']],'all');
  add(type+'Amount',label+'指定数量','number',100);add(type+'Reserve',label+'至少保留','number',0);
 }
 const note=document.createElement('p');note.className='muted';note.textContent='比例是同等级、攻击 IV 15、极巨攻击 3 级的中性输出模型；不计生存、充能和头目克制。精灵来源只认真实背包，资料中的兼容形态不代表已开放。极巨招式升级费用不计入缺口，也不会自动升级极巨招式。';root.append(note);host.append(root);
 function syncAmounts(){if(!includeAmounts)return;for(const t of ['regular','xl']){const on=controls[t+'Enabled'].checked,mode=controls[t+'Mode'].value;controls[t+'Mode'].disabled=!on;controls[t+'Amount'].disabled=!on||mode!=='fixed';controls[t+'Reserve'].disabled=!on||mode==='all';}}
 root.addEventListener('change',syncAmounts);syncAmounts();
 const read=()=>Object.fromEntries(Object.entries(controls).map(([k,n])=>[k,n.type==='checkbox'?n.checked:n.type==='number'?Number(n.value):n.value]));
 return {root,read,set:v=>{for(const[k,n]of Object.entries(controls))if(v?.[k]!=null)n.type==='checkbox'?n.checked=!!v[k]:n.value=v[k];syncAmounts();},config:()=>{const v=read();return {enabled:true,strategy:'smart',smart:v,...Object.fromEntries(['regular','xl'].map(t=>[t,{enabled:!!v[t+'Enabled'],mode:v[t+'Mode'],amount:v[t+'Amount'],reserve:v[t+'Reserve'],accountCap:1000000,budget:1000000}]))};}};
}
