import { createPagination } from "../ui/pagination.js";
import {matchAccountNames,parseAccountNames} from '../lib/account_selection.js';
const KEY='pokefleet_account_lists_v1';
export function installAccountListUI({getState,refresh,changed,askName}){
 const $=id=>document.getElementById(id),message=(t,error=false)=>{const el=$('fleet-name-status');el.textContent=t;el.dataset.error=String(error);};
 let records=[],busy=false,result=null,page=0;const pageSize=50;
 const fields=()=>({text:$('fleet-name-text').value,field:$('fleet-name-field').value,skipMissing:$('fleet-name-skip').checked});
 const select=()=>{ $('fleet-name-panel').hidden=document.querySelector('input[name="fleet-pool"]:checked')?.value!=='names'; };
 const element=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
 const labels={matched:'可运行',duplicate:'同一账号，已去重',missing:'未找到',ambiguous:'同名冲突',protected:'保护账号',invalid:'ID 无效',changed:'身份变化'};
 const source=r=>(r.fields??[]).map(x=>x==='auth_username'?'登录用户名':'LPM 名称／标签').join(' + ');
 function count(){try{const p=parseAccountNames($('fleet-name-text').value);$('fleet-name-input-count').textContent=p.names.length+' 个名称';}catch{$('fleet-name-input-count').textContent='请检查格式';}}
 const namePager=createPagination({label:'账号名单分页',idPrefix:'fleet-name',buttonClass:'btn ghost tiny',onPage:next=>{page=next-1;render();}});
 document.querySelector('.name-pagination').replaceChildren(namePager);
 function render(){const box=$('fleet-name-results');box.hidden=!result;if(!result)return;
  const metrics=$('fleet-name-metrics');metrics.replaceChildren(...[[result.names.length,'个名称'],[result.ids.length,'可运行'],[result.issues.length,'待处理'],[result.rows.filter(r=>r.status==='protected').length,'已保护']].map(([n,t])=>{const s=element('span','name-metric','');s.append(element('b','',String(n)),document.createTextNode(' '+t));return s;}));
  const filter=$('fleet-name-filter').value,rows=result.rows.filter(r=>filter==='all'||filter==='issues'&&result.issues.includes(r)||filter==='matched'&&['matched','duplicate'].includes(r.status)||filter==='protected'&&r.status==='protected');
  const pages=Math.max(1,Math.ceil(rows.length/pageSize));page=Math.min(page,pages-1);$('fleet-name-rows').replaceChildren(...rows.slice(page*pageSize,(page+1)*pageSize).map(r=>{const row=element('div','name-result-row','');row.dataset.status=r.status;const main=element('div','name-result-main','');main.append(element('strong','',r.name),element('span','name-status',labels[r.status]));const info=element('div','name-result-detail','');info.textContent=r.id?'LPM 编号 #'+r.id+' · '+source(r):r.status==='ambiguous'?'多个账号使用此名称，请改用唯一名称':'未找到完全一致的名称';row.append(main,info);if(r.candidates?.length){const candidates=element('div','name-candidates','');candidates.textContent=(r.status==='ambiguous'?'冲突账号：':'候选提示（不会自动选择）：')+r.candidates.map(c=>'#'+c.id+' '+(c.username||c.label)+(c.username&&c.label&&c.username!==c.label?' / '+c.label:'')).join('；');row.append(candidates);}return row;}));
  if(!rows.length)$('fleet-name-rows').append(element('p','feature-empty','此分类没有账号'));
  namePager.update({page:page+1,pages,total:rows.length});
 }
 function invalidate(){result=null;render();count();message('名单已更改，请重新核对；启动时也会刷新账号并绑定唯一 ID。');}
 for(const el of document.querySelectorAll('input[name="fleet-pool"]'))el.addEventListener('change',select);
 new MutationObserver(select).observe($('fleet-range-row'),{attributes:true,attributeFilter:['hidden']});
 $('fleet-name-text').addEventListener('input',invalidate);$('fleet-name-field').addEventListener('change',invalidate);
 $('fleet-name-filter').onchange=()=>{page=0;render();};
 const load=async()=>{records=(await chrome.storage.local.get(KEY))[KEY]??[];const current=$('fleet-name-saved').value;$('fleet-name-saved').replaceChildren(...records.map(row=>{const o=document.createElement('option');o.value=row.id;o.textContent=row.name;return o;}));$('fleet-name-saved').value=records.some(r=>r.id===current)?current:records[0]?.id??'';};
 const action=(id,fn)=>$(id).addEventListener('click',async()=>{if(busy)return;busy=true;$(id).disabled=true;try{await fn();}catch(e){message(e.message,true);}finally{busy=false;$(id).disabled=false;}});
 action('fleet-name-preview',async()=>{result=null;render();message('正在完整刷新当前 LPM 空间的账号…');try{await refresh();}catch(e){throw Error('读取失败：'+e.message+'。本次未核对，未使用旧数据判定“未找到”。');}const s=getState();result=matchAccountNames({...fields(),credentials:s.credentials,protectedIds:[...s.keepProtected]});page=0;render();count();message(`已核对 ${s.credentials.length} 个 LPM 账号 · 重复输入 ${result.duplicates.length} 行 · 清理复制字符 ${result.cleaned} 行。${result.issues.length?'请查看待处理项；候选名称不会自动选中。':'账号按名单顺序绑定，保护账号始终排除。'}`);});
 action('fleet-name-copy-issues',async()=>{if(!result)throw Error('请先核对名单');await navigator.clipboard.writeText(result.issues.map(r=>r.name).join('\n'));message('已复制 '+result.issues.length+' 个待处理名称');});
 action('fleet-name-save',async()=>{const value=fields();if(!parseAccountNames(value.text).names.length)throw Error('请先填写名单');const name=await askName('保存账号名单','');if(!name)return;await load();if(records.length>=100)throw Error('最多保存 100 份名单');records.push({id:crypto.randomUUID(),name,...value});await chrome.storage.local.set({[KEY]:records});await load();message('已保存到当前 LPM 空间');});
 action('fleet-name-load',async()=>{const row=records.find(r=>r.id===$('fleet-name-saved').value);if(!row)throw Error('请选择一份名单');$('fleet-name-text').value=row.text;$('fleet-name-field').value='auto';$('fleet-name-skip').checked=!!row.skipMissing;document.querySelector('input[name="fleet-pool"][value="names"]').checked=true;select();changed();invalidate();message('已载入「'+row.name+'」，默认同时匹配用户名和标签；请重新核对。');});
 action('fleet-name-delete',async()=>{const id=$('fleet-name-saved').value;if(!id)return;records=records.filter(r=>r.id!==id);await chrome.storage.local.set({[KEY]:records});await load();message('已删除保存的名单');});
 void load().catch(e=>message(e.message,true));select();count();
}
