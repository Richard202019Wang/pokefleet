import { CODENAME_RE } from './api.js';

const ready = player => typeof player?.name === 'string' && player.name.trim() && [1,2,3].includes(player.team);
const randomName = () => 'PF' + crypto.randomUUID().replaceAll('-', '').slice(0,11);

// One persisted initialization operation per slot. An uncertain POST is read
// back before any further mutation; it is never replayed on a lost response.
export async function initializeRefillAccount(job, cfg, io, save) {
  const player = await io.getPlayer(job.cid);
  if (!player || player.success === false || ![0,1,2,3].includes(player.team))
    throw Error('初始化档案不完整，尚未确认选队状态');
  if (ready(player)) {
    job.onboardDone = true;
    job.stage = 'dispatch'; job.dispatchAt = io.now(); job.nextAt = io.now();
    job.reason = job.onboard?.intent ? '初始化已读回确认，准备启动战斗' : '账号已初始化，准备启动战斗';
    await save();
    return;
  }
  const state = job.onboard ??= { attempts:0 };
  if (state.intent && !state.nameRejected) {
    job.reason = '初始化请求已提交，等待档案确认；不重复提交';
    job.nextAt = io.now() + 3000;
    return;
  }
  if (state.nameRejected && (state.attempts >= 3 || !cfg.onboardNickname?.includes('{rand}')))
    throw Error('初始化取名未成功，请检查名字模板；未启动战斗');
  const ref = io.reference?.(job.cid) ?? {};
  const team = [1,2,3].includes(player.team) ? player.team
    : state.intent?.team ?? (cfg.onboardTeam || 1 + Math.floor(Math.random()*3));
  const nickname = player.name ? '' : String(cfg.onboardNickname ?? '')
    .replaceAll('{rand}', randomName()).replaceAll('{label}', String(ref.label ?? ''))
    .replaceAll('{user}', String(ref.username ?? ref.auth_username ?? ''))
    .replaceAll('{n}', String(cfg.poolIds.indexOf(job.cid)+1)).replace(/[^A-Za-z0-9]/g, '');
  if (!player.name && !CODENAME_RE.test(nickname))
    throw Error('初始化需要有效训练师名：请设置 {rand} 或 4–15 位字母数字模板');
  state.attempts++; state.nameRejected = false;
  state.intent = { team, nickname, at:io.now() };
  job.reason = '正在初始化：选队／取名'; job.nextAt = io.now()+3000;
  await save();
  await io.assertActive();
  const result = await io.onboard(job.cid,team,nickname);
  if (result?.success === false) throw Error('LPM 未接受初始化请求');
  state.nameRejected = !!nickname && result?.codename_set === false;
  job.reason = state.nameRejected ? '训练师名未被接受，下次检查档案后重试' : '初始化请求已返回，等待档案读回确认';
  await save();
}
