# PokeFleet v1.11.4 — Candy 余额读取修复

修复 v1.11.3 点击“读取当前 Candy 余额”时出现：

`import() is disallowed on ServiceWorkerGlobalScope by the HTML specification`

原因是库存数据库模块在执行余额更新时使用了动态 `import()`。Chrome Manifest V3 扩展后台是 Service Worker，不允许运行这种动态模块加载。错误发生在读取余额和发送 Candy 请求之前，不会消耗任何 Candy。

v1.11.4 将库存筛选与健康状态依赖全部改成顶层静态导入，并扫描扩展所有 JavaScript，确认不再存在动态 `import()`。Candy、安全确认、普通/XL 类型、账号内搜索、Smart Finder 与 v1.11.3 其他功能保持不变。

安装时覆盖原扩展目录并在 `chrome://extensions` 点击重新加载，然后重新打开仓库中心。若旧仓库页面仍开着，请刷新或关闭后重开。
