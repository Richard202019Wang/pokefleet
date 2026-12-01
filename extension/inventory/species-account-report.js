import {openInventoryDb, searchPokemonPage} from '../lib/inventory_db.js';
import {matchesPokemon} from '../lib/inventory_normalize.js';
import {createPagination} from '../ui/pagination.js';
import {shape} from './account-score.js';
import {specimenSize} from '../lib/pokemon_size.js';

const maxLabels = {normal:'普通', dmax:'极巨化（JJH）', gmax:'超极巨化（CJJH）', other:'无极巨化', unknown:'极巨状态未知'};
let catalog;
async function speciesCatalog() {
  if (!catalog) {
    const json = async file => {
      const response = await fetch(new URL('./catalogs/' + file + '.json', import.meta.url).href);
      if (!response.ok) throw Error('读取本地图鉴失败');
      return response.json();
    };
    catalog = Promise.all([json('collection'), json('identity')]).then(([collection, identity]) => {
      const names = new Map();
      for (const mon of collection.species) {
        for (const name of [mon.en, mon.zh, mon.zhHant]) if (name) names.set(name.toLowerCase(), mon.id);
      }
      return {names, forms:new Map(Object.entries(identity.forms).map(([name,id])=>[String(id),name]))};
    }).catch(error=>{catalog=null;throw error;});
  }
  return catalog;
}

function formLabel(row, forms) {
  const id = row.form;
  if (id == null || id === '') return '形态未记录';
  if (String(id) === '0' || id === 'FORM_UNSET') return '默认形态';
  return forms.get(String(id)) || (/^\d+$/.test(String(id)) ? '形态 #' + id : String(id));
}

const addCount = (map, key) => map.set(key, (map.get(key) || 0) + 1);
export async function readSpeciesReport(query, filters, scope) {
  const {names, forms} = await speciesCatalog();
  const token = String(query).normalize('NFKC').trim().toLowerCase();
  const dex = /^#?[1-9]\d*$/.test(token) ? Number(token.replace('#','')) : names.get(token);
  if (!Number.isSafeInteger(dex) || dex < 1) throw Error('按账号汇总时，请输入一种精灵的完整名称或图鉴编号，例如 耿鬼 或 #94。');
  const criteria = {...filters, query:'', speciesIds:[dex], speciesId:dex, includedCredentialIds:null, excludedCredentialIds:[]};
  const groups = new Map(scope.map(account => [account.id, {
    id:account.id, ordinal:account.ordinal, label:account.label || account.snapshot?.label || account.username || 'CID ' + account.id,
    count:0, maxLevel:null, levels:new Map(), forms:new Map(), maxForms:new Map(), sizes:new Map(), stamp:null, complete:false, missingTrait:false
  }]));
  if (groups.size) {
    const db = await openInventoryDb();
    try {
      const tx = db.transaction(['accounts','pokemon'],'readonly');
      await new Promise((resolve,reject)=>{
        tx.oncomplete=resolve;
        tx.onerror=tx.onabort=()=>reject(tx.error || Error('仓库读取中断'));
        const metadata = tx.objectStore('accounts');
        const setMetadata = account => {
          const row = account && groups.get(String(account.credentialId));
          if (!row) return;
          row.stamp = account.capturedAt || null;
          row.complete = Boolean(row.stamp && account.pokemonComplete === true && !account.stockWarning);
        };
        if (groups.size < 32) {
          for (const id of groups.keys()) {
            const request = metadata.get(id);
            request.onsuccess = () => setMetadata(request.result);
          }
        } else {
          const request = metadata.getAll();
          request.onsuccess = () => request.result.forEach(setMetadata);
        }
        // A narrow roster uses the account index. A broad roster reads only the requested dex.
        const pokemon = tx.objectStore('pokemon');
        const byAccount = groups.size <= 4;
        const sizeFilter = criteria.xxl || criteria.xxs;
        const maxFilter = criteria.dynamax || criteria.gigantamax || criteria.eternamax;
        const source = pokemon.index(byAccount ? 'credentialId' : 'speciesId');
        for (const key of byAccount ? groups.keys() : [dex]) {
          const request = source.openCursor(IDBKeyRange.only(key));
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const specimen = cursor.value, row = groups.get(String(specimen.credentialId));
            if (!row || Number(specimen.speciesId) !== dex) { cursor.continue(); return; }
            if (matchesPokemon(specimen, criteria)) {
              row.count++;
              const level = Number(specimen.level) > 0 ? Number(specimen.level) : null;
              if (level != null) row.maxLevel = Math.max(row.maxLevel || 0, level);
              addCount(row.levels, level);
              addCount(row.forms, formLabel(specimen, forms));
              addCount(row.maxForms, maxLabels[shape(specimen)]);
              addCount(row.sizes, specimenSize(specimen));
            } else if (!row.missingTrait && (sizeFilter || maxFilter)) {
              const sizeMissing = sizeFilter && specimenSize(specimen) === '体型未知';
              const maxMissing = maxFilter && shape(specimen) === 'unknown';
              if (sizeMissing || maxMissing) {
                const known = {...criteria};
                if (sizeMissing) { known.xxl=false; known.xxs=false; }
                if (maxMissing) { known.dynamax=false; known.gigantamax=false; known.eternamax=false; }
                row.missingTrait=matchesPokemon(specimen,known);
              }
            }
            cursor.continue();
          };
        }
      });
    } finally { db.close(); }
  }
  for (const row of groups.values()) if (row.missingTrait) row.complete=false;
  return {rows:[...groups.values()], criteria, forms};
}

export function renderSpeciesReport(host, report, {openAccount, openPokemon, capture, historical, age}) {
  const el = (tag, text) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    return e;
  };
  const button = (text, action) => {
    const b = el('button',text); b.type='button'; b.className='ghost'; b.onclick=action; return b;
  };
  const select = (parent, label, options) => {
    const field=el('label',label+' '), input=el('select');
    for (const [value,text] of options) input.add(new Option(text,value));
    field.append(input);parent.append(field);return input;
  };
  const hits=report.rows.filter(r=>r.count), zero=report.rows.filter(r=>!r.count && r.complete);
  const unknown=report.rows.filter(r=>!r.count && !r.complete);
  const panel=el('div');panel.className='finder-report-options';
  const group=select(panel,'显示',[['hits','有匹配（'+hits.length+'）'],['zero','确认 0 只（'+zero.length+'）'],['unknown','待确认（'+unknown.length+'）']]);
  if (!hits.length) group.value=unknown.length?'unknown':'zero';
  const sort=select(panel,'排序',[['count','数量从多到少'],['level','最高等级优先'],['ordinal','轮换序号']]);
  const list=el('div'); list.className='species-account-list';
  const pages=createPagination({label:'汇总账号分页',onPage:draw});
  host.replaceChildren(panel,pages,list);
  function breakdown(row,title, map, formatter=String, compare) {
    const p=el('p',title+'　'+[...map].sort(compare).map(([key,n])=>formatter(key)+' ×'+n).join('、'));
    row.append(p);
  }
  function card(row) {
    const article=el('article');article.className='panel species-account-row';
    const header=el('div'); header.className='finder-report-options';
    header.append(el('strong',(row.ordinal?'#'+row.ordinal+' · ':'')+row.label),el('span','CID '+row.id));
    article.append(header);
    const countLabel=row.count ? (row.complete?'':'至少 ')+row.count+' 只' : row.complete?'0 只':'数量待确认';
    article.append(el('p',countLabel+' · '+(row.stamp?age(row.stamp):'尚无精灵快照')+(row.stamp&&!row.complete?' · 快照待核实':'')));
    if(row.count) {
      breakdown(article,'等级',row.levels,n=>n==null?'未知':'Lv.'+n,([a],[b])=>(b??-1)-(a??-1));
      breakdown(article,'形态',row.forms);
      breakdown(article,'极巨状态',row.maxForms);
      breakdown(article,'体型',row.sizes);
    }
    const actions=el('div');actions.className='finder-report-options';article.append(actions);
    if(row.stamp)actions.append(button('查看全部库存',()=>openAccount(row.id)));
    if(!historical(row.id))actions.append(button('补采这个账号',()=>capture(row.id)));
    if(row.count) {
      const detail=el('details'), summary=el('summary','查看匹配个体'), body=el('div');
      detail.append(summary,body);article.append(detail);
      let sequence=0;
      async function individuals(page=1) {
        const ticket=++sequence;body.textContent='正在读取…';
        try {
          const result=await searchPokemonPage({...report.criteria,credentialId:row.id},page,25,[]);
          if(ticket!==sequence||!detail.open||!article.isConnected)return;
          body.replaceChildren();
          for(const p of result.rows) {
            const title=[p.name||'#'+p.speciesId, 'Lv.'+(p.level??'?'), 'CP '+(p.cp??'?'), maxLabels[shape(p)],formLabel(p,report.forms),specimenSize(p)].join(' · ');
            body.append(button(title,()=>openPokemon({...p,account:{label:row.label,capturedAt:row.stamp}})));
          }
          if(result.total!==row.count)body.prepend(el('p','此账号的库存已更新，请重新查找以更新汇总。'));
          if(result.pages>1)body.append(createPagination({page:result.page,pages:result.pages,total:result.total,label:'匹配个体分页',onPage:individuals}));
        } catch(e) { if(ticket===sequence)body.textContent='读取失败：'+e.message; }
      }
      detail.ontoggle=()=>{if(detail.open)void individuals();else{sequence++;body.replaceChildren();}};
    }
    return article;
  }
  let ordered=[];
  function reorder() {
    ordered=[...({hits,zero,unknown}[group.value])].sort((a,b)=>{
      const diff=sort.value==='count'?b.count-a.count:sort.value==='level'?(b.maxLevel??-1)-(a.maxLevel??-1):0;
      return diff||(a.ordinal??Infinity)-(b.ordinal??Infinity)||a.id.localeCompare(b.id,'en',{numeric:true});
    });
    draw(1);
  }
  function draw(page) {
    pages.update({page,pages:Math.max(1,Math.ceil(ordered.length/25)),total:ordered.length});
    pages.hidden=ordered.length<=25;
    list.replaceChildren(...ordered.slice((page-1)*25,page*25).map(card));
    if(!ordered.length)list.append(el('p','这个范围没有符合当前状态的账号。'));
  }
  group.onchange=sort.onchange=reorder; reorder();
  return {ids:hits.map(r=>r.id),text:'范围 '+report.rows.length+' 个账号 · '+hits.length+' 个号有匹配 · 已记录 '+hits.reduce((n,r)=>n+r.count,0)+' 只 · 确认 0 只 '+zero.length+' 个号 · 待确认 '+unknown.length+' 个号'};
}
