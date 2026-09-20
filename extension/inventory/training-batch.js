import {speciesLabel} from '../lib/training_plan.js';
import {selectTrainingPokemon} from '../lib/training_selection.js';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const btn=(label,fn)=>{const b=el('button','ghost',label);b.type='button';b.onclick=fn;return b;};
const field=(label,input)=>{const n=el('label','training-field');n.append(el('span','',label),input);return n;};
const select=(name,options)=>{const n=el('select');n.name=name;for(const [value,label]of options){const o=el('option','',label);o.value=value;n.append(o);}return n;};
export function installTrainingPicker({host,catalog,getAccounts,getSnapshot,onChange}) {
  const ids=new Set(),excluded=new Set();let snapshots=[],generation=0,loadedIds=[],matched=[],chosen=[];
  const section=el('section','training-section training-picker');section.append(el('h3','','1. 选择账号与精灵'));
  const accountSearch=el('input');accountSearch.type='search';accountSearch.placeholder='按账号名、LPM 编号 / CID 搜索';accountSearch.setAttribute('aria-label','搜索培养账号');
  const count=el('strong','training-account-count','未选择账号'),accountList=el('div','training-account-list'),actions=el('div','training-actions');
  const visible=()=>getAccounts().filter(a=>[a.credentialId,a.label,a.gameAccount,a.playerName].join(' ').toLowerCase().includes(accountSearch.value.trim().toLowerCase()));
  actions.append(btn('全选搜索结果',()=>{for(const a of visible())ids.add(String(a.credentialId));renderAccounts();void load();}),btn('清空账号',()=>{ids.clear();renderAccounts();void load();}),btn('重新读取仓库',()=>{renderAccounts();void load();}),count);
  const paste=el('input');paste.placeholder='粘贴多个 CID，用空格、逗号或换行分隔';paste.setAttribute('aria-label','粘贴培养账号编号');
  const pasteActions=el('div','training-actions');pasteActions.append(paste,btn('按编号选择',()=>{const requested=paste.value.trim().split(/[\s,，;；]+/).filter(Boolean),known=new Set(getAccounts().map(a=>String(a.credentialId))),missing=requested.filter(x=>!known.has(x));if(missing.length){status.textContent='未找到账号：'+missing.join('、');return;}ids.clear();for(const id of requested)ids.add(id);renderAccounts();void load();}));
  const speciesSearch=el('input');speciesSearch.type='search';speciesSearch.placeholder='搜索精灵名称 / 图鉴编号';speciesSearch.setAttribute('aria-label','搜索培养精灵');
  const species=select('batchSpecies',[['','先选择账号']]);species.setAttribute('aria-label','培养精灵种类');
  const form=select('batchForm',[['all','全部形态']]);form.setAttribute('aria-label','培养精灵形态');
  const policy=select('batchPolicy',[['iv','每个账号：最高 IV 优先'],['cp','每个账号：最高 CP 优先'],['all','每个账号：全部匹配精灵']]);
  const limit=el('input');limit.type='number';limit.min=1;limit.max=100;limit.step=1;limit.value=1;limit.name='batchPerAccount';
  const grid=el('div','training-grid');grid.append(field('精灵名称 / 图鉴编号',speciesSearch),field('要培养的精灵',species),field('形态筛选',form),field('同种精灵的选择方式',policy),field('每个账号培养几只',limit));
  const status=el('p','muted'),candidates=el('div','training-candidates');status.setAttribute('role','status');
  section.append(accountSearch,actions,accountList,pasteActions,grid,status,candidates);host.append(section);
  function renderAccounts(){
    const known=new Set(getAccounts().map(a=>String(a.credentialId)));for(const id of ids)if(!known.has(id))ids.delete(id);
    count.textContent=`已选 ${ids.size} 个账号`;accountList.replaceChildren();
    for(const a of visible()){
      const label=el('label','training-account'),input=el('input');input.type='checkbox';input.value=String(a.credentialId);input.checked=ids.has(input.value);input.setAttribute('aria-label',`培养账号 ${a.credentialId}`);
      input.onchange=()=>{input.checked?ids.add(input.value):ids.delete(input.value);count.textContent=`已选 ${ids.size} 个账号`;void load();};
      label.append(input,el('span','',`${a.label||a.gameAccount||a.playerName||'账号'} · CID ${a.credentialId}`));accountList.append(label);
    }
    if(!getAccounts().length)accountList.append(el('p','muted','还没有仓库账号，请先采集账号库存。'));
  }
  function fillSpecies(){
    const old=species.value,counts=new Map();for(const s of snapshots)for(const r of s?.pokemon??[])counts.set(r.speciesId,(counts.get(r.speciesId)||0)+1);
    species.replaceChildren();
    for(const [id,n]of [...counts].sort((a,b)=>a[0]-b[0])){const o=el('option','',`#${id} ${speciesLabel(catalog,id)} · ${n} 只`);o.value=id;species.append(o);}
    if([...species.options].some(o=>o.value===old))species.value=old;
    if(!species.options.length){const o=el('option','','所选账号没有可用精灵快照');o.value='';species.append(o);}
    fillForms();filterSpecies();
  }
  function fillForms(){
    const old=form.value,forms=new Set(snapshots.flatMap(s=>s?.pokemon??[]).filter(r=>Number(r.speciesId)===Number(species.value)).map(r=>Number(r.form)||0));
    form.replaceChildren();const all=el('option','','全部形态');all.value='all';form.append(all);
    for(const id of forms){const o=el('option','',speciesLabel(catalog,species.value,id));o.value=id;form.append(o);}
    form.value=[...form.options].some(o=>o.value===old)?old:'all';
  }
  function filterSpecies(){const q=speciesSearch.value.trim().toLowerCase();for(const o of species.options)o.hidden=!o.textContent.toLowerCase().includes(q);}
  async function load(){
    const serial=++generation;loadedIds=[...ids];snapshots=[];matched=[];chosen=[];candidates.replaceChildren();onChange([]);status.textContent='正在读取所选账号的仓库快照…';
    try{
      const next=[];for(const id of loadedIds){next.push(await getSnapshot(id));if(serial!==generation)return;}
      snapshots=next;excluded.clear();fillSpecies();recompute();
    }catch(e){if(serial===generation)status.textContent='读取失败：'+e.message;}
  }
  function recompute(){
    limit.disabled=policy.value==='all';
    const all=snapshots.flatMap(s=>s?.pokemon??[]),result=selectTrainingPokemon(all,{speciesId:Number(species.value),form:form.value==='all'?null:Number(form.value),policy:policy.value,perAccount:Number(limit.value)});
    matched=result.matched;chosen=result.chosen;renderCandidates();publish();
  }
  function publish(){
    const rows=chosen.filter(r=>!excluded.has(r.key)),hit=new Set(matched.map(r=>String(r.credentialId))),noMatch=loadedIds.filter(id=>!hit.has(id));
    status.textContent=`匹配 ${matched.length} 只，已选 ${rows.length} 只 / ${new Set(rows.map(r=>r.credentialId)).size} 个账号。${noMatch.length?'无匹配精灵或未采集：CID '+noMatch.join('、')+'。':''}${rows.length>100?'每批最多 100 只，请减少账号或单号数量。':''}`;
    onChange(rows.length>100?[]:rows);
  }
  function renderCandidates(){
    candidates.replaceChildren();if(!chosen.length)return;
    const head=el('div','training-actions');head.append(el('strong','','本批具体精灵'),btn('恢复勾选',()=>{excluded.clear();renderCandidates();publish();}));candidates.append(head);
    for(const r of chosen){
      const label=el('label','training-candidate'),input=el('input');input.type='checkbox';input.checked=!excluded.has(r.key);input.dataset.trainingKey=r.key;
      input.onchange=()=>{input.checked?excluded.delete(r.key):excluded.add(r.key);publish();};
      const info=el('span');info.append(el('strong','',`CID ${r.credentialId} · ${r.nickname||speciesLabel(catalog,r.speciesId,r.form)}`),el('small','muted',`Lv.${r.level??'?'} · CP ${r.cp??'?'} · IV ${r.iv==null?'?':Number(r.iv).toFixed(1)+'%'} · ID …${String(r.instanceId).slice(-8)}`));label.append(input,info);candidates.append(label);
    }
  }
  accountSearch.oninput=renderAccounts;speciesSearch.oninput=filterSpecies;
  species.onchange=()=>{excluded.clear();fillForms();recompute();};for(const input of [form,policy,limit])input.onchange=()=>{excluded.clear();recompute();};
  renderAccounts();
  return {refresh:renderAccounts,updateCatalog:next=>{catalog=next;fillSpecies();recompute();}};
}
