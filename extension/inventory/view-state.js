// Only UI state; restoring a search reads existing local snapshots, never logs in.
export function installInventoryViewState({document,storage,key,readSearch,restoreSearch,runSearch,ready=Promise.resolve()}){
 let restoring=true,hasSearch=false,lastSearch=null;const main=document.querySelector('main');
 const controls=()=>[...document.querySelectorAll('.finder-filters input[id],.finder-filters select[id],#account-query,#health-filter,#capacity-filter')];
 const values=()=>Object.fromEntries(controls().map(e=>[e.id,e.type==='checkbox'?e.checked:e.value]));
 const apply=v=>{for(const e of controls())if(Object.hasOwn(v||{},e.id)){if(e.type==='checkbox')e.checked=v[e.id]===true;else e.value=String(v[e.id]??'');}document.querySelector('.finder-filters')?.dispatchEvent(new Event('filters-loaded'));};
 let saved=null;try{saved=JSON.parse(storage.getItem(key)||'null');}catch{}
 const save=()=>{if(restoring)return;try{storage.setItem(key,JSON.stringify({values:values(),view:document.querySelector('.nav.active')?.dataset.view,hasSearch,lastSearch,search:readSearch(),advanced:document.querySelector('.finder-advanced')?.open,scroll:main?.scrollTop||0,windowScroll:globalThis.scrollY||0}));}catch{}};
 document.addEventListener('input',save);document.addEventListener('change',save);document.addEventListener('click',()=>queueMicrotask(save));document.addEventListener('toggle',save,true);document.addEventListener('scroll',save,true);globalThis.addEventListener('pagehide',save);
 const previous=globalThis.pfDesktopBeforeNavigate;globalThis.pfDesktopBeforeNavigate=async()=>{save();await previous?.();};
 const restored=ready.then(async()=>{
  if(saved&&typeof saved==='object'){
   apply(saved.values);restoreSearch(saved.search);
   const explicit=location.hash.slice(1),view=explicit||saved.view;
   [...document.querySelectorAll('.nav')].find(e=>e.dataset.view===view)?.click();
   const advanced=document.querySelector('.finder-advanced');if(advanced)advanced.open=saved.advanced===true;
   hasSearch=saved.hasSearch===true;lastSearch=saved.lastSearch;
   if(hasSearch)await runSearch(saved.search?.page||1,lastSearch);
   // The input may have been edited after the last search. Keep both the draft
   // controls and the previously executed search independently.
   apply(saved.values);
   await new Promise(resolve=>requestAnimationFrame(resolve));
   if(main)main.scrollTop=Number(saved.scroll)||0;globalThis.scrollTo(0,Number(saved.windowScroll)||0);
  }
  restoring=false;save();
 }).catch(()=>{restoring=false;});
 return {save,restored,searched:filters=>{hasSearch=true;lastSearch=structuredClone(filters);save();}};
}
