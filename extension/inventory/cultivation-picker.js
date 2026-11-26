import {shape, hasCard, forms} from './account-score.js';
import {prepareGroups} from './value-groups.js';
import {isLegendary} from '../lib/inventory_search.js';

const any = {form:'', card:false, shiny:true, pool:'any', species:'', min:1};
export const shortcuts = [
  {...any, name:'背景闪神', card:true, pool:'legendary'},
  {...any, name:'背景闪极巨化', card:true, form:'dmax'},
  {...any, name:'背景闪超极巨化', card:true, form:'gmax'},
  {...any, name:'闪极巨化美录坦', pool:'list', species:'808', form:'dmax'},
  {...any, name:'闪伽勒尔三鸟', pool:'birds'},
];
export const resources = {dust:'星尘', candy:'普通彩糖', xl:'XL 彩糖'};
const birdForm = new Map([[144,'ARTICUNO_GALARIAN'],[145,'ZAPDOS_GALARIAN'],[146,'MOLTRES_GALARIAN']]);

// Store only traits used by the picker. Identical individuals share a count.
export function indexPokemon(pokemon, formIds) {
  const counts = new Map();
  for (const p of pokemon) {
    const dex = Number(p.speciesId);
    if (!dex) continue;
    const regional = birdForm.get(dex), form = String(p.form ?? '').toUpperCase();
    const galar = !!regional && (form === regional || form === 'GALARIAN' || form === String(formIds[regional]));
    const trait = [dex,shape(p),Number(!!p.shiny),Number(hasCard(p)),Number(galar)];
    const key = trait.join('|'), prev = counts.get(key);
    if (prev) prev[5]++; else counts.set(key,[...trait,1]);
  }
  return Array.from(counts.values());
}

export function compilePicker(groups, catalog, scored=groups.map(()=>true)) {
  const rules = prepareGroups(groups,catalog);
  const cache = new Map();
  function match(trait) {
    const [dex,max,shiny,card,galar] = trait;
    const key = [dex,max,shiny,card,galar].join('|');
    if (!cache.has(key)) {
      const ids=[];
      rules.forEach((g,i)=>{
        if (g.form && g.form!==max || g.shiny && !shiny || g.card && !card) return;
        if (g.pool==='legendary' && !isLegendary({speciesId:dex})) return;
        if (g.pool==='birds' && !galar || g.pool==='list' && !g.ids.has(dex)) return;
        ids.push(i);
      });
      cache.set(key,ids);
    }
    return cache.get(key);
  }
  return function evaluate(traits) {
    const counts=rules.map(()=>0), candidates=[];
    for (const trait of traits) {
      const ids=match(trait);
      if (ids.length) {
        for (const i of ids) counts[i]+=trait[5];
        candidates.push({trait,ids});
      }
    }
    const satisfied=counts.map((n,i)=>n>=rules[i].min);
    const hits=candidates.filter(c=>c.ids.some(i=>satisfied[i])).map(c=>c.trait);
    const rankQuantity=candidates.reduce((sum,c)=>sum+(c.ids.some(i=>satisfied[i]&&scored[i])?c.trait[5]:0),0);
    return {satisfied,rankQuantity,groups:satisfied.filter(Boolean).length,quantity:hits.reduce((n,t)=>n+t[5],0),hits};
  };
}

export function describeTrait([dex,max,shiny,card,galar,qty], catalog) {
  return [(galar?'伽勒尔':'')+(catalog.get(dex)||'#'+dex),
    ['dmax','gmax'].includes(max)?forms[max]+'化':'',card?'背景':'',shiny?'闪光':'',qty>1?'×'+qty:''].filter(Boolean).join(' · ');
}
export function readResources(a) {
  return {dust:a.collection?.stats?.stardust?.value??null,candy:a.rareCandy??null,xl:a.rareCandyXl??null};
}
export function meetsResources(row, minimum) {
  return Object.keys(resources).every(k=>minimum[k]==null||(row[k]!=null&&row[k]>=minimum[k]));
}
export function snapshotEligible(a) {
  return !(a.banned||a.warned||a.suspended||['banned','warned','suspended'].includes(a.health));
}
