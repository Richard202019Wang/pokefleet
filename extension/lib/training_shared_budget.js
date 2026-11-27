// Reservations before the first await see both durable plans and other
// accounts that are in the middle of their first (atomic) checkpoint.
export function createTrainingBudget(){
  const held=new Map();
  const types=['regular','xl'];
  return async function allocate(lanes,laneIndex,jobKey,plan,commit,limits){
    const committed={regular:0,xl:0};
    let own;
    for(const [i,lane] of lanes.entries()){
      let amounts=lane.reserved;
      if(!amounts){
        amounts={regular:0,xl:0};
        for(const row of lane.values[jobKey]?.rows??[]){
          const action=row.smartAction;
          if(action)amounts[action.itemId===1302?'xl':'regular']+=action.count;
        }
      }
      if(i===laneIndex)own=amounts;
      for(const type of types)committed[type]+=Math.max(amounts[type],held.get(i)?.[type]??0);
    }
    if(!own||held.has(laneIndex))throw Error('培养账号已有糖果预算正在提交');
    const proposal=plan(committed);
    const reservation={regular:own.regular,xl:own.xl};
    for(const a of proposal.actions){
      if(![1301,1302].includes(a.itemId)||!Number.isSafeInteger(a.count)||a.count<0)throw Error('无效的彩糖分配数量');
      reservation[a.itemId===1302?'xl':'regular']+=a.count;
    }
    for(const type of types){
      if(limits?.[type]?.enabled&&committed[type]+reservation[type]-own[type]>limits[type].budget)
        throw Error('本次彩糖分配超出整批剩余预算');
    }
    held.set(laneIndex,reservation);
    try{return await commit(proposal);}
    finally{held.delete(laneIndex);}
  };
}
