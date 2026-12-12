import {formRule} from './training_form.js';
/**
 * LivePokéMap REST API 客户端。
 *
 * 鉴权模型（逆向自站点 bundle，见 LPM_API_逆向文档.md）：
 *   Authorization: Bearer <JWT>          —— 用户级
 *   X-Credential-ID: <credential_id>     —— 账号级路由，决定这次操作打在哪个游戏号上
 *
 * 响应统一包在 {success, data} 里；失败是 {success:false, error:{code,message}}，
 * 注意 error 是对象而非字符串。
 */

import { indexStampRallies, stampAvailability } from './stamp_policy.js';
import {readAllCredentials} from './credential_pages.js';
import { retryAfterMs } from './import_timing.js';
import { delay } from './util.js';
import { withRequestDeadline } from './request_deadline.js';

export const BASE = 'https://play.livepokemap.com';

/** 号未上线时服务端返回的状态码；调用方据此触发 activate 后重试。 */
export const HTTP_NO_SESSION = 412;

/**
 * 单次请求的兜底超时。加号请求实测最长 121s（服务端跑 PTC OAuth），
 * 留足余量到 150s。只读请求另用 25s 上限，避免维护时一直占住轮换检查。
 */
export const DEFAULT_TIMEOUT_MS = 150_000;
export const READ_TIMEOUT_MS = 25_000;

export function assertPokemonInstance(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) || BigInt(value) > 18446744073709551615n)
    throw new Error('精灵实例 ID 缺失或不精确；请重新采集，不能使用图鉴编号代替');
}

export class ApiError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  get noSession() {
    // F19：200 + {success:false, error:{code:'NO_SESSION'}} 时状态码是 200，必须同时认 code。
    if (this.status === HTTP_NO_SESSION || this.code === 'NO_SESSION') return true;
    // 实测 createTask 对未上线的号回的是
    //   409 {code:'TASK_ERROR', message:'no active game session for credential N — activate a session first'}
    // 既不是 412 也不是 NO_SESSION。而 TASK_ERROR 这个 code 太泛（routing 缺 waypoints 也是它），
    // 不能光看 code，必须连消息一起认，否则补上线重试永远不会触发。
    return (this.code === 'SESSION_ERROR' || this.code === 'TASK_ERROR')
      && /no active game session/i.test(this.message);
  }

  /** 上游 PTC 登录服务繁忙/超时 —— 可重试，不是我们的请求有问题。 */
  get upstreamBusy() {
    return /timed out|busy|temporarily blocking/i.test(this.message);
  }

  /** 站点错误模型的限速码（api-core.js LPMAPIError.isRateLimited 同款）。按 code 判，别用 message 正则。 */
  get isRateLimited() {
    return this.code === 'RATE_LIMITED' || this.status === 429;
  }

  /** 号身上还有 automation task 在跑时服务端拒绝 deactivate（SPEC §7.5，"下号残留"的根因）。 */
  get automationActive() {
    return this.code === 'automation_active';
  }
}

export class LpmApi {
  #token = null;
  #authProbe = null;
  #failedTokens = new WeakMap();
  #requestGuard = null;
  #activeWrites = 0;
  setRequestGuard(fn) { this.#requestGuard = fn; }
  get activeWrites() { return this.#activeWrites; }
  #activityObserver = null;

  setActivityObserver(observer) { this.#activityObserver = observer; }
  #notifyActivity(event) {
    try { this.#activityObserver?.(event); } catch { /* Collection must never break API work. */ }
  }
  #authRecoverer = null;

  setToken(token) {
    this.#token = token;
  }

  getToken() {
    return this.#token;
  }

  get hasToken() {
    return Boolean(this.#token);
  }

  /**
   * 注册一次性登录态恢复器。收到 401 时 request 会先让恢复器从已打开的 LPM
   * 页面重新取得 token，再原请求重放一次。恢复器永远不接触账号密码。
   */
  setAuthRecoverer(recoverer) {
    this.#authRecoverer = typeof recoverer === 'function' ? recoverer : null;
  }

  /**
   * @param {string} path      形如 '/api/game/spin'
   * @param {object} [options]
   * @param {string} [options.method='GET']
   * @param {any}    [options.body]          非 undefined 时 JSON 序列化
   * @param {number} [options.credentialId]  写入 X-Credential-ID
   * @param {AbortSignal} [options.signal]
   */
  async request(path, options = {}) {
    if (options.backgroundRead) return this.#requestOnce(path, options);
    this.#notifyActivity({ active: true });
    try { return await this.#requestWithAuth(path, options); }
    catch (error) { this.#notifyActivity({ error }); throw error; }
    finally { this.#notifyActivity({ active: false }); }
  }

  async #requestWithAuth(path, options = {}) {
    try {
      return await this.#requestOnce(path, options);
    } catch (err) {
      // 只认 401。403 很可能是真权限不足，刷新 token 也不会变，不能把页面白刷一遍。
      // 登录接口自身也不走恢复，否则密码错误时会错误刷新站点页面。
      if (options.noAuthRetry || !(err instanceof ApiError) || err.status !== 401
          || path === '/api/auth/login') throw err;
      // An individual game session can reject a request while the LPM login
      // remains valid. Probe only on such failures, without replaying a write.
      if (await this.#credentialAuthFailure(err, options)) throw err;
      if (!this.#authRecoverer) throw err;
      const recovered = await this.#authRecoverer({
        path,
        status: err.status,
        code: err.code,
        failedToken: this.#failedTokens.get(err) ?? this.#token,
      });
      if (!recovered) throw err;
      // 严格只重放一次。新 token 仍 401 就把真实错误交给上层暂停断点，避免刷新循环。
      try { return await this.#requestOnce(path, options); }
      catch (retryError) {
        await this.#credentialAuthFailure(retryError, options);
        throw retryError;
      }
    }
  }

  async #credentialAuthFailure(error, options) {
    if (!(error instanceof ApiError) || error.status !== 401 || error.credentialId == null) return false;
    const token = this.#token;
    let probe = this.#authProbe;
    if (!probe || probe.token !== token) {
      probe = {token};
      // Share only in-flight reads. No healthy-path reads, no cached verdict
      // after completion, and no auth recovery recursion inside the probe.
      probe.promise = this.#requestOnce('/api/auth/me', {timeoutMs: 10000}).then(
        () => true, e => { if (e.status === 401) return false; throw e; });
      this.#authProbe = probe;
      probe.promise.finally(() => { if (this.#authProbe === probe) this.#authProbe = null; }).catch(() => {});
    }
    const healthy = await withRequestDeadline(() => probe.promise,
      {signal: options.signal, timeoutMs: 10000, label: 'LPM 登录状态读取'});
    if (healthy) error.authScope = 'credential';
    return healthy;
  }

  async #requestOnce(path, { method = 'GET', body, credentialId, signal, skipAuth = false, timeoutMs, cache, beforeSend, validateResponse, exactPokemonIds } = {}) {
    if (this.#requestGuard) await this.#requestGuard(path.split('?')[0], method, body, credentialId);
    const writing = !/^(GET|HEAD)$/i.test(method);
    if (writing) this.#activeWrites++;
    try {
    const limit = /^(GET|HEAD)$/i.test(method) ? READ_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
    timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, limit) : limit;
    return await withRequestDeadline(effectiveSignal => {
      beforeSend?.();
      return this.#fetchResponse(path, { method, body, credentialId, signal: effectiveSignal, skipAuth, cache, validateResponse, exactPokemonIds });
    }, { signal, timeoutMs, label: `${method} ${path.split('?')[0]}` });
    } finally { if (writing) this.#activeWrites--; }
  }

  async #fetchResponse(path, { method, body, credentialId, signal, skipAuth, cache, validateResponse, exactPokemonIds }) {
    const headers = {};
    const sentToken = this.#token;
    if (sentToken && !skipAuth) headers['Authorization'] = `Bearer ${sentToken}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (credentialId != null) headers['X-Credential-ID'] = String(credentialId);

    let res;
    try {
      res = await fetch(BASE + path, {cache,
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (cause) {
      // AbortSignal.timeout 触发的是 TimeoutError；手动 abort 是 AbortError。二者都原样抛出，
      // 让调用方能把"请求被中断"和普通网络错误区分开（加号被中断=结果未知，不能盲目重试）。
      if (cause?.name === 'AbortError' || cause?.name === 'TimeoutError') throw cause;
      // fetch 抛 "Failed to fetch" 有好几种完全不同的成因：TCP reset、连接被拒、DNS 失败、
      // CORS 预检失败、SW 在请求在飞时被回收。原来只留下 message，等于把唯一的诊断信息扔了。
      // transport=true 让 classifyFailure 能把它和"账号有问题"区分开 —— 传输层故障
      // 跟具体哪个号毫无关系，绝不能因此把号隔离出池。
      const err = new ApiError(`网络错误: ${cause?.message ?? cause}`, { status: 0, code: 'NETWORK' });
      err.transport = true;
      err.causeName = cause?.name ?? null;
      throw err;
    }

    if (signal.aborted) throw signal.reason;
    if (res.ok && (method === 'HEAD' || res.status === 204 || res.status === 205)) return null;
    let json = null;
    try {
      if (exactPokemonIds && path.split('?')[0] === '/api/game/pokemon' && res.ok && typeof res.text === 'function') {
        // JSON.parse's source context preserves LPM instance IDs sent as bare uint64s.
        const raw = await res.text();
        json = !/"(?:pokemon_id|pokemonId|pokemon_uid|pokemonUid|unique_id|uniqueId|pokemon_id_long|id)"\s*:\s*\d{16,}/.test(raw) ? JSON.parse(raw) : JSON.parse(raw, (key,value,context) =>
          ['pokemon_id','pokemonId','pokemon_uid','pokemonUid','unique_id','uniqueId','pokemon_id_long','id'].includes(key) && typeof value==='number' && !Number.isSafeInteger(value) &&
          /^\d{16,20}$/.test(context?.source ?? '') ? context.source : value);
      } else if (path.split('?')[0] === '/api/game/friends' && res.ok && typeof res.text === 'function') {
        json = JSON.parse(await res.text(), (key, value, context) => {
          if (key !== 'giftbox_id' || typeof value !== 'number') return value;
          if (Number.isSafeInteger(value)) return String(value);
          return /^\d{1,20}$/.test(context?.source || '') ? context.source : null;
        });
      } else json = await res.json();
    } catch (cause) {
      if (signal.aborted) throw signal.reason;
      // Body timeouts/cancellation are failures too; never convert them to a
      // successful null response. Maintenance HTML with HTTP 200 is not API data.
      if (cause?.name === 'AbortError' || cause?.name === 'TimeoutError') throw cause;
      if (res.ok && res.status !== 204 && method !== 'HEAD') {
        const err = new ApiError('站点响应不是有效 JSON，可能正在更新或连接中断', { status: 0, code: 'INVALID_RESPONSE' });
        err.transport = true;
        throw err;
      }
    }

    if (signal.aborted) throw signal.reason;

    if (!res.ok || json?.success === false) {
      const err = json?.error;
      const message = (typeof err === 'string' ? err : err?.message) || `HTTP ${res.status}`;
      const failure = new ApiError(message, { status: res.status, code: err?.code });
      Object.assign(failure, {requestPath:path.split('?')[0], requestMethod:method,
        credentialId:credentialId ?? body?.credential_id ?? null});
      this.#failedTokens.set(failure, sentToken);
      if(res.status===429&&['account','credential'].includes(err?.scope??json?.rate_limit_scope))failure.rateLimitScope='credential';
      failure.retryAfterMs = Math.max(retryAfterMs(res.headers?.get?.('retry-after')), retryAfterMs(err?.retry_after));
      throw failure;
    }

    validateResponse?.(json);
    return json?.data !== undefined ? json.data : json;
  }

  // ——— 认证 ———

  /** 登录并自动持有 token。 */
  async login(username, password) {
    const data = await this.request('/api/auth/login', {
      method: 'POST',
      body: { username, password },
      // 被其它设备挤下线时内存里仍有旧 JWT。登录请求绝不能带这个失效的
      // Authorization，否则部分网关会在读取账密前先按旧 JWT 拒绝。
      skipAuth: true,
    });
    this.setToken(data.token);
    return data;
  }

  getMe() {
    return this.request('/api/auth/me');
  }

  // ——— 凭据（游戏账号池） ———

  /** @returns {Promise<Array<{id,label,auth_provider,auth_username,is_active,account_status,last_lat,last_lon}>>} */
  listCredentials(options = {}) {
    return readAllCredentials(async (path,opts)=>{
      let envelope;
      const data=await this.request(path,{...opts,validateResponse:json=>{
        envelope=json;
        opts.validateResponse?.(json);
      }});
      // Some LPM versions put pagination alongside data instead of inside it.
      if(envelope?.data===data && data && typeof data==='object'){
        return Array.isArray(data)?{...envelope,credentials:data}:{...envelope,...data};
      }
      return data;
    },options);
  }

  /**
   * 新增 PTC 账号：服务端代跑 PTC OAuth，**同步阻塞 30–120 秒**。
   * 上游繁忙时抛 ApiError（`upstreamBusy` 为 true），调用方应退避重试。
   */
  addPtcAccount({ username, password, label, savePassword = true, startLat, startLon }, signal) {
    const body = { username, password, label, save_password: savePassword };
    if (Number.isFinite(startLat) && Number.isFinite(startLon)) {
      body.start_lat = startLat;
      body.start_lon = startLon;
    }
    return this.request('/api/settings/credentials/ptc-auth/auto', { method: 'POST', body, signal });
  }

  renameCredential(id, label) {
    return this.request(`/api/settings/credentials/${id}`, { method: 'PATCH', body: { label } });
  }

  deleteCredential(id, options = {}) {
    return this.request(`/api/settings/credentials/${id}`, { ...options, method: 'DELETE' });
  }

  // ——— 会话（上号 / 下号） ———

  /** 上号。这是使用 X-Credential-ID 操作该号的**前置条件**，否则 game 接口回 412。 */
  activate(credentialId, options = {}) {
    return this.request('/api/session/activate', {
      ...options,
      method: 'POST',
      body: { credential_id: credentialId },
    });
  }

  /**
   * 下号。
   * ⚠ 不传 id 在服务端语义是「全部下线」，无法排除保留账号，
   *   已被 lib/keep.js 的守卫禁用（installKeepGuard）。必须显式传 credential_id。
   */
  deactivate(credentialId, options = {}) {
    return this.request('/api/session/deactivate', {
      ...options,
      method: 'POST',
      body: credentialId != null ? { credential_id: credentialId } : {},
    });
  }

  /** @returns {Promise<{focused_credential_id:number,max_sessions:number,sessions:Array}>} */
  sessionStatus(options = {}) {
    return this.request('/api/session/status', options);
  }

  /** 设为界面焦点账号。纯 UI 概念，不影响其它号的操作权限。 */
  focus(credentialId) {
    return this.request('/api/session/focus', {
      method: 'POST',
      body: { credential_id: credentialId },
    });
  }

  tether(leaderCredentialId, followerCredentialId) {
    return this.request('/api/session/tether', {
      method: 'POST',
      body: { leader_credential_id: leaderCredentialId, follower_credential_id: followerCredentialId },
    });
  }

  untether(followerCredentialId, options = {}) {
    return this.request('/api/session/untether', {
      ...options,
      method: 'POST',
      body: { follower_credential_id: followerCredentialId },
    });
  }

  scheduleDisconnect(credentialId, hours) {
    return this.request('/api/session/schedule-disconnect', {
      method: 'POST',
      body: { credential_id: credentialId, hours },
    });
  }

  // ——— 自动化任务 ———

  listTasks(options = {}) {
    return this.request('/api/automation/tasks', options);
  }

  /**
   * 服务端已保存的每类任务配置，是 createTask 时 config 的默认来源。
   *
   * 有多个号在线时服务端**强制**要求指定是谁的配置，否则回
   * 400 VALIDATION "credential_id required (multiple sessions active)"（实测）。
   * 所以调用方必须给一个号，不传只在单会话时才碰巧能用。
   */
  async listConfigs(credentialId) {
    const qs = credentialId != null ? `?credential_id=${credentialId}` : '';
    const configs = await this.request(`/api/automation/configs${qs}`, { credentialId });
    // 站点把旧 autoclaim_quests 更名为 researcher。旧服务端缓存或旧导出里
    // 偶尔仍会出现老名字，在入口统一归一化，避免启动前误报“没有保存配置”。
    return Array.isArray(configs)
      ? configs.map((item) => ({ ...item, task_type: canonicalTaskType(item?.task_type) }))
      : configs;
  }

  /** Researcher 在新版站点使用独立配置端点（保存动作，站点前端同款）。 */
  saveResearcherConfig(config, credentialId) {
    return this.request('/api/automation/config/researcher', {
      method: 'PUT',
      body: config ?? {},
      credentialId,
    });
  }

  /** 玩家档案。判断是否需要初始化就看这里的 name 与 team（team===0 表示没选队）。 */
  getAdventureEffect(credentialId) { return this.request('/api/game/adventure_effect',{credentialId,noAuthRetry:true,timeoutMs:20000,cache:'no-store'}); }
  activateAdventureEffect(credentialId,body) { assertPokemonInstance(body.pokemon_id); return this.request('/api/game/adventure_effect',{method:'POST',credentialId,body,noAuthRetry:true,timeoutMs:20000}); }
  setAdventureAuto(credentialId,body) { assertPokemonInstance(body.pokemon_id); if(typeof body.enabled!=='boolean')throw Error('自动开启设置无效');return this.request('/api/game/adventure_effect/auto',{method:'POST',credentialId,body,noAuthRetry:true,timeoutMs:15000}); }
  openGift(credentialId,body,{beforeSend}={}) { assertPokemonInstance(body.giftbox_id);return this.request('/api/game/open_gift',{method:'POST',credentialId,body,beforeSend,noAuthRetry:true,timeoutMs:20000}); }
  sendGift(credentialId,body,{beforeSend}={}) { assertPokemonInstance(body.giftbox_id);return this.request('/api/game/send_gift',{method:'POST',credentialId,body,beforeSend,noAuthRetry:true,timeoutMs:20000}); }
  getFriends(credentialId, options = {}) {
    return this.request('/api/game/friends', { ...options, credentialId });
  }

  getPlayer(credentialId, options = {}) {
    return this.request('/api/game/player', { ...options, credentialId });
  }

  readShop(credentialId, options = {}) {
    if (!Number.isSafeInteger(credentialId) || credentialId < 1) throw Error('缺少商店账号编号');
    return this.request('/api/game/shop', { ...options, method: 'GET', credentialId, cache: 'no-store', noAuthRetry: true });
  }

  purchaseShop(credentialId, sku, options = {}) {
    if (!Number.isSafeInteger(credentialId) || credentialId < 1) throw Error('缺少购买账号编号');
    return this.request('/api/game/shop/purchase', { ...options, method: 'POST', credentialId, body: { sku }, noAuthRetry: true });
  }

  // Observed LPM claim_codename request, 2026-09-25. Never replay writes on auth recovery.
  claimCodename(credentialId, codename) {
    if(!/^[A-Za-z][A-Za-z0-9]{3,14}$/.test(codename))throw Error('新名字需为 4–15 位英文字母或数字，且以字母开头');
    return this.request('/api/game/claim_codename',{method:'POST',credentialId,body:{codename},noAuthRetry:true,timeoutMs:25000});
  }

  // Confirmed LPM payload: pokemon_id is a Pokédex species, not the 64-bit instance ID.
  useRareCandy(credentialId, speciesId, count, itemId = 1301, options = {}) {
    if (![1301, 1302].includes(itemId)) throw new Error('不支持的 Candy 道具');
    return this.request('/api/game/use_rare_candy', {
      ...options, method: 'POST', credentialId, noAuthRetry: true,
      body: { item_id: itemId, pokemon_id: speciesId, count },
    });
  }

  // Payloads checked against LPM's public game API client (2026-09-19).
  // Instance IDs are uint64 strings. Debits must never use auth replay.
  trainingMetadata() { return this.request('/api/game_data', { skipAuth: true, noAuthRetry: true }); }
  powerUpPreview(credentialId, pokemonId, currentCp, options = {}) {
    assertPokemonInstance(pokemonId);
    return this.request('/api/game/power_up_preview', { ...options, method:'POST', credentialId, noAuthRetry:true,
      timeoutMs:25000, body:{pokemon_id:pokemonId, current_cp:currentCp} });
  }
  powerUpPokemon(credentialId, pokemonId, upgrades, currentCp, options = {}) {
    assertPokemonInstance(pokemonId);
    if (!Number.isInteger(upgrades) || upgrades < 1 || upgrades > 100) throw new Error('强化次数无效');
    return this.request('/api/game/power_up', { ...options, method:'POST', credentialId, noAuthRetry:true, timeoutMs:25000,
      body:{pokemon_id:pokemonId, number_of_upgrades:upgrades, current_cp:currentCp} });
  }
  changeTrainingForm(credentialId, dex, pokemonId, targetForm, partnerId, options={}) {
    assertPokemonInstance(pokemonId);
    const rule=formRule(targetForm,dex);
    if(!rule)throw Error('缺少目标形态');
    if(rule.partner)assertPokemonInstance(partnerId);
    if(rule.partner ? partnerId===pokemonId : partnerId!=null)throw Error('融合伙伴不匹配');
    const body={pokemon_id:pokemonId,target_form:targetForm};
    if(rule.partner)body.component_pokemon_id=partnerId;
    return this.request('/api/game/'+rule.endpoint,{...options,method:'POST',credentialId,noAuthRetry:true,timeoutMs:25000,body});
  }

  evolvePokemon(credentialId, pokemonId, branch, options = {}) {
    assertPokemonInstance(pokemonId);
    if (!Number.isInteger(branch?.target_dex_id) || branch.target_dex_id <= 0) throw new Error('缺少进化目标');
    return this.request('/api/game/evolve', { ...options, method:'POST', credentialId, noAuthRetry:true, timeoutMs:25000,
      body:{pokemon_id:pokemonId, target_dex_id:branch.target_dex_id,
        ...(branch.target_form ? {target_form:branch.target_form} : {}),
        ...(branch.item_required ? {item_id:branch.item_required, item_count:branch.item_count || 1} : {})} });
  }
  useTrainingTM(credentialId, pokemonId, itemId, {secondSlot=false, targetMove=null, ...options}={}) {
    assertPokemonInstance(pokemonId);
    if (![1201,1202,1203,1204].includes(itemId)) throw new Error('学习器类型无效');
    if (secondSlot && ![1202,1204].includes(itemId)) throw new Error('普通招式不能指定蓄力槽位');
    if (itemId >= 1203 && (!Number.isInteger(targetMove) || targetMove <= 0)) throw new Error('厉害学习器必须指定目标技能');
    return this.request('/api/game/use_tm', { ...options, method:'POST', credentialId, noAuthRetry:true, timeoutMs:25000,
      body:{pokemon_id:pokemonId, item_id:itemId, ...(secondSlot ? {reroll_unlocked_move:true} : {}),
        ...(itemId >= 1203 ? {target_move:targetMove} : {})} });
  }

  /**
   * 强制同步该账号的完整 Inventory 状态。
   *
   * 站点 Player Profile 的 Special Research 不是从 /api/game/player 读取，
   * 而是在焦点账号 state_sync 的 inventory.special_research 里取得。HTTP 侧
   * 用同站点的 ?sync=true 端点主动拉取，才能拿到服务端当前真实的 quest_id、
   * branches 与 choice_index，避免拿固定活动 ID 猜。
   */
  syncInventory(credentialId, options = {}) {
    return this.request('/api/game/inventory?sync=true', { ...options, credentialId });
  }

  /** 同步完整宝可梦仓库；只读，不会暂停或修改正在运行的 Automation。 */
  async syncPokemon(credentialId, options = {}) {
    const {pagePath='/api/game/pokemon?sync=true',wireEnvelope=false,...settings}=options;
    const url=new URL(pagePath,BASE);
    if(url.origin!==new URL(BASE).origin||url.pathname!=='/api/game/pokemon')throw Error('精灵分页地址无效');
    let envelope;
    const result=await this.request(url.pathname+url.search,{...settings,cache:'no-store',credentialId,exactPokemonIds:true,
      validateResponse:json=>{if(wireEnvelope)envelope=json;settings.validateResponse?.(json);}});
    return wireEnvelope ? envelope??result : result;
  }

  smartHealBulk(credentialId, pokemon, options = {}) {
    if (!Array.isArray(pokemon) || !pokemon.length) throw Error('未选择待恢复精灵');
    for (const p of pokemon) {
      assertPokemonInstance(p.pokemon_id);
      if (!Number.isSafeInteger(p.hp) || !Number.isSafeInteger(p.max_hp) || p.hp < 0 || p.hp >= p.max_hp)
        throw Error('精灵 HP 无效');
    }
    return this.request('/api/game/smart_heal_bulk', {...options, method:'POST', credentialId, noAuthRetry:true,
      timeoutMs:45000, body:{pokemon}});
  }

  /**
   * 账号初始化（站点 v1.17.24 新增）：一次调用完成教程、抓初始精灵、设队伍、领训练师名。
   *
   * @param {1|2|3} team      1=Mystic 2=Valor 3=Instinct
   * @param {string} nickname 4–15 位字母数字；**只选队不改名时必须传空串**（站点前端同款行为）
   * @returns {Promise<{team:number, codename_set?:boolean, name?:string}>}
   *   设了名要看 codename_set（false = 名字被占用/非法，但队伍通常已设上）；
   *   只选队则比对返回的 team 是否等于请求值。
   */
  onboard(credentialId, team, nickname = '', options = {}) {
    return this.request('/api/game/onboard', {
      ...options,
      method: 'POST',
      credentialId,
      body: { team, nickname },
    });
  }

  /**
   * 选择当前 Special Research 分支。实测一次成功请求就已经完成选择；
   * 再提交同一选项会返回 invalid research choice，所以这里只提供单次动作。
   */
  claimResearchStep(credentialId, questId, choiceIndex, subQuestId = '') {
    return this.request('/api/game/claim_research_step', {
      method: 'POST',
      credentialId,
      body: {
        quest_id: questId,
        sub_quest_id: subQuestId,
        conclude: false,
        choice_index: choiceIndex,
      },
    });
  }

  /**
   * 当前可用的集章活动列表。
   * 每条带**稳定字符串 id**（POKELID_COLLECTION / STAMP_RALLY_TOKYO_KOTO_2026 / admin_seoul …），
   * 榜单每周增删都不会让已保存的引用错位——所以派 stamp_rally 一律按 id，绝不按列表序号。
   * @returns {Promise<Array<{id,name,type,stop_count,stamped,progress,rewards_possible,rewards_claimed,expires_at_ms?}>>}
   */
  listStampRallies(credentialId, { timeoutMs = 10000 } = {}) {
    return this.request('/api/game/stamp_rallies', { credentialId, timeoutMs, cache: 'no-store' });
  }

  // A saved preset or server default may reference a collection that has
  // since closed. Freeze the same verified ID and settings into the actual POST.
  async #createStampTask(credentialId, config, options) {
    let row;
    const checkWindow = () => {
      const availability = stampAvailability(row);
      if (availability.state !== 'available') throw Object.assign(
        Error(`集章活动「${row.name || row.id}」${availability.reason}，已跳过`),
        { stampNotSent: true, stampUnavailable: true, stampState: availability.state });
    };
    try {
      if (!Number.isSafeInteger(Number(credentialId)) || Number(credentialId) < 1) throw Error('集章派发缺少账号编号');
      if (config == null) {
        const stored = await this.listConfigs(credentialId);
        const matches = Array.isArray(stored) ? stored.filter(item => item?.task_type === 'stamp_rally') : [];
        if (matches.length !== 1) throw Error('无法确认当前账号保存的集章配置');
        config = matches[0].config;
      }
      if (!config?.rally_id) throw Error('集章配置缺少活动 ID，请重新选择活动');
      const entry = indexStampRallies(await this.listStampRallies(credentialId)).get(String(config.rally_id));
      if (!entry || entry.state !== 'available') throw Object.assign(
        Error(`集章活动 ${config.rally_id} ${entry?.reason || '未出现在当前账号列表中'}，已跳过`),
        { stampUnavailable: true, stampState: entry?.state || 'missing' });
      row = entry.rally;
      config = { ...config, rally_id: row.id };
      // The returned task/history may contain only an ID. Checkpoint the exact
      // config from this account before its task can reach the server.
      if (options.onStampConfig) await options.onStampConfig(config);
    } catch (error) {
      error.stampNotSent = true;
      throw error;
    }
    let sending = false;
    try {
      return await this.request('/api/automation/tasks', {
        method: 'POST', credentialId, body: { type: 'stamp_rally', credential_id: credentialId, config },
        noAuthRetry: true, beforeSend: () => {
          options.beforeSend?.();
          checkWindow();
          sending = true;
        },
      });
    } catch (error) {
      // A denied task request cannot create a task. A timeout/5xx after
      // sending still requires read-only reconciliation of the original intent.
      if (!sending || error instanceof ApiError && (error.noSession || error.status === 401 || error.status === 403)) {
        error.stampNotSent = true;
      }
      throw error;
    }
  }

  /**
   * 给某个号下发一个自动化任务。
   * @param {string} type  见 TASK_TYPES
   * @param {object|null} config  传 null 用服务端已存配置
   */
  async startSparringLoser(credentialId,config,options={}){
    const request={credentialId,noAuthRetry:true,beforeSend:options.beforeSend,timeoutMs:15000};
    await this.request('/api/automation/config/sparring',{...request,method:'PUT',body:{enabled:true,auto_start:false,config}});
    return this.request('/api/automation/tasks',{...request,method:'POST',body:{type:'sparring',credential_id:credentialId,config}});
  }

  createTask(credentialId, type, config = null, options = {}) {
    const body = { type: canonicalTaskType(type), credential_id: credentialId };
    if (body.type === 'stamp_rally') return this.#createStampTask(credentialId, config, options);
    if (body.type === 'trick_or_treat') throw Error('该活动已下线，请更换任务预设');
    if (body.type === 'nursery' && config != null) {
      return this.request('/api/automation/config/nursery', {
        method: 'PUT', credentialId, body: { enabled: true, auto_start: false, config },
      }).then(() => this.request('/api/automation/tasks', {
        method: 'POST', credentialId, body: { ...body, config },
      }));
    }
    if (config) body.config = config;
    return this.request('/api/automation/tasks', { method: 'POST', body, credentialId });
  }

  /**
   * createTask 的健壮版：撞 412（号未上线）时补一次 activate + 1.5s 等待再重试一次。
   * background 派发 worker 与轮换引擎 dispatch 阶段共用，别在调用方各写一份（F17 抽公共）。
   */
  async createTaskEnsured(credentialId, type, config = null, options = {}) {
    const stamp = canonicalTaskType(type) === 'stamp_rally';
    let pinned = config;
    if (stamp && config == null) {
      const checkpoint = options.onStampConfig;
      options = { ...options, onStampConfig: async resolved => {
        pinned = resolved;
        if (checkpoint) await checkpoint(resolved);
      } };
    }
    try {
      return await this.createTask(credentialId, type, pinned, options);
    } catch (err) {
      if (!(err instanceof ApiError) || !err.noSession) throw err;
      try {
        await this.activate(credentialId, options);
      } catch (e) {
        // The first attempt was either still reading or explicitly rejected
        // with NO_SESSION. Activation has its own outcome, never a task receipt.
        if (stamp) {
          e.stampNotSent = true;
          throw e;
        }
        throw new ApiError(`补上线失败（可能槽位已满）：${e?.message ?? e}`, { status: e?.status, code: e?.code });
      }
      await delay(1500);
      return this.createTask(credentialId, type, pinned, options);
    }
  }

  updateTask(taskId, patch) {
    return this.request(`/api/automation/tasks/${taskId}`, { method: 'PATCH', body: patch });
  }

  /** 精细任务控制：只作用于该任务，不影响号的在线状态（区别于 deactivate 踢下线）。 */
  pauseTask(taskId) {
    return this.request(`/api/automation/tasks/${taskId}/pause`, { method: 'POST' });
  }

  resumeTask(taskId) {
    return this.request(`/api/automation/tasks/${taskId}/resume`, { method: 'POST' });
  }

  stopTask(taskId, options = {}) {
    return this.request(`/api/automation/tasks/${taskId}/stop`, { ...options, method: 'POST' });
  }

  // ——— 游戏动作（均需该号已上线） ———

  teleport(credentialId, lat, lon, scan = true) {
    return this.request('/api/game/teleport', { method: 'POST', credentialId, body: { lat, lon, scan } });
  }

  move(credentialId, lat, lon) {
    return this.request('/api/game/move', { method: 'POST', credentialId, body: { lat, lon } });
  }

  scan(credentialId, lat, lon, mode) {
    return this.request('/api/game/scan', { method: 'POST', credentialId, body: { lat, lon, mode } });
  }

  forts(credentialId, lat, lon) {
    return this.request('/api/game/forts', { method: 'POST', credentialId, body: { lat, lon } });
  }

  spin(credentialId, fortId, lat, lon) {
    return this.request('/api/game/spin', { method: 'POST', credentialId, body: { fort_id: fortId, lat, lon } });
  }

  gameState(credentialId, options = {}) {
    return this.request(`/api/game/state?credential_id=${credentialId}`, { ...options, credentialId });
  }
}

/**
 * 任务终态集合（F12：补全 + 大小写归一后比较，避免误停/漏停）。
 * stopTasks 与轮换 soak 的提前收工判断共用一份，别各自维护。
 */
export const TASK_TERMINAL_STATUSES = Object.freeze(new Set([
  'completed', 'stopped', 'failed', 'cancelled', 'canceled', 'error',
  'done', 'finished', 'success', 'aborted', 'expired',
]));

/** 站点前端下号前停任务用的过滤集合（SPEC §7.5 的 al 函数原样），teardown 同款口径。 */
export const TASK_ACTIVE_STATUSES = Object.freeze(new Set(['running', 'paused', 'pending']));

/**
 * 会话在线判定白名单。必须整词比对，不能用子串包含 ——
 * 'inactive' 里含 'active'、'token_expired' 里含 'ok'，子串匹配会把离线号判成在线。
 * background 统计在线数与 popup 渲染小绿点共用这一份，别再各存一份。
 */
export const ONLINE_STATUSES = Object.freeze(new Set(['online', 'active', 'running', 'ready', 'ok']));

/** 队伍编号 → 名称（站点同款映射，0 表示还没选队）。 */
export const TEAM_NAMES = Object.freeze({ 0: '未选队', 1: 'Mystic 蓝', 2: 'Valor 红', 3: 'Instinct 黄' });

/** 训练师名规则，与站点前端的校验完全一致：4–15 位字母数字。 */
export const CODENAME_RE = /^[A-Za-z0-9]{4,15}$/;

/** 需要初始化 = 没名字，或者还没选队。 */
export function needsOnboard(player) {
  return !player?.name || player?.team === 0;
}

/** 旧版任务名兼容：方案、Bundle、预设升级后自动迁移到 Researcher。 */
export function canonicalTaskType(type) {
  const value = String(type ?? '').trim();
  return value === 'autoclaim_quests' ? 'researcher' : value;
}

export const NURSERY_DEFAULT_CONFIG = Object.freeze({
  use_unlimited: true, use_basic: false, use_super: false, use_timed: true,
  max_basic: 3, max_super: 2, supply_mode: 'delegate', send_notification: true,
});

/** 服务端支持的自动化任务类型（实测自 /api/automation/configs）。 */
export const TASK_TYPES = Object.freeze([
  'adventure_effect', // PokeFleet bridges recorded game endpoints, not a server runner.
  'researcher',
  'box_cleanup',
  'buddy_manager',
  'collector',
  'friend_manager',
  'incubator',
  'nursery',
  'item_cleanup',
  'max_battler',
  'mega_rotator',
  'raider',
  'routing',
  'shadow_hunter',
  // 集章。实测 POST /api/automation/tasks
  // {type:'stamp_rally', credential_id, config:{rally_id, catch_only_shiny}}
  'stamp_rally',
]);

export const TASK_LABELS = Object.freeze({
  adventure_effect: '冒险效果 / Adventure Effects',
  researcher: 'Researcher',
  box_cleanup: '清理精灵 Box',
  buddy_manager: '伙伴管理',
  collector: '抓宝可梦 / 闪光猎人',
  friend_manager: '好友送礼 / 开礼物',
  incubator: '孵蛋',
  nursery: 'Nursery · 孵化管理',
  item_cleanup: '清理背包道具',
  max_battler: '极巨战',
  mega_rotator: '超级进化轮换',
  raider: '团战',
  routing: '路线巡逻',
  shadow_hunter: '火箭队暗影',
  stamp_rally: '集章',
});
