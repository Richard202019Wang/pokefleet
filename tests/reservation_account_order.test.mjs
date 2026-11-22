import test from 'node:test';
import assert from 'node:assert/strict';
import {Reservations, RESERVATION_KEY} from '../extension/lib/reservations.js';
import {freezeReservationAccounts, prepareReservationAccounts} from '../extension/lib/reservation_accounts.js';
import * as fleet from '../extension/lib/fleet.js';

const credentials = [
  {id:22,label:'B'}, {id:19,label:'A'}, {id:11,label:'B'}, {id:30,label:'C'}
];
const freeze = cfg => freezeReservationAccounts(cfg, credentials, new Set([30]));
const config = {inventoryOnly:true, tether:false, poolIds:[], accountOrder:'reverse'};

test('one snapshot covers all pages, ranges, duplicate labels and named lists', () => {
  const snap = freeze({symbiosis:{enabled:true,pages:[
    {cfg:config}, {cfg:{poolIds:[22,19]}},
    {cfg:{poolIds:[11], accountSelection:{text:'B'}}}
  ]}});
  assert.deepEqual(snap.symbiosis.pages.map(p=>p.cfg.poolIds), [[19,11,22],[22,19],[11]]);
  assert.deepEqual(snap.reservationOrdinals,{19:1,11:2,22:3});
  assert.equal(snap.symbiosis.pages[2].cfg.accountSelection,undefined);
  assert.deepEqual(config.poolIds,[]);
});

test('legacy reservations preserve explicit IDs and flag an unknown historical roster', () => {
  assert.deepEqual(prepareReservationAccounts({poolIds:[22,19]}).poolIds,[22,19]);
  assert.throws(()=>prepareReservationAccounts({poolIds:[]}),/请编辑并保存预约/);
  assert.throws(()=>freeze({strictPoolIds:true,poolIds:[]}),/没有可预约/);
});

test('save, edit time, restart scheduler and launch fleet after add, delete and rename', async () => {
  const data={};
  const local={get:async keys=>Object.fromEntries([].concat(keys).map(k=>[k,structuredClone(data[k])])),
    set:async rows=>Object.assign(data,structuredClone(rows)), remove:async()=>{}};
  globalThis.chrome={storage:{local},alarms:{get:async()=>null,create:async()=>{},clear:async()=>{}},
    runtime:{sendMessage:async()=>{}}};
  let live=credentials;
  const api={listCredentials:async()=>live,sessionStatus:async()=>({max_sessions:54,sessions:[]})};
  fleet.initFleet({api,restoreToken:async()=>{},log:async()=>{},emit:()=>{},
    acquireOperation:async()=>{},startHeartbeat:()=>null,stopHeartbeat:()=>{}});
  const io={storage:local,scheme:async()=>({id:'s',name:'s',snapshot:{_resolvedCfg:config}}),
    fleets:async()=>[],jobsBusy:async()=>false,freezeAccounts:cfg=>freezeReservationAccounts(cfg,live,new Set([30])),
    start:cfg=>fleet.startFleet(cfg)};
  const scheduler=new Reservations(io);
  await scheduler.save({id:'r',schemeId:'s',mode:'time',at:100});
  live=[{id:99,label:'0'},{id:22,label:'Z'},{id:30,label:'C'},{id:19,label:'Y'}];
  await scheduler.save({id:'r',schemeId:'s',mode:'time',at:101});
  await new Reservations(io).tick();
  assert.equal(data[RESERVATION_KEY].items[0].status,'running',data[RESERVATION_KEY].items[0].message);
  const f=await fleet.getRawFleet();
  assert.deepEqual(f.cfg.poolIds,[22,19]);
  assert.equal(f.accountRefs[22].index,3);
  assert.equal(f.accountRefs[19].index,1);
});
