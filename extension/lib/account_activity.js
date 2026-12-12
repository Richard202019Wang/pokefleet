// Project one account in the current LPM's stored records. Do not copy whole
// reports, player IDs, journal entries or task configs into renderer messages.
import { outcomeLabels, safeText } from './run_insights.js';
import { giftLabels } from './daily_target_gifts.js';

const same = (value, cid) => String(value) === String(cid);
const label = (value, fallback) => safeText(value || fallback || '未记录').slice(0, 140);

function latest(rows, truncated = false) {
  rows.sort((a, b) => (b.at || 0) - (a.at || 0));
  return { rows: rows.slice(0, 500), truncated: truncated || rows.length > 500 };
}

async function runs(cid, groups) {
  const rows = [];
  let truncated = false;
  await groups.ready;
  for (const fleet of [...groups.instances.values()]) {
    const { current, history = [] } = await fleet.getRunReports();
    const seen = new Set();
    for (const report of [current, ...history]) {
      if (!report || (report.runId && seen.has(report.runId))) continue;
      if (report.runId) seen.add(report.runId);
      truncated ||= !!report.truncated;
      for (const row of report.rows || []) {
        if (!same(row.cid, cid)) continue;
        const detail = [row.pageName, row.loop && '第 ' + row.loop + ' 轮', row.reason];
        rows.push({
          at: row.at ?? report.endedAt ?? report.startedAt,
          title: label(report.group, '默认组'),
          state: outcomeLabels[row.outcome] || '待确认',
          detail: safeText(detail.filter(Boolean).join(' · ')),
        });
      }
    }
  }
  return latest(rows, truncated);
}

async function interactions(cid, daily) {
  const rows = [];
  const [lists, gifts, live] = await Promise.all([daily.lists(), daily.gifts.history(), daily.gifts.status()]);
  for (const list of lists) {
    for (const main of list.mains || []) {
      const self = same(main.cid, cid);
      for (const friend of main.rows || []) {
        if (!self && (!same(friend.cid, cid) || friend.match !== 'matched')) continue;
        const confirmed = main.status === 'ready' && !friend.absent;
        const state =
          confirmed && friend.interaction === 'done'
            ? '已互动'
            : confirmed && friend.interaction === 'pending'
              ? '未互动'
              : '待确认';
        rows.push({
          at: main.capturedAt || list.updatedAt,
          title: self ? '好友 · ' + label(friend.codename) : '大号 · ' + label(main.playerName, main.label),
          state,
          detail: '好友检查 · ' + label(list.name, '每日互动'),
        });
      }
    }
  }
  // In small-open-from-main, mainId historically denotes the *receiver*.
  for (const gift of gifts) {
    const sender = same(gift.senderId, cid);
    for (const row of gift.rows || []) {
      if (!sender && !same(row.mainId, cid)) continue;
      rows.push({
        at: gift.startedAt,
        title: sender
          ? '收礼小号 · ' + label(row.mainName, row.mainUsername)
          : '送礼大号 · ' + label(gift.senderLogin),
        state:
          row.dayDone === true ? '已互动' : row.confirmedOpen ? '已开礼' : giftLabels[row.giftOutcome] || '待确认',
        detail: safeText(row.message || row.open || '小号开大号礼物'),
      });
    }
  }
  if (live && !live.interactionFirst) {
    for (const row of live.rows || []) {
      const targeted = live.scope === 'small-open-from-main';
      const acting = same(row.mainId, cid);
      if (!acting && !same(targeted ? live.senderId : row.smallId, cid)) continue;
      rows.push({
        at: live.updatedAt || live.startedAt,
        title: (targeted ? '小号开礼 · ' : '大号补开送礼 · ') + label(acting ? row.gameName : row.mainName),
        state: row.dayDone === true ? '已互动' : giftLabels[row.giftOutcome] || '查看回执',
        detail: safeText([row.open, row.send, row.message].filter(Boolean).join(' · ')),
      });
    }
  }
  return latest(rows);
}

export async function accountActivity({ cid, view }, { groups, daily }) {
  if (!Number.isSafeInteger(cid) || cid < 1) throw Error('账号编号无效');
  if (view === 'runs') return runs(cid, groups);
  if (view === 'interactions') return interactions(cid, daily);
  throw Error('无效的账号记录类型');
}
