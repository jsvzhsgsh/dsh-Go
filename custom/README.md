# custom/ — 我们自己的 dsh-Go 定制（基于上游 main）

分支 `custom` = `ccch1mneyyy/dsh-Go` 的 `main` + 我们自己的修复与本地插件。
许可证与上游一致：主体 **AGPL-3.0**（`sdk/`、`examples/` 为 MIT）；**DSH Go 名称、标识、Deepy/鲸娘等品牌素材不在 AGPL 内**——对外发布修改版必须换成自己的名称和素材（见 `../ASSETS.md`），并随附修改后的完整源码。自用/内部使用没问题。

## 已包含的改动

| issue | 修复 | 位置 |
| --- | --- | --- |
| #3976 | 纯 DSH 主机也启用 peers 工具（`wanted: () => true`） | `runtime/bridge/dsh-go-bridge/lib/agents/remote.js` |
| #4027 | 蜂巢/@ask 消息插队（steer）：queued → steer；含 `agent/inbox/spliced` 取消确认（避免投递永久卡死） | `.../lib/agents/dsh-peer.js`、`peers.js`、`rooms.js` |
| #4024 | 重启后按持久化 seat handle 认回会话（修 `you are not in room/<id>`） | `.../lib/agents/rooms.js` |
| #4146 | hooks 的 `agent.toolDone`/`turn.completed` 正确读取 callId / turnId / reason / isError | `.../lib/native/hooks-runtime.js` |
| #4009 | 远程 host 手机端假「生成中」：Host 明确无回合或长时间静默时 `settleRunning` + `_resync` 看门狗收敛运行态 | `app/lib/state/agent_backend_state.dart`、`packages/dsh_client/lib/src/agent_transcript.dart` |
| #3978 | 桌面版模型弹层保留 ACP provider 分组/渠道名前缀（Windows 运行时脚本，不改上游源码） | `custom/patches/pc-model-group.ps1` |
| #3979 | 手机模型渠道 / API Key 同步到电脑（手动触发的本地插件） | `custom/plugins/local-sync-channels` |
| — | 本地插件超时不卡死：`run()` 超时/中止杀进程组并主动返回（spawn detached） | `custom/plugins/local-pc-bridge`、`custom/plugins/local-sync-channels` |

上游目前未收录这些修复（issue 仍 open，见上游仓库）；本分支由我们自己维护。

说明：#4009 是从 PR #4011 移植到当前 `main` 的 App 状态补丁，目前只做了静态移植（本机无
Flutter/Android SDK，未编译、未跑测试）；#3978 是桌面运行时 PowerShell 脚本（staging 自检过，
待有写权限时落盘）；#3979 是本地插件（手动触发，不是官方自动同步）。这些都不会自动装到手机本地。

## 以后上游更新怎么合

`custom` 分支 = 作者的 `upstream/main` + 上表改动 + `custom/`（**线性历史**，可直接 rebase）。

**每次作者更新后，以作者源码为基线重放我们的改动：**

```sh
git remote add upstream https://github.com/ccch1mneyyy/dsh-Go.git   # 首次
git fetch upstream main
git checkout custom
git rebase upstream/main          # 冲突时按上表语义移植，不要整文件覆盖
node custom/check.mjs             # 补丁特征 + node --check
# 按仓库根 README / CONTRIBUTING 从源码构建/安装
```

只想复用单个补丁时，`custom/patches/source-fixes.patch` 是 7 个源码文件（桥 5 个 + App 2 个）
相对 `8e53045` 的 diff，可在新的 `upstream/main` 工作树里 `git apply`（冲突时按上表语义移植）；
#3978 的脚本单独放在 `custom/patches/pc-model-group.ps1`。

原则：**以作者的源码为基线重放改动**；不要直接把旧安装或旧整文件覆盖到新版本上。构建/安装也只从本分支源码来。

## 本地插件

`custom/plugins/*` 是可直接装到 `~/.dsh/dsh-go/plugins/` 的本地插件：

- `local-pc-bridge`：输入框上方电脑状态条 / 面板 / 巡检 / 截图；已加超时杀进程组。
- `local-sync-channels`（#3979）：手机渠道同步到电脑的状态条与同步；已加超时杀进程组。独立仓库：`jsvzhsgsh/dsh-go-plugin-sync-channels`。

## 校验

`node custom/check.mjs` 检查补丁特征并 `node --check` 全部改过的 JS；全部 OK 才提交。

## 备注

- 本地 dsh-memory 仓库保存了补丁来源与记录：`hive-fix/`、`at-steer/`、`notinroom-work/`、`plugins/`、`upstream-issues/`。
- 最后同步基线：upstream main `8e53045`（2026-12-21）。
