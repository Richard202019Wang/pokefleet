export const defaults = {
  top: 3, cw: 1, bw: 1,
  rules: [
    {group:'collection', kind:'bg', points:5},
    {group:'collection', kind:'bg', dex:'94', form:'gmax', points:30},
    {group:'collection', kind:'bg', dex:'94', form:'normal', points:8},
    {group:'collection', kind:'shiny', level:40, bonus:true, points:5},
    {group:'battle', form:'dmax', points:5},
    {group:'battle', form:'gmax', points:10},
    {group:'battle', level:40, bonus:true, points:5},
  ],
};

export function shape(p) {
  if (p.gigantamax) return 'gmax';
  if (p.dynamax) return 'dmax';
  if (p.eternamax) return 'other';
  return p.maxTraitsKnown ? 'normal' : 'unknown';
}

export const forms = {gmax:'超极巨', dmax:'极巨', normal:'普通', unknown:'形态未知', other:'其他形态'};
export function hasCard(p) {
  return Boolean((p.locationCardId && String(p.locationCardId) !== '0') || p.locationCardName || p.locationCardAsset);
}

function matches(r,p,form) {
  if (r.group === 'battle' && form !== 'gmax' && form !== 'dmax') return false;
  return (!r.dex || Number(r.dex) === Number(p.speciesId)) &&
    (!r.form || form === r.form) && (!r.level || (p.level != null && p.level >= Number(r.level))) &&
    (!r.card || String(p.locationCardId) === String(r.card)) &&
    (!r.move || [p.moveFast,p.moveCharged1,p.moveCharged2].some(v=>v!=null && String(v)===String(r.move))) &&
    (!r.kind || r.kind === 'any' || (p.shiny && (r.kind === 'shiny' || hasCard(p))));
}

function specificity(r) {
  return [r.dex,r.card,r.form,r.level,r.move,r.kind && r.kind !== 'any'].filter(Boolean).length;
}

export function evaluate(pokemon, settings) {
  const hits = [];
  for (const p of pokemon) {
    const form = shape(p);
    for (const group of ['collection','battle']) {
      const rules = settings.rules.filter(r => r.group===group && matches(r,p,form));
      if (!rules.length) continue;
      const base = rules.filter(r=>!r.bonus).sort((a,b)=>specificity(b)-specificity(a)||b.points-a.points)[0];
      const applied = [base,...rules.filter(r=>r.bonus)].filter(Boolean);
      hits.push({p,form,group,applied,score:applied.reduce((sum,r)=>sum+Number(r.points),0)});
    }
  }
  const collection=hits.filter(h=>h.group==='collection');
  const battle=hits.filter(h=>h.group==='battle').sort((a,b)=>b.score-a.score);
  const selected=settings.top ? battle.slice(0,settings.top) : battle;
  const sum=items=>items.reduce((s,h)=>s+h.score,0);
  return {collection:sum(collection),battle:sum(selected),hits:[...collection,...selected]};
}
