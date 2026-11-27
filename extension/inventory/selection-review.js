// Scores from incomplete inventories are lower bounds, so they cannot prove a low score.
export function belowScore(row,limit){
  return row.complete===true && Number.isFinite(row.collectionScore) && row.collectionScore<limit;
}
export function qualifies(row,active,all,resourcesOK){
  return !!row.satisfied && !row.requiredMissing.length && !row.requiredUnknown.length &&
    (!active.length || (all ? row.groups===active.length : row.groups>0)) && resourcesOK;
}
