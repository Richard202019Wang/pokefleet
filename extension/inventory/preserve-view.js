// Keep a reader's viewport stable across synchronous record redraws.
export function preserveView(host,draw){
 const active=document.activeElement,focus=host.contains(active)&&active.matches('input[type=search],input[type=text],textarea')?{element:active,id:active.id,name:active.name,label:active.getAttribute('aria-label'),value:active.value,start:active.selectionStart,end:active.selectionEnd}:null;
 const ancestors=[];for(let e=host.parentElement;e;e=e.parentElement)if(/auto|scroll/.test(getComputedStyle(e).overflowY)||e.scrollTop)ancestors.push(e);
 const root=document.scrollingElement;if(root&&!ancestors.includes(root))ancestors.push(root);
 const capture=e=>{
  const bounds=e===root?{top:0,bottom:innerHeight}:e.getBoundingClientRect();
  const candidates=[...e.querySelectorAll('[data-view-key]')].filter(n=>host.contains(n)||n===host).map(n=>({key:n.dataset.viewKey,rect:n.getBoundingClientRect()})).filter(x=>x.rect.height&&x.rect.bottom>bounds.top&&x.rect.top<bounds.bottom);
  const anchor=e.scrollTop>0?candidates.sort((a,b)=>Math.abs(a.rect.top-bounds.top)-Math.abs(b.rect.top-bounds.top))[0]:null;
  return {element:e,key:e.dataset.scrollKey,top:e.scrollTop,left:e.scrollLeft,anchor};
 };
 const inside=[...host.querySelectorAll('[data-scroll-key]')].map(capture),outside=ancestors.map(capture);
 try{return draw();}finally{
  for(const saved of [...inside,...outside]){
   const e=saved.element.isConnected?saved.element:[...host.querySelectorAll('[data-scroll-key]')].find(n=>n.dataset.scrollKey===saved.key);if(!e)continue;
   e.scrollTop=saved.top;e.scrollLeft=saved.left;
   if(saved.anchor){const match=[...e.querySelectorAll('[data-view-key]')].find(n=>n.dataset.viewKey===saved.anchor.key);if(match)e.scrollTop+=match.getBoundingClientRect().top-saved.anchor.rect.top;}
  }
  if(focus){const target=focus.element.isConnected?focus.element:[...host.querySelectorAll('input,textarea')].find(n=>(focus.id&&n.id===focus.id)||(focus.name&&n.name===focus.name)||(focus.label&&n.getAttribute('aria-label')===focus.label));if(target){target.value=focus.value;target.focus({preventScroll:true});try{target.setSelectionRange(focus.start,focus.end);}catch{}}}
 }
}
