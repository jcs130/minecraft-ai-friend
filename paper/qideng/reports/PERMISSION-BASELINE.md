# 栖灯与千灯纪 · 普通玩家权限基线

复核于 2026-12-15。**现役目录有 LuckPerms Bukkit 5.5.71，最近可核验的组权限快照时间为 2026-11-09 14:44。** 当前数据库是 H2，未打开、复制或连接数据库，未在现役服执行命令。本文只比较组规则，不包含用户授权、账号、标识或凭据。

## 历史组结构

读取现有 16 个压缩快照中的 `groups` 段，以文件时间排序。每份都只有 `default` 一组，未见组间继承，不能据此推定另有访客、VIP、管理员或机器人组。最近一份含 29 条显式权限，其中允许 24 条，拒绝 5 条，无上下文或过期条件。下表时间表示首次在这批快照中出现的日期，不代表实际部署时间。

| 首次观察 | 场景 | 允许 | 拒绝 |
|---|---|---|---|
| 10 月 8 日 | 扩展背包 | `backpack.use`、`backpack.size.6` | — |
| 10 月 8 日 | 家与传送申请 | `essentials.home`、`essentials.sethome`、`essentials.sethome.multiple`、`essentials.delhome`、`essentials.tpa`、`essentials.tpaccept`、`essentials.tpdeny` | — |
| 10 月 8 日 | 指定公共地标 | `essentials.warp`、`essentials.warps.cherry`、`essentials.warps.plains`、`essentials.warps.village` | — |
| 10 月 11 日 | 图片展示 | `imageframe.create`、`imageframe.get`、`imageframe.rename`、`imageframe.delete`、`imageframe.setaccess` | — |
| 10 月 11 日 | 管理反馈 | — | `bukkit.broadcast.admin`、`minecraft.admin.command_feedback` |
| 10 月 29 日 | 近场与喊话 | `essentials.chat.local`、`essentials.chat.receive.local`、`essentials.chat.shout`、`essentials.chat.receive.shout` | `essentials.chat.spy`、`essentials.chat.question`、`essentials.toggleshout` |
| 10 月 31 日 | 私信 | `minecraft.command.msg`、`essentials.msg` | — |

没有 `*`、管理插件、改模式、发物品或任意传送的显式组授权。未出现的权限不能直接算作拒绝。插件内置默认值、OP、个人授权、指令路由和领地策略都会改变实际效果。背包行数、家的上限、传送冷却及图片操作的对象范围仍需单独核验。

## 仓库交叉检查与栖灯建议

- [近场聊天说明](../../integrations/essentials-chat/README.md)和[发布记录](../../docs/NEARBY_COMMUNICATION_RELEASE_20261029.md)约定同世界 48 格球形距离，`!` 仅本条喊话。栖灯应校验发言者与收件人的登录状态，保留其他插件已做的听众限制，防止跨世界串话。全服喊话单独限频。
- [私聊部署记录](../../docs/PRIVATE_CHAT.md)包含两条 `lp group default permission set` 指令。原版私信由 `minecraft.command.msg` 控制，单独修改 `essentials.msg` 不能证明私信已关闭。栖灯应保留原版命令与登录守卫。
- [管理反馈](../../docs/AGENT_FEEDBACK_AND_SYNC.md)和[受众规则](../../docs/CHAT_AUDIENCE.md)说明普通组不接收管理广播。栖灯普通玩家只获得明确的玩法权限，管理、监听、越权操作维持关闭。其他插件的默认值可参照[仓库内的插件描述](../../plugins/AgentFriend/resources/plugin.yml)，该描述对应源码版本。
- [公共地标目录](../../config/Essentials/warps/)存在三处历史地标。新服须使用自己的地标与安全检查，避免导入旧世界坐标。私有背包、家和玩家间传送各按新服存档和双方同意单独实现。图片功能需要独立的所有权与资源限制。

以上为对照基线。没有把任何现役权限文件、数据库或个人授权导入栖灯。新服应按实际安装的插件与非管理员生存玩家测试结果单独判定。
