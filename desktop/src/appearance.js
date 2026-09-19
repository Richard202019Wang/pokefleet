import './renderer-adapter.js';
const media=matchMedia('(prefers-color-scheme: dark)');let mode='system';
function apply(next){
  mode=['system','light','dark'].includes(next)?next:'system';
  const resolved=mode==='system'?(media.matches?'dark':'light'):mode;
  document.documentElement.dataset.theme=resolved;
  document.documentElement.dataset.appearance=mode;
  for(const id of ['btn-theme','theme','desktop-theme']){const button=document.getElementById(id);if(button){if(!button.classList.contains('utility-action'))button.textContent=resolved==='dark'?'☾':'☀';button.title=button.classList.contains('utility-action')?'外观：明亮、深色或跟随系统':'切换明亮 / 深色；跟随系统可在桌面设置中选择';button.setAttribute('aria-label',button.title);}}
  document.dispatchEvent(new CustomEvent('pokefleet:appearance',{detail:{mode,resolved}}));
  const picker=document.getElementById('appearance-mode');if(picker)picker.value=mode;
}
async function set(next){await pfDesktop.call('appearance.set',{mode:next});apply(next);}
function applyPreferences(s){document.documentElement.dataset.density=s.density||'comfortable';document.documentElement.dataset.motion=s.motion||'normal';document.dispatchEvent(new CustomEvent('pokefleet:interface'));}
const ready=pfDesktop.call('appearance.get').then(state=>{apply(state.mode);applyPreferences(state);}).catch(()=>apply('system'));
globalThis.pfAppearance={ready,set,preferences:async values=>applyPreferences(await pfDesktop.call('appearance.preferences',values)),apply:()=>apply(mode),toggle:()=>set(document.documentElement.dataset.theme==='dark'?'light':'dark')};
media.addEventListener('change',()=>{if(mode==='system')apply(mode);});
pfDesktop.on.addListener(event=>{if(event.type==='appearance')apply(event.mode);if(event.type==='interface-preferences')applyPreferences(event);});
export function bindAppearance(){
  const picker=document.getElementById('appearance-mode');if(picker)picker.addEventListener('change',()=>set(picker.value));
  document.getElementById('desktop-theme')?.addEventListener('click',()=>pfAppearance.toggle());
  apply(mode);
}
