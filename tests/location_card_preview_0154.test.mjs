import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const catalog = file => new URL('../extension/inventory/catalogs/' + file + '.json', import.meta.url);
const json = async url => JSON.parse(await readFile(url, 'utf8'));
const upstream = 'https://raw.githubusercontent.com/WatWowMap/wwm-uicons/main/background/';
let fresh = 0;

async function setup(t, remote = () => [], failLocal = () => false) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    assert.equal(typeof url, 'string');
    if (url.startsWith('file:')) {
      url = new URL(url);
      assert.ok(['background.json', 'location-card-names.json'].includes(url.pathname.split('/').pop()));
      if (failLocal(url)) throw Error('local catalog unavailable');
      return { ok: true, json: () => json(url) };
    }
    assert.equal(url, upstream + 'index.json');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return { ok: true, json: remote };
  });
  const { resolveCardPreview } = await import('../extension/inventory/location-card-preview.js?fresh=' + ++fresh);
  return { resolveCardPreview, calls };
}

test('lazy lookup of a canonical observed ID only reads two small bundled catalogs once', async t => {
  const { resolveCardPreview, calls } = await setup(t);
  assert.equal(calls.length, 0);
  for (const value of [0, -1, 2.4, true, ['1'], {}, undefined, null, '', '01', '1.0', '../1', '2.png', '99999999999999999999']) {
    assert.deepEqual(await resolveCardPreview(value), { urls: [] });
  }
  assert.equal(calls.length, 0);
  const [vegas, unnamed, ambiguous] = await Promise.all(['1', 224, 24].map(resolveCardPreview));
  assert.equal(vegas.name, 'Las Vegas');
  assert.deepEqual(vegas.urls, [upstream + '1.png', 'https://icons.pogomap.fr/wwm-uicons/background/1.png']);
  assert.equal(unnamed.name, undefined);
  assert.equal(unnamed.urls[0], upstream + '224.png');
  assert.equal(ambiguous.name, undefined);
  assert.equal(calls.length, 2);
});

test('absent local IDs share one public index request and only exact indexed filenames resolve', async t => {
  const { resolveCardPreview, calls } = await setup(t, () => ['7777.png', '8888.png?range', 'X/8888.png', '9999.png.exe']);
  const [found, wrongFolder, wrongExtension] = await Promise.all([7777, 8888, 9999].map(resolveCardPreview));
  assert.equal(found.name, undefined);
  assert.equal(found.urls[0], upstream + '7777.png');
  assert.deepEqual(wrongFolder, { urls: [] });
  assert.deepEqual(wrongExtension, { urls: [] });
  assert.deepEqual(await resolveCardPreview(8888), { urls: [] });
  assert.equal(calls.filter(call => call.url.startsWith('https:')).length, 1);
});

test('absent images or failed catalogs degrade independently and failed index refresh is throttled', async t => {
  const { resolveCardPreview, calls } = await setup(t, () => { throw Error('offline'); },
    url => url.pathname.endsWith('location-card-names.json'));
  assert.equal((await resolveCardPreview(1)).urls[0], upstream + '1.png');
  assert.deepEqual(await resolveCardPreview(8888), { urls: [], unavailable: true });
  assert.deepEqual(await resolveCardPreview(8889), { urls: [], unavailable: true });
  assert.equal(calls.filter(call => call.url.startsWith('https:')).length, 1);
});

test('bundled display names match only unambiguous game IDs with independently reviewed evidence', async () => {
  const [source, proof, notes, actual] = await Promise.all(['variants-source', 'background-mapping',
    'background-mapping-notes', 'location-card-names'].map(name => json(catalog(name))));
  const byFile = new Map();
  for (const [file, match] of Object.entries(proof.verified)) {
    if (match.gameHash === proof.game[match.id]?.sha256 && match.catalogHash === proof.catalog[file]?.sha256) {
      byFile.set(file, match.id);
    }
  }
  for (const entry of notes.verifiedAdditions) byFile.set(entry.file, entry.locationCardId);
  const labels = new Map();
  for (const species of source.backgrounds) {
    for (const { background } of species.pokemon_backgrounds ?? []) {
      const id = byFile.get(background?.bg_link);
      if (!id || !background?.name) continue;
      if (!labels.has(id)) labels.set(id, new Set());
      labels.get(id).add(background.name);
    }
  }
  const expected = Object.fromEntries([...labels].filter(([, names]) => names.size === 1)
    .map(([id, names]) => [id, [...names][0]]));
  assert.deepEqual(actual, expected);
});
