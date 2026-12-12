const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');

test('account actions preserve spreadsheet fields and selection scope across filtered views',async t=>{
  const root=path.resolve(__dirname,'../../extension/popup');
  const dom=new JSDOM(fs.readFileSync(path.join(root,'popup.html'),'utf8'));
  const oldDocument=global.document;
  global.document=dom.window.document;
  t.after(()=>{global.document=oldDocument;dom.window.close();});
  const source=fs.readFileSync(path.join(root,'popup.js'),'utf8');
  const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
  const $=id=>document.getElementById(id);
  const S={importRows:[],importInvalid:[],credentials:[{id:12,label:'2'},{id:4,label:'四'}],selected:new Set([12,4]),assignments:{4:{raid:'old'}}};
  const sent=[];
  let confirmText,confirmAction;
  const harness={
    $, S, document, ...await import('../../extension/ui/pagination.js'),
    ...await import('../../extension/popup/assignment_results.js'),
    ...await import('../../extension/lib/account_search.js'),
    ...await import('../../extension/lib/xlsx.js'),
    chrome:{storage:{local:{get:async()=>({}),set:async()=>{}}}},
    committedSearchValue:field=>field.value,renderList(){},updateSelUI(){},hydratePresets(){},
    showConfirm(text,apply){confirmText=text;confirmAction=apply;},
    send:async m=>{
      sent.push(m);
      if(m.cmd==='assignPresetBatch'){
        const data=m.rows.length===2 ? {succeeded:[12],failed:[],notAttempted:[4]}
          : {succeeded:[4],failed:[],notAttempted:[]};
        return {ok:true,data};
      }
      return {ok:true,data:{jobId:'sample'}};
    },
    toast(){},switchTab(){},importAttempts:()=>3,
  };
  const code=[
    section('const IMPORT_PAGE_SIZE','let ROW_H'),
    section('function fmtDuration','function fmtClock'),
    section('function applyFilter','/* ---------------- 虚拟列表'),
    section('function parseImportLine','/* ---------------- 任务进度'),
    section('function assignPresetToSelected','/* —— 预设编辑器'),
    'bindImport();return {applyFilter,assignPresetToSelected};',
  ].join('\n');
  const api=new Function(...Object.keys(harness),code)(...Object.values(harness));
  const change=(id,type='input')=>$(id).dispatchEvent(new dom.window.Event(type));
  const csv=['username,password,label','trainer,"x,y; z",',...Array.from({length:150},(_,i)=>'user'+i+',test,Label '+i)].join('\n');
  Object.defineProperty($('import-file'),'files',{value:[{name:'sample.csv',text:async()=>csv}]});
  change('import-file','change');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(S.importRows.length,151);
  assert.equal(S.importRows[0].password,'x,y; z');
  assert.equal(S.importRows[0].label,'');
  assert.doesNotMatch($('import-preview').textContent,/x,y/);
  $('import-preview-last').click();
  assert.match($('import-preview').textContent,/151user149/);
  $('import-gap').value='';change('import-gap');
  assert.equal($('btn-import-start').disabled,true);
  $('import-gap').value='0';change('import-gap');
  $('btn-import-start').click();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent[0].gapMs,0);
  assert.equal(sent[0].rows[0].password,'x,y; z');
  assert.equal(sent[0].rows[150].label,'Label 149');

  $('search').value='2';api.applyFilter();assert.equal(S.filtered[0].id,12);
  $('search').value='#2';api.applyFilter();assert.equal(S.filtered[0].id,4);
  api.assignPresetToSelected({name:'test',taskType:'raid',id:'new'},document.createElement('button'));
  assert.equal(sent.length,1);assert.match(confirmText,/1 个不在当前筛选/);assert.match(confirmText,/替换 1 个/);
  await confirmAction();
  assert.equal(sent.length,2);
  assert.equal(sent[1].cmd,'assignPresetBatch');
  assert.deepEqual(sent[1].rows,[{id:12,before:null},{id:4,before:'old'}]);
  assert.match($('assignment-result').textContent,/未尝试 1/);
  assert.match($('assignment-result').querySelector('.assignment-list').textContent,/CID 4/);
  S.selected.clear(); S.selected.add(99);
  $('assignment-result').querySelector('.primary').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent[2].rows,[{id:4,before:'old'}]);
  assert.match($('assignment-result').textContent,/成功 2/);
  assert.equal($('assignment-result').querySelector('.primary'),null);
});

test('overview keeps one active default row and surfaces account read failures',async t=>{
  const {projectWorkspace}=await import('../../extension/lib/overview_projection.js');
  const {installObservability}=await import('../src/observability.js');
  const dom=new JSDOM('<aside><nav class="desktop-navigation"></nav></aside>',{url:'https://example.test/',pretendToBeVisual:true});
  dom.window.HTMLDialogElement.prototype.showModal??=function(){this.open=true;};
  const old={};
  for(const key of ['window','document','location','pfDesktop']){old[key]=global[key];global[key]=dom.window[key];}
  t.after(()=>{
    window.dispatchEvent(new window.Event('pagehide'));
    for(const key of Object.keys(old))global[key]=old[key];
    dom.window.close();
  });
  const info={id:'p',name:'Test',ready:true};
  const data={
    pokefleet_groups_v1:[{id:'default',name:'普通轮换',slots:39},{id:'team',name:'独立',slots:1}],
    pokefleet_fleet:{id:'abc',state:'running',phase:'soak',poolTotal:140,cursor:5},
    pokefleet_validation_context_v1:{at:Date.now(),error:'账号读取失败，请进入空间刷新后重新核对'}
  };
  const legacy=projectWorkspace({...data,pokefleet_groups_v1:data.pokefleet_groups_v1.slice(1)},info);
  assert.equal(legacy.groups[0].id,'default');
  assert.match(legacy.groups[0].name,/旧任务/);
  const projection=projectWorkspace(data,info);
  assert.deepEqual(projection.groups.map(g=>g.id),['default','team']);
  global.pfDesktop={call:async key=>key==='desktop.status'?{profile:info.id}:{spaces:[projection],at:Date.now()}};
  installObservability(document.querySelector('aside'),'settings');
  document.querySelector('#desktop-overview').click();
  await new Promise(resolve=>setImmediate(resolve));
  const stat=scope=>document.querySelector('[data-scope="'+scope+'"]');
  assert.equal(stat('running').firstChild.textContent,'1');
  assert.equal(stat('issues').firstChild.textContent,'1');
  for(let i=0;i<8;i++)stat('issues').click();
  assert.equal(document.querySelectorAll('.overview-group').length,2);
  assert.match(document.querySelector('.overview-content').textContent,/账号读取失败，请进入空间刷新/);
});

test('bundle review cancels untouched imports and submits only after explicit confirmation',async t=>{
  const {reviewBundle,highlightJsonError}=await import('../../extension/ui/preset_import.js');
  const dom=new JSDOM('<textarea id="field"></textarea>');
  const oldDocument=global.document;
  global.document=dom.window.document;
  t.after(()=>{global.document=oldDocument;dom.window.close();});
  dom.window.HTMLDialogElement.prototype.showModal??=function(){this.open=true;};
  dom.window.HTMLDialogElement.prototype.close??=function(){this.open=false;};
  const field=document.querySelector('#field');
  field.value='\n\n{\n"v": bad\n}';
  assert.throws(()=>JSON.parse(field.value),error=>{
    assert.match(highlightJsonError(field,error),/第 4 行/);
    assert.equal(field.selectionStart,field.value.indexOf('b'));
    return true;
  });
  field.value='{}';
  const sent=[];
  const send=async m=>{
    sent.push(m);
    return m.cmd==='previewPresetBundle'
      ? {ok:true,data:{changes:[{name:'route',taskType:'routing',state:'changed',duplicate:true}],skipped:['bad'],fingerprint:'before'}}
      : {ok:true,data:{imported:1}};
  };
  const run=async button=>{
    const review=reviewBundle({send,field,json:field.value});
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(document.querySelector('#bundle-review').textContent,/变更 1.*同名 1/);
    document.querySelector('#bundle-review [data-'+button+']').click();
    return review;
  };
  assert.equal(await run('cancel'),null);
  assert.deepEqual(sent.map(m=>m.cmd),['previewPresetBundle']);
  assert.deepEqual(await run('apply'),{imported:1});
  assert.deepEqual(sent.at(-1),{cmd:'importBundle',json:'{}',fingerprint:'before'});
});
