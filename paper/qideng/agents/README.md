# 栖灯 Paper 伙伴和本机托管玩家

本包对应栖灯 Paper 26.3 qd22 的 QidengAgents 0.2.0-qd22，Cortico 扩展为 0.1.6。只在栖灯独立工作树构建，不能把旧服的世界、离线账号、MOD、人物运行库或配置文件整体覆盖到此服。发布、认证和真人联测由栖灯维护者安排。

## 谁在做什么

| 对象 | 唯一负责者 | 身份与成本 |
| --- | --- | --- |
| 城镇居民和店主 | QidengResidents | 按登记的 characterId、身体 UUID、当前代次识别。没有普通玩家席位，不复制居民，不改商人、工坊、岛民或居民的排班、记忆、模型 |
| 个人伙伴 | QidengAgents 和 QidengGrowth | 每位通过验证且有权限的账号一个独立 actorId，按需创建临时 Villager，主人可见对应的玩家外观。保留人设、昵称、技能、独立行囊、同行天数和成长。无玩家席位，默认不启用照护或声音 |
| 托管玩家 | 本机 host 子进程，Paper 在登录前核对席位 | 真实的协议 777 普通客户端，独立身份，**占一个玩家名额**。由同一存档续接，使用自己的物品，走 AuthMe、权限与保护流程。默认没有绑定，不能直接登录旧服桐人 |

脱离平台的部分在 `host/contract.py`、`host/visit.py`、`PartnerPolicy.java`、`Persona.java`。旧服角色控制中的原单、租约、世界身份、场景事实、提醒节流与显式同意在此复用。协议 777 的编码、取证和正常玩家动作分别在 `wire777.py`、`AgentChannel.java`、`actions.py`。没有 NMS、NeoForge、Numen、女仆 MOD、远程控制端口或额外的登录服务。客户端不需模组即可使用文字与菜单，实际听声需要 SVC。

## 合并与复验

从 `paper/qideng` 运行，使用 JDK 25、Python 3.10+ 和原项目的依赖缓存。脚本会给每次试验新建临时世界和合成账号，只监听回环。实际运行开服脚本前需同意 [Minecraft EULA](https://aka.ms/MinecraftEULA)。

```powershell
python -B agents/assemble.py --cache .lab
python -B -m unittest discover -s agents/tests
python -B agents/it/replay.py --accept-eula --cache .lab
python -B agents/it/process_player.py --accept-eula --cache .lab
python -B agents/it/partner.py --accept-eula --cache .lab
python -B agents/it/consult.py --accept-eula --cache .lab
python -B agents/it/lifecycle.py --accept-eula --cache .lab
python -B agents/it/steps.py --accept-eula --cache .lab
python -B agents/it/survival.py --accept-eula --cache .lab
python -B agents/verify_recipes.py --cache .lab
python -B agents/it/economy.py --accept-eula --cache .lab
python -B agents/it/frontier_trade.py --accept-eula --cache .lab
python -B agents/it/nearby.py --accept-eula --cache .lab
python -B agents/it/outing.py --accept-eula --cache .lab
```

语音单独运行 `python -B agents/it/voice_partner.py --accept-eula --cache .lab`。按原项目 [本机语音](../cloud/speech/README.md) 准备六个本机角色并设置环境变量 `QIDENG_LOCAL_SPEECH` 指向本机运行目录。用受控测试客户端接收 SVC 再离线识别，未授权的录音入口保持关闭。所有测试都须保留 Python 断言，勿用 -O。首次下载依赖和世界解包需要额外时间。生产不装 `it/` 的任何文件。

编译完成只把 `agents/build/qideng-agents.jar` 交给维护者，依赖同版 QidengResidents 和 QidengGrowth；可选同版 QidengVoice、SkyVoice 与其依赖。托管还要求启用 QidengAccess、AuthMe，保持命令日志关闭、OP 为空。构建器不会改已有实例。回退时先让负责控制的进程排空、退出，按新服正常停服流程保留伙伴、成长、账号与玩家存档、回执目录和配置，再撤插件或恢复原服务组合。不直接替换运行中的 JAR，不用热重载。

## 伙伴玩法

右键伙伴即可选「预设伙伴」或「自由定制」。只换衣服时保留自己的名字、人设、职业和声音。整套采用可同时换成对应名字、性格和声音，每套单独保存。关闭 YSM 后可用普通皮肤和文字版，详细外观由服务端和客户端选择决定。潜行右键打开伙伴自己的 36 格行囊。托管接口仍只能向在场的本人伙伴提问，不能把建议当作玩家授权。

[玩家手册、技术选型与实测](COMPANION.md)

默认首次验证后收到一位伙伴。按交换副手键打开行旅手册，选我的伙伴，或直接右键自己的伙伴。可在手册暂停、恢复随行、改名、换职业、看背包、拜师、回顾同行经历。备用入口为 `/伙伴`，权限为 `qideng.agents.partner`。设置 `welcome-partner: false` 恢复手动邀请，已有角色包括已暂停的伙伴仍按原状态处理。

在附近频道点名或近处看向伙伴提问，或用 `/partner ask work`、`/partner ask safety`。在现有聊天最终通过后才响应，排除全城喊话、命令、被取消的内容与歧义目标。提示读取现场的视线、敌对目标、时间、生命、食物、装备和职业，不以历史聊天猜库存。个人回答只给本人。连接 SVC 后仍须 `/qdvoice on`，关掉可用 `/qdvoice off`。是否实际收听以客户端收帧为准。

与登记药师互相可见、伙伴离药师不超过 3 格时点拜师。再点同意照护。当前生命不高于最大值六成、已学、已授权、距离及冷却合格时，走 GrowthService 普通治疗事件，每次消耗 8 点法力。换身体、换职业、下线、跨世界或暂停后要重新授权。默认不借用本人或公用箱子的物品。

托管玩家需要和个人伙伴商量时，管理员可逐个席位打开 `hosted.<actor>.personal-companion`。默认关闭。本人伙伴须已启用并在场，模型只能问现场问题，无法代替玩家同意照护或开语音。详见 [伙伴问答](PROTOCOL.md#伙伴问答)。

## 托管绑定

`config.yml` 初始为 `hosted: {}`。只有在独立创建、验证了普通的专用角色并得到服主授权后，才可修改下例。不要选择真人角色，不导入旧登录凭据，不在多个进程运行同一身份。

```yaml
realm: qideng-paper
partners: true
hosted:
  test_traveler:
    account: TestTraveler
    uuid: "<由本服验证的该测试角色 UUID>"
    storage: []
    nearby-chat: false
```

普通托管玩家的点名近聊默认关闭。只有安装同服 QidengCommons、通过登录与本地频道权限校验，且这个角色设置了 `nearby-chat: true`，才可使用。玩家输入 `@游戏账号 想去桥边吗？` 即可。**附近的人也能看见这句话和答复**，不要在这里交流隐私。托管者可以选择不回答。玩家对城镇居民的问候及伙伴的个人语音继续走各自入口。

只有本服明确分配给该角色的实体单箱或木桶才可列入 storage，条目格式例如 "minecraft:overworld@10,67,20"。默认不登记任何箱子。这个许可仅供托管动作检查，不能绕过本服的开箱、容器或领地权限。个人末影箱按玩家原有权限使用。不接受双箱、动态菜单或其他角色私有背包。原生存档和经营者的资产不随卸载插件删除。

服务端检查登录名及 OfflinePlayer UUID、当前开机标识、短时预约和实际本机源端口。只有绑定的普通生存玩家通过 Session.ready、非 OP 且有 `qideng.agents.local` 才可读。专用名额只接受已预约的本机登录。外部进程不提供注册、改密、OP、RCON、坐标传送、任意命令或发包接口。

把运行配置和回执放在仅服务账号能读写的私有目录，和插件目录、源码分开。凭据文件由维护者在本地提供，只有单行密码，不能通过模型、日志、参数或聊天传递。POSIX 目录 0700，普通文件 0600；Windows 仅放行服务账号和必要管理员。配置字段应和本次绑定完全相同。

```json
{
  "schemaVersion": 1,
  "serverId": "qideng-paper",
  "actorId": "test_traveler",
  "account": "TestTraveler",
  "bodyUuid": "<同一角色 UUID>",
  "seatDirectory": "<新服插件目录>/QidengAgents/host",
  "stateDirectory": ".",
  "authFile": "access.local"
}
```

从 `paper/qideng/agents` 执行 `python -E -s -B -m host --profile <私有配置路径>`。每个真实角色一个进程，标准输入输出用 UTF-8 单行 JSON。上层使用 [协议与示例](PROTOCOL.md)。入口仅维护原登录和驱动玩家身体，不启动多人共用的决策循环，也不在账户之间复制记忆。受控本地拜访技能在 `host/visit.py`。详见 [隔离验收](REPORT.md)。

要让原有大脑使用此身体，请按 [Cortico 接入和复验](CORTICO.md) 操作。
