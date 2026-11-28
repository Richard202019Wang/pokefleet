// These lists are workspace-local. Consumers resolve exact CIDs against their live directory.
const key='pokefleet_cid_lists_v1';
export function validCids(values) {
  const ids=[...new Set(Array.from(values??[],Number))];
  if (!ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<=0)) throw Error('当前没有有效的账号名单');
  return ids;
}
export function cidListsButton({label='账号名单',getIds,apply}) {
  const button=(name,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=name;b.className='btn ghost';b.onclick=fn;return b;};
  return button(label,async event=>{
    const from=event.currentTarget,d=document.createElement('dialog');
    d.setAttribute('aria-label',label);
    const title=document.createElement('h3'),state=document.createElement('p'),bar=document.createElement('div'),select=document.createElement('select');
    title.textContent=label;state.setAttribute('role','status');select.setAttribute('aria-label','已保存的 CID 名单');
    bar.style.cssText='display:flex;gap:.5rem;flex-wrap:wrap';d.append(title,select,bar,state);
    const read=async()=>{const value=(await chrome.storage.local.get(key))[key]??[];
      if(!Array.isArray(value))throw Error('无法读取已保存的名单');return value;};
    let records=[];
    async function refresh(){records=await read();select.replaceChildren(...records.map(r=>new Option(r.name+' · '+r.ids.length+' 个账号',r.name)));
      select.disabled=!records.length;}
    const action=fn=>async e=>{e.currentTarget.disabled=true;const b=e.currentTarget;
      try{await fn();}catch(err){state.textContent=err.message;}finally{b.disabled=false;}};
    if(getIds){
      const name=document.createElement('input');name.placeholder='新名单名称';name.maxLength=80;name.setAttribute('aria-label','新名单名称');bar.append(name,button('保存当前账号',action(async()=>{
        const n=name.value.trim(),ids=validCids(await getIds());if(!n)throw Error('请填写名单名称');
        const save=async()=>{const rows=await read();if(rows.some(r=>r.name===n))throw Error('已有同名名单，请换一个名称');
          await chrome.storage.local.set({[key]:[...rows,{name:n,ids}]});};
        if(navigator.locks)await navigator.locks.request(key,save);else await save();
        await refresh();select.value=n;state.textContent='已保存「'+n+'」 · '+ids.length+' 个账号';})));
    }
    if(apply)bar.append(button('使用所选名单',action(async()=>{
      const row=records.find(r=>r.name===select.value);if(!row)throw Error('请选择已保存的名单');
      await apply(validCids(row.ids));d.close();})));
    bar.append(button('删除所选名单',action(async()=>{
      const selected=select.value;if(!selected||!confirm('删除已保存的名单「'+selected+'」？'))return;
      const remove=async()=>{const rows=await read();await chrome.storage.local.set({[key]:rows.filter(r=>r.name!==selected)});};
      if(navigator.locks)await navigator.locks.request(key,remove);else await remove();
      await refresh();state.textContent='名单已删除';
    })));
    bar.append(button('关闭',()=>d.close()));d.onclose=()=>{d.remove();from.focus();};document.body.append(d);d.showModal();
    try{await refresh();if(!records.length)state.textContent='当前工作空间尚无已保存的 CID 名单';}catch(e){state.textContent=e.message;}
  });
}
