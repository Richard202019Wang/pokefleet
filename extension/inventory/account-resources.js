// Most accounts already have both counters in the warehouse account index.
// Read historical records only for older summaries with missing counters.
const keys = ['stardust','experience'];
const numbers = new Intl.NumberFormat('zh-CN');
const dates = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});

function counter(raw, at) {
  const value=raw?.value ?? raw;
  if (!(typeof value==='number'||(typeof value==='string'&&/^\d+$/.test(value))) ||
      !Number.isSafeInteger(Number(value)) || Number(value)<0) return null;
  return {value:Number(value),at:Number(raw?.at ?? at)||null};
}
function resources(account, history) {
  const result={};
  for(const key of keys){
    result[key]=counter(account?.collection?.stats?.[key]) ?? counter(history?.[key]) ?? counter(account?.[key]);
  }
  return result;
}
export function resourceOrder(rows,stats,order){
  const [key,direction]=order.split('-');
  const factor=direction==='asc'?1:-1;
  return [...rows].sort((a,b)=>{
    const x=stats(a)[key]?.value,y=stats(b)[key]?.value;
    if(x==null || y==null)return Number(x==null)-Number(y==null);
    return (x-y)*factor;
  });
}
export function createResourceTable({body,loadRecords,accountAction}){
  const cache=new WeakMap();
  let revision=0,sorted=null,priorRows,priorOrder;
  function stats(row){return cache.get(row.snapshot)??resources(row.snapshot);}
  return {
    cancel(){revision++;},
    async page(rows,order,start,count){
      const current=++revision;
      if(priorRows!==rows || priorOrder!==order){
        const missing=rows.filter(({snapshot:a})=>a && !cache.has(a) && !a.resourceStatsIndexed && keys.some(k=>!counter(a.collection?.stats?.[k])));
        for(let i=0;i<missing.length;i+=64){
          const batch=missing.slice(i,i+64);
          const records=await loadRecords(batch.map(row=>'collection:'+row.id));
          if(current!==revision)return;
          batch.forEach(({snapshot},j)=>cache.set(snapshot,resources(snapshot,records[j]?.data?.stats)));
        }
        for(const {snapshot} of rows)if(snapshot&&!cache.has(snapshot))cache.set(snapshot,resources(snapshot));
        sorted=resourceOrder(rows,stats,order);
        priorRows=rows;priorOrder=order;
      }
      const fragment=document.createDocumentFragment();
      for(const row of sorted.slice(start,start+count)){
        const tr=document.createElement('tr'), a=row.snapshot, name=document.createElement('th');
        tr.dataset.pfCid=row.id;
        name.scope='row';name.textContent=row.label||a?.label||row.username||a?.gameAccount||'账号';
        const sub=document.createElement('small');sub.textContent='CID '+row.id+(row.ordinal?' · #'+row.ordinal:'');name.append(sub);if(accountAction)name.append(accountAction(row.id));tr.append(name);
        const level=document.createElement('td');level.textContent=a?.level??a?.collection?.stats?.level?.value??'—';tr.append(level);
        for(const k of keys){
          const td=document.createElement('td'),v=stats(row)[k];
          td.textContent=v?numbers.format(v.value):'未采集';
          if(v){const t=document.createElement('small');t.textContent=v.at?dates.format(v.at):'读取时间未知';td.append(t);}
          tr.append(td);
        }
        fragment.append(tr);
      }
      body.replaceChildren(fragment);
    }
  };
}
