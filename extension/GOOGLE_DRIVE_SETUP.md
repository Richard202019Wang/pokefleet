# Google Drive 备份与恢复（v1.11.2）

这是个人 Google Drive，不需要购买 Google Cloud Storage、服务器或 Bridge。
这份扩展没有预置开发者的 Google OAuth ID，需要你在自己的 Google 项目中配置一次。
代码已经实现，但没有用你的 Google 账号做实际登录或上传测试；第一次请先备份少量数据并验证恢复。

## 首次连接

1. 打开 https://console.cloud.google.com/ ，创建或选择自己的项目。
2. 在“API 和服务 → 库”启用 **Google Drive API**。
3. 在“Google Auth Platform”配置应用名称和邮箱。个人账号选择 External；若处于 Testing，将自己的 Google 邮箱加入 Test users。
4. 创建 OAuth 客户端，类型选择 **Web application**。本扩展使用 Chrome 授权窗口和浏览器令牌流程，不需要客户端密钥。
5. 打开 PokeFleet → 仓库中心 → 备份与存储，在 Google Drive 区域复制完整的“重定向地址”。
6. 把该地址加入 Google 客户端的 **Authorized redirect URIs**，必须逐字一致，包括路径 `/drive`。
7. 将 `…apps.googleusercontent.com` 客户端 ID 填回扩展，点“保存配置”，再点“连接 Google Drive”。在 Google 窗口中完成授权。
8. 点“立即备份到云端”，等待进度显示“完成”。可以勾选每 5 分钟检查更新，之后只上传采集时间更晚的账号。

不要把 Google 密码、客户端密钥、LPM 密码或 Token 发给别人或粘贴到这个配置框。
客户端 ID 本身不是密码，但请自己保留一份；扩展数据清空后需要重新填写。

## 数据丢失后恢复

安装新版本后，填写原来的 OAuth 客户端 ID，用同一个 Google 账号授权，再点“从云端恢复库存”。
如果新安装的扩展 ID 不同，需要将新显示的重定向地址也加入 Google 客户端设置。
云端备份按应用归属：请继续使用原 Google 项目和客户端，不要每次重装都创建新项目。

每个账号一个 JSON，只包含库存快照和账号显示信息。恢复会校验账号、精灵归属、数量与采集时间；
有效且较新的快照才写入，本地更新的数据不会被旧备份覆盖，损坏文件会单独跳过。
恢复的是仓库数据与搜索索引，不包含轮换方案、登录凭据或运行断点。

备份位于 Google Drive 的隐藏应用数据区域，不会出现在普通“我的云端硬盘”文件列表。
不要在 Google Drive 的“管理应用”里删除 PokeFleet 的应用数据；那会删除云端备份。
恢复入口读取本功能创建的备份，不会自动搜索整个网盘里手动上传的任意文件。
如果手动上传的是本地 PokeFleetBackup 文件夹，请下载并使用“从 PokeFleetBackup 恢复”。

## 授权、暂停和进度

- Chrome 运行时自动备份才会执行。浏览器定时器可能延后，不保证精确每 5 分钟。
- 每次处理少量账号并保存进度；失败暂停，不影响游戏轮换和本地采集。
- 授权过期会先尝试无窗口续期；Google 要求重新登录或确认时，显示提示，需点击“连接 Google Drive”。
- 再点“重试暂停的操作”，会重新核对云端文件，已经完成的较新快照会跳过。
- Google 测试应用、授权撤销、切换账号等都可能要求重新授权，不能保证永远无需操作。
- 当前用于单个主要写入插件。多台电脑同时向同一个云端账号备份时，不提供分布式冲突锁。

## 本地恢复

选择本地备份文件夹后，成功采集会增量写入 `PokeFleetBackup/accounts/{CID}.json`。
更新前可以点击“立即备份全部最新快照”。恢复时选择其父文件夹、PokeFleetBackup 或 accounts 文件夹都可以。
浏览器重新启动后文件夹权限可能需要再次授予；请检查文件夹状态。
也可以选 Google Drive 桌面客户端同步的本地文件夹，让客户端上传，但这种方式与上面的 API 应用备份区相互独立。

参考：
- https://developers.google.com/workspace/drive/api/guides/appdata
- https://developers.google.com/identity/protocols/oauth2/javascript-implicit-flow
- https://developer.chrome.com/docs/extensions/reference/api/identity
