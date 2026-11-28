import {accountSearchKey} from '../lib/account_search.js';
import {sortAccountCredentials} from '../lib/account_selection.js';

// Keep the full LPM rotation order, including accounts without a saved snapshot.
export function warehouseAccountIndex(snapshots, directory, displayed=snapshots) {
  const byId = new Map(), rows = [];
  function add(id, snapshot) {
    const row = {id:String(id), snapshot, ordinal:null, fields:new Set()};
    byId.set(row.id,row);
    rows.push(row);
    return row;
  }
  function names(row, values) {
    for (const value of values) {
      const key=accountSearchKey(value);
      if (key) row.fields.add(key);
    }
  }
  for (const [i,snapshot] of snapshots.entries()) {
    const row=add(snapshot.credentialId,displayed[i]);
    names(row,[snapshot.label,snapshot.gameAccount,snapshot.playerName]);
  }
  for (const [i,c] of sortAccountCredentials(directory).entries()) {
    const row=byId.get(String(c.id)) || add(c.id,null);
    row.ordinal=i+1;
    row.label=c.label;
    row.username=c.auth_username;
    names(row,[c.label,c.auth_username]);
  }
  return rows;
}

export function warehouseAccountMatcher(input, directorySize) {
  const parts=accountSearchKey(input).split(/[,;、\r\n]+/).map(v=>v.trim()).filter(Boolean);
  if (!parts.length) return null;
  const ids=new Set(), ordinals=new Set(), names=new Set(), ranges=[];
  for (const part of parts) {
    const cid=/^cid\s*:?\s*(\d+)$/.exec(part);
    const range=/^#?(\d+)(?:\s*[-~–—]\s*#?(\d+))?$/.exec(part);
    if (cid) ids.add(cid[1].replace(/^0+(?=\d)/,''));
    else if (range) {
      if (!part.startsWith('#')) names.add(part);
      const a=Number(range[1]), b=Number(range[2]||range[1]);
      if (a===b) ordinals.add(a);
      else ranges.push([Math.max(1,Math.min(a,b)),Math.min(directorySize,Math.max(a,b))]);
    } else names.add(part);
  }
  // Merge overlaps before expanding so ranges cost at most one directory pass.
  ranges.sort((a,b)=>a[0]-b[0]);
  let end=0;
  for (const [first,last] of ranges) {
    for (let i=Math.max(first,end+1);i<=last;i++) ordinals.add(i);
    end=Math.max(end,last);
  }
  const partial=parts.length===1 && names.size ? parts[0] : '';
  return row => {
    if (ids.has(row.id)||ordinals.has(row.ordinal)||names.has(row.id)) return true;
    if (partial && row.id.includes(partial)) return true;
    for (const field of row.fields) if (names.has(field)||partial && field.includes(partial)) return true;
    return false;
  };
}
