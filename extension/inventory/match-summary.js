import {createPagination} from '../ui/pagination.js';

const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const button=(name,fn)=>{const n=el('button',name);n.type='button';n.onclick=fn;return n;};

export function summarizeMatches(rows,names){
  const groups=names.map(name=>({name,accounts:0,quantity:0,species:new Map()}));
  let known=0,incomplete=0,unique=0;
  for(const row of rows){
    if(!row?.categorySpecies)continue;
    known++;if(!row.complete)incomplete++;
    unique+=row.quantity;
    row.categorySpecies.forEach((entries,i)=>{
      const group=groups[i];if(!group||!entries.size)return;
      group.accounts++;
      for(const [dex,count] of entries){
        const species=group.species.get(dex)??{dex,count:0,owners:[]};
        species.count+=count;species.owners.push({id:row.id,count});
        group.quantity+=count;group.species.set(dex,species);
      }
    });
  }
  return {groups,known,incomplete,unique};
}

export function installMatchSummary({before,speciesName,identity,select,reviewSelected}){
  const box=el('details'),title=el('summary','命中精灵汇总'),bar=el('div'),note=el('p'),body=el('div');
  box.className='vf-match';bar.className='vf-match-tabs';
  let names=[],ranked=[],directory=new Map(),selected=new Set(),scope='rank',expanded=new Set(),detail=null;
  const all=button('全部匹配账号',()=>switchTo('rank')),picked=button('仅看已选账号',()=>switchTo('selected'));
  bar.append(all,picked);if(reviewSelected)bar.append(button('筛选已选账号分数',()=>{box.open=false;reviewSelected();}));box.append(title,bar,note,body);before.before(box);
  function switchTo(next){scope=next;detail=null;expanded.clear();box.open=true;draw();}
  function draw(){
    all.textContent='全部匹配账号（'+ranked.length+'）';picked.textContent='仅看已选账号（'+selected.size+'）';
    all.setAttribute('aria-pressed',String(scope==='rank'));picked.setAttribute('aria-pressed',String(scope==='selected'));
    if(!box.open)return;
    const rows=scope==='rank'?ranked:[...selected].map(id=>directory.get(String(id)));
    const data=summarizeMatches(rows,names);
    note.textContent=rows.length+' 个账号 · '+data.unique+' 只命中（跨类别去重） · '+(rows.length-data.known)+' 个尚无排名快照'+(data.incomplete?' · '+data.incomplete+' 个快照不完整':'');
    body.replaceChildren();
    data.groups.forEach((g,i)=>{
      const card=el('section'),head=el('div'),chips=el('div');head.className='vf-match-head';chips.className='vf-match-chips';
      head.append(el('strong',g.name),el('small',g.accounts+' 个号 · '+g.species.size+' 种 · '+g.quantity+' 只'));
      const species=[...g.species.values()].sort((a,b)=>b.count-a.count||a.dex-b.dex);
      const current=detail?.rule===i?g.species.get(detail.dex):null;
      for(const s of expanded.has(i)?species:species.slice(0,3)){
        const chip=button(speciesName(s.dex)+' ×'+s.count,()=>{detail=current===s?null:{rule:i,dex:s.dex,page:1};draw();});
        chip.setAttribute('aria-expanded',String(current===s));chips.append(chip);
      }
      if(species.length>3)chips.append(button(expanded.has(i)?'收起':'查看全部 '+species.length+' 种',()=>{
        if(expanded.has(i)){expanded.delete(i);detail=null;}else expanded.add(i);draw();
      }));
      card.append(head,chips);
      if(current){
        const owners=el('div'),controls=el('div');owners.className='vf-match-owners';
        controls.append(el('strong',speciesName(current.dex)+' · '+current.owners.length+' 个号 '),
          button('选中这些号',()=>select(current.owners.map(o=>o.id))));
        owners.append(controls);
        const pages=Math.ceil(current.owners.length/12),page=detail.page=Math.min(detail.page,pages);
        for(const o of current.owners.slice((page-1)*12,page*12)){
          const c=identity(o.id),row=el('div');
          row.append(el('span','#'+(c?.ordinal??'—')+' · '+(c?.label||c?.username||'CID '+o.id)+' ×'+o.count),
            button(selected.has(o.id)?'已选':'选中',()=>select([o.id])));
          row.lastChild.disabled=selected.has(o.id);owners.append(row);
        }
        if(pages>1)owners.append(createPagination({page,pages,total:current.owners.length,onPage:n=>{detail.page=n;draw();}}));
        card.append(owners);
      }
      body.append(card);
    });
  }
  box.ontoggle=draw;
  return {update(n,r,d){names=n;ranked=r;directory=d;draw();},selection(ids){selected=new Set(ids);draw();},
    showSelected(){switchTo('selected');box.scrollIntoView?.({block:'nearest'});}};
}
