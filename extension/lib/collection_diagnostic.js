// Diagnostics contain request metadata only, never credentials or raw responses.
export const DIAGNOSTIC_PREFIX='collection-diagnostic:';
export function diagnosticReason(d){
 if(!d)return '尚未采集，请先更新此账号';
 if(d.status==='cancelled')return '采集已停止或让位于任务；保留上次库存';
 if(d.status==='failed')return d.reason ? (d.bagSaved?'道具已更新；精灵待确认：':'精灵待确认：')+d.reason : '库存采集失败；请查看失败步骤';
 if(d.itemWarning)return '精灵已更新，道具待确认：'+d.itemWarning;
 if(d.steps?.some(s=>s.status!=='ok'))return '库存已保存；部分读取步骤未成功，请查看下方结果';
 return d.status==='complete'?'库存采集完成':'正在读取库存';
}
export function createDiagnostic(credentialId){return {schema:2,credentialId:String(credentialId),startedAt:Date.now(),finishedAt:null,status:'running',steps:[]};}
export async function diagnosticStep(d,name,work){const s={name,startedAt:Date.now(),durationMs:0,status:'running'};d.steps.push(s);try{const v=await work();s.status='ok';return v;}catch(e){s.status=e?.name==='AbortError'?'cancelled':e?.name==='TimeoutError'?'timeout':'failed';const code=Number(e?.status);if(Number.isInteger(code)&&code>=100&&code<=599)s.httpStatus=code;throw e;}finally{s.durationMs=Date.now()-s.startedAt;}}
