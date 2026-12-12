// Only UI state; restoring a search reads existing local snapshots, never logs in.
export function installInventoryViewState({document,storage,key,readSearch,restoreSearch,runSearch,ready=Promise.resolve()}){
 let restoring=true,hasSearch=false,lastSearch=null;const main=document.querySelector('main');
 const controls=()=>[...document.querySelectorAll('.finder-filters input[id],.finder-filters select[id],#account-query,#health-filter,#capacity-filter')];
 const values=()=>Object.fromEntries(controls().map(e=>[e.id,e.type==='checkbox'?e.checked:e.value]));
 const apply=v=>{for(const e of controls())if(Object.hasOwn(v||{},e.id)){if(e.type==='checkbox')e.checked=v[e.id]===true;else e.value=String(v[e.id]??'');}document.querySelector('.finder-filters')?.dispatchEvent(new Event('filters-loaded'));};
 let saved=null;try{saved=JSON.parse(storage.getItem(key)||'null');}catch{}
 let scheduled, pendingSearch;
 document.querySelector('.nav[data-view="finder"]')?.addEventListener('click',()=>{
   if(!pendingSearch)return;
   const {page,filters}=pendingSearch;
   pendingSearch=null;
   void runSearch(page,filters);
 });
 const save=()=>{clearTimeout(scheduled);if(restoring)return;try{storage.setItem(key,JSON.stringify({values:values(),view:document.querySelector('.nav.active')?.dataset.view,hasSearch,lastSearch,search:readSearch(),advanced:document.querySelector('.finder-advanced')?.open,scroll:main?.scrollTop||0,windowScroll:globalThis.scrollY||0}));}catch{}};
 // Scrolling and typing can emit many events while a 5,000-account scope is selected.
 // Persist the last state once the gesture ends; navigation flushes synchronously.
 const schedule=()=>{if(restoring)return;clearTimeout(scheduled);scheduled=setTimeout(save,150);};
 document.addEventListener('input',schedule);document.addEventListener('change',schedule);document.addEventListener('click',schedule);document.addEventListener('toggle',schedule,true);document.addEventListener('scroll',schedule,true);globalThis.addEventListener('pagehide',save);
 const previous=globalThis.pfDesktopBeforeNavigate;globalThis.pfDesktopBeforeNavigate=async()=>{save();await previous?.();};
 const restored=ready.then(async()=>{
  if(saved&&typeof saved==='object'){
   apply(saved.values);restoreSearch(saved.search);
   const explicit=location.hash.slice(1),view=explicit||saved.view;
   [...document.querySelectorAll('.nav')].find(e=>e.dataset.view===view)?.click();
   const advanced=document.querySelector('.finder-advanced');if(advanced)advanced.open=saved.advanced===true;
   hasSearch=saved.hasSearch===true;lastSearch=saved.lastSearch;
   if(hasSearch){
    const page=saved.search?.page||1;
    if(document.querySelector('.nav.active')?.dataset.view==='finder')await runSearch(page,lastSearch);
    else pendingSearch={page,filters:lastSearch};
   }
   // The input may have been edited after the last search. Keep both the draft
   // controls and the previously executed search independently.
   apply(saved.values);
   await new Promise(resolve=>requestAnimationFrame(resolve));
   // A direct link to e.g. healing must not inherit the finder page's depth.
   const sameView=!explicit||explicit===saved.view;
   if(main)main.scrollTop=sameView?Number(saved.scroll)||0:0;
   globalThis.scrollTo(0,sameView?Number(saved.windowScroll)||0:0);
  }
  restoring=false;save();
 }).catch(()=>{restoring=false;});
 return {save,restored,searched:filters=>{pendingSearch=null;hasSearch=true;lastSearch=structuredClone(filters);save();}};
}
