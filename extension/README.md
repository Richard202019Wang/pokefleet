# PokeFleet 控制台

多账号舰队批量指挥。**直连 REST API，零 DOM 依赖。**

## v1.11.11

- 轮换独立自检与后台普通唤醒恢复，修复计划检查过期后没有继续的问题。
- 只读请求最多等待 25 秒；超时覆盖响应正文，调用方更短的超时仍优先。
- 中断、退避和恢复有日志及已配置的 Discord 通知。详见 `UPDATE_v1.11.11.md`。

## v1.11.10

- 执行时段外暂停 Timer，任务与已开启的状态监控继续；到允许时段恢复剩余计时。
- 可选休息期间预登录下一批，到点复查后才初始化、编队和派发；不读取旧任务来判断该批完成。
- 保留战斗保护、严格清场与保留账号规则，增加日志及 Discord 阶段追踪。详见 `UPDATE_v1.11.10.md`。

## v1.11.9

- 增加可选「达到门槛后等待战斗结束」，含重新加入战斗；强制时间上限继续有效。
- Discord 常驻状态卡增加逐号战斗状态、等待收尾、检查次数和最近成功时间。
- 轮换页同步显示检查追踪信息；详细规则见 `UPDATE_v1.11.9.md`。

## v1.11.8

- 新增整组战斗状态换批：Raid / Max Battle 按当前批次每个参战小号的任务状态判断，含 Tether 跟随号。
- 可选择全部满足，或指定完成账号数 / 比例；最长等待时间可独立开启、关闭。门槛与时间任一先到，进入正常收队。
- 可设置检查与复核间隔，展开查看每个账号的判断；「仅观察」使用原 Timer 收队。
- Smart Finder 增加「仅搜索指定账号」，支持勾选和粘贴名单，与现有排除和精灵筛选共同生效。
- 详细规则、示例与升级方式见 `UPDATE_v1.11.8.md`。

## v1.11.7（历史记录）

- 轮换任务派发后自动采集，登录、派任务、清场时退让；支持停止采集与独立采集作业。
- Smart Finder 支持按账号排除搜索结果。详见 `UPDATE_v1.11.7.md`。

## v1.11.6（历史记录）

- 修复把 Inventory 全部资源数量相加后误显示为道具背包占用的问题。
- 只有 LPM 明确返回真实占用量时才判断道具背包容量；缺失时显示 `? / 上限`。
- 未知占用量不会再误报“已超容量”、进入“道具背包 ≥95%”结果或触发自动 Candy。
- Candy 余额仍按普通/XL 的真实道具 ID 读取；Candy 刷新不会再覆盖背包总占用量。

## v1.11.5（历史记录）

- 新增「当前批次自动 Candy」独立附加功能，可单独运行，也可在编队/任务前运行。
- 固定名单、排除名单、加权随机/最高权重、IV/PvP 条件、普通/XL 数量与预算全部可配置。
- 默认关闭功能；首次开启默认只预览。实际开始需确认，预约按已保存方案执行。
- 同批整体重试不重复消费；超时和未知结果跨重启锁住自动消费，可在仓库人工核对后解除。
- 共生页面各自保存；旧方案默认关闭，不继承上一页的实际消费设置。
- 详细使用方法与安全边界见 `UPDATE_v1.11.5.md`。

## v1.11.4（历史记录）

- 修复仓库 Service Worker 禁止动态 `import()` 导致 Candy 余额无法读取的问题。
- 仓库数据库依赖全部改为启动时静态加载；Smart Finder 与账号内搜索同样不再依赖动态加载。
- v1.11.3 的 Candy 请求在报错发生前尚未发送，因此不会扣除 Candy。

## v1.11.3（历史记录）

- 精灵详情加入普通 / XL Rare Candy 兑换，读取在线账号余额后自行输入数量、确认使用；明确按账号 CID 和图鉴编号发送。
- 账号仓库内加入与 Smart Finder 相同的搜索、组合筛选和分页，翻页保留筛选条件。
- 两处均可筛选 Costume、Shadow、4★、GL/UL 排名前 N，并保留原有 Shiny、体型、极巨化与背卡筛选。
- 图片接入录屏中的 wwm-uicons，按形态、装扮、闪光等匹配；来源不含对应变体时标明近似图片。支持缓存更新与手动刷新。
- IV 显示两位小数；账号字母头像改为队伍色徽章；首次配置说明改为 UTF-8 网页。
- 增加完整库存 ZIP 备份与恢复，可手动上传到 WPS 或其他支持原文件的个人网盘。
- 更新前先备份；旧版快照下次成功采集后补齐 PvP 数据。见 `UPDATE_v1.11.3.md` 与仓库中的使用说明。

## v1.11.2（历史记录）

- 修复 XXL/XXS、Dynamax/Gigantamax 数字字段识别；增加 Eternamax 筛选，同类多选匹配任一种。
- 修复图鉴编号和个体长 ID 混用；旧快照需再次成功采集才能补齐旧版漏存字段。
- 背卡读取 LPM 数字素材索引，缺图显示素材缺失，不作模糊匹配。
- 本地备份恢复只合并较新有效数据；Google Drive 备份/恢复需配置自己的 OAuth 客户端。
- 详细说明见 `UPDATE_v1.11.2.md`、`GOOGLE_DRIVE_SETUP.md`。

## v1.11.1（历史记录）

- 修复亮色主题文字、标签与 Location Card 卡片对比度，深浅主题均可读。
- `Healthy` 现在会计算宝可梦仓库和道具背包容量；接近满、已满、超容量会分别标记，爆仓不再显示 Healthy。
- Smart Finder 取消 300 条硬上限，改为每页 60 条并显示全部匹配数量；账号仓库同样分页加载。
- 宝可梦卡片可点击打开固定在当前窗口的详情层，显示大图、IV、形态、装扮、Location Card 与账号信息。
- 精灵图片增加形态/装扮候选与 PokeAPI 基础图回退；图片加载失败时明确显示图鉴编号。
- 账号弹窗固定在当前视口，打开和翻页不再要求滚回网页顶部。
- 删除无效的“请求持久存储”按钮：扩展已经声明 `unlimitedStorage`；备份区现在准确说明删除扩展/清除数据仍需文件夹备份。
- Location Card 不再拿 LPM 数字 ID 猜公开素材；只有快照含素材键或名称并匹配成功时才显示真实背卡，避免显示错图。

## v1.11.0

- 新增扩展内 `Account Health` 与 `Smart Finder`，不需要 Bridge、Node 或额外前端服务。
- 账号上线并完成任务派发后进入低压后台采集队列；手动批量上号也会自动入队。
- 每个账号只保留最后一次完整成功快照；离线、412、网络/站点故障和解析失败不会覆盖旧数据。
- 保存 LPM 名称、Pokemon GO 游戏账号、训练师名、队伍、账号健康状态、宝可梦/道具容量、Rare Candy 与 Rare Candy XL。
- 宝可梦可按名称/编号、账号、Shiny、IV、CP、Dynamax、Gigantamax、XXL/XXS、Costume、Location Card 查找。
- 数据使用扩展 IndexedDB，并支持用户选择文件夹后的逐账号增量 JSON 备份与恢复。
- 不保存图片、LPM Token、账号密码或全部历史；一个账号只有一份最新数据。

使用：打开扩展 → `仓库` → `打开仓库中心`。第一次上线的账号采集成功后才会出现在列表。

## v1.10.5

- Special Research 从“固定最多三轮”改为自适应补查，不再让已经选过的整批账号机械重复查询。
- Inventory 明确列出调查但没有待选分支时，该账号立即按已经选过/无需选择跳过。
- 多账号批次全部稳定返回无待选分支、且没有任何临时错误时，一轮直接结束；不进行第二、第三轮。
- 混合批次中只有前面暂未就绪、后面出现真实分支或切号限速时，才回头补查前面的账号。
- 补查一轮没有任何新增成功时提前结束；只有确实补成功一部分，才给剩余账号最后一次机会。
- 单账号批次因缺少同批参照，保留一次复查；全程仍不重新登录，未成功也不写永久完成账本。

## v1.10.4

- Special Research 首次同步没有分支时不再误判永久完成：先继续处理后面的账号，同一批结束前最多回头补查两轮。
- 前面暂未选上的账号补查成功后正常记账；三轮仍未成功只结束当前批，不写永久完成记录，下次轮换仍会重试。
- `Switching sessions too fast` 改为 Special Research 局部节流，按可配置短等待重试，不再错误触发整批固定 30 秒维护暂停。
- 新增“账号切换间隔（秒）”，范围 0–30 秒、支持小数，默认 1 秒；原“失败复查等待”仍可从 0–300 秒自由调整，默认 3 秒。
- 两个时间值都随普通方案、共生任务页、导入导出和预约保存；全程不重新登录账号。

## v1.10.3

- 根据实际网页代码重做 Special Research：逐号 `focus` 后调用 `/api/game/inventory?sync=true`，从 `special_research[].branches` 读取真实待选分支。
- `quest_id`、`choice_index` 和分支数量全部采用服务端实时值，不再写死 GO Fest 2026 活动；活动改名或换 ID 不会因此失效。
- 网页第一次点击只设置本地确认态，第二次才发出唯一请求；扩展同样只发送一次 `claim_research_step`，不会错误双提交。
- 已经选过或当前没有分支的账号不会调用选择接口，直接继续普通任务。
- 首次真实分支提交仍被拒绝时，才按“失败复查等待”重新同步 Inventory；全程不下线、不重新登录。

## v1.10.2

- Special Research 新增“失败重试等待(秒)”，范围0–300秒、支持小数，默认3秒。
- 第一次选择成功立即结束，不会多提交一次。
- 只有第一次返回 `400 VALIDATION invalid research choice` 时，才保持当前登录、按设置等待、再次读取 Player Profile，并用同一个随机选项重试一次。
- 第二次仍失败才按已选过/没有选择项跳过；全程不下线、不重新上号。
- 等待值随普通方案、每个共生任务页、导入导出和预约分别保存。

## v1.10.1

- Special Research 现在真正沿用自动起名/选队的方式：账号上线后先读取 Player Profile，再决定是否提交一次选择。
- 成功选择就记入完成账本；已经选过、没有选择项或当前无需处理时直接跳过并继续普通任务。
- Special Research 全程绝不调用账号下线或重新上线，也不会因为这个附加功能改变车头、Tether 和任务流程。
- v1.10.0 的自动重登方案已经撤销，请使用 v1.10.1。

## v1.10.0（已撤回，请勿使用）

- Special Research 借鉴自动起名/选队：每个账号选择前先读取 Player Profile，预热并确认游戏会话可用。
- 第一次会话明确返回 `invalid research choice` 时，不再直接跳过；插件会在尚未 Tether、尚未派任务的安全阶段，只将该账号下线并重新上线一次。
- 第二次会话会再次读取 Player Profile，并使用第一次保存的同一个随机选项提交；成功以后才继续 Tether 和普通任务。
- 自动重登阶段保存为 `pending/ready` 断点，扩展休眠或站点临时维护后可安全恢复，不会无限重登。
- 批次汇总现在区分“成功选择”“已确认选过/无需处理”和“暂时失败待下次重试”，不再把首次拒绝误写成已选过。

> 这一版误加了自动重登，不符合实际需求；v1.10.1 已完全移除。

## v1.9.9

- 轮换页“上号并发”可从 1 自由填写到当前 Apex 的真实会话上限；例如 apex20 最多 20，不再写死为 8。
- Apex 上限刷新或变化时，输入框上限会同步更新；启动每批前还会按服务端实时 `max_sessions` 二次校准。
- 该设置只控制同一批同时发起多少个账号登录，不改变批量大小、车头、Tether 或任务启动顺序。
- 每个共生页可保存不同的上号并发，并随命名方案、导入导出及预约运行保存。
- 旧方案没有该字段时继续使用并发 3，无需重新保存。

## v1.9.6（从 v1.9.2 重新构建）

- Special Research 会先等待本批游戏会话稳定再提交，避免刚上号就返回 `invalid research choice`。
- 首次 `invalid research choice` 只跳过本批、不会写入永久完成账本，下次仍会重试；只有成功或结果未知后的确认响应才永久记账。
- 共生任务页选择哪个预设配置页，普通小号、独立小号、车头和主副大号四处就只列出该页预设，不再混用“当前载入页”。
- v1.9.5 以前保存的串页方案会安全自愈：目标页里该任务类型只有一个预设时自动采用；多个候选时明确要求重选。
- 切换共生页后，提示文字立即显示当前页应用的预设配置页。
- 执行时段关闭后仍常驻显示该页上次设置的时间和运行/暂停模式。

## v1.9.2 修复

- 收队按实时 Tether 状态解编队，已 untether 的账号直接继续下号；任务账号 ID 统一类型后会真正等待任务停稳。
- 名字对照 CSV 与账号管理页使用同一套 LPM 账号顺序。
- Researcher Bundle 同时带新旧任务键时只导入新版配置，不再自动生成两份预设。

## 设计原则

PokeFleet 复用站点自己的登录态，直接打 REST 接口，全程零 DOM 依赖：

| 维度 | 做法 |
|---|---|
| 交互方式 | 直接 `fetch` 调 REST API，不模拟点击、不解析页面 |
| 指定操作哪个号 | `X-Credential-ID` 请求头，不需要在界面上切换账号 |
| 并发 | 多号并行（受 `max_sessions` 限制） |
| 长任务存活 | `chrome.alarms` 驱动，service worker 被回收也能续跑，关掉 popup 不影响 |
| 稳定性 | 只依赖 REST 契约，不依赖选择器/渲染时机，环境无关 |

## 安装

1. Chrome 打开 `chrome://extensions`
2. 右上角开启 **开发者模式**
3. 点 **加载已解压的扩展程序**，选中本目录（`PokeFleet/`）
4. 首次打开 PokeFleet，使用 LPM 站点账号登录，并保持“保存为本机无人值守登录”勾选

v1.5.5 会继续复用站点 `localStorage` 里的 JWT，同时可将 LPM 密码以 AES-GCM 密文保存在
当前 Chrome 的 `storage.local`。Token 过期、页面被其它设备挤下线、Chrome/插件重启时，扩展会
自动重新登录、同步新 Token、复核在线账号/任务/当前阶段并从冻结断点继续。运行时旧 Token
尚可使用就不会因网页退出或点击刷新被主动删除。

密码不会进入日志、通知、方案、预设、共生页或导出文件。由于密文和设备密钥都在同一浏览器，
它能防止误导出和普通明文查看，但不能抵御已经完全控制这台电脑或扩展调试权限的人。

## 架构

```
manifest.json           MV3 声明
background.js           指令路由 + 作业调度（service worker，type: module）
lib/api.js              REST 客户端：鉴权、错误模型、全部端点
lib/auth_vault.js       本机 AES-GCM 登录保险箱（公开状态不含密文/密码）
lib/jobs.js             作业模型 + 持久化 + 运行日志
lib/fleet.js            编队轮换引擎（阶段机，见下）
lib/presets.js          本地预设库 + bundle 导入 + 按号配置解析
lib/util.js             并发原语
content/token_bridge.js 把站点 localStorage 的 JWT 同步给 SW
popup/                  控制台界面
```

### 鉴权模型

```
Authorization:   Bearer <JWT>          用户级，取自站点 localStorage.lpm_token
X-Credential-ID: <credential_id>       账号级，决定这次操作打在哪个游戏号上
```

**关键点**：不需要在界面上"切换当前账号"。只要目标号已上线，带上 `X-Credential-ID` 就能直接操作它，
因此可以并发指挥多个号。号没上线时接口返回 `412 No active game session`，
扩展会自动补一次 `session/activate` 再重试。

`session/focus` 只是界面焦点，与操作权限无关——这正是"大号 focus 住不动、小号照常干活"能成立的原因。

### 限速处理

站点对**添加账号**有限速：每次尝试之后必须等待约 90 秒，**无论成功还是失败**。
所以导入作业在每次尝试后都无条件排队，失败也不立即重试——立即重试只会撞限速，毫无收益。

1327 个号 × 90s ≈ 33 小时。MV3 的 service worker 空闲约 30 秒即被回收，
`setTimeout` 会随之丢失，所以调度用 `chrome.alarms`：作业状态落在 `chrome.storage.local`，
每步结束时排一个 alarm，SW 被杀掉也能按时唤醒续跑。关掉 popup 不影响作业运行。

## 消息协议

popup 与 background 之间的全部通信。后续做 LLM 指挥台时，这一层就是可直接驱动的指令面。

```js
{cmd:'getState'}                    // 全量状态：账号、会话、作业
{cmd:'refresh'}
{cmd:'login', username, password, remember} // 登录；默认保存为本机无人值守登录
{cmd:'syncToken', token, user}      // content script 内部使用
{cmd:'getAuthConfig'}
{cmd:'setAuthConfig', enabled, username, password}
{cmd:'testAuthConfig'}

{cmd:'importAccounts', rows:[{username,password,label}], gapMs}
{cmd:'batchActivate',   credentialIds, concurrency}
{cmd:'batchDeactivate', credentialIds}
{cmd:'dispatchTask',    credentialIds, taskType, config}   // config 传 null 用服务端已存配置
{cmd:'stopTasks',       credentialIds}
{cmd:'setMain',         credentialId}
{cmd:'stopJob',         jobId}
{cmd:'listTaskConfigs'}
{cmd:'getLog'} {cmd:'clearLog'}

// 编队轮换
{cmd:'startFleet', cfg}            // cfg 见 ../docs/FLEET_SPEC.md §2
{cmd:'resumeFleet'}                // 登录态恢复后，从冻结 checkpoint 续跑（v1.5.4 通常会自动执行）
{cmd:'stopFleet'}                  // 会先把本批号收干净再停
{cmd:'getFleet'}
{cmd:'listKeepIds'} {cmd:'setKeepIds', credentialIds}

// 预设 / bundle
{cmd:'listPresets'} {cmd:'savePreset', preset} {cmd:'deletePreset', presetId}
{cmd:'importBundle', json}
{cmd:'listAssignments'} {cmd:'assignPreset', credentialId, taskType, presetId}
{cmd:'listPresetPages'}
{cmd:'savePresetPage', id, name} {cmd:'loadPresetPage', id} {cmd:'deletePresetPage', id}
{cmd:'exportPresetPages', ids} {cmd:'importPresetPages', data, overwrite}
```

返回统一为 `{ok:true, data}` 或 `{ok:false, error}`。

进度通过事件广播（popup 用 `chrome.runtime.onMessage` 监听）：

```js
{evt:'job',   job:{id,kind,state,total,done,ok,failed,message}}   // state: running|waiting|done|stopped|error
{evt:'fleet', fleet:{id,state,phase,loop,loops,cursor,poolTotal,batchNo,batch,soakUntil,stats}}
{evt:'log',   line:{ts,level,text}}
{evt:'auth',  auth:{enabled,hasCredentials,username,status,attempts,nextAt}}
```

## 编队轮换

一条命令跑完整个舰队：**上一批 → 编队 → 按自定义顺序派多个任务 → 挂机 → 严格收队 → 切下一批 → 循环**。

```
connect → tether → dispatch → soak → teardown → gap → (下一批)
```

阶段机整体落 `chrome.storage.local`，靠 `chrome.alarms` 驱动，SW 被回收能从当前阶段续跑。
快阶段在同一次 SW 活动内连推，只有挂机和批间隔交给 alarm——Chrome 会把 alarm 钳到最小 30s，
一个阶段一个 alarm 会白白空转。

**保留账号**是独立于轮换的多值集合：设进去的号全程在线，不参与普通批量操作。
与 `session/focus` 的"大号"无关——服务端只认一个 focus，而保留号可以有任意多个。
所有普通批量路径都会剔除它们；如果某个保留号同时被当前方案明确指定为互动主/副大号，
则只对该轮换开放派发、暂停和停止任务，仍然禁止下号、批量解编队或作为 follower。

### v1.5.4 大号搜索、默认配置、真智能批量与登录自愈

- 主大号、副大号各有独立搜索框，可按保存标签、Username 或账号列表 `#序号` 查找；搜索不会清掉当前已选大号。
- 方案工具条增加“恢复默认”，二次确认后恢复整张内置轮换配置和一张默认共生页；不会删除已保存方案，也不会改通知 Token。
- 智能批量会在界面显示实时可用数量，运行时按服务端 `max_sessions` 动态复算，并提前为离线保留号、主/副大号及手动预留位留槽；同一账号兼任保留号和大号时只扣一次。
- API 返回 401 时自动获取新 Token；必要时单次刷新一个已打开的 LPM 页面，原请求最多重放一次，避免刷新循环或任务重复提交。
- 网站登录本身失效时不保存或猜测密码：轮换停在冻结断点，用户在站点重新登录后自动继续。

### v1.4.3 Discord + PushPlus 双通知

- 通知设置增加 PushPlus（微信）独立开关、Token 输入框和测试推送按钮；Discord 原配置和行为保持不变。
- 原有状态、关键告警、批次/轮次/整体汇总、预约结果和批量作业通知会同时进入两个通道，各类通知可分别开关。
- PushPlus 使用与 Discord 同一份详细数据，包含阶段、批次、账号序号、车头、任务顺序、完整本批账号、累计统计和失败原因，并转换成 Markdown 展示。
- PushPlus 无法编辑已发送消息，因此状态通知按阶段/批次/进度持久化去重；相同挂机状态不会因轮询反复刷屏。
- Discord 和 PushPlus 各自使用独立发送队列。任何通知网络错误、接口限速或 Token 失效都会在通知层被隔离，不会暂停或拖慢轮换任务。
- PushPlus Token 仅存放在 `chrome.storage.local` 的通知专用配置中，不进入运行日志、命名方案、共生任务页、预设页或任何导出文件。

### v1.4.2 主/副大号双独立方案

- “主大号”和“副大号”现在各自保存任务勾选、任务顺序、配置来源、指定预设和独立 Bundle，不再共享同一套大号方案。
- 后台按具体 credential ID 读取对应方案：主大号只接收主方案，副大号只接收副方案；日志也会明确标注角色。
- 两套方案都会进入当前轮换配置、命名方案和每个共生任务页，重新打开或切换任务页后可完整恢复。
- 从 v1.4.1 升级时，原先共用的单套大号配置会复制到主、副两边，之后可分别修改，避免升级丢配置。

### v1.4.1 大号独立 Bundle 修正

- 大号区域导入 Bundle 时只解析并保存为“大号独立 Bundle”，不会再写入小号/公共预设库。
- 导入成功后自动选择“大号独立 Bundle”作为大号配置来源；每个大号任务直接使用 Bundle 中对应的配置，不需要再选“指定预设”。
- 大号独立 Bundle 会随当前轮换配置、方案和共生任务页保存；v1.4.2 起主、副大号分别保存一份。只有开启“大号用独立任务方案”时才会参与派发。
- 主任务区与“预设”页原有的普通 Bundle 导入保持不变，仍用于建立小号/公共预设。

### v1.4.0 纯飞坐标、精确日志与配置页

- 开启坐标轮换后可以不勾选任何任务，账号只执行飞坐标并严格收队；也可以继续勾选任务，按“飞坐标 → 任务”的流程执行。
- 冻结账号时同时冻结站点顺序中的序号、标签和 Username。连接、Tether、派发、失败重试、收队、整批完成和整轮完成日志均带精确账号信息。
- Discord 与 PushPlus 的批次/总结通知显示账号范围、本批账号数、尝试次数、任务顺序、车头和完整批次账号。
- 互动模式的大号独立任务区增加独立 Bundle 导入。v1.4.1 起，这份配置与小号/公共预设库完全分开，并保留 Bundle 中的任务顺序。
- “预设”页增加整页配置保存/载入/另存为/删除/导入/导出；整页快照包含全部本地预设以及全部按号分配。

### v1.2.1 多任务顺序可观测

- 新增“任务间隔(秒)”，默认 5 秒。上一项任务经服务端任务列表读回确认后，才开始计时并提交下一项。
- 日志会明确显示 `[任务顺序 1/N]`、`[任务顺序 2/N]`，每条日志自带精确到秒的时间，方便对照站点界面验证。
- “任务间隔”只放慢同一账号里的多个任务，不改变账号启动分组、Tether、严格批次重试或共生任务页逻辑；设为 0 可恢复连续派发速度。
- “任务间隔”支持小数秒，例如 `0.5` 会保存并执行为 `500ms`；日志也会显示 `0.5s`，不会再四舍五入成 `1s`。
- “挂机(分)”支持小数分钟，最小 `0.5` 分钟；例如 `0.5` 会实际挂机 `30 秒`，倒计时从约 `0:30` 开始，日志显示 `0.5 分钟`。

### v1.2.0 严格模式与共生

- 多任务按照界面中的 `↑↓` 顺序逐项启动；每一项都要从任务列表读回确认。
- 连接、Tether 或任一任务不完整时，先清场，再用完全相同的冻结账号重试同一批（默认总计 3 次）。
- 未保护账号未清干净时绝不连接下一批；清场连续失败后暂停并保留现场信息。
- 共生任务页各自保存账号范围、任务顺序、预设和时间参数。当前页全部批次完成并清场后，才进入下一页。
- 登录态失效会保存 checkpoint；重新登录后点“登录后继续断点”，从原 phase 继续，不重读账号池。
- 账号池启动时冻结、Commander 继续选择当前批次中冷却最短的账号；这两项沿用 v1.1.0 行为。

设计细节与实测依据见 `../docs/FLEET_SPEC.md`。

## 可派发的任务类型

服务端支持 12 类（实测自 `/api/automation/configs`）：

`researcher` Researcher · `box_cleanup` 清理精灵 Box · `buddy_manager` 伙伴管理 ·
`collector` 抓宝可梦/闪光猎人 · `friend_manager` 好友送礼/开礼物 · `incubator` 孵蛋 ·
`item_cleanup` 清理背包道具 · `max_battler` 极巨战 · `mega_rotator` 超级进化轮换 ·
`raider` 团战 · `routing` 路线巡逻 · `shadow_hunter` 火箭队暗影

派发时 `config` 传 `null` 即沿用服务端已保存的配置（最常用）。
Researcher 的新版服务端配置保存接口为 `PUT /api/automation/config/researcher`；
旧方案、旧预设和旧 Bundle 中的 `autoclaim_quests` 会自动迁移为 `researcher`。
每类的完整 config 字段结构见 `../API_逆向文档.md`。

## v1.9.1 故障恢复

- 清场未完成时再次提交启动，会保存为“重新开始”请求；旧轮换清干净后自动启动，不需要守着再点。
- 站点更新、网络中断或 5xx/52x 时保留断点并持续退避重试，服务恢复后自动续跑。
- 账号名对照 CSV 包含 LPM 保存名称、Pokemon GO 训练师名和 Pokemon GO 游戏账号三列。

## 后续：LLM 指挥台

当前架构已为此留好接口——`lib/api.js` 是能力层，消息协议是指令层。
LLM 只需产出 `{cmd, args}` 即可驱动整个舰队，无需改动底层。
