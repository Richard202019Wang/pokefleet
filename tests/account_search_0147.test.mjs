import test from 'node:test';
import assert from 'node:assert/strict';
import {accountSearchKey,withDirectoryNames} from '../extension/lib/account_search.js';
import {lookupRotationAccounts,matchAccountNames} from '../extension/lib/account_selection.js';
import {matchesPokemon} from '../extension/lib/inventory_normalize.js';

const credentials=Array.from({length:634},(_,i)=>({id:i+1001,label:'互动'+(i+1),auth_username:'Player'+(i+1)}));
test('Chinese labels, partial queries, full-width digits and existing lookup syntax',()=>{
  for(const [query,count] of [['互动',634],['互动1',1],['互动63',1],[' 互动６３４ ',1],['互动\u200b634',1],['ｃｉｄ：１６３４',1],['＃１',1],['player634',1],['互动635',0]])
    assert.equal(lookupRotationAccounts(credentials,query).length,count,query);
  assert.equal(lookupRotationAccounts(credentials,'互动６３４')[0].id,1634);
  assert.equal(lookupRotationAccounts(credentials,'互动63')[0].id,1063);
  assert.equal(accountSearchKey('互动６３４'),accountSearchKey('互动634'));
  assert.equal(matchAccountNames({text:'互动６３４',credentials}).ids.length,0);
});
test('a renamed account can be found from an old snapshot without changing its inventory',()=>{
  const original={credentialId:'1634',label:'旧名称',gameAccount:'old',capturedAt:123};
  const [display]=withDirectoryNames([original],credentials);
  assert.equal(display.label,'互动634');
  assert.equal(display.capturedAt,123);
  assert.equal(original.label,'旧名称');
  assert.equal(matchesPokemon({credentialId:'1634',account:display},{query:'互动６３４'}),true);
  assert.equal(withDirectoryNames([original],[])[0],original);
});
