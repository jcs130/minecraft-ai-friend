# 独立浮空岛 · 合并、实测及部署记录

2026-12-15，上海时间。开发侧已上线，异机独立验收仍待执行。[玩家指南与依赖矩阵](../cloud/README.md) · [验收清单](../ACCEPTANCE.md)

## 开发基线

共享开发分支 `jcs130/minecraft-ai-friend:feat/qideng-pure-paper-26.3`。复核时记录自己拉取的 SHA。以下是本次对应版本。

| 内容 | 提交 |
|---|---|
| [双父合并](https://github.com/jcs130/minecraft-ai-friend/commit/77feabf82e3b3ef800aa44dc4c62a0346ae7192d) | 第一父 `1d5d3d85272faf88f60c150f1bf2266172cfeac3`，第二父 [CN-Zephyr 62428eeaa](https://github.com/CN-Zephyr/minecraft-ai-friend/commit/62428eeaaba8c66d9962da5f0cded8ca80ddef85)，包含 `2cae9758`。以双方共同祖先 `01f9e1f23` 做三方合并。2 个提交、29 个文件，原型、文档和资产三个目录与来源逐项一致。 |
| [26.3 代码、部署和协议测试基线](https://github.com/jcs130/minecraft-ai-friend/commit/6a0bc8f008585a6f59918dd4fb40f6696741db3e) | `6a0bc8f008585a6f59918dd4fb40f6696741db3e` |
| [特效转换与静态验证](https://github.com/jcs130/minecraft-ai-friend/commit/47668532fba178ba1e4f2dbd299cef1f8aa294a2) | `47668532fba178ba1e4f2dbd299cef1f8aa294a2`，仅影响开发预览和构建检查，未修改服务端插件代码。 |

## 另一台电脑复验

从仓库根目录进入 `paper/qideng`，配置 JDK 25 和 Python 3.10+。最后一步会创建一次性回环服务器，须先同意 [Minecraft EULA](https://aka.ms/MinecraftEULA)。不要复制线上账号、世界、服务进程或网络配置。

```sh
git rev-parse HEAD
git merge-base --is-ancestor 62428eeaaba8c66d9962da5f0cded8ca80ddef85 HEAD
python -B ../../assets/cloud-city/build_qiandeng_v3.py --validate-only
python -B build.py pilot-check
python -B cloud/it.py --accept-eula
```

开发机使用 Windows、JDK 25.0.5、Paper 26.3 #277、协议 777。最终回环实例在同一新世界正常开关两轮，运行 15 插件与两个原世界生成数据包。

| 检查 | 开发端结果 |
|---|---|
| 资产、编译 | 布局 11 座结构、16 棵树通过。16 个上游 Java 文件在 PacketEvents 2.15.1 下编译，`HUBSTORE_11TABLE_TESTS_PASSED` 和 `CONTENT_AND_EQUIPMENT_TESTS_PASSED`。 |
| 登录与往返 | QdCity 未验证时普通指令被拦，注册后以生存身份从主世界 (0.5,71,22.5) 登岛，首访落在 (0.5,97,104.5)，后续到 (0.5,97,10.5)。核对维度键、落点区块、朝向 180°、加载确认及服务器位置。`/sky back` 回原地，`/spawn` 回云津里 (0.5,71,0.5)。重启登录复验，存档标记和 UUID 相同。 |
| 保护与救援 | 桥上临时火把未被玩家挖掉，放砖被拒且仍有两块砖。两次都收到保护提示。Y=16 被送回广场并收到演练回执。 |
| 交互 | `/hub warp` 27 格。云雾红茶分享、锋芒赐福、两次点击 54 格工坊首件装备均收到回执。苏璃地标到 (-9.5,97,31.5)，确认附近有带标记村民。重剑猛攻傀儡入场，离岛后清除。核对进入前后的生存背包完全相同。 |
| 账本 | 重启后数据库为 50 灯币、分享 1 次、BLADE 赐福。初始 100，分享扣 10，装配两次只收到 1 条锻造扣款，合计扣 40。 |
| 停服后存档 | `sky_verify.py` 比对全部 4,340,588 格，444,682 个非空气方块，蓝图指定属性差异 0，蓝图外未发现其他非空气块或结构。96 个方块实体匹配，含 10 块双面牌、28 面图案旗和 4 面素旗。4 幅画的挂点、方向、种类和保护属性吻合。 |
| 开发资源 | [预览包](../../integrations/qiandeng-hud-pilot/PACK26.md) 格式 97.1，34 个物品定义和模型、37 张纹理。转换及 JAR 校验通过，无 `assets/minecraft/` 覆盖。开发机 SHA-256 为 `0c98fc29877ba59b53332f7a96f781c10ab90bb0d7e3fa2c758bcb80f281d46a`。 |

## 栖灯实例

两次检查均 0 人在线。01:51 停服返回 0，备份并逐文件核验 640 个文件。保留现有主世界、独立账号库、常驻方式和端口映射。仅替换两个插件并新增一个，部署后 15 个插件的 SHA-256 全部与最终测试环境一致。没有使用测试账号进入公网实例，没有更改千灯纪实例。

| 文件 | SHA-256 |
|---|---|
| qideng-cloud.jar | `91b81807b0436931489f1356c73ea328b79f79df8a2655cbbbdd1d92709cb404` |
| qideng-commons.jar | `eef8da9f3745952e38a71697eeacfb33f800fc40591bcde40b5603546b8c457b` |
| qideng-frontier.jar | `cddd85d32fcad64ec0adb32a4fac5b85d7e2f6d8e22c188769a743ae502b9889` |

01:51:40 开服完成。日志为 `SKY ready=true key=qideng:sky npcs=6 pedestals=4 actors=24`，标记和数据库已创建。原世界仍为 95 生态、153 结构，野外苦力怕修复 600 秒。账号验证、城务权限及居民就绪。游戏 TCP 25633 经本机回环和本机局域网地址状态查询通过，语音 UDP 24633 本机 CHECK_V1 通过。旧 HTTP 与 MCP 两个端口均无监听。

## 残余风险和待验

- 早期回放立即停服触发主世界生成器集合并发修改，已避免在 Paper 停服时删除地形处理器。另一轮立即停服时，主世界酒馆兴趣点任务在工作线程执行，Paper #277 报错。最终流程等测试玩家离开、留出生成收尾时间、执行 `save-all flush` 后正常退出。两轮日志均无 ERROR。仍应避免大量新区块生成中强行停服。
- PacketEvents 的在线更新检查收到 HTTP 403，已固定安装版本，认证和跨维测试通过。没有为此开放新端口。
- 异地网络登录、真人语音、真实客户端的渲染与四守卫完整通关待验。此次重启后未重新核实公网地址。未运行旧全局 HUD、MCP、MythicMobs 示例和基岩桥接。状态为开发机实测，不代替协作者的独立判定。
