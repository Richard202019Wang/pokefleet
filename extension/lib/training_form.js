// Verified LPM targets. Fusing never implicitly separates an existing pair.
export const trainingForms = [
  {dex:888, target:2576, sources:[2577], label:'剑之王', endpoint:'change_form'},
  {dex:888, target:2577, sources:[2576], label:'百战勇者（解除剑之王）', endpoint:'change_form'},
  {dex:889, target:2578, sources:[2579], label:'盾之王', endpoint:'change_form'},
  {dex:889, target:2579, sources:[2578], label:'百战勇者（解除盾之王）', endpoint:'change_form'},
  {dex:800, target:2718, sources:[2717], label:'黄昏之鬃', endpoint:'fuse', partner:791, partnerName:'索尔迦雷欧'},
  {dex:800, target:2719, sources:[2717], label:'拂晓之翼', endpoint:'fuse', partner:792, partnerName:'露奈雅拉'},
  {dex:800, target:2717, sources:[2718,2719], label:'解除合体', endpoint:'unfuse'}
];
export function formRule(target,dex) {
  if (!target) return null;
  const rule=trainingForms.find(f=>f.target===target && f.dex===Number(dex));
  if (!rule) throw Error('所选精灵不支持这个目标形态');
  return rule;
}
export function currentForm(mon) {
  const raw=mon.form;
  if (!(typeof raw==='number' || typeof raw==='string' && /^\d+$/.test(raw.trim()))) return null;
  const id=Number(raw);
  if (!Number.isSafeInteger(id)||id<0) return null;
  if (id>0) return trainingForms.some(rule=>rule.dex===Number(mon.speciesId)&&rule.target===id)?id:null;
  return ({800:2717,888:2577,889:2579})[mon.speciesId];
}
export function partnerOptions(rows,rule) {
  return rows.filter(mon=>Number(mon.speciesId)===rule.partner && mon.instanceId);
}
export function formPlan(mon,rows,options,used=new Set()) {
  const rule=formRule(options.changeForm,mon.speciesId);
  if (!rule || currentForm(mon)===rule.target) return {};
  if (currentForm(mon)==null) return {reason:'形态未知，需读取最新库存核对'};
  if (!rule.sources.includes(currentForm(mon))) return {reason:'当前形态不能直接变为'+rule.label+'，请先单独解除合体'};
  const action={kind:'form',target:rule.target};
  if (!rule.partner) return {action};
  const picks=options.formPartners||{};
  let pool=partnerOptions(rows,rule).filter(p=>String(p.credentialId)===String(mon.credentialId)&&!used.has(p.instanceId));
  if (options.partnerMode==='specified') {
    const ids=picks[String(mon.credentialId)]||[];
    const byId=new Map(pool.map(p=>[p.instanceId,p]));
    pool=ids.map(id=>byId.get(id)).filter(Boolean);
    if (!pool.length) return {reason:'待选伙伴：本号没有可用的指定'+rule.partnerName};
  } else {
    pool=pool.filter(p=>!p.favorite&&!p.shiny&&!p.buddy&&Number.isFinite(p.iv)&&p.iv<100&&!Number(p.locationCardId)&&!p.locationCardName&&!p.locationCardAsset);
    if (pool.length!==1) return {reason:'待选伙伴：本号有 '+pool.length+' 只符合自动选择条件的'+rule.partnerName+'，需恰好 1 只'};
  }
  action.partnerId=pool[0].instanceId;
  return {action,partner:pool[0]};
}
export function formLabel(options,dex) {
  const rule=formRule(options.changeForm,dex);
  if (!rule) return '';
  return rule.label+(rule.partner?'（'+rule.partnerName+' · '+(options.partnerMode==='specified'?'按账号指定':'仅唯一普通伙伴')+'）':'');
}
export function formCostLabel(target,dex) {
  const rule=formRule(target,dex);
  if (rule.endpoint==='unfuse'||[2577,2579].includes(target)) return '解除免费';
  return rule.partner?'1,000 融合能量、本体和伙伴同族糖各 30':'1,000 加冕能量和 30 同族糖';
}
