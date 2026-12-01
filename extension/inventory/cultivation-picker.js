import {addBackgroundCounts} from '../lib/picker_background.js';
import {specimenSize, matchesSize} from '../lib/pokemon_size.js';
import {shape, hasCard, forms} from './account-score.js';
import {prepareGroups} from './value-groups.js';
import {readSpeciesRule,matchCategorySpecies} from './category-species.js';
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
export function indexPokemon(pokemon, formIds, includeSize = true) {
  const counts = new Map();
  for (const p of pokemon) {
    const dex = Number(p.speciesId);
    if (!dex) continue;
    const regional = birdForm.get(dex), form = String(p.form ?? '').toUpperCase();
    const galar = !!regional && (form === regional || form === 'GALARIAN' || form === String(formIds[regional]));
    const trait = [dex,shape(p),Number(!!p.shiny),Number(hasCard(p)),Number(galar)];
    const size = includeSize ? specimenSize(p) : '';
    const key = trait.join('|') + '|' + size;
    let entry = counts.get(key);
    if (!entry) {
      entry = [...trait, 0];
      if (trait[3]) entry.push(new Map());
      if (includeSize && size !== '体型未知') entry[7] = size;
      counts.set(key, entry);
    }
    entry[5]++;
    if (trait[3]) {
      const rawId = String(p.locationCardId ?? '').trim();
      const id = rawId && !/^0+$/.test(rawId) ? rawId : null;
      entry[6].set(id, (entry[6].get(id) ?? 0) + 1);
    }
  }
  const indexed = Array.from(counts.values());
  for (const trait of indexed) if (trait[3]) trait[6] = [...trait[6]];
  return indexed;
}

export function compilePicker(groups, catalog, scored=groups.map(()=>true), weights=groups.map(()=>1)) {
  const rules = prepareGroups(groups,catalog);
  const filters = rules.map(rule=>readSpeciesRule(rule.speciesFilter));
  const byBackground=filters.some(f=>f?.variants);
  const cache = new Map();
  function match(trait, size = trait[7] || '体型未知') {
    const [dex,max,shiny,card,galar] = trait;
    const key = [dex,max,shiny,card,galar,size].join('|');
    if (!cache.has(key)) {
      const ids=[];
      rules.forEach((g,i)=>{
        if (!matchesSize(g.size, size)) return;
        if (g.form && g.form!==max || g.shiny && !shiny || g.card && !card) return;
        if (!matchesRarityPool(g.pool,{speciesId:dex})) return;
        if (g.pool==='birds' && !galar || g.pool==='list' && !g.ids.has(dex)) return;
        ids.push(i);
      });
      cache.set(key,ids);
    }
    return cache.get(key);
  }
  return function evaluate(traits, complete = false, attributes = {}) {
    const categoryEvidence=rules.map(()=>new Map()), candidates=[];
    const hasSizeRule = rules.some(rule=>rule.size);
    const uncertain = new Set();
    function collect(trait,ids){
      if (ids.length) {
        for (const i of ids) {
          const entries=categoryEvidence[i], dex=trait[0];
          entries.set(dex,(entries.get(dex)??0)+trait[5]);
        }
        candidates.push({trait,ids});
      }
    }
    for(const trait of traits){
      if (complete && hasSizeRule && !trait[7] && attributes.sizeIndexed !== false) {
        for (const size of ['XXL','XXS']) {
          for (const i of match(trait,size)) {
            const filter = filters[i];
            if (!rules[i].size || filter?.mode === 'include' && !filter.ids.has(trait[0]) ||
                filter?.mode === 'omit' && filter.ids.has(trait[0])) continue;
            uncertain.add(i);
          }
        }
      }
      const matching=match(trait);
      if(!byBackground||!matching.some(i=>filters[i]?.variants)){collect(trait,matching);continue;}
      const normal=matching.filter(i=>!filters[i]?.variants);
      if(!Array.isArray(trait[6])){collect(trait,normal);continue;}
      for(const [bg,count] of trait[6]){
        const key=trait[0]+'/id:'+bg;
        const ids=matching.filter(i=>!filters[i]?.variants||filters[i].variants.has(key));
        collect([...trait.slice(0,5),count,[[bg,count]],trait[7]],ids);
      }
    }
    const ruleComplete = rules.map((rule,i) => complete && (!rule.size || (attributes.sizeIndexed !== false && !uncertain.has(i))));
    const projected=categoryEvidence.map((entries,i)=>matchCategorySpecies(entries,filters[i],ruleComplete[i],rules[i].min));
    const categorySpecies=projected.map(result=>result.entries??new Map());
    const satisfied=projected.map(result=>result.state==='match');
    const hits=[];
    const buckets=new Map(), varieties=new Set();
    let rankQuantity=0, collectionScore=0;
    for (const {trait,ids} of candidates) {
      if(!ids.some(i=>categorySpecies[i].has(trait[0])))continue;
      hits.push(trait);
      let best=-1;
      for (const i of ids) {
        if (categorySpecies[i].has(trait[0]) && scored[i] && (best<0 || weights[i]>weights[best])) best=i;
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
    let backgrounds;
    return {...attributes,get categoryBackgrounds(){
      if (!backgrounds) {
        backgrounds = rules.map(() => new Map());
        for (const {trait,ids} of candidates) {
          const dex = trait[0];
          for (const i of ids) {
            if (!categorySpecies[i].has(dex)) continue;
            const species = backgrounds[i];
            if (!species.has(dex)) species.set(dex, new Map());
            addBackgroundCounts(species.get(dex), trait);
          }
        }
      }
      return backgrounds;
    },satisfied,ruleComplete,categorySpecies,categoryEvidence,rankQuantity,collectionScore,rankSpecies:varieties.size,breakdown,
      groups:satisfied.filter(Boolean).length,quantity:hits.reduce((n,t)=>n+t[5],0),hits};
  };
}

export function describeTrait([dex,max,shiny,card,galar,qty,,size], catalog) {
  return [(galar?'伽勒尔':'')+(catalog.get(dex)||'#'+dex),
    ['dmax','gmax'].includes(max)?forms[max]+'化':'',card?'背景':'',shiny?'闪光':'',['XXL','XXS'].includes(size)?size:'',qty>1?'×'+qty:''].filter(Boolean).join(' · ');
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
