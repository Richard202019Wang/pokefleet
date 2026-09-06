# v1.11.2 库存筛选与备份恢复

- 从 LPM 实际 PokeVault 前端核对映射：size=1/5 为 XXS/XXL；bread_mode=1 为 Dmax，2/3 为 Gmax，4 为 Emax。
- 支持 Eternamax 独立筛选。同类多选取并集，不同类条件取交集。
- 修复个体 pokemon_id 被误当作图鉴编号的问题，优先读取 pokedex_id；长串个体 ID 保持字符串，不损失精度。
- LPM background/index.json 索引中的数字 ID 精确加载对应图片，每日更新缓存，断网保留旧缓存。未收录图片保留 ID 并显示素材缺失；名称回退仅作精确匹配。
- 本地恢复逐账号校验并在事务内比较采集时间，旧/损坏备份不覆盖新数据。支持选择 PokeFleetBackup 或 accounts 文件夹。
- Google Drive 应用备份区支持手动备份、恢复和可选后台增量备份。需用户自行配置 OAuth 客户端并授权，见 GOOGLE_DRIVE_SETUP.md。
- 原有轮换/共生/Researcher/Special Research/编队代码不改。background.js 仅接入独立 Drive 命令、定时器和启动恢复。

## 更新说明

先在旧插件中备份。替换原扩展目录的文件，并在 chrome://extensions 点“重新加载”，尽量保持原扩展 ID。
不要先卸载旧扩展：卸载会删除该扩展本地存储。云端或本地备份必须已经成功写入，才能用于恢复。

旧版库存没有保存 size、bread_mode 和正确图鉴 ID 的记录无法凭空修复。
更新后点击“更新当前在线账号”，或让同一个插件正常轮换采集；每个账号成功采集后即可用新筛选。
旧快照和旧备份仍可查看/恢复，界面会提示其筛选字段可能不完整。

## 验证来源

LPM 2026-09-05 前端 877d5bcf999342fc.js 对 size 和 breadMode 的徽标判断，
及 0b6843306cadb7c2.js 的 resolveBackgroundImage 数字文件名规则。
用户提供的 8655 条列表用于本地验证，不包含在发布包中。
