# 岛上居民、外观与界面

## qd14 居民簿

原版客户端直接使用 [Paper Dialog](https://docs.papermc.io/paper/dev/dialogs/) 的物品正文、文本框、按钮和一次性回调。看过 [ArcMenu](https://github.com/FENTAIIII/ArcMenu) 和 [FancyDialogs](https://fancyinnovations.com/docs/minecraft-plugins/fancydialogs/getting-started) 的菜单组织方式。此版没有增加外部菜单插件或强制资源包。主操作用金色，故事与语音用青色，删除记录需要二次确认。小传只放人物、心愿、作息和个人来往，公开见闻另放在今日手记。按钮依旧复核玩家身份、在场情况和一次性票据。

[玩法](README.md) · [语音接入](../skyvoice/README.md) · [实测](../reports/SKY-AGENTS.md)

## 六位角色怎样作决定

[云城原设](../../../docs/cloud-city/CONTENT-TABLES-AND-FTUE.md)给出职业、站位、功能和部分初见语。对照千灯纪的 [统一角色设计](../../docs/UNIFIED_AGENT_ARCHITECTURE_PLAN.md) 与 [unified-npc](../../integrations/unified-npc/) 后，沿用稳定身份、服务归属、可替换的表现层和按人记录关系的做法。旧服的 Citizens、FancyNpcs、SkinsRestorer、AgentAppearanceNative、AgentFriend 等没有复制到新服。现有账号、聊天、私有音色、关系和经济数据互不导入。

| 本地 ID | 人设与互动举例 | 手持物 | 默认外观 |
|---|---|---|---|
| linxi | 林汐守着南引桥的灯，白天指路，入夜提醒跟着灯走 | 提灯 | Alex |
| suli | 苏璃给守桥人留松饼，先看可花的钱、当天分享次数和羁绊上限 | 蜂蜜瓶 | Sunny |
| vera | 薇拉把茶渍认成星星，知道纱织羁绊等级和赐福是否会被覆盖 | 附魔书 | Efe |
| mia | 米娅管理三选二，先看能交的单，再找已有进度的单 | 书与笔 | Ari |
| barton | 巴顿修过艾伦的盾，会看余额和配装加成，提醒已解锁的装备免费切换 | 铜锭 | Makena |
| allen | 艾伦负责东擂台，区分初练三次命中和后续守卫挑战 | 盾 | Kai |

角色小故事和关怀对白是按原人设补写的内容。旧策划里未上线的交易行、镜像排位、强化等不会被当作可执行能力。六位驻点居民自动看向靠近的已验证玩家、招呼和检查进展，保持原服务位置。角色定位和语音只在 `qideng:sky` 生效。如果同时安装配套的 [QidengSociety](../society/README.md)，每人也能参与自由对话、交友和通信。

- [SkyRole](src/main/java/org/qiandengji/hudpilot/SkyRole.java) 提供身份、皮肤、服色与台词。[SkyLandmarks](src/main/java/org/qiandengji/hudpilot/SkyLandmarks.java) 每次启动创建六个 [Mannequin](https://jd.papermc.io/paper/26.3/org/bukkit/entity/Mannequin.html)（由 `SkyWalks` 驱动工位周边平滑巡逻与对话停步），配合南桥 `SouthDesk` 与 [SkyDecor](src/main/java/org/qiandengji/hudpilot/SkyDecor.java)（工坊、茶馆、东斗技场与西北圣塔零方块修改微距 Display 陈设，遵循[云城美术风格规范](../../../docs/cloud-city/ART-STYLE-GUIDE.md)）。前版是关掉 AI 的村民。四处交互台继续用 Interaction 接右键、ItemDisplay 画道具、TextDisplay 画标题。六套人形与标题加上四组三实体共 24 个；[SkyCourt](src/main/java/org/qiandengji/hudpilot/SkyCourt.java) 亦按挑战者按需生成私有守卫与木桩 Mannequin，并将纯战斗/符文/T3-T4词缀规则与统一色板参数委托给 [SkyCombatRules](src/main/java/org/qiandengji/hudpilot/SkyCombatRules.java)、将西北星环圣塔第 1–2 幕 3 波竞速协调委托给 [SkySpire](src/main/java/org/qiandengji/hudpilot/SkySpire.java)，另由 [SkySocial](src/main/java/org/qiandengji/hudpilot/SkySocial.java) 负责 `/sky build` 10 位配装分享码与 `/sky board` 荣誉双榜、[SkyDuel](src/main/java/org/qiandengji/hudpilot/SkyDuel.java) 负责东斗技场同台 1v1 约战。它们都不占玩家名额，关服清理。
- [SkyAgents](src/main/java/org/qiandengji/hudpilot/SkyAgents.java) 先把文字、原生窗口和本地语音交给同一套 [IslandMind](src/main/java/org/qiandengji/hudpilot/IslandMind.java)。输入限定为可见、八格内、已验证且有出行权限的玩家。每名玩家的 PDC 按角色记录最近服务主题，跨登录可继续，问候不覆盖已有主题。三分钟内可对实际发生的分享、赐福、领单、换装和擂台进展跟进。只给出固定服务入口，消费、领奖仍走正常菜单与账本。
- [SkyDialogue](src/main/java/org/qiandengji/hudpilot/SkyDialogue.java) 把非业务闲聊交给已注册的居民系统。原来的六个实体由浮岛管理。问题、回复、指路、通信都要重新核对实体和见证人。回城开始即作废待发的个人回答。未安装居民系统时保留原来的角色台词。只有在服主开启本机模型时才使用回环推理。余额、委托、身份与旅行始终按实际游戏状态回答。
- [SkyAdvisor](src/main/java/org/qiandengji/hudpilot/SkyAdvisor.java) 是可选 Bukkit 服务。只让本地适配器对“下一步”已有的服务选择排序。传入有限数值和状态，无姓名、UUID、原话或音频。回调在主线程，限读取已经算好的结果。未注册、返回越界或抛异常就沿用本地选择。没有装任何外部模型提供方。

## 原版客户端优先

[Paper Dialog](https://docs.papermc.io/paper/dev/dialogs/) 实现私人问答，提供文本输入、业务入口、下一步和关闭。按钮回调限本人、一次、90 秒，执行时再次检查身份、距离和世界。常规商店/委托保留带所有者的库存菜单并由 `SkyMenus.FixedMenu` 防止拖拽与快捷栏预测虚影；保底强化、原子回收确认、配装分享与西北星环圣塔试炼/赐福在检测到 `QidengSociety` 颁发的 `Painted.LOADED` 元数据时自动升级为 [Glaze](../shared/city/qideng/ui/Glaze.java) 漆面卡片（圣塔/云城主题优先星靛主题 `3`）；薇拉档案（`/sky profile`）、巴顿工坊速配（`/sky forge dialog`）、艾伦东斗技场（`/sky court`）、战报簿（`/sky report`）与荣誉双榜（`/sky board`）在相同门控下由 [SkyUiCards](src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 启用 `qd29` 新版 `Painted`/`Desk`（覆盖全 6 位浮岛官方立绘 `34`–`39` 与漆金紧凑按钮），未加载或拒绝资源包时 100% 回退至完整原生 `Dialog`。普通右键仍办业务，潜行右键才进入交谈。

[ArcMenu 项目](https://github.com/FENTAIIII/ArcMenu)与[官方文档](https://wiki.myarc.icu/doc/arcmenu)展示了用单人可见 Display、视线与点选实现的空间界面，适合后续地图和档案。历史社区版列出的编译验证到 26.2，[Premium 文档](https://docs.myarc.icu/en/getting-started/requirements/)列出 26.x。详见[五地画册与同类项目](../society/FOLIO.md)。栖灯现有 PacketEvents 和原生 Dialog 已能完成问答。未装 ArcMenu、ProtocolLib 或强制包。

[CraftEngine 26.11 Beta](https://modrinth.com/plugin/craftengine/version/L1AtPEWP) 列出 26.3，可为菜单图标、道具和家具建立独立命名空间。[三个图标资源工程](craftengine/README.md) 采用合入的原始图与模型，默认关闭。已在 21 插件隔离服验证 CE 启动、生成、背包和收包。独立模型在拒包时缺图，纸张兼容版用三个明确的字符串分支解决，普通纸不变。后者占用客户端的纸张模型路由，其他资源包要核对合并顺序。正式服沿用自愿加载的原生菜单，未加 CE 插件、额外端口或物品经济。

## 皮肤与可选模型

人形使用 [SkinPatch](https://jd.papermc.io/paper/26.3/io/papermc/paper/datacomponent/item/ResolvableProfile.SkinPatchBuilder.html) 指向原版 `entity/player/slim` 或 `wide` 纹理。玩家主动执行 `/skin set` 时查询 Minecraft 服务并检查 [PlayerTextures 签名](https://jd.papermc.io/paper/26.3/org/bukkit/profile/PlayerTextures.html)、玩家名、源 UUID 与纹理域。新选择按本服 UUID 保存，重新登录时只设置 textures。支持清除，查询失败保留原选择。皮肤不证明账号归属，仍须 AuthMe 验证。

[第三方 ModernYSM](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 有 Fabric 26.3 客户端版本。qd9 的 [QidengWardrobe](../wardrobe/README.md) 只在登录后、本人同意且模组声明了对应通道时同步模型。保留个人主动选择的三套行装，另外 40 套只属于登记在册的居民。普通观察者继续看原人形与可选衣装包。

[YSMSync](https://github.com/MEMZGBL/YSMSync) 的独立源码试验曾在合成玩家通过登录前发送数据。栖灯未安装该插件，未开放模型网页或上传。现有行装通过游戏连接分批传输。[实测与限制](../reports/QD9.md)记录了跨玩家同步、角色寻址、回退与版本范围。
