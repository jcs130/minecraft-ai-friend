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
