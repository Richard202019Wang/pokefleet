import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountActivity } from '../extension/lib/account_activity.js';

test('single account run projection uses exact CID across groups, has bounded results and hides secrets', async () => {
  const report = {
    runId: 'first',
    group: '普通轮换',
    endedAt: 1234,
    rows: [
      { cid: 56, outcome: 'failed', reason: 'token=LEAK' },
      { cid: 560, outcome: 'done', reason: 'other' },
    ],
  };
  const second = { runId: 'second', group: '独立小号', startedAt: 4444, rows: [{ cid: '56', outcome: 'active' }] };
  const groups = {
    ready: Promise.resolve(),
    instances: new Map([
      ['default', { getRunReports: async () => ({ current: report, history: [report] }) }],
      ['independent', { getRunReports: async () => ({ current: second }) }],
    ]),
  };
  const result = await accountActivity({ cid: 56, view: 'runs' }, { groups });
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].title, '独立小号');
  assert.equal(result.rows[1].state, '执行失败');
  assert.doesNotMatch(JSON.stringify(result), /LEAK|other/);
  report.rows = Array.from({ length: 550 }, (_, i) => ({ cid: 56, outcome: 'done', at: i }));
  const bounded = await accountActivity({ cid: 56, view: 'runs' }, { groups });
  assert.equal(bounded.rows.length, 500);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.rows[1].at, 549);
  for (const cid of [null, '56', -1, 0, 1.5])
    await assert.rejects(accountActivity({ cid, view: 'runs' }, { groups }), /账号编号/);
  await assert.rejects(accountActivity({ cid: 56, view: 'start' }, { groups }), /记录类型/);
});

test('interaction history uses verified CID only, distinguishes receiver, sender, unconfirmed and archived data', async () => {
  const daily = {
    lists: async () => [
      {
        name: '测试',
        mains: [
          {
            cid: 8,
            label: '大号8',
            status: 'ready',
            capturedAt: 100,
            rows: [
              { cid: 56, match: 'matched', interaction: 'done', codename: 'ok' },
              { cid: 56, match: 'matched', absent: true, interaction: 'done' },
              { cid: 56, match: 'ambiguous', interaction: 'pending' },
              { cid: 560, match: 'matched', interaction: 'pending' },
            ],
          },
        ],
      },
    ],
    gifts: {
      history: async () => [
        {
          senderId: 1,
          senderLogin: '大号1',
          startedAt: 250,
          rows: [
            { mainId: 56, mainName: '小号56', confirmedOpen: true, dayDone: false },
            { mainId: 560, mainName: '小号560', dayDone: true },
          ],
        },
      ],
      status: async () => ({
        updatedAt: 95,
        rows: [{ mainId: 9, mainName: '大号9', smallId: 56, open: '未处理' }],
      }),
    },
  };
  const read = async (cid) => (await accountActivity({ cid, view: 'interactions' }, { daily })).rows;
  const rows = await read(56);
  assert.equal(rows.length, 4);
  assert.match(rows[0].title, /送礼大号 · 大号1/);
  assert.deepEqual(
    rows.map((r) => r.state),
    ['已开礼', '已互动', '待确认', '查看回执'],
  );
  assert.match(rows.at(-1).title, /大号9/);
  const sender = await read(1);
  assert.match(sender[0].title, /收礼小号 · 小号56/);
  assert.equal(sender[1].state, '已互动');
  assert.deepEqual(await read(99), []);
});
