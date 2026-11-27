import {icon} from './ui-icons.js';
const $=id=>document.getElementById(id);
const make=(tag,cls)=>{const e=document.createElement(tag);e.className=cls;return e;};
export function installUtilityToolbar(){
  const header=$('topbar');if(!header)return;
  header.classList.add('utility-header');
  const tools=make('div','utility-tools'),main=make('div','utility-main'),more=make('button','utility-action utility-more');
  tools.setAttribute('aria-label','工作空间工具');more.type='button';more.innerHTML=icon('more')+'<span>更多</span>';more.setAttribute('aria-expanded','false');more.setAttribute('aria-controls','utility-overflow');
  const overflow=make('div','utility-overflow');overflow.id='utility-overflow';overflow.hidden=true;
  const status=make('span','utility-status');status.id='utility-status';status.setAttribute('role','status');
  for(const [id,label,glyph]of [['keep-chip','保留账号','lock'],['btn-theme','外观','sun'],['btn-diag','诊断','pulse'],['btn-notify','登录与通知','user'],['btn-refresh','刷新','refresh']]){
    const b=$(id);b.className='utility-action';b.setAttribute('aria-label',label);b.dataset.utilityLabel=label;
    if(id==='keep-chip'){
      const count=$('keep-count');b.replaceChildren();b.insertAdjacentHTML('beforeend',icon(glyph)+'<span>保留账号</span>');b.append(count);b.setAttribute('role','button');b.tabIndex=0;
      b.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();b.click();}});
    }else b.innerHTML=icon(glyph)+`<span>${label}</span>`+(id==='btn-theme'?icon('chevron'):'');
    main.append(b);
  }
  tools.append(main,more,overflow);header.append(tools,status);
  const closeOverflow=()=>{overflow.hidden=true;more.setAttribute('aria-expanded','false');};
  more.onclick=e=>{e.stopPropagation();overflow.hidden=!overflow.hidden;more.setAttribute('aria-expanded',String(!overflow.hidden));if(!overflow.hidden)overflow.querySelector('[hidden="false"],button:not([hidden]),[role="button"]')?.focus();};
  overflow.addEventListener('click',()=>closeOverflow());
  let wasCompact;
  const narrow=()=>{
    const small=header.clientWidth<1000;tools.classList.toggle('is-compact',small);more.hidden=!small||['keep-chip','btn-diag','btn-notify'].every(id=>$(id).hidden);
    if(small===wasCompact)return;
    wasCompact=small;
    if(small){for(const id of ['keep-chip','btn-diag','btn-notify'])overflow.append($(id));}
    if(!small){for(const id of ['keep-chip','btn-theme','btn-diag','btn-notify','btn-refresh'])main.append($(id));closeOverflow();}
  };
  new ResizeObserver(narrow).observe(header);narrow();
  const visibility=new MutationObserver(narrow);for(const id of ['keep-chip','btn-diag','btn-notify'])visibility.observe($(id),{attributes:true,attributeFilter:['hidden']});
  const appearance=make('div','utility-appearance');appearance.id='utility-appearance';appearance.hidden=true;
  appearance.innerHTML='<strong>外观</strong><div class="appearance-choices"></div><p>主窗口与独立仓库同步</p>';
  const theme=$('btn-theme');theme.setAttribute('aria-controls',appearance.id);theme.setAttribute('aria-expanded','false');tools.append(appearance);
  for(const [value,label,glyph]of [['light','明亮','sun'],['dark','深色','moon'],['system','跟随系统','system']]){
    const b=make('button','appearance-choice');b.type='button';b.dataset.appearance=value;b.innerHTML=icon(glyph)+`<span>${label}</span>`;
    b.onclick=async()=>{try{await pfAppearance.set(value);}catch(e){status.textContent=`外观保存失败：${e.message}`;}};appearance.querySelector('.appearance-choices').append(b);
  }
  theme.addEventListener('click',e=>{e.stopImmediatePropagation();appearance.hidden=!appearance.hidden;theme.setAttribute('aria-expanded',String(!appearance.hidden));closeOverflow();},true);
  const closeTheme=()=>{appearance.hidden=true;theme.setAttribute('aria-expanded','false');};
  document.addEventListener('click',e=>{if(!tools.contains(e.target)){closeOverflow();closeTheme();}});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!appearance.hidden){closeTheme();theme.focus();}if(!overflow.hidden){closeOverflow();more.focus();}}});
  const updateAppearance=()=>{
    theme.querySelector('svg').outerHTML=icon(document.documentElement.dataset.theme==='dark'?'moon':'sun');
    appearance.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.appearance===document.documentElement.dataset.appearance)));
  };
  document.addEventListener('pokefleet:appearance',updateAppearance);updateAppearance();
  document.addEventListener('pokefleet:refresh',e=>{
    const s=e.detail;status.dataset.state=s.state;$('btn-refresh').setAttribute('aria-busy',String(s.state==='loading'));
    $('btn-refresh').querySelector('span').textContent=s.state==='loading'?'刷新中':'刷新';
    status.textContent=s.state==='loading'?'正在获取最新状态':s.state==='error'?`刷新失败：${s.error}`:`已刷新 ${new Date(s.at).toLocaleTimeString()}`;
    status.title=status.textContent;
  });
  organizeLoginNotification();
}

function organizeLoginNotification(){
  const panel=$('notify-panel');if(!panel)return;
  panel.querySelector('h4').textContent='登录与通知';
  const original=[...panel.children],tabs=make('nav','utility-tabs'),auth=panel.querySelector('.auth-recovery-box'),notifications=make('section','utility-notifications');
  tabs.setAttribute('aria-label','登录与通知分类');
  for(const e of original)if(e!==auth&&e.tagName!=='H4'&&!e.classList.contains('actions')&&e.id!=='nt-status')notifications.append(e);
  panel.querySelector('h4').after(tabs);auth.after(notifications);
  const select=key=>{auth.hidden=key!=='login';notifications.hidden=key!=='notifications';$('nt-save').hidden=key!=='notifications';tabs.querySelectorAll('button').forEach(b=>b.setAttribute('aria-current',b.dataset.section===key?'page':'false'));};
  for(const [key,label]of [['login','登录恢复'],['notifications','消息通知']]){const b=make('button','utility-tab');b.type='button';b.dataset.section=key;b.textContent=label;b.onclick=()=>select(key);tabs.append(b);}
  select('login');
}
