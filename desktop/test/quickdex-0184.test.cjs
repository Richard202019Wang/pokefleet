const { test } = require('node:test');
const assert = require('node:assert/strict');
const source = require('../../extension/inventory/catalogs/collection.json');
const training = require('../../extension/inventory/catalogs/training.json');
const extra = require('../src/quickdex-index.json');
const model = import('../src/quickdex-model.js');
const db = model.then((m) => m.createDex(source, training, extra));

test('offline dex resolves all 1025 species from number and both Chinese names and English', async () => {
  const dex = await db;
  assert.equal(dex.byId.size, 1025);
  for (let n = 1; n <= 1025; n++) {
    const mon = dex.byId.get(n);
    assert.equal(mon.id, n);
    for (const value of [String(n), '#' + String(n).padStart(4, '0'), mon.zh, mon.trad, mon.en]) {
      const matches = dex.search(value, true);
      assert.deepEqual(
        matches.map((d) => d.id),
        [n],
        value,
      );
    }
    assert.ok(mon.types.length > 0);
    assert.ok(mon.aliases.length > 0);
  }
});
test('pinyin, search fragments and traditional aliases stay distinct from exact numeric inputs', async () => {
  const dex = await db;
  for (const [q, id] of [
    ['超夢', 150],
    ['MEW', 151],
    ['皮卡', 25],
    ['PikA', 25],
    ['pkq', 25],
    ['chaomeng', 150],
    ['cxry', 849],
    ['颤弦蝾螈', 849],
    ['顫弦蠑螈', 849],
    ['Mimikyu', 778],
    ['谜拟Q', 778],
    ['毒电婴', 848],
    ['厄诡椪', 1017],
    ['厄鬼椪', 1017],
    ['Nidoran♀', 29],
    ['Nidoran♂', 32],
    ['Type: Null', 772],
    ['＃０８４９', 849],
  ]) {
    assert.equal(dex.search(q)[0].id, id, q);
  }
  assert.deepEqual(
    dex.search('56').map((m) => m.id),
    [56],
  );
  for (const bad of ['-25', '1.5', '#0', '1026', '0', '25xxx']) assert.equal(dex.search(bad).length, 0);
  assert.deepEqual(
    dex.byId.get(849).forms.map((f) => f.id),
    [2463, 2464],
  );
  assert.deepEqual(dex.byId.get(849).parents, [848]);
  assert.deepEqual(dex.byId.get(133).children, [134, 135, 136, 196, 197, 470, 471, 700]);
  assert.deepEqual(dex.byId.get(52).forms.find((f) => f.id === 2335).children, [863]);
  assert.deepEqual(dex.byId.get(52).forms.find((f) => f.id === 63).children, [53]);
  assert.deepEqual(dex.byId.get(888).types, ['妖精']);
  assert.ok(
    dex.byId
      .get(888)
      .forms.find((f) => f.id === 2576)
      .types.includes('钢'),
  );
});
test('bulk lookup preserves the order, duplicates and invalid entries, recent list stays bounded', async () => {
  const { batchMatches, splitInput, addRecent } = await model;
  const matches = batchMatches(splitInput('超梦,Rayquaza\n#0849\t1017、超夢，no-such-name'), await db);
  assert.deepEqual(
    matches.map((r) => r.mon?.id),
    [150, 384, 849, 1017, 150, undefined],
  );
  assert.equal(matches.at(-1).error, '未匹配');
  const recent = Array.from({ length: 13 }, (_, i) => i + 1).reduce(addRecent, []);
  assert.deepEqual(addRecent(recent, 10), [10, 13, 12, 11, 9, 8, 7, 6, 5, 4]);
});

test('adding from the dex preserves existing draft targets, refuses duplicate or stale edits and spends nothing', async (t) => {
  const { trainingPage } = await import('../../tests/training_sheet_ui_fixture.mjs');
  const h = await trainingPage(t),
    key = 'pokefleet_training_sheet_v1';
  const draft = async () => (await chrome.storage.local.get(key))[key];
  await h.choose();
  h.paste('25,1,100');
  const req = { id: 849, form: 2464, shiny: true };
  await h.ui.addFromDex(req);
  const initial = await draft();
  assert.deepEqual(
    initial.targets.map((r) => r.id),
    [25, 849],
  );
  assert.equal(initial.targets[0].regular, '100');
  assert.equal(initial.targets[1].form, 2464);
  assert.equal(initial.targets[1].selection.shinyOnly, true);
  await assert.rejects(h.ui.addFromDex(req), /已有相同目标/);
  await assert.rejects(h.ui.addFromDex({ ...req, form: 123456 }), /暂未收录/);
  assert.deepEqual(await draft(), initial);
  const modified = structuredClone(initial);
  modified.targets[0].regular = '50';
  await chrome.storage.local.set({ [key]: modified });
  await assert.rejects(h.ui.addFromDex({ id: 150, form: null, shiny: false }), /另一个窗口/);
  assert.deepEqual(await draft(), modified);
  assert.equal(h.requests.length, 0);
  h.assertNoReads();
});

test('automatic training modes require explicit confirmation before accepting a target', async (t) => {
  const { trainingPage } = await import('../../tests/training_sheet_ui_fixture.mjs');
  const h = await trainingPage(t);
  h.paste('25,1,100');
  h.mode('autoEvolve');
  const req = { id: 150, form: null, shiny: false };
  await h.ui.addFromDex(req);
  assert.equal(h.dialog.open, true);
  h.button('取消', h.dialog).click();
  assert.equal(document.querySelector('[name=trainingWorkMode]').value, 'autoEvolve');
  await h.ui.addFromDex(req);
  h.button('切换并添加', h.dialog).click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(h.dialog.open, false);
  const { pokefleet_training_sheet_v1: settings } = await chrome.storage.local.get(
    'pokefleet_training_sheet_v1',
  );
  assert.equal(settings.mode, 'manual');
  assert.deepEqual(
    settings.targets.map((r) => r.id),
    [25, 150],
  );
  assert.equal(h.requests.length, 0);
  h.assertNoReads();
});
