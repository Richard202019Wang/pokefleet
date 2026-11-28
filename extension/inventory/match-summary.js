import {createBackgroundArtwork,createBackgroundList,collectBackgrounds,backgroundLabel,variantKey} from './match-backgrounds.js';
import {createSpeciesEditor} from './category-species-editor.js';
import {readSpeciesRule,speciesModes} from './category-species.js';
import {scoreOrder} from './account-order.js';
import {createPagination} from '../ui/pagination.js';

const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const resolveCardPreview=id=>import('./location-card-preview.js').then(module=>module.resolveCardPreview(id));
const button=(name,fn)=>{const n=el('button',name);n.type='button';n.onclick=fn;return n;};

export function summarizeMatches(rows,names,showBackgrounds=false){
  const groups=names.map(name=>({name,accounts:0,quantity:0,species:new Map(),variants:new Map(),owners:[]}));
  let known=0,incomplete=0,unique=0;
  for(const row of rows){
    if(!row?.categorySpecies)continue;
    known++;if(!row.complete)incomplete++;
    unique+=row.quantity;
    row.categorySpecies.forEach((entries,i)=>{
      const group=groups[i];if(!group||!entries.size)return;
      group.accounts++;
      group.owners.push({id:row.id,count:[...entries.values()].reduce((a,b)=>a+b,0)});
      for(const [dex,count] of entries){
        if(showBackgrounds)collectBackgrounds(group.variants,row,i,dex,count);
        const species=group.species.get(dex)??{dex,count:0,owners:[]};
        species.count+=count;species.owners.push({id:row.id,count});
        group.quantity+=count;group.species.set(dex,species);
      }
    });
  }
  return {groups,known,incomplete,unique};
}

export function installMatchSummary({before,speciesName,identity,select,reviewSelected,shinyFor,saveSpeciesRule,fillBackgroundIds,capture,cardPreview=resolveCardPreview}){
  const box=el('details'),title=el('summary','命中精灵汇总'),bar=el('div'),note=el('p'),body=el('div');
  box.className='vf-match';bar.className='vf-match-tabs';
  let names=[],ranked=[],directory=new Map(),selected=new Set(),scope='rank',expanded=new Set(),detail=null;
  let projection=null;
  let compare=scoreOrder(identity), choices=[], ruleKeys=[], editing=null;
  const drafts=new Map(), backgroundViews=new Map(), artwork=createBackgroundArtwork(cardPreview);
  const split=el('input'),splitLabel=el('label'),preference='vf-match-background-ids-v1';
  split.type='checkbox';split.id='vf-match-backgrounds';splitLabel.className='vf-background-switch';
  try { split.checked=globalThis.localStorage?.getItem(preference)==='1'; } catch { /* origin storage unavailable */ }
  splitLabel.append(split,'是否带背景编号');
  split.onchange=()=>{
    try { globalThis.localStorage?.setItem(preference,split.checked?'1':'0'); } catch { /* still applies in this view */ }
    detail=null;draw();
  };
  document.addEventListener('warehouse-artwork-refreshed', () => {
    if (split.checked && box.open) artwork.refresh(box);
  });
  const all=button('全部匹配账号',()=>switchTo('rank')),picked=button('仅看已选账号',()=>switchTo('selected'));
  bar.append(all,picked);if(reviewSelected)bar.append(button('筛选已选账号分数',()=>{box.open=false;reviewSelected();}));bar.append(splitLabel);box.append(title,bar,note,body);before.before(box);
  function switchTo(next){scope=next;detail=null;expanded.clear();backgroundViews.clear();editing=null;box.open=true;draw();}
  function draw(){
    all.textContent='全部匹配账号（'+ranked.length+'）';picked.textContent='仅看已选账号（'+selected.size+'）';
    all.setAttribute('aria-pressed',String(scope==='rank'));picked.setAttribute('aria-pressed',String(scope==='selected'));
    artwork.reset();
    if(!box.open)return;
    if(!projection||projection.scope!==scope||projection.split!==split.checked){
      const rows=scope==='rank'?ranked:[...selected].map(id=>directory.get(String(id))??{id});
      projection={scope,split:split.checked,rows,data:summarizeMatches(rows,names,split.checked)};
    }
    const {rows,data}=projection;
    note.textContent=rows.length+' 个账号 · '+data.unique+' 只命中（跨类别去重） · '+(rows.length-data.known)+' 个尚无排名快照'+(data.incomplete?' · '+data.incomplete+' 个快照不完整':'');
    body.replaceChildren();
    data.groups.forEach((g,i)=>{
      const card=el('section'),head=el('div'),chips=el('div');head.className='vf-match-head';chips.className='vf-match-chips';
      head.append(el('strong',g.name),el('small',g.accounts+' 个号 · '+g.species.size+' 种 · '+g.quantity+' 只'));
      const chooseCategory=button('全选本类账号',()=>select(g.owners.map(o=>o.id)));
      chooseCategory.disabled=!g.accounts||g.owners.every(o=>selected.has(o.id));
      const inspect=button('查看本类账号',()=>openOwners(i,null));
      inspect.disabled=!g.accounts;
      const categoryActions=el('div');categoryActions.className='vf-match-chips';
      const choice=choices[i], key=choice?.rule??i, rule=choice?.rule??{min:1};
      const toggle=button('筛选精灵',()=>{
        editing=editing===key?null:key;detail=null;
        if(editing!==null&&!drafts.has(key)){
          const saved=readSpeciesRule(rule.speciesFilter);
          drafts.set(key,{mode:saved?.mode??'include',ids:saved?.ids??new Set(),query:''});
        }
        draw();
      });
      toggle.setAttribute('aria-expanded',String(editing===key));
      if(editing!==key)categoryActions.append(inspect,chooseCategory);
      categoryActions.append(toggle);head.append(categoryActions);
      const current=detail?.rule!==i?null:detail.background?g.variants.get(variantKey(detail.dex,detail.background)):
        detail.dex===null?g:g.species.get(detail.dex);
      if(split.checked){
        if(!backgroundViews.has(key))backgroundViews.set(key,{checked:new Set(),expanded:false,query:'',page:1});
        card.append(head,createBackgroundList({variants:g.variants,view:backgroundViews.get(key),speciesName,selected,select,
          openOwners:v=>openOwners(i,v.dex,v.background),active:current?.key,artwork,fill:fillBackgroundIds,capture,saveVariants:saveSpeciesRule&&choice?items=>saveSpeciesRule(choice,{mode:'include',ids:[...new Set(items.map(v=>v.dex))],variants:items.map(v=>v.key)}):null}));
      }else{
        const species=[...g.species.values()].sort((a,b)=>b.count-a.count||a.dex-b.dex);
        for(const s of expanded.has(i)?species:species.slice(0,3)){
          const chip=button(speciesName(s.dex)+' · '+s.owners.length+' 个号 · '+s.count+' 只',()=>openOwners(i,s.dex));
          chip.setAttribute('aria-expanded',String(current===s));chips.append(chip);
        }
        if(species.length>3)chips.append(button(expanded.has(i)?'收起':'查看全部 '+species.length+' 种',()=>{
          if(expanded.has(i)){expanded.delete(i);detail=null;}else expanded.add(i);draw();
        }));
        card.append(head,chips);
      }
      if(rule.speciesFilter){
        const mark=el('p',speciesModes[rule.speciesFilter.mode]+' · '+rule.speciesFilter.ids.map(speciesName).join('、'));
        mark.className='vf-saved-species';card.append(mark);
      }
      if(editing===key)card.append(createSpeciesEditor({rows,index:i,rule,draft:drafts.get(key),
        speciesName,identity,selected,showBackgrounds:split.checked,add:select,saveRule:saveSpeciesRule&&choice?filter=>{
          editing=null;drafts.delete(key);saveSpeciesRule(choice,filter);
        }:null}));
      if(current)card.append(ownerList(current,detail.dex===null?g.name:speciesName(current.dex)+(current.background?' · '+backgroundLabel(current.background):'')));
      body.append(card);
    });
  }
  function openOwners(rule,dex,background=null){
    editing=null;detail=detail?.rule===rule&&detail.dex===dex&&detail.background===background?null:{rule,dex,background,page:1,remaining:false,top:null};
    draw();
  }
  function ownerList(group,name){
    const sorted=[...group.owners].sort((a,b)=>compare(directory.get(a.id),directory.get(b.id)));
    const remaining=sorted.filter(o=>!selected.has(o.id));
    const visible=detail.remaining?remaining:sorted;
    const owners=el('div'),header=el('div'),controls=el('div');
    owners.className='vf-match-owners';controls.className='vf-owner-tools';
    const filter=button('仅看未选（'+remaining.length+'）',()=>{
      detail.remaining=!detail.remaining;detail.top=null;detail.page=1;draw();
    });
    filter.setAttribute('aria-pressed',String(detail.remaining));
    header.append(el('strong',name+' · '+sorted.length+' 个账号'),filter);
    const top=el('input'),label=el('label','按总分选前 ');
    top.type='number';top.step='1';top.min='1';top.max=String(visible.length);top.required=true;
    top.value=detail.top??String(Math.min(10,visible.length));
    top.oninput=()=>{detail.top=top.value;};top.setAttribute('aria-label','按总分选前几个账号');label.append(top,' 个');
    const choose=button('选前 N 个',()=>{
      if(top.reportValidity())select(visible.slice(0,top.valueAsNumber).map(o=>o.id));
    });
    const chooseAll=button('选中这些号',()=>select(visible.map(o=>o.id)));
    choose.disabled=!visible.length;chooseAll.disabled=!remaining.length;
    controls.append(label,choose,chooseAll);owners.append(header,controls);
    const pages=Math.max(1,Math.ceil(visible.length/12)),page=detail.page=Math.min(detail.page,pages);
    if(!visible.length)owners.append(el('small','本范围内的账号已全部选中'));
    for(const o of visible.slice((page-1)*12,page*12)){
      const account=directory.get(o.id),c=identity(o.id),line=el('div'),info=el('details');
      const score=Number.isFinite(account.collectionScore)?Number(account.collectionScore.toFixed(3))+' 分':'未评分';
      const pick=button(selected.has(o.id)?'已选':'选中',()=>select([o.id]));
      pick.disabled=selected.has(o.id);
      info.append(el('summary','#'+c.ordinal+' · '+(c.label||c.username)+' · CID '+o.id+' · '+score+' · 命中 '+o.count+' 只'));
      info.ontoggle=()=>{
        if(!info.open||info.children.length>1)return;
        const inventory=el('div'),shiny=shinyFor?.(account);
        if(shiny)inventory.append(el('strong','仓库闪光 · '+shiny.title),el('p',shiny.entries.join('、')));
        account.categorySpecies?.forEach((species,i)=>{
          if(species.size)inventory.append(el('p',names[i]+' · '+[...species].map(([dex,n])=>speciesName(dex)+' ×'+n).join('、')));
        });
        info.append(inventory);
      };
      line.className='vf-owner-line';line.append(info,pick);owners.append(line);
    }
    if(pages>1)controls.after(createPagination({page,pages,total:visible.length,onPage:n=>{detail.page=n;draw();}}));
    return owners;
  }
  box.ontoggle=draw;
  return {update(n,r,d,sort=scoreOrder(identity),active=[]){
      const keys=active.map(c=>c.rule);
      if(ruleKeys.length!==keys.length || ruleKeys.some((key,i)=>key!==keys[i])){
        detail=null;editing=null;expanded.clear();backgroundViews.clear();
        for(const key of drafts.keys())if(!keys.includes(key))drafts.delete(key);
      }
      projection=null;choices=active;ruleKeys=keys;compare=sort;names=n;ranked=r;directory=d;draw();
    },selection(ids){selected=new Set(ids);if(scope==='selected')projection=null;draw();},
    showSelected(){switchTo('selected');box.scrollIntoView?.({block:'nearest'});}};
}
