# 伙伴和普通托管玩家 · 合入复验

2026-12-15 在开发分支 `feat/qideng-pure-paper-26.3` 合入协作者的本机提交 `29f4e32a0381d33094b06aeb7be610537c865448`，父版本 `90850500`。按 Git 索引逐一对照 `paper/qideng/agents/` 下全部 32 个文件，差异为零。[原始实测](../agents/REPORT.md)和[协议](../agents/PROTOCOL.md)随源码保存。

本机重新构建 QidengAgents 0.1.0，SHA-256 `a035a4a76780637793ed8dfb0b7e37e9891ac025d6855f23b37cab2650d7044d`，与协作者产物一致。使用独立 Paper 26.3 #277、Java 25、协议 777、真实 AuthMe 和 QidengAccess、临时白名单及合成普通账号，执行[安装和测试说明](../agents/README.md)中的测试。复测时居民模块还包含正在联测的 0.4.0 行走与记忆接口。

| 测试 | 本机结果 |
| --- | --- |
| `unittest discover -s agents/tests` | 24 项通过 |
| `agents/it/replay.py` | 验证前拒签、同号互斥、移动切槽转向、放置采集及与居民交流成功。重连同 UUID 新代次，旧操作拒绝，原回执可读。日志未留登录口令。 |
| `agents/it/process_player.py` | 独立 Python 进程以普通协议从 X 7.5 走到 10.5，与 r05 沟通，退出后只保留回执。 |
| `agents/it/partner.py` | 点击真实物品栏邀请，改名换职业、远距跟随、向登记药师学习、授权后生命值升至 13。暂停和退出均撤走实体，重连档案保留。成长账本只记一次。 |
| `agents/it/lifecycle.py` | 主世界进入末地再返回，伙伴换实体，旧操作拒绝。死亡时动作受阻，普通重生后伙伴进入新代次。 |

所有进程正常退出。另一个 19 插件综合实验中，QidengAgents 与 QidengSociety 并行启用，27 位原住民和店主、七名工匠均保持原生实体及交互。仓库只含合成账号测试代码。部署沿用 `hosted: {}`，没有配置受控玩家、复用现役凭据或开放管理端口。伙伴需本人发起邀请，照护及声音另行同意。此阶段未把现役玩家或托管进程迁到新服。

## Cortico 与普通玩家生存复验

同日合入 `4432284c` 与 `32d6df64` 后，`agents/` 的 Git 索引与协作者 `32d6df64cbbde5997190cd4c30196651123469be` 逐文件一致。服务端 JAR 字节未变。最初 `describe.json` 内嵌的提示文本带 CRLF，严格校验发现与入库 LF 文件不一致。双方已统一，Git blob 为 `aa0cbf9a8fef5ea3d9edb8ab40b89980ebe49c25`。

- [复测步骤](../agents/CORTICO.md)同时在 Cortico 官方 0.2.21 和 jcs130 开发版运行。两个框架的严格类型、World 检查、公共核心 .359 及回环联机全部通过。真实客户端完成移动，拒绝跨世界旧动作，一次问话仅送达一条居民回答，停止后只断开本次合成账号。
- 在两套框架上使用 `verify_world.py --bundle` 对照白名单与包内每个文件的内容。可选包 `cortico-world-qideng-0.1.0.tgz` 的 SHA-256 为 `632744276c7ef1e851a292081225b84cdf016b45439ccb689ac99da7b77fe6d0`。不随 Paper 插件自动启动。World 的 enabled 和 continuous 均默认为 false。
- `agents/it/survival.py` 在独立回环服复验通过。实际进食物品减一，饥饿值回升，跟随移动目标、拒绝攻击友好实体、对敌对实体单次命中，重复查询不重放动作。

## 0.1.1 制作、交易及双账号观察

本机同步 `7308de5d5f643fc1b5d3c90b28567fe4ae3fb1b6` 的 `agents/` 后，按 [构建说明](../agents/README.md)重新编译，插件 SHA-256 为 `a47e67702f02ecfe98dc336677b7f905d353169e83745d83c36bc0a1a3216d17`。可选 Cortico World 0.1.1 安装包 SHA-256 为 `0b1c9db5d587cad14648773629b483343beebb5be8541d4fbfe57bc247db1c6b`。2026-12-15 16 时 42 分至 46 分独立回环复验。

- 30 个单元测试通过。原版 26.3 的 40 个配方逐项核对了形状、输入和产量。第一次经济测试误用 0.1.0 JAR，缺少菜单代次。确认新哈希后重跑 `agents/it/economy.py` 成功。随身合成木板，授权桶实际存四块、重新打开后拒绝旧操作，再只取一次。未授权箱子拒绝。工作台实际消耗八块圆石合成熔炉，余料不足拒绝下一次。购三块面包实付一枚绿宝石，无重复扣款。
- `agents/it/frontier_trade.py` 及 [完整 19 插件双账号复验](../society/it/merchant.py) 都完成三镇当次报价、付款、特产标记和交易事件检查，每镇各一枚绿宝石、一张收据。托管号的原生交易对象和另一个玩家客户端收到的 Mannequin 衣装实体 ID 完全一致。停服后 15 名店主在各自店内。未启用正式角色。
- 官方及 jcs130 两套 Cortico 都通过 `verify_world.py --bundle … --accept-eula`。真实执行行走和随身合成、拒绝跨世界旧操作，居民回答仅单次，停止后只释放测试身份。逐文件校验包内白名单通过。服务端默认无托管玩家，存储授权需明确绑定。

## 0.1.2 · 点名近聊与结伴同行

2026-12-15 合入协作者 `b11d697e5716915b09996ea0a8daf8cf295b8b6e` 的 `agents/` 目录，父版本 `7308de5d`。在本分支逐文件对照后重新构建，QidengAgents 的 SHA-256 为 `58462971d94ae4e7105e593a5a33c3068efd6729ab7644c0ecab8c4b96720951`。Cortico 的可选独立包 `cortico-world-qideng-0.1.2.tgz` 为 `9480664b7a2b85a9057af507e5c4900f341007f6c7fd9b829a66c9b2ed8e4a0e`。正式默认 `hosted: {}`，`nearby-chat` 需逐角色开启。没有导入真实身份或托管凭据。

- 35 项单测、40 项配方表核验通过。按 [CORTICO.md](../agents/CORTICO.md) 在官方及 jcs130 两套框架分别执行 `verify_world.py --bundle … --social --accept-eula`，验包和真实 Paper 往返通过。停止后访客留在服中。
- `agents/it/nearby.py` 的消息来自原生游戏包，必须在 Commons 原有听众中且明确点名。两种感叹号开头的全服消息、私聊、同名前缀和未点名内容均未入角色收件箱。发话须在 12 格内可见，接收须在 48 格内同世界。离开后旧联系失效。伙伴不会抢答对其他账号说的话。
- `agents/it/outing.py --local-model` 仅两个回环合成玩家。17 时 46 分，现有本机模型选择北行和接受邀请，邀请和回复的两端消息编号相同。实走 3 步、跟随 5 步，最终相距 1.41 格。达到对话上限后未继续发话，无悬而未决的动作。
- `agents/it/partner.py` 重新核对随行、拜师、照护至 13 点生命、暂停撤销和重连。成长账本只记一次。19 插件 `society/it/merchant.py` 在三镇各付一枚绿宝石、各一次交易事件，同一店主在观察者与交易侧实体 ID 一致，停服后 15 间店铺与主人一一对应。
- 协作者曾观察到两位访客同时下线即停服时 HuskHomes 保存出现一次 SQLite 忙。另有一次传往新区域后立即停服，Paper 世界装饰在异步线程触发 POI 错误。此轮本分支未重现。保留观察，测试用分步离开、确认人数与存盘完成，不据此变更内核和第三方插件。

## 0.1.3 · 伙伴现场问答

2026-12-15 从协作者 `1863f96888cfb1605631a6a7bb9dff6a33fd05ff`（父 `b11d697e`）接收 `agents/`，本分支逐文件比对一致。重建插件 SHA-256 为 `265e24e95fdad64907bf8c26cd347e8bb096690eeb3a3c2b0f336500efa3b5fd`。Cortico 可选包 `cortico-world-qideng-0.1.3.tgz` 为 `4f06dc0fa5c9e33870185402c051501e048d31ebcfdce75c6340f155de036af4`。正式服保持 `hosted: {}`。普通玩家仍然从 `/partner` 手动邀请。经单独绑定的托管角色也须逐个开启 `personal-companion`，只可以向本人已邀请、身边当前一代的伙伴提问，不能自动邀请、同意照护或开声音。

- 从 `paper/qideng` 运行 `python -B agents/assemble.py --cache .lab`、`python -B -m unittest discover -s agents/tests` 和 `python -B agents/verify_recipes.py --cache .lab`。40 项单测及 40 个原版配方通过。
- `agents/it/consult.py`、`partner.py`、`nearby.py` 分别带 `--accept-eula --cache .lab`。Paper #277 的普通测试号在认证前无控制权。原操作号只读回查时没有第二条回复，回执不含私聊正文。跨主人、旧实体、暂停后调用均被拒绝。跟随传送换代，解除暂停和重连保留角色身份。照护只在显式同意后生效，生命值恢复到 13，成长只记一次。点名其他玩家时伙伴不抢话，离场后不得继续旁听或发送。
- 按 [CORTICO.md](../agents/CORTICO.md) 分别在官方和 jcs130 两套 0.2.21 框架运行 `verify_world.py --bundle … --accept-eula` 和带 `--social` 的版本。四次均完成逐文件验包和真实客户端往返。提问只产生一个外部事件，回复不会唤醒自身，停止后访客仍在线。此次没有修改两套框架或迁入真实账号。
