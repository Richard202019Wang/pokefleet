import {sortAccountCredentials,parseAccountNames,cleanAccountName} from '../lib/account_selection.js';

export function rosterDirectory(credentials, eligibleIds) {
  const rows=[],names=new Map(),byId=new Map();
  // Assign the rotation ordinal BEFORE omitting unavailable accounts.
  for (const [index,c] of sortAccountCredentials(credentials).entries()) {
    const row={id:String(c.id),ordinal:index+1,label:c.label||'',username:c.auth_username||'',eligible:eligibleIds.has(String(c.id))};
    rows.push(row);byId.set(row.id,row);
    for(const key of new Set([row.label,row.username].map(cleanAccountName).filter(Boolean))){
      if(!names.has(key))names.set(key,[]);
      names.get(key).push(row);
    }
  }
  return {rows,byId,names};
}

export function resolveRosterText(text,directory) {
  const {names}=parseAccountNames(text),out=[];
  const add=(text,candidates)=>{
    if(out.length>=20000)throw Error('名单最多 20000 项，请分批导入');
    const available=candidates.filter(r=>r.eligible);
    out.push({text,options:available,reason:available.length?'':candidates.length?'账号状态异常':'未找到'});
  };
  for(const line of names){
    const cid=line.match(/^cid\s*[:：]?\s*(\d+)$/i);
    const literal=line.match(/^(?:名称|登录|name)\s*[:：]\s*(.+)$/i);
    if(cid){const row=directory.byId.get(String(Number(cid[1])));add(line,row?[row]:[]);continue;}
    if(!literal && /^[#\d\s,，、;；~～–—\-]+$/.test(line)){
      const tokens=line.replace(/\s*([-~～–—])\s*/g,'$1').split(/[,，、;；\s]+/).filter(Boolean);
      for(const token of tokens){
        const m=token.match(/^#?(\d+)(?:[-~～–—]#?(\d+))?$/);
        if(!m){add(token,[]);continue;}
        const first=Number(m[1]),last=Number(m[2]??m[1]);
        if(first<1||last<1||first>directory.rows.length||last>directory.rows.length){out.push({text:token,options:[],reason:'序号超出完整账号列表'});continue;}
        const step=first<=last?1:-1;
        for(let n=first;;n+=step){add('#'+n,[directory.rows[n-1]]);if(n===last)break;}
      }
    }else add(line,directory.names.get(literal?literal[1]:line)??[]);
  }
  return out;
}

export function diagnoseRoster(row, choices) {
  const observed=row?.satisfied??choices.map(()=>false);
  const missing=[],unknown=[],requiredMissing=[],requiredUnknown=[];
  let points=0,total=0;
  choices.forEach((c,i)=>{
    if(c.scored!==false){total++;if(observed[i])points++;}
    if(observed[i])return;
    if((row?.ruleComplete?.[i] ?? row?.complete)===true){missing.push(c.rule.name);if(c.required)requiredMissing.push(c.rule.name);}
    else{unknown.push(c.rule.name);if(c.required)requiredUnknown.push(c.rule.name);}
  });
  return {points,total,missing,unknown,requiredMissing,requiredUnknown,
    zero:choices.length>0&&row?.complete===true&&!unknown.length&&!observed.some(Boolean)};
}

// A hit on an earlier rule takes precedence over every later rule combined.
export function comparePriority(left, right, indices) {
  for (const i of indices) {
    const difference = Number(Boolean(right[i])) - Number(Boolean(left[i]));
    if (difference) return difference;
  }
  return 0;
}
