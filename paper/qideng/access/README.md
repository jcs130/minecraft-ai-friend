# 栖灯独立账号登录

当前实例使用原生 Paper 26.3、[AuthMe 6.0.1 Paper](https://github.com/AuthMe/AuthMeReloaded/releases/tag/6.0.1)、[PacketEvents 2.15.1](https://modrinth.com/plugin/packetevents/version/qayhOCO2) 和 QidengAccess。依赖包固定 SHA-256，见 [accounts.py](accounts.py)。账号保存在此实例独立的 SQLite 数据库，使用 BCrypt。没有现役服账号共享、正版免密、基岩账号桥接、IP 自动登录或机器人名字豁免。

## 已有本地登录实例升级

保留原有认证设置。监督器启动前会将 `server/plugins/qideng-access.jar` 与 `server/access.sha256` 比对。升级要同时更新这两份文件。请用[qd21a 或更新的配套发布包和核对步骤](../cloud/release/README.md)。升级到 qd31 时应使用 qd31 自带的摘要。旧摘要导致启动被拒时，先核实可信发布包和冷备。不要重跑账号转换，也不要停用 `Offline.ps1`。

## 玩家和机器人

- 首次以稳定的游戏名进入后，等待中文注册提示，发送 `/register 新密码 重复新密码`。密码 8–64 位，建议随机生成 20 位以上的字母数字组合。机器人应从自己的本地私密存储获取密码，不要将其写入仓库、启动参数或聊天记录。
- 再次连接后用 `/login 密码`。看到“栖灯云城 · 验证通过”再执行其他命令。注册限时 120 秒，登录限时 90 秒。每 IP 最多 16 次账号注册。错误密码会断开连接，连续错误触发临时限制。
- 正版校验已关，首次登记者取得这个名字。昵称不能证明现实身份，不预设管理员或公共机器人密码。请尽早注册要使用的机器人名。账号与官方 UUID 不同。严禁把这些账号直接套到既有正版玩家存档。
- 离线模式的连接不具备正版会话的传输保障，SVC 也发出加密安全警告。只用本服专用密码，勿传敏感信息。公网上优先通过可信加密网络连接。服务端关闭 Spigot 命令日志，客户端及其他接入工具也要避免记录口令。

## 部署与复验

在 `paper/qideng`，接受 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后运行 `python -B access/replay.py --accept-eula`。脚本使用一次性回环服、随机端口和两个合成身份，不访问实际实例。可加 `--cache <目录>`。见[实测记录](../reports/ACCESS.md)。

新部署先按 [Windows 安装](../frontier/ops/README.md) 准备实例。在尚未有玩家的停服状态下运行下列命令，示例路径按实例更换。已启用本地登录的实例请勿重复执行。

```powershell
python -B access/convert.py --instance D:\ExampleCity --cache .lab --empty-local-accounts
```

脚本检查原始正版配置、空账号与玩家数据，备份原脚本、核心插件和变更的配置，再安装新包。生成首个账号后如需回迁，请在停服时一并保存账号、世界、插件数据并单独处理 UUID 映射。不要只改 online-mode。

监督器核验本地策略、插件摘要、空 OP 和空白名单。白名单开关必须保持打开，文件保持空数组。健康的 QidengAccess 通过 Paper 的 ProfileWhitelistVerifyEvent 只放行至注册登录阶段。缺包时空白名单仍阻止普通玩家进入。注册与登录只允许命令，不弹交互框。验证前阻断玩法命令、菜单、交易以及语音权限。各模块用当前连接的短期标识检查后台行为。管理控制台可用 `qdaccess` 查看计数。

## 指定账号登录后授予 OP

默认无人获权。仅适用于已注册且身份经服主确认的账号。停服后同步同一版的 `frontier/ops/Watch.ps1` 和 `access/ops/Offline.ps1` 至栖灯实例的 `ops` 目录。保留空的 `ops.json`、空白名单和登录保护。禁止给离线名字直接写常驻 OP。

只在本机 `server/plugins/QidengAccess/operator.txt` 放一行 ASCII，以单个空格依次分隔游戏名（大小写完全一致）、本服带连字符的小写 UUID、AuthMe 原注册时间（毫秒）。从已核验的本服记录取得三项，文件只允许服主维护。不要提交授权记录，勿写密码。只支持一个账号。原版权限等级由本服 `op-permission-level=4` 决定。OP 拥有完整的游戏管理权限，请慎选账号。

登录事件和验证状态同时成立才授予。退出登录、离线、关服均撤销。换号或重新注册不会继承。撤回授权时先让用户退出，确认 OP 列表已空且 `operator.active` 已消失，再移除本地绑定。异常退出后，监督器取得实例锁并核验端口空闲，仅在临时标记、绑定和唯一的 OP 条目相符时清理残留，随后仍执行完整启动检查。发现额外 OP 或不匹配的标记时，保留现场供核查。

从 `paper/qideng` 执行 `python -B access/session_op.py --cache .lab --accept-eula` 在隔离服用测试账号复验。执行 `pwsh -NoProfile -File access/recovery_cases.ps1` 核对异常退出恢复和拒绝路径。
