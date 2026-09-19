// Resolve names to identities. Similar spellings are suggestions, never execution targets.
export const cleanAccountName=value=>String(value??'').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'').trim();
export function parseAccountNames(text){
 const input=String(text??'');if(input.length>2000000)throw Error('名单过大，请分批核对');
 const names=[],duplicates=[],seen=new Set();let cleaned=0;
 for(const line of input.split(/\r\n|[\n\r\u2028\u2029]/)){
  if(line.includes('\t'))throw Error('每行只填一个名称，请勿粘贴带密码的多列表格');
  const name=cleanAccountName(line);if(!name)continue;if(name!==line)cleaned++;
  if(/[\x00-\x1f\x7f]/.test(name)||name.length>300)throw Error('名称包含无效字符或过长，请检查输入');
  if(seen.has(name)){duplicates.push(name);continue;}seen.add(name);names.push(name);
 }
 if(names.length>20000)throw Error('单份名单最多 20000 个名称');return {names,duplicates,cleaned};
}
export function matchAccountNames({text,names,field='auto',credentials=[],protectedIds=[],expected=[],complete=true}){
 if(!complete||!Array.isArray(credentials))throw Error('账号读取未完成，请刷新后重新核对；不会使用旧名单判断未找到');
 if(!['auto','auth_username','label'].includes(field))throw Error('匹配字段无效');
 const parsed=parseAccountNames(names?names.join('\n'):text),fields=field==='auto'?['auth_username','label']:[field];
 const index=new Map(),folded=new Map(),relaxed=new Map(),prefix=new Map();
 const add=(map,key,value)=>{if(!key)return;if(!map.has(key))map.set(key,new Map());const row=map.get(key),old=row.get(value.id);row.set(value.id,old?{...old,fields:[...new Set([...old.fields,...value.fields])]}:value);};
 for(const c of credentials)for(const key of fields){const name=cleanAccountName(c[key]);if(!name)continue;const v={id:Number(c.id),username:String(c.auth_username??''),label:String(c.label??''),fields:[key],protected:c.locked===true||c.is_locked===true};add(index,name,v);add(folded,name.toLowerCase(),v);add(relaxed,name.toLowerCase().replace(/[ _-]/g,''),v);if(!prefix.has(name.toLowerCase().slice(0,4)))prefix.set(name.toLowerCase().slice(0,4),new Map());const bucket=prefix.get(name.toLowerCase().slice(0,4));if(bucket.size<5)bucket.set(v.id,v);}
 const protectedSet=new Set(protectedIds.map(Number)),expectedMap=new Map(expected.map(r=>[cleanAccountName(r.name),Number(r.id)])),chosen=new Set();
 const rows=parsed.names.map(name=>{
  const matches=[...(index.get(name)?.values()??[])];
  if(!matches.length){const candidates=[...(folded.get(name.toLowerCase())??relaxed.get(name.toLowerCase().replace(/[ _-]/g,''))??prefix.get(name.toLowerCase().slice(0,4))??new Map()).values()].slice(0,5);return {name,status:'missing',candidates};}
  if(matches.length>1)return {name,status:'ambiguous',count:matches.length,candidates:matches.slice(0,10)};
  const c=matches[0],id=c.id,row={...c,name};
  if(!Number.isSafeInteger(id)||id<=0)return {...row,status:'invalid'};
  if(expectedMap.has(name)&&expectedMap.get(name)!==id)return {...row,status:'changed'};
  if(protectedSet.has(id)||c.protected)return {...row,status:'protected'};
  if(chosen.has(id))return {...row,status:'duplicate'};chosen.add(id);return {...row,status:'matched'};
 });
 return {...parsed,rows,ids:rows.filter(r=>r.status==='matched').map(r=>r.id),issues:rows.filter(r=>!['matched','duplicate','protected'].includes(r.status))};
}
export function resolveAccountSelection(selection,credentials,protectedIds=[]){
 const r=matchAccountNames({...selection,credentials,protectedIds});
 if(r.issues.length&&!selection.skipMissing)throw Error('名单需处理：'+r.issues.slice(0,8).map(x=>x.name+'（'+({missing:'未找到',ambiguous:'同名冲突',changed:'身份变化',invalid:'ID无效'}[x.status])+'）').join('、'));
 if(!r.ids.length)throw Error('名单中没有可运行账号；不会自动改用全部账号');return r;
}
