# 栖灯云城 · 独立浮岛与协作开发

开发分支为 [`feat/qideng-pure-paper-26.3`](https://github.com/jcs130/minecraft-ai-friend/tree/feat/qideng-pure-paper-26.3)。两位开发者从这里同步，提交前先拉取最新提交，保留对方的提交历史。功能改动同时更新可重放测试和[验收记录](../ACCEPTANCE.md)。仓库其他历史服务器的启动脚本不适用。

[合并点 77feabf82](https://github.com/jcs130/minecraft-ai-friend/commit/77feabf82e3b3ef800aa44dc4c62a0346ae7192d) 保留了 [CN-Zephyr 的两个提交](https://github.com/CN-Zephyr/minecraft-ai-friend/tree/62428eeaaba8c66d9962da5f0cded8ca80ddef85)、[3 个资产文件](../../../assets/cloud-city/)、[3 篇设计文档](../../../docs/cloud-city/)与 [23 个原型文件](../../integrations/qiandeng-hud-pilot/)。两套入口分开构建。新增 Paper 行为放在本目录，通用账本、目录解析、内容表与蓝图沿用合入路径。

## 岛上居民

走到林汐、苏璃、薇拉、米娅、巴顿或艾伦面前，**右键办理原有业务，潜行右键打开私人的交谈窗口**。也可以在八格内输入 `/sky talk`，或用 `/sky talk 米娅 今天有什么委托` 直接问。需要面对可见的角色，远处先用 `/sky warp`。试试问“你是谁”“讲个故事”“下一步”“上次聊到哪了”。他们会记住各自上次谈到的服务，能读到你的实际进度。聊天不会直接花钱或替你领奖。

输入 `/folk 浮空岛` 翻看六人档案，走近茶馆输入 `/folk 苏璃`，试试请她指路、给米娅捎信，或者告诉她喜欢什么。下次见面可问“还记得我喜欢什么颜色吗”。通过 `/folk memory 苏璃` 查看记录，`/folk forget 苏璃` 二次确认后清除。详情见[灯河百相](../society/README.md)。

**语音**　带 [Simple Voice Chat](https://modrinth.com/mod/simple-voice-chat/versions) 的玩家先登岛，确认语音已连接并退出语音小组。在角色旁输入 `/qdvoice on` 允许收听，再用 `/qdvoice talk` 同意本次本机转写。看到私聊已开启后，按住客户端说话键问“今天有什么任务”，松键等回复。一次最多六秒。只有自己收到角色的声音和字幕。私聊期间请留在角色身边，视线中最近的角色接话。客户端没有语音模组也能用交谈窗口。

用 `/qdvoice status` 看状态，`/qdvoice stop` 结束私聊，停顿半秒后恢复普通语音，`/qdvoice off` 连同收听一起关闭。换世界和退出会清除授权。无需朗读账号、密码或其他隐私。语音在栖灯本机处理，未接云端对话服务。文字指令可能写入游戏服命令日志。

**玩家皮肤**　`/skin status` 看选择，`/skin set 正版玩家名` 主动向 Minecraft 官方查询该名字的签名皮肤，成功后下次登录生效。`/skin clear` 恢复默认。只改变本人外观。没有强制客户端装模型模组或资源包。

参阅[角色、界面与插件选型](AGENTS-AND-UI.md)和[本机语音接入](../skyvoice/README.md)。

## 浮空岛

星光罗盘左下角提供自选包。也可以登岛后输入 `/sky pack`，加载约 1.36 MiB 的 [26.3 浮岛资源包](release/qideng-sky-26.3.zip)（共 262 个条目：3 个罗盘图标、44 枚 `16×16` 武器/战甲/符文/茶点炼金原版和谐贴图、4 幅 `3:1` 浮空岛实景横幅字体与 34 个 3D 特效模型）。加载后重新打开罗盘、巴顿工坊、苏璃茶馆与炼金台将切换至专属图标，擂台试玩栏位及纯原生界面弹窗顶部同步展现专属图标与场景横幅；分享茶点、观星和擂台命中可以看到个人特效。`/sky pack preview` 依次预览全部 34 个特效模型，`/sky pack off` 卸载栖灯包。未选择、拒绝或下载失败均 100% 保留原版玩法。

验证通过后输入 `/sky`，或在 `/menu` 点「浮空岛」。第一次从南引桥往北走，右键林汐看地图。以后登岛会直接到星泉广场。岛上禁止拆建，掉到云海下方会回到广场。

| 想去哪里 | 操作 |
|---|---|
| 岛上地标 | `/sky warp` 或 `/hub warp`，点图标前往。西北星环圣塔已解冻单人 3 波速通 |
| 星泉广场 | `/sky plaza` |
| 苏璃茶馆、米娅委托所 | `/sky tea` 分享茶点，`/sky commissions` 查看三张日单，最多领两份奖励 |
| 观瀑亭、薇拉档案馆 | `/sky stargaze` 选一项半小时赐福，`/sky profile` 看灯币、星徽和茶伴羁绊（接入 `QidengSociety` 后展示 `Painted` 画册卡） |
| 巴顿工坊、东斗技场 | `/sky forge`（`/sky forge dialog`）配装，`/sky enhance` 保底强化（`+1 → +5`），`/sky alchemy` 补给擂台炼金耗材，`/sky recycle` 原子回收基础物资，`/sky build`（`share` / `import <码>`）生成或导入 10 位配装分享码；`/sky arena`（`/sky court`）挑战守卫、`/sky duel <玩家>` 东斗技场同台 1v1 约战、`/sky report` 看战报簿、`/sky board` 看荣誉双榜、`/sky dummy` 测伤；进场自动派发隔离体验装，走出擂台退出 |
| 西北星环圣塔 | `/sky spire`（`/sky spire start [act1\|act2]` / `/sky spire act2` / `/sky spire bless`）单人 3 波极速试炼（第 1 幕「星环初试」与第 2 幕「星冕深层」）并记录个人最佳耗时与榜首；`/sky glide` 配合轻羽赐福展开无鞘翅星翼滑翔，右键风羽起跃借风升空 |
| 登岛前的位置 | `/sky back`。如果落点已被堵住，用 `/spawn` 回云津里 |

岛上不发试玩装备到生存背包。新档有 100 灯币，同一件装备再次装配免费。擂台单独计算体力，每名守卫每日首胜奖励 35 灯币和 5 星徽。

## 运行边界和依赖核对

| 来自哪里 | 26.3 的实际处理 |
|---|---|
| `cloud/src/main` | 入口 `QidengSky`，依赖 QidengAccess 和 QidengCommons。和其他玩家一样，Agent 需先验证并具有常规出行权限。站点 NPC 用原生 Mannequin（配合 `SkyWalks` 工位巡逻与对话停步），南引桥与三大主站点由 `SouthDesk` 与 [SkyDecor](src/main/java/org/qiandengji/hudpilot/SkyDecor.java) 提供零方块修改的微距 Display 陈设，交互台用 Interaction、ItemDisplay 和 TextDisplay；全岛视觉遵循[云城美术风格规范](../../../docs/cloud-city/ART-STYLE-GUIDE.md)。 |
| `HubStore.java`、`ContentRegistry.java`、`content.yml` | 从合并的 Pilot 目录直接构建。Paper 自带 SQLite JDBC，账本在 `plugins/QidengSky/sky.db`。WAL 和单线程队列，部分读写同步等待。按上海日期刷新，同档案跨重启。新服没有开放市场、邮箱交易或令牌签发。 |
| `qiandeng-v3.schem` | SHA-256 为 `44dd2468b161e8e0029c5b6a86fbf5174259f21b61932966518a89e8533d1be7`。仅解析这个固定的 Sponge v3 蓝图。区块生成器按需取块，首次写入牌、旗和画。没有使用 FAWE、WorldEdit、Multiverse 或自定义客户端。Ouranix v1.5.3 和其客户端仅重建时需要。 |
| 原型 16 个 Java 源文件 | JDK 25，Paper #277 提供 Adventure、JOML、Gson、SQLite。适配新版 Attribute、GameRules、TooltipDisplay、模型编号分量、插件元数据和实体清理。原型单服入口与新服互斥，找不到指定世界即停止解析。仅在独立开发环境显式开启 `qiandeng.pilot.standalone`，旧版权限、首登送装、`/spawn`、包拦截及全局 HUD 不装入栖灯。 |
| PacketEvents 2.15.1 | 全量编译 PacketBridge 需要。上游用于过滤伤害粒子及技能弹体，栖灯原有验证组件已有该依赖。岛屿 JAR 不注册这套全局拦截。 |
| MythicMobs 与两份 YAML | 原型以命令调用演武矿傀，缺失时尝试原版铁傀儡。示例配置保留在 `mythicmobs/`，没有安装到线上。四守卫由独立插件按对战者生成，其他玩家不可见。 |
| Floodgate | 上游反射识别基岩玩家以选择降级界面，不包含 Geyser 桥接。当前未装，未验证基岩客户端。 |
| HUD 和 VFX | 原 Java2D 资源生成器依赖字体，旧资源包格式 34，有全局 HUD、字体、核心着色器和物品模型替换。`pilot-check` 会生成并静态检查 [34 个模型的格式 97.1 预览包](../../integrations/qiandeng-hud-pilot/PACK26.md)，保存在 `cloud/build/qiandeng-vfx-preview.zip`。线上默认保持原生菜单、粒子与私有 BossBar，同时提供 `/sky pack` 自愿可选 26.3 资源包（47 图标 + 4 幅场景横幅 + 34 帧 3D 特效）。 |
| MCP 与 HTTP | 旧版 HTTP 分发及 MCP 配对、令牌与策略提案使用 JDK HTTP Server。新入口不装载这两个服务，不使用 25974 或 25975 端口。单服原型的世界规则、推包及 MCP 默认也关闭。 |
| 仅策划选型 | Geyser、ViaVersion、ProtocolLib、WorldGuard、CoreProtect、GrimAC、Chunky、FancyNpcs、Vault 等不是此原型直接调用的依赖。新服保留既有 LuckPerms、HuskHomes、GSit、BetonQuest、AuthMe 和 Simple Voice Chat。 |

岛上以 `qideng:sky` 键和唯一存档标记识别，路径为 `<level-name>/dimensions/qideng/sky`。只对本维度施加保护、阻止非自定义生物生成。原有主世界、下界、末地由原插件管理。出生点、原有主城、背包、账号及 600 秒野外苦力怕修复策略保留。缺少身份标记、蓝图不符或落点阻塞时，停止开放登岛入口。不要手工预建目录、覆盖旧存档或同时装入 QiandengHudPilot.jar。

原型目录含 16 个委托模板。当前用 4 个 M1 事件生成 3 张日单，最多领 2 份。已接入擂台伤害、观星、跃空、分享茶点。5 种茶点可提升档案中纱织的羁绊；3 项炼金战备耗材（`potion_vital_dew`、`potion_iron_bark`、`ammo_arcane_bolt`）以云城虚拟库存方式仅在擂台/圣塔界内生效。16 武器、12 防具套装、8 枚已实装完整实战机制的战术符文（霜息、磐石初幕、余烬、疾风、星露汲取、反震荆棘、破甲星印、星辉过载）、6 组 T3/T4 武器与防具词缀（`震荡重锋`、`星芒连星`、`星轨回响`、`护壁生辉`、`遁影披风`、`星幕护盾`，含普通与`（强）`两阶，由 `SkyCombatRules` 统一结算并搭配统一色板私有粒子点缀）与 `+1 → +5` 强化按内容表真实 HP / ATK / SP / ARM / CRIT / SPD 与触发特效生效，仅限擂台与圣塔边界内使用。`/sky spire` 的西北星环圣塔 `Y=110` 大厅单人 3 波竞速已独立抽离至 `SkySpire` 协调器，提供第 1 幕（`act1_solo` / `SPIRE_SOLO`）与带波次词缀（铁壁/疾星/狂澜 + 词缀环效）的第 2 幕「星冕深层」（`act2_solo` / `SPIRE_ACT2`），并落盘 `player_codex` 与 `arena_matches`；[SkySocial](src/main/java/org/qiandengji/hudpilot/SkySocial.java) 复用 `strategy_share_codes`、`companion_state.elo` 与 `player_codex` 实现 `/sky build` 10 位配装分享码（仅装配导入者已解锁部件）及 `/sky board` 云城荣誉双榜；[SkyUiCards](src/main/java/org/qiandengji/hudpilot/SkyUiCards.java) 对齐 `qd29` 统一 `Painted`/`Desk`/`Glaze` 接口并接入全 6 位浮岛立绘（`34`–`39`），囊括巴顿速配工坊、艾伦擂台、薇拉档案、战报簿与荣誉双榜（未开包 100% 回退原生 `Paper Dialog`），容器菜单统一通过 `SkyMenus.FixedMenu` 防拖拽虚影；[SkyDuel](src/main/java/org/qiandengji/hudpilot/SkyDuel.java) 复用东斗技场围盒与 `SkyCombatRules` / `SkyGear` 体验装隔离提供同台玩家 `/sky duel` 公平 1v1 约战并落盘 `PVP_DUEL` 战绩，体验装启用期间同步屏蔽公会、背包及 `qd21` 家园传送指令。`/sky recycle` 仅限主背包（第 10–36 格）无自定义标签的原版基础物资并严格拒收绿宝石，绝不突破跨世界经济隔离。

## 独立复验

从仓库根目录进入 `paper/qideng`。使用 JDK 25、Python 3.10+ 和普通用户权限。最后一步仅在同意 Minecraft EULA 后执行。每个回环实例自行申请本机端口并使用全新数据。

```sh
python -B ../../assets/cloud-city/build_qiandeng_v3.py --validate-only
python -B build.py pilot-check
python -B cloud/it.py --accept-eula
```

第一条只检查几何布局。第二条使用和账号模块一致的 PacketEvents 校验值，全量编译原型并执行账本与装备自测，不发布旧插件。第三条重建 16 插件测试环境，执行协议客户端测试和两次正常开关服，并在停服后用 `sky_verify.py` 比对 MCA。也可以执行 `python -B build.py cloud` 单独生成 `cloud/build/qideng-cloud.jar`。

可在本地控制台用 `sky status` 核对维度和 NPC 数。预期 `SKY ready=true key=qideng:sky npcs=6 pedestals=4 actors=24`。测试不能代替实际客户端的视觉、语音和多用户联机验收。
