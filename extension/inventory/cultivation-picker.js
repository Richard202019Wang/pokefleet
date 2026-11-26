import {shape, hasCard, forms} from './account-score.js';
import {prepareGroups} from './value-groups.js';
import {matchesRarityPool} from '../lib/inventory_search.js';

const any = {form:'', card:false, shiny:true, pool:'any', species:'', min:1};
export const shortcuts = [
  {...any, name:'背景闪神（含究极异兽）', card:true, pool:'legendaryOrUltra'},
  {...any, name:'背景闪极巨化', card:true, form:'dmax'},
  {...any, name:'背景闪超极巨化', card:true, form:'gmax'},
  {...any, name:'闪极巨化美录坦', pool:'list', species:'808', form:'dmax'},
  {...any, name:'闪伽勒尔三鸟', pool:'birds'},
  {...any, name:'背景闪究极异兽', card:true, pool:'ultra'},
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

export function compilePicker(groups, catalog, scored=groups.map(()=>true), weights=groups.map(()=>1)) {
  const rules = prepareGroups(groups,catalog);
  const cache = new Map();
  function match(trait) {
    const [dex,max,shiny,card,galar] = trait;
    const key = [dex,max,shiny,card,galar].join('|');
    if (!cache.has(key)) {
      const ids=[];
      rules.forEach((g,i)=>{
        if (g.form && g.form!==max || g.shiny && !shiny || g.card && !card) return;
        if (!matchesRarityPool(g.pool,{speciesId:dex})) return;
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
    const categorySpecies=rules.map(()=>new Map());
    const buckets=new Map(), varieties=new Set();
    let rankQuantity=0, collectionScore=0;
    for (const {trait,ids} of candidates) {
      for(const i of ids){
        if(satisfied[i])categorySpecies[i].set(trait[0],(categorySpecies[i].get(trait[0])??0)+trait[5]);
      }
      let best=-1;
      for (const i of ids) {
        if (satisfied[i] && scored[i] && (best<0 || weights[i]>weights[best])) best=i;
      }
      if (best<0) continue;
      const dex=trait[0], key=best+'|'+dex;
      const bucket=buckets.get(key)??{rule:best,dex,base:weights[best],count:0};
      bucket.count+=trait[5];
      buckets.set(key,bucket);
      varieties.add(dex);
      rankQuantity+=trait[5];
    }
    const breakdown=[...buckets.values()];
    for (const part of breakdown) {
      // Sum of base, base/2, base/4, ... for this species within this category.
      part.points=part.base*2*(1-2**(-part.count));
      collectionScore+=part.points;
    }
    return {satisfied,categorySpecies,rankQuantity,collectionScore,rankSpecies:varieties.size,breakdown,
      groups:satisfied.filter(Boolean).length,quantity:hits.reduce((n,t)=>n+t[5],0),hits};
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
