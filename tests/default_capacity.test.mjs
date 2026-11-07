import assert from 'node:assert/strict';
import {refreshDefaultBudget} from '../extension/lib/fleet_groups.js';
const normal={id:'default',name:'普通轮换',slots:32},catalog=[normal];
refreshDefaultBudget(catalog,35,1);assert.equal(normal.slots,34);
refreshDefaultBudget(catalog,35,3);assert.equal(normal.slots,32);
catalog.push({id:'independent',slots:1});refreshDefaultBudget(catalog,35,1);assert.equal(normal.slots,33);
refreshDefaultBudget(catalog,40,1);assert.equal(normal.slots,38);
normal.autoRemaining=false;normal.slots=20;refreshDefaultBudget(catalog,35,1);assert.equal(normal.slots,20);
console.log('35 slots: reserve 3→1 yields 32→34; independent slot yields 33; explicit manual allocation preserved');
