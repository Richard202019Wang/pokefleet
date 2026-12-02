const mainFields=['query','card-id','shiny','legendary','card','dynamax','gmax','perfect'];
const extraFields=['shadow','costume','emax','xxl','xxs','iv','cp','excluded-dex','pvp','pvp-rank'];

// Bind separately for warehouse search and the per-account copy of the same form.
export function installFinderControls(root,prefix,run){
  const field=key=>root.querySelector('#'+prefix+'-'+key);
  const clear=field('clear'),league=field('pvp'),rank=field('pvp-rank');
  const badge=root.querySelector('.finder-extra-count');
  const sections=[['advanced',field('advanced')],['saved',field('saved-panel')]];
  for(const [key,panel] of sections){
    const trigger=root.querySelector('[data-finder-open="'+key+'"]');
    trigger.setAttribute('aria-controls',panel.id);
    const sync=()=>trigger.setAttribute('aria-expanded',String(panel.open));
    trigger.onclick=()=>{
      const open=!panel.open;
      for(const [,peer] of sections)peer.open=peer===panel && open;
      sync();
    };
    panel.addEventListener('toggle',sync);sync();
  }
  const reportFields=prefix==='finder'?['level-min','min-copies','form-key','normal-max']:[];
  function active(key){
    const control=field(key);
    if(key==='pvp-rank')return !!league.value && !!rank.value.trim() && rank.value!=='100';
    return control.type==='checkbox'?control.checked:!!control.value.trim();
  }
  function update(){
    const extra=extraFields.filter(active).length;
    badge.textContent=extra?String(extra):'';badge.hidden=!extra;
    badge.setAttribute('aria-label','已启用 '+extra+' 项额外筛选');
    rank.disabled=!league.value;
    clear.disabled=!extra&&!mainFields.some(active)&&!(field('view')?.value==='accounts'&&reportFields.some(active));
  }
  clear.onclick=()=>{
    for(const key of [...mainFields,...extraFields,...reportFields]){
      const control=field(key);
      if(control.type==='checkbox')control.checked=false;
      else control.value=key==='pvp-rank'?'100':'';
    }
    update();
    void run();
  };
  root.addEventListener('input',update);root.addEventListener('change',update);
  root.addEventListener('filters-loaded',update);update();
}
export function snapshotText(result){const {oldest,newest,unknown=0}=result.snapshotTimes??{};return !oldest?'当前匹配结果没有可用快照时间':`匹配库存快照：${new Date(oldest).toLocaleString()}${newest!==oldest?' — '+new Date(newest).toLocaleString():''}${unknown?'；'+unknown+' 个账号时间未知':''}。快照不等于当前在线状态。`;}
