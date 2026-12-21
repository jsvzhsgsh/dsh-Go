# local-pc-bridge

dsh-go 原生插件：把手机→电脑通道（`pccmd` / `pcps` / `pcscreen`）的状态搬进 App。

- 输入框上方状态条「电脑 在线 · C盘 27%」/「电脑 离线」，60 秒刷新，点按打开面板。
- 面板「电脑」（对话详情页「插件」页签 / 全部功能 / 聊天页插件弹层）：
  metric（在线、C盘剩余、内存剩余、引擎 3200）+ keyValue（主机名、上次检查）+ 巡检按钮。
- 输入框上方胶囊：巡检（重新探测，toast 结果）、截图（pcscreen → `/tmp/pc-screen.png` 和电脑 `pc-work`）。

实现要点：

- `apply` 阶段不执行任何命令；探测只在 strip / panel 的 data 函数和点按时做，快照缓存 45 秒。
- `pccmd` / `pcps` 带 8 秒 timeout，`pcscreen` 带 45 秒；失败降级「离线」，不抛错。
- 引擎在本机，命令来自 `/usr/local/bin`（`pc-host` 自动选局域网 / Tailscale）。

安装：`dsh plugin --profile web add /root/.dsh/dsh-go/plugins/local-pc-bridge`
