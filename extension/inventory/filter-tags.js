const labels={query:'搜索', 'excluded-dex':'排除编号',iv:'最低 IV',cp:'最低 CP',legendary:'Legendary',shiny:'闪光',shadow:'暗影',costume:'装扮',perfect:'4★',dynamax:'极巨化',gmax:'超极巨化',emax:'无极巨化',xxl:'XXL',xxs:'XXS',card:'背卡','card-id':'背卡编号',pvp:'PvP 联盟','pvp-rank':'PvP 排名前'};
export function installFilterTags(root,prefix,run){
 const field=k=>root.querySelector(`#${prefix}-${k}`),host=root.querySelector(`#${prefix}-tags`);
 function draw(){
  host.replaceChildren();
  for(const [key,label]of Object.entries(labels)){
   const f=field(key);if(!f)continue;const value=f.type==='checkbox'?f.checked:f.value.trim();if(!value||key==='pvp-rank'&&!field('pvp').value)continue;
   const b=document.createElement('button');b.type='button';b.className='filter-tag';b.textContent=(f.type==='checkbox'?label:`${label}：${key==='pvp'?f.selectedOptions[0].textContent:value}`)+' ×';b.setAttribute('aria-label','移除'+label);b.onclick=()=>{if(f.type==='checkbox')f.checked=false;else f.value='';if(key==='pvp-rank')f.value='';draw();void run();};host.append(b);
  }
  const clear=document.createElement('button');clear.type='button';clear.className='ghost';clear.textContent='清空精灵筛选';clear.disabled=host.childElementCount===0;clear.onclick=()=>{for(const key of Object.keys(labels)){const f=field(key);if(!f)continue;if(f.type==='checkbox')f.checked=false;else f.value=key==='pvp-rank'?'100':'';}draw();void run();};host.append(clear);
 }
 root.addEventListener('input',draw);root.addEventListener('change',draw);root.addEventListener('filters-loaded',draw);draw();return draw;
}
export function snapshotText(result){const {oldest,newest,unknown=0}=result.snapshotTimes??{};return !oldest?'当前匹配结果没有可用快照时间':`匹配库存快照：${new Date(oldest).toLocaleString()}${newest!==oldest?' — '+new Date(newest).toLocaleString():''}${unknown?'；'+unknown+' 个账号时间未知':''}。快照不等于当前在线状态。`;}
