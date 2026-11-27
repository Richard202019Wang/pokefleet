// Missing scores follow known scores, including a confirmed zero.
export function scoreOrder(identity,tie='groups'){
  const tieValue=row=>tie==='groups'?0:(row[tie==='quantity'?'rankQuantity':tie]??-1);
  return (a,b)=>(b.collectionScore??-1)-(a.collectionScore??-1) ||
    tieValue(b)-tieValue(a) || identity(a.id).ordinal-identity(b.id).ordinal;
}
