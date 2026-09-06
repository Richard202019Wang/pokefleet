import {
  BASE, LpmApi, TASK_TYPES, TASK_LABELS, canonicalTaskType,
} from '../extension/lib/api.js';

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

check('旧 autoclaim_quests 会迁移成 researcher', canonicalTaskType('autoclaim_quests') === 'researcher');
check('任务清单只公开 researcher', TASK_TYPES.includes('researcher') && !TASK_TYPES.includes('autoclaim_quests'));
check('Researcher 显示名称正确', TASK_LABELS.researcher === 'Researcher');

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url, init });
  const data = url.endsWith('/api/automation/configs?credential_id=17')
    ? [{ task_type: 'autoclaim_quests', config: { enabled: true } }]
    : { ok: true };
  return { ok: true, status: 200, json: async () => ({ success: true, data }) };
};

const api = new LpmApi();
api.setToken('test-token');
await api.saveResearcherConfig({ enabled: true }, 17);
const saveCall = calls.at(-1);
check('Researcher 配置使用新版 PUT 路径',
  saveCall.url === `${BASE}/api/automation/config/researcher` && saveCall.init.method === 'PUT',
  `${saveCall.init.method} ${saveCall.url}`);
check('Researcher 配置请求保留账号路由与 JSON',
  saveCall.init.headers['X-Credential-ID'] === '17'
    && JSON.parse(saveCall.init.body).enabled === true);

await api.createTask(17, 'autoclaim_quests', { mode: 'test' });
const taskCall = calls.at(-1);
check('旧任务派发时也只发送 researcher', JSON.parse(taskCall.init.body).type === 'researcher');

const configs = await api.listConfigs(17);
check('旧服务端配置列表会归一化为 researcher', configs[0]?.task_type === 'researcher');

await api.focus(17);
await api.syncInventory(17);
const syncCall = calls.at(-1);
check('Special Research 预备同步使用站点同款 Inventory sync 路径',
  syncCall.url === `${BASE}/api/game/inventory?sync=true` && syncCall.init.method === 'GET',
  `${syncCall.init.method} ${syncCall.url}`);
check('Inventory sync 明确路由到当前游戏账号',
  syncCall.init.headers['X-Credential-ID'] === '17');

await api.claimResearchStep(17, 'DYNAMIC_EVENT_ID', 7);
const claimCall = calls.at(-1);
const claimBody = JSON.parse(claimCall.init.body);
check('Special Research 单次提交透传动态 quest 与真实 choice_index',
  claimCall.url === `${BASE}/api/game/claim_research_step`
    && claimBody.quest_id === 'DYNAMIC_EVENT_ID' && claimBody.choice_index === 7
    && claimBody.sub_quest_id === '' && claimBody.conclude === false,
  JSON.stringify(claimBody));

console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
