import {specimenSize, matchesSize} from '../lib/pokemon_size.js';
import {shape, hasCard} from './account-score.js';
import {matchesRarityPool} from '../lib/inventory_search.js';

export const defaultGroups = [
  {name:'JJH 背景闪神', form:'dmax', card:true, shiny:true, pool:'legendary', species:'', min:1},
  {name:'CJJH 背景闪', form:'gmax', card:true, shiny:true, pool:'any', species:'', min:1}
];

export function activeDirectory(credentials) {
  return new Set(credentials.filter(c => !c.account_status || /^(active|ok|normal|good)$/i.test(c.account_status)).map(c=>String(c.id)));
}

export async function readDirectoryCredentials(){
  const reply = await new Promise(resolve=>chrome.runtime.sendMessage({cmd:'getState'},r=>resolve(chrome.runtime.lastError?null:r)));
  if(!reply?.ok || !reply.data?.loggedIn || !Array.isArray(reply.data.credentials)) throw Error('请登录 LPM 以读取当前账号状态');
  return reply.data.credentials;
}

export async function readDirectory(){return activeDirectory(await readDirectoryCredentials());}

export function prepareGroups(groups, catalog){
  return groups.map((group,i)=>{
    if(!Number.isSafeInteger(group.min)||group.min<1) throw Error('第 '+(i+1)+' 组的数量必须为正整数');
    const species=new Set();
    if(group.pool==='list'){
      for(const token of group.species.trim().split(/[,，、;；\n]+/).map(s=>s.trim()).filter(Boolean)){
        const id=catalog.get(token.toLowerCase().replace(/^#/,''));
        if(!id)throw Error('第 '+(i+1)+' 组找不到精灵「'+token+'」');
        species.add(id);
      }
      if(!species.size)throw Error('第 '+(i+1)+' 组请填写精灵名称或编号');
    }
    return {...group,ids:species};
  });
}

export function matchGroups(pokemon,groups){
  return groups.map(g=>{
    const hits=pokemon.filter(p=>matchesSize(g.size,specimenSize(p)) && (!g.form || shape(p)===g.form) && (!g.shiny || p.shiny) &&
      (!g.card || hasCard(p)) && matchesRarityPool(g.pool,p) &&
      (g.pool!=='list'||g.ids.has(Number(p.speciesId))));
    return hits.length>=g.min ? hits : [];
  });
}

export function accepts(counts,mode){
  return counts.length>0 && (mode==='all'?counts.every(n=>n>0):counts.some(n=>n>0));
}
