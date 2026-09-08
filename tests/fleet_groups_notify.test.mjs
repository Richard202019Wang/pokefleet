import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../extension/lib/notify.js';
const data = { pokefleet_discord: { enabled: true, webhookUrl: 'https://discord.com/api/webhooks/test/not-a-secret', onState: true } };
const requests = [];
globalThis.chrome = { storage: { local: {
  get: async key => ({ [key]: data[key] }), set: async values => Object.assign(data, values), remove: async keys => { for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]; },
} } };
globalThis.fetch = async (url, options) => { const record = { url, method: options.method, body: JSON.parse(options.body) }; requests.push(record); return new Response(JSON.stringify({ id: String(requests.length) }), { status: 200 }); };
const pause = ms => new Promise(r => setTimeout(r, ms));
const state = { state: 'waiting', phase: 'soak', batchNo: 1, batch: { size: 2, activatedCount: 2 }, loop: 1, loops: 1, stats: {}, poolTotal: 10, cursor: 2 };
await test('groups sharing a webhook retain independent cards and use their current names', async () => {
  let name = '第一车'; const a = createNotifier({ suffix: '_a', scope: () => name }), b = createNotifier({ suffix: '_b', scope: '第二车' });
  await Promise.all([a.pushState({ ...state, id: 'a' }), b.pushState({ ...state, id: 'b' })]);
  for (let i = 0; i < 30 && !data.pokefleet_discord_card_b; i++) await pause(50);
  assert.notEqual(data.pokefleet_discord_card_a, data.pokefleet_discord_card_b);
  const aId = data.pokefleet_discord_card_a, bId = data.pokefleet_discord_card_b;
  name = '改名后的第一车'; await a.pushState({ ...state, id: 'a', batchNo: 2 });
  for (let i = 0; i < 30 && !requests.some(r => r.method === 'PATCH'); i++) await pause(50);
  const patch = requests.find(r => r.method === 'PATCH'); assert.ok(patch.url.endsWith('/messages/' + aId));
  assert.ok(patch.body.embeds[0].title.includes(name)); assert.equal(data.pokefleet_discord_card_b, bId);
  await a.resetCard(); assert.equal(data.pokefleet_discord_card_b, bId);
});
