import {planFields} from './plan_fields.js';
import {matchAccountNames} from './account_selection.js';
import {safeText} from './run_insights.js';
export const selectedMode=(s,name,fallback)=>Object.keys(s).find(k=>k.startsWith(name+'=')&&s[k]===true)?.slice(name.length+1)??fallback;
export function fieldStep(field){if(/anchor|solo|leader|tether|batch-size|auto-size|reserve|login-concurrency|^fleet-coord-/.test(field))return 'formation';if(/pool|range|name-text/.test(field))return 'accounts';if(/soak|battle|refill|recovery|gap|skip-cd|window/.test(field))return 'finish';return 'tasks';}
export function numericFieldActive(id,s){
 const tasks=s._checkedTasks??[];
 if(id.startsWith('fleet-range-')&&selectedMode(s,'fleet-pool','all')!=='range')return false;
 if(id==='fleet-sym-loops'&&!s['fleet-sym-enabled'])return false;
 if(id.startsWith('fleet-coord-')&&!s['fleet-coord-on'])return false;
 if(id.startsWith('fleet-candy-')){if(!s['fleet-candy-enabled'])return false;if(id.startsWith('fleet-candy-regular-')&&!s['fleet-candy-regular-enabled'])return false;if(id.startsWith('fleet-candy-xl-')&&!s['fleet-candy-xl-enabled'])return false;}
 if(id.startsWith('fleet-refill-')&&s['fleet-refill-mode']!=='individual')return false;
 if(id.startsWith('fleet-battle-')&&s['fleet-battle-mode']!=='status'&&!s['fleet-battle-raid-count'])return false;
 if(id.startsWith('fleet-stamp-')&&!tasks.includes('stamp_rally'))return false;
 if(id.startsWith('fleet-solo-')&&!s['fleet-solo-on'])return false;
 if(id.startsWith('fleet-special-research-')&&!s['fleet-special-research'])return false;
 if(id.startsWith('fleet-window-')&&!s['fleet-window-on'])return false;
 if(id==='fleet-batch-size'&&s['fleet-auto-size'])return false;
 return true;
}
export function checkPlan(s,ctx={}){
 if(!s||typeof s!=='object')return [];
 const issues=[],add=(code,field,message,fix,extra={})=>issues.push({code,field,step:fieldStep(field),severity:'error',pageId:ctx.pageId??null,pageName:ctx.pageName??'当前配置',message:safeText(message),fix,...extra});
 const taskLabel=t=>ctx.taskLabels?.[t]??({raider:'团战',stamp_rally:'集章',item_cleanup:'道具清理',max_battler:'极巨对战',routing:'路线'}[t]||t);
 for(const r of planFields){if(!(r.id in s)||!numericFieldActive(r.id,s))continue;const raw=String(s[r.id]??''),n=Number(raw),min=r.min==null?null:Number(r.min),max=r.max==null?null:Number(r.max),step=r.step==='any'?null:Number(r.step),invalidStep=step>0&&Math.abs((n-(min??0))/step-Math.round((n-(min??0))/step))>1e-6;if(!raw.trim()||!Number.isFinite(n)||(min!=null&&n<min)||(max!=null&&n>max)||invalidStep)add('number',r.id,r.label+'的数值无效',`请填写${min!=null?'不小于 '+min:''}${max!=null?'、不大于 '+max:''}的数值${step?'，精度为 '+step:''}。`);}
 const roles=[{role:'main',on:true,tasks:s._checkedTasks??[],source:selectedMode(s,'fleet-cfg-src','server'),field:'fleet-tasks',prefix:'fleet-preset=',name:'通用任务'},
 {role:'solo',on:!!s['fleet-solo-on'],tasks:s._soloCheckedTasks??[],source:selectedMode(s,'fleet-solo-src','inherit'),field:'fleet-solo-tasks',prefix:'fleet-solo-preset=',bundle:s._soloBundleConfigs,name:'小号独立任务'},
 {role:'leader',on:!!s['fleet-leader-own']&&!!s['fleet-tether'],tasks:s._leaderCheckedTasks??[],source:selectedMode(s,'fleet-leader-src','inherit'),field:'fleet-leader-tasks',prefix:'fleet-leader-preset=',bundle:s._leaderBundleConfigs,name:'车头独立任务'}];
 for(const [slot,index] of [['primary',1],['secondary',2]])roles.push({role:slot,on:!!s['fleet-anchor-own']&&Number(s['fleet-anchor-'+index])>0,tasks:s._anchorCheckedTasksBySlot?.[slot]??[],source:selectedMode(s,'fleet-anchor-'+slot+'-src','inherit'),field:'fleet-anchor-'+slot+'-tasks',prefix:'fleet-anchor-'+slot+'-preset=',bundle:s._anchorBundleConfigsBySlot?.[slot],name:index===1?'主大号独立任务':'副大号独立任务'});
 const roleShared=role=>!!s['fleet-role-'+role+'-preset'];
 for(const r of roles){if(!r.on||roleShared(r.role))continue;if(r.role!=='main'&&!r.tasks.length)add('tasks-empty',r.field,'已开启'+r.name+'，但没有选择任务','勾选要执行的任务；若不需要此角色独立执行，请关闭对应开关。');for(const t of r.tasks){if(r.source==='preset'){const id=s[r.prefix+t];const preset=ctx.presets?.find(p=>String(p.id)===String(id));if(!id||ctx.presets&&!preset)add('preset-missing',r.field,r.name+'「'+taskLabel(t)+'」未选择有效预设','为该任务选择一个预设，或取消不需要的任务。',{taskType:t,role:r.role});else if(preset?.taskType&&preset.taskType!==t)add('preset-type',r.field,r.name+'引用的预设任务类型不匹配','选择与「'+taskLabel(t)+'」相同类型的预设。',{taskType:t,role:r.role});}if(r.source==='bundle'&&!r.bundle?.[t])add('bundle-missing',r.field,r.name+'「'+taskLabel(t)+'」缺少导入配置','导入包含此任务的配置，或取消此任务。',{taskType:t,role:r.role});}}
 if(!roles.some(r=>r.on&&(r.tasks.length||roleShared(r.role)))&&!s['fleet-coord-on']&&!s['fleet-special-research']&&!s['fleet-candy-enabled'])add('no-task','fleet-tasks','尚未选择要执行的任务','勾选一个任务，或开启需要的独立功能。');
 const poolMode=selectedMode(s,'fleet-pool','all');let ids=null;
 const creds=ctx.credentials,keep=new Set((ctx.protectedIds??[]).map(Number));
 if(poolMode==='names'){
  if(!String(s['fleet-name-text']??'').trim())add('names-empty','fleet-name-text','账号名单为空','每行填写一个游戏登录用户名或 LPM 标签，再刷新核对。');
  else if(creds){try{const r=matchAccountNames({text:s['fleet-name-text'],field:s['fleet-name-field']??'auto',credentials:creds,protectedIds:[...keep]});ids=r.ids;for(const row of r.issues.slice(0,12))add('name-'+row.status,'fleet-name-text',row.name+'：'+({missing:'未找到',ambiguous:'同名冲突',changed:'身份变化'}[row.status]||row.status),'刷新并核对名单，使用唯一的用户名或标签；候选名称不会自动选中。',{severity:s['fleet-name-skip']?'warning':'error'});if(!ids.length)add('no-accounts','fleet-name-text','名单中没有可运行账号','检查名单和保护状态；空名单不会自动改为全部账号。');}catch(e){add('names-invalid','fleet-name-text',e.message,'按每行一个名称填写，不要粘贴密码列。');}}
  else add('names-unverified','fleet-name-text','账号身份尚未核对','进入此空间，刷新并核对名单；总览不会额外登录账号。',{severity:'warning'});
 }else if(poolMode==='selected'){ids=(s._selectedIds??[]).map(Number).filter(id=>!keep.has(id));if(!ids.length)add('selected-empty','fleet-pool-selected-n','未选择可运行账号','到账号页面勾选账号，或改用名单／范围选择。');}
 else if(creds&&poolMode==='range'){const from=Number(s['fleet-range-from']),to=Number(s['fleet-range-to']);if(from>to||from<1||to>creds.length)add('range-invalid','fleet-range-to',`账号范围 ${from}–${to} 超出当前 ${creds.length} 个账号或顺序错误`,'根据刷新后的列表填写起止序号，结束序号不能小于开始序号。');ids=creds.slice(Math.max(0,from-1),to).filter(c=>!keep.has(Number(c.id))).map(c=>Number(c.id));}
 else if(creds)ids=creds.filter(c=>!keep.has(Number(c.id))).map(c=>Number(c.id));
 const anchors=[Number(s['fleet-anchor-1']),Number(s['fleet-anchor-2'])].filter(n=>n>0);if(anchors.length===2&&anchors[0]===anchors[1])add('anchor-duplicate','fleet-anchor-2','主大号和副大号选择了同一账号','为两个角色选择不同账号，或清空不需要的角色。');
 if(ids&&poolMode!=='all'&&anchors.some(id=>ids.includes(id)))add('anchor-in-pool','fleet-anchor-1','常驻大号同时出现在轮换账号池中','从轮换名单／选中账号中排除常驻大号，或修改大号选择。');
 if(Number.isFinite(ctx.slots)){const room=ctx.slots-new Set(anchors).size-Number(s['fleet-reserve']||0);if(room<1)add('capacity','fleet-reserve','大号和预留占满了工作组名额','减少预留位／大号，或在工作组管理中增加固定名额。');else if(!s['fleet-auto-size']&&s['fleet-refill-mode']!=='individual'&&Number(s['fleet-batch-size'])>room)add('batch-capacity','fleet-batch-size',`每批 ${s['fleet-batch-size']} 个超过可用 ${room} 个名额`,`名额 ${ctx.slots} − 常驻大号 ${new Set(anchors).size} − 手动预留 ${Number(s['fleet-reserve']||0)} = ${room}。请检查「编队与角色」的预留空位和分组名额。`);}
 if(s['fleet-candy-enabled']){if(!s['fleet-candy-regular-enabled']&&!s['fleet-candy-xl-enabled'])add('candy-type','fleet-candy-regular-enabled','已开启糖果，但没有选择糖果类型','选择普通 Rare Candy 或 XL Rare Candy。');if(s['fleet-candy-mode']==='preview')add('candy-preview','fleet-candy-mode','糖果当前为只预览，不会实际使用','若要使用糖果，请检查数量和保留量后切换为实际使用。',{severity:'warning'});}
 return issues.map(r=>({...r,id:[r.pageId??'draft',r.code,r.field,r.taskType??''].join(':')}));
}
export function locateCollectorError(error,page={}){const message=safeText(error?.message??error);let field=page.fallbackField??'fleet-tasks',fix='检查该页已开启的任务和配置来源。';for(const [rx,id,advice] of [[/独立小号|小号.*预设|Solo/i,'fleet-solo-tasks','检查小号任务、预设及配置来源；不需要时关闭小号独立任务。'],[/车头/,'fleet-leader-tasks','检查车头的任务选择和配置来源。'],[/主大号/,'fleet-anchor-primary-tasks','检查主大号账号、任务和预设。'],[/副大号/,'fleet-anchor-secondary-tasks','检查副大号账号、任务和预设。'],[/大号/,'fleet-anchor-1','检查大号选择，确保与轮换账号池不冲突。'],[/Candy|糖果/i,'fleet-candy-enabled','检查已启用的糖果类型、数量、保留量和选择策略。'],[/补位/,'fleet-refill-mode','检查补位规则中的数值范围与完成条件。'],[/名单|账号池|选中|范围/,'fleet-name-text','检查账号选择方式并刷新核对当前名单。'],[/时段/,'fleet-window-input','使用正确的时段格式，例如 15-20, 35-45。'],[/坐标并发/,'fleet-coord-concurrency','输入大于 0 的并发账号数。'],[/坐标停留/,'fleet-coord-dwell','每站停留时间为 0.1 到 600 秒。'],[/坐标/,'fleet-coord-points','检查坐标格式和当前坐标轮换设置。'],[/战斗|场次|门槛/,'fleet-battle-mode','检查战斗完成判定、场次目标和时间上限。'],[/预设配置页/,'fleet-preset-page','选择有效的配置页，或更改任务配置来源。']])if(rx.test(message)){field=id;fix=advice;break;}
 return {id:(page.pageId??'draft')+':collector:'+field,code:'collector',field,step:fieldStep(field),severity:'error',pageId:page.pageId??null,pageName:page.pageName??'当前配置',message,fix};}

