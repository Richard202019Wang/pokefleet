import assert from 'node:assert/strict';
import {refillSummary,observeRefillJob,normalizeRefill} from '../extension/lib/fleet_refill.js';
import {runReport,safeText} from '../extension/lib/run_insights.js';
import {checkpointInfo,resumeStoppedSnapshot} from '../extension/lib/fleet_checkpoint.js';

const findings=[];
const results={};
for(let cid=21;cid>=1;cid--)results[cid]={cid,outcome:'done',at:1000+(21-cid)};
const recent=refillSummary({active:{},results,pending:[],retry:[],attempts:{}}).recent;
assert.equal(recent[0].cid,1);
findings.push({case:'recent_results',latestCompletedCid:1,latestIncluded:recent.some(x=>x.cid===1),displayed:recent.map(x=>x.cid)});

const f={id:'audit',state:'stopped',phase:'connect',startedAt:1000,cfg:{poolIds:Array.from({length:5000},(_,i)=>i+1),loops:5},batch:{ids:[]},stats:{},insights:{results:{},events:[],captureStartedAt:1000,truncated:false}};
const report=runReport(f,2000);
assert.equal(report.rows.length,20000);assert.equal(report.pending,25000);assert.equal(report.omittedRows,5000);assert.equal(report.truncated,true);
findings.push({case:'report_truncation',expectedRows:25000,actualRows:report.rows.length,pending:report.pending,truncated:report.truncated});

const stopped={...f,phase:'refill',teardownDone:true,admissionsPaused:true,batchNo:1,loop:0,cursor:1,cfg:{poolIds:[1,2],refill:{concurrency:1}},refill:{active:{1:{cid:1,attempt:1}},pending:[2],retry:[],attempts:{1:1},results:{}}};
const resumed=resumeStoppedSnapshot(stopped,{mode:'next',key:checkpointInfo(stopped).key},3000);
assert.equal(resumed.admissionsPaused,false);
findings.push({case:'resume_paused',state:resumed.state,phase:resumed.phase,admissionsPaused:resumed.admissionsPaused,pending:resumed.refill.pending});

const redacted=safeText('password="audit first second"; cookie=session=audit-session; refresh=audit-refresh');
assert.ok(!redacted.includes('first second'));assert.ok(!redacted.includes('audit-refresh'));
findings.push({case:'diagnostic_redaction',syntheticInput:true,output:redacted});

const cfg={refill:normalizeRefill({enabled:true,completion:'task',confirmMs:1000,maxMs:60000}),battleFinish:{}};
const pausedTask={id:'t1',credential_id:1,type:'raider',status:'paused',progress:{message:'Paused by user'}};
const job={cid:1,taskId:'t1',stage:'running',startedAt:1000,deadline:61000,progressAt:1000,monitor:{type:'raider',targets:[{cid:1}],ownedTaskIds:{1:'t1'},startedAt:1000,bindings:{},baselineIds:[]}};
observeRefillJob(job,[pausedTask],cfg,2000);
observeRefillJob(job,[pausedTask],cfg,4000);
assert.equal(job.outcome,undefined);assert.equal(job.stage,'running');
findings.push({case:'generic_pause_completes_task',taskStatus:pausedTask.status,taskMessage:pausedTask.progress.message,result:{stage:job.stage,outcome:job.outcome,reason:job.reason}});
console.log('Run insights regressions: latest result, complete totals, resume, redaction, generic pause PASS');
