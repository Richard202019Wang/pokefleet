/**
 * Token 桥接：把站点登录后写在 localStorage 的 JWT 同步给 service worker。
 *
 * 扩展自身不做登录 UI 的鉴权存储——用户在站点正常登录，我们复用同一个 token，
 * 这样不会出现"扩展登录态"和"页面登录态"两份互相打架的状态。
 */

const TOKEN_KEY = 'lpm_token';
const USER_KEY = 'lpm_user';
const POLL_MS = 5000;

let lastToken = null;
let pollTimer = null;

function readUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
}

/** 扩展被更新/重载后，本页残留的 content script 调用 chrome.runtime.* 会同步抛
 *  "Extension context invalidated"。此时桥接已永久失效，停掉轮询，别每 5 秒刷一次 console。 */
function contextInvalidated() {
  if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
}

function sync(force = false) {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!force && token === lastToken) return;

  // 关键：只有在**发送成功后**才推进 lastToken。若在此之前就更新，一旦这次发送
  // 失败（SW 正在重启），下一轮 poll 会因 token===lastToken 判定"无变化"而永不补发。
  let p;
  try {
    p = chrome.runtime.sendMessage({ cmd: 'syncToken', token, user: readUser() });
  } catch {
    contextInvalidated();
    return;
  }
  Promise.resolve(p)
    .then(() => { lastToken = token; })
    .catch(() => { /* SW 正在重启：lastToken 不动，下一轮 poll 自动重试 */ });
}

sync(true);

// localStorage 的 storage 事件只在**其它**标签页触发，本页登录/登出收不到，
// 所以这里用轮询兜底；间隔足够长，开销可忽略。
pollTimer = setInterval(sync, POLL_MS);
window.addEventListener('storage', (e) => {
  if (e.key === TOKEN_KEY || e.key === USER_KEY) sync(true);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.cmd === 'pullToken') {
    sendResponse({ token: localStorage.getItem(TOKEN_KEY), user: readUser() });
    return true;
  }
  // 后台使用本机保险箱重新登录成功后，把新 Token 同步回站点页。
  // 这样页面下次刷新也会保持登录；不会写入密码，只有站点本来就保存的 JWT/用户资料。
  if (msg?.cmd === 'applyToken' && msg.token) {
    localStorage.setItem(TOKEN_KEY, String(msg.token));
    if (msg.user) localStorage.setItem(USER_KEY, JSON.stringify(msg.user));
    lastToken = String(msg.token);
    sendResponse({ applied: true });
    return true;
  }
  return false;
});
