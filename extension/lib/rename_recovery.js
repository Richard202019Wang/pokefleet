import {TASK_TERMINAL_STATUSES} from './api.js';
export const RENAME_UNRESOLVED='pokefleet_rename_unresolved_v1',RENAME_ARCHIVES='pokefleet_rename_archives_v1';
export const renameIdentity=value=>String(value??'').trim().toLowerCase();
export function duplicateRenameRows(rows){const seen=new Set();return rows.filter(r=>{if(r.duplicateOf)return false;const key=renameIdentity(r.username);if(!key)return false;if(seen.has(key))return true;seen.add(key);return false;});}
export function renameBlockers(q){
 if(!q)return [];
 const rows=q.rows||[],name=cid=>{const r=rows.find(r=>String(r.cid)===String(cid));return r?`${r.username}${r.label?'（'+r.label+'）':''}`:String(cid);};
 const requests=q.pendingRequests??(q.pending?[q.pending]:[]),sessions=q.session?.owned??(q.session?[q.session]:[]);
 return [...(q.reviewLanes||[]).map(r=>({kind:'review',cid:r.cid,account:name(r.cid),message:r.message})),...requests.map(p=>({kind:'request',cid:p.cid,account:name(p.cid),message:'已暂停后续改名，结果仍待核对；目标名字：'+p.candidate})),...sessions.map(s=>({kind:'session',cid:s.cid,account:name(s.cid),message:'改名会话待清理：'+s.phase}))];
}
export function renameDiagnostic(q,extra={}){
 const rows=q?.rows||[],issues=rows.filter(r=>!['success','skipped'].includes(r.status));
 return {version:2,generatedAt:Date.now(),...extra,id:q?.id??null,state:q?.state??null,message:q?.message??'',blockers:renameBlockers(q),pendingRequests:q?.pendingRequests??(q?.pending?[q.pending]:[]),session:q?.session??null,counts:rows.reduce((out,r)=>(out[r.status]=(out[r.status]||0)+1,out),{}),totalRows:rows.length,issueCount:issues.length,issues:issues.slice(0,100).map(r=>({cid:r.cid,username:r.username,label:r.label,status:r.status,message:String(r.message||'').slice(0,600),beforeName:r.beforeName,currentName:r.currentName,lastResponse:r.lastResponse})),issuesOmitted:Math.max(0,issues.length-100),events:(q?.events||[]).slice(0,40),concurrentAccounts:q?.concurrentAccounts,options:q?.options};
}
export async function archiveRenameBatch({storage,api,lock,view,raw,acknowledgeOffline=false}){
 const key='pokefleet_trainer_rename_v1',sessionKey='pokefleet_rename_session_v1';
 const current=(await storage.get(key))[key];if(current?.id!==raw?.id)throw Error('改名批次已变化，请刷新后重试');
 const rows=view?.rows||[],pending=view?.pendingRequests??(view?.pending?[view.pending]:[]),journal=(await storage.get(sessionKey))[sessionKey],owned=journal?.owned??(journal?[journal]:[]);
 if(owned.some(s=>s.phase==='activating'&&(!acknowledgeOffline||Date.now()-Number(s.at||Date.now())<60000)))throw Error('有上线结果尚未确认；请至少等待一分钟，并在 LPM 确认相关账号离线后再结束批次');
 const credentials=await api.listCredentials({noAuthRetry:true,timeoutMs:20000});if(!Array.isArray(credentials))throw Error('账号列表读取不完整，未解除占用');
 const names=new Set(rows.map(r=>renameIdentity(r.username)).filter(Boolean));
 const ids=new Set([...rows.map(r=>String(r.cid)),...pending.map(p=>String(p.cid)),...owned.map(s=>String(s.cid)),...credentials.filter(c=>names.has(renameIdentity(c.auth_username))).map(c=>String(c.id))]);
 const [state,tasks]=await Promise.all([api.sessionStatus({noAuthRetry:true,timeoutMs:15000}),api.listTasks({noAuthRetry:true,timeoutMs:15000})]);
 if(!Array.isArray(state?.sessions)||!Array.isArray(tasks))throw Error('会话或任务状态读取不完整，未解除占用');
 const online=state.sessions.filter(s=>ids.has(String(s.credential_id))&&!['offline','disconnected'].includes(String(s.status).toLowerCase()));
 const active=tasks.filter(t=>ids.has(String(t.credential_id))&&!TASK_TERMINAL_STATUSES.has(String(t.status).toLowerCase()));
 const name=cid=>{const c=credentials.find(c=>String(c.id)===String(cid)),r=rows.find(r=>String(r.cid)===String(cid));return c?.auth_username||r?.username||String(cid);};
 if(online.length||active.length)throw Error('尚有相关账号在线或任务未结束：'+[...new Set([...online,...active].map(s=>name(s.credential_id)))].slice(0,10).join('、')+'；请在 LPM 下线后再结束批次（含重复登录记录）');
 const unresolved=(await storage.get(RENAME_UNRESOLVED))[RENAME_UNRESOLVED]||{},history=(await storage.get('pokefleet_trainer_rename_history_v1')).pokefleet_trainer_rename_history_v1||{};
 const at=Date.now(),id=raw?.id||crypto.randomUUID();
 for(const p of pending){const row=rows.find(r=>String(r.cid)===String(p.cid));const identity=renameIdentity(row?.username)||'cid:'+p.cid;unresolved[identity]={archiveId:id,username:row?.username||'',cid:p.cid,candidate:p.candidate,before:p.before,at,reason:'结束批次时结果未确认，禁止自动再次改名'};}
 for(const row of rows){if(row.status==='success')history[String(row.cid)]={username:row.username,beforeName:row.beforeName,currentName:row.currentName,source:'success',at:row.renamedAt||at};if(row.status==='checking'){const identity=renameIdentity(row.username)||'cid:'+row.cid;unresolved[identity]??={archiveId:id,username:row.username,cid:row.cid,at,reason:'结果未确认，禁止自动再次改名'};}}
 const index=(await storage.get(RENAME_ARCHIVES))[RENAME_ARCHIVES]||[];const summary={id,at,total:rows.length,success:rows.filter(r=>r.status==='success').length,unresolved:rows.filter(r=>r.status==='checking'||pending.some(p=>String(p.cid)===String(r.cid))).map(r=>({cid:r.cid,username:r.username,label:r.label}))};
 await storage.set({['pokefleet_rename_archive_v1:'+id]:{raw,view,summary},[RENAME_ARCHIVES]:[summary,...index.filter(r=>r.id!==id)],[RENAME_UNRESOLVED]:unresolved,pokefleet_trainer_rename_history_v1:history,[key]:null,[sessionKey]:null,pokefleet_trainer_rename_draft_v1:null});
 await lock.releaseOperation('trainer-rename');return summary;
}
