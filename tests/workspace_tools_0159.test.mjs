import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from '../desktop/node_modules/jsdom/lib/api.js';
import {importPoints,replaceWaypoints} from '../extension/popup/waypoints.js';
import {compilePicker} from '../extension/inventory/cultivation-picker.js';
import {restorePreview} from '../extension/lib/restore_preview.js';
import {nameIssue} from '../extension/lib/daily_name_reader.js';
import {matchDailyFriends} from '../extension/lib/daily_interaction.js';
import {validCids} from '../extension/ui/cid-lists.js';
test('GPX waypoint, track, route, text and JSON keep order and coordinates',()=>{
 const dom=new JSDOM();globalThis.DOMParser=dom.window.DOMParser;
 try{for(const tag of ['wpt','rtept','trkpt']){
  const xml='<gpx xmlns="http://www.topografix.com/GPX/1/1"><'+tag+' lat="-1.25" lon="0"><name>A &amp; B</name></'+tag+'><'+tag+' lat="0" lon="179"/></gpx>';
  const {rows}=importPoints(xml);
  assert.deepEqual(rows,[{lat:-1.25,lon:0,name:'A & B'},{lat:0,lon:179,name:''}]);
  const original={waypoints:[],walk_speed:7,route_settings:{loop:true}};
  const output=JSON.parse(replaceWaypoints(JSON.stringify(original),rows));
  assert.deepEqual(output,{...original,waypoints:[{lat:-1.25,lon:0},{lat:0,lon:179}]});
 }
 for(const input of ['lat,lon\n-1.25，0\n0\t179','-1.25 0; 0,179',JSON.stringify([[-1.25,0],[0,179]])])assert.equal(importPoints(input).rows.length,2);
 for(const input of ['88,181','-1.25X,0','<gpx><wpt lat="2"/></gpx>','<gpx><wpt></gpx>','[]','<x/>'])assert.throws(()=>importPoints(input));
 assert.throws(()=>replaceWaypoints('bad json',importPoints('1,2\n3,4').rows));
 }finally{dom.window.close();delete globalThis.DOMParser;}
});
test('a background rule scores only its exact numbered variants, without double counting other categories',()=>{
 const group={name:'背景',min:1,card:true,form:'',shiny:true,pool:'any'};
 const rule={mode:'include',ids:[484],variants:['484/id:12']};
 const score=compilePicker([{...group,speciesFilter:rule},group],new Map());
 const trait=[484,'normal',1,1,0,6,[['12',2],['13',3],[null,1]]];
 const row=score([trait],true);
 assert.deepEqual(row.categorySpecies.map(r=>r.get(484)),[2,6]);
 assert.deepEqual([...row.categoryBackgrounds[0].get(484)],[['id:12',2]]);
 assert.equal(row.quantity,6);
 assert.equal(score([[484,'normal',1,1,0,1]],true).satisfied[0],false);
});
test('restore preview counts items-only updates and invalid backups without modifying input',()=>{
 const prior=[{credentialId:'1',capturedAt:5,itemsUpdatedAt:7}];
 const plan=restorePreview(prior),s=(id,capturedAt,itemsUpdatedAt)=>({pokemon:[],account:{credentialId:id,capturedAt,itemsUpdatedAt}});
 plan.inspect(s('1',5,8));plan.inspect(s('1',4,6));plan.inspect(s('2',4,4));
 assert.deepEqual(plan.counts,{added:1,updated:1,skipped:1});
 assert.equal(prior[0].itemsUpdatedAt,7);assert.throws(()=>plan.inspect({}));
});
test('manual choice applies only to the current friend and exact candidate identity',()=>{
 const list=[{id:1,auth_username:'a',playerName:'bird'},{id:2,auth_username:'b',playerName:'bird'}],friend={playerId:'abc',codename:'bird'};
 const binding={abc:{cid:2,codename:'bird',username:'b'}};
 assert.equal(matchDailyFriends([friend],list,{bindings:binding})[0].cid,2);
 assert.equal(matchDailyFriends([{...friend,playerId:'other'}],list,{bindings:binding})[0].match,'ambiguous');
 assert.equal(matchDailyFriends([friend],[list[0],{...list[1],auth_username:'changed'}],{bindings:binding})[0].match,'ambiguous');
 assert.equal(matchDailyFriends([friend],list,{bindings:binding,protectedIds:[2]})[0].excluded,true);
 assert.equal(nameIssue({state:'failed',message:'读取超时'}),'timeout');
 assert.equal(nameIssue({state:'failed',message:'接口未返回有效游戏名字'}),'missing');
 assert.deepEqual(validCids(['1',1,2]),[1,2]);assert.throws(()=>validCids([]));
});
