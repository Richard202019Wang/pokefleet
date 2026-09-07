# v1.11.8 验证记录

底版：PokeFleet v1.11.7，GitHub main 提交 `cd1979596f53a5f5c5c370658b3a6ea8c6adcd5a`。

## 结果

- 16 个 Node 测试脚本通过。
- 3 个 Chromium 浏览器交互测试脚本通过。
- 29 个 JavaScript 文件语法检查通过，扩展 JSON 文件解析通过。
- 验证使用模拟 API、假时钟与本地库存样本；未登录真实游戏账号，未派发真实任务或消费 Candy。

## 新增场景

| 脚本 | 通过断言 | 覆盖 |
| --- | ---: | --- |
| battle_finish.test.mjs | 27 | 已提供的 Raid / Max 暂停消息、错误与未知不算完成、旧任务边界、同 CID 任务歧义、稳定复核、人数 / 比例 / 尾批 |
| battle_fleet.test.mjs | 35 | 车头与跟随分别计数、无时限、人数和比例提前收队、超时、站点读回失败、仅观察、重启恢复、旧断点、保留与大号在线、手动停止及严格清场 |
| finder_scope.test.mjs | 10 | 精确名单解析、重名歧义、空范围、排除优先、CID 索引搜索与分页、组合筛选、账号内搜索 |
| battle_scope_ui.test.mjs | 15 | 当前表单和共生页面各自恢复、重新打开、运行状态展示、指定账号名单与分页、启用状态持久化、排除冲突、无游戏操作请求 |

## 历史回归

batch_candy、batch_candy_fleet、concurrencytest、inventory_capture、inventory_capture_fleet、inventory_db、inventory_normalize、inventory_v1112、inventory_v1113、locksettle、pgtest、researchertest、solotest 全部通过。

浏览器历史回归使用 inventory_capture_ui、batch_candy_ui，覆盖仓库内筛选与分页、Candy 确认、采集控件、深浅主题、说明页编码、移动宽度与 Candy 表单保存。新增控件也检查了深浅主题布局；测试环境缺少中文字库，中文截图字形不作为真实系统字体显示的证明。

## 实际边界

一次战斗检查读取一次任务列表，不逐个登录或切换账号。当前识别用户提供的任务消息；新消息不会猜测成完成。服务器列表未返回足够的本批记录时标为未知，不能靠车头状态推断全部跟随号。配置了时限则仍可按时进入正常收队；无时限则继续等待或由用户手动停止。

浏览器调度、休眠、服务端时钟和网络可影响状态读取。模拟测试不能证明真实站点时延、负载或每次都包含完整跟随任务记录。建议首次用一小组「仅观察」比对逐 CID 状态。

未变更库存数据库结构、备份协议或账户导入逻辑。保留账号保护沿用原版。原 Timer 的「提前收工」补正了一个判断：任务滚出最近列表时视为未知，不再当作已结束。
