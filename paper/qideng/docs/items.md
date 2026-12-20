# 栖灯云城 · 装备、武器、技能与魔法插件选型

2026-12-14（北京时间）｜Minecraft Java 26.3 · Paper #277 · JDK 25｜[总设计](../README.md) · [剧情与 RPG](quests.md) · [Agent 与伙伴](architecture.md#身体与控制权)

**主城先试 Magic 11.3，做一节能玩的魔法课。** 让灯塔学徒跟着老师学习治疗，回码头救助归船的水手。完成这一小段再加自制装备。想马上体验整套职业、技能、装备掉落与连续副本，可以直接走独立的 EliteMobs 冒险服。

| 想先玩什么 | 第一轮选择 | 第一轮先不加 |
|---|---|---|
| 学魔法、结识导师、解锁有用的小法术 | 已选的 BetonQuest 3.3.0 + **Magic 11.3**，先给指定学徒权限 | 全服传送、改地形、召唤生物、大量常驻特效 |
| 做云城专属装备、护甲套件、剧情纪念品 | **ExecutableItems 免费版 + SCore**，原版物品图标起步。仅有三件纪念品时，核心插件直接做也够用 | 第二个物品引擎、强制模型包、付费套装功能 |
| 采集、钓鱼、炼金熟练度和导师任务 | **AuraSkills 2.4.1** 选开生活技能，或沿用云城专业账本 | 同时启用第二套生命、法力、战斗职业和经验结算 |
| 十章剧情、组队刷本、职业转职 | **EliteMobs 10.9.25 + 官方内容和模型依赖**，独立测试进程，先验剧情，再试 Beta 职业 | 把副本掉落、职业属性和战斗按键带回主城 |
| 只想增加一些现成装备，暂不做数值体系 | **Extra Weapons 2.0** 单独试。喜欢收集附魔时另开快照试 **SuperEnchants 5.0.1** | 一开始同时开放全部配方、村民交易和附魔 |

[下载发布核对表 CSV](releases.csv) 收录 **23 个文件**，含依赖库、一个实验数据包和一个旧项目对照。22 个文件的发布页标注 26.3，VortexRPG 对照版未标。逐个读取包内描述及版本，记录文件大小、SHA-256、发布链接。22 个 Modrinth 文件另按平台 SHA-512 逐个比对，Magic 记录 CurseForge 文件的本地 SHA-256。哈希用于确认复测对象。发布标签、实际代码、能启动、能与其他插件联用是四个不同结论。**本轮完成前两类静态核查，未启动服务端或客户端。**

**居民与伙伴的技能接入见[实体接口、学艺与决策样例](companions.md)。** NPC 指定队友的技能优先试 MythicMobs，自用法术另试 Magic。此处给玩家选的职业和装备触发条件不能直接套给所有居民。

## 一、适合云城的四组插件

### 1. Magic 可以直接撑起一座魔法学院

选 [NathanWolf / elBukkit 的 Magic 11.3](https://www.curseforge.com/minecraft/bukkit-plugins/magic/files/9494188)。发布包名 `Magic-11.3.jar`，插件内版本 `11.3-e3e64a6`。包内有 `utility/platform/v26_3_0/Platform.class`，还带有 `examples/localizations/messages.ZH.yml`。中文文件只证明有译文，教程、法术说明和菜单仍需逐条看实际显示。

默认示例为 `survival`，另有 `rpg`、`safe` 等示例。下面按 11.3 内 `examples/survival/spells.yml` 的实际定义选课。配置条目有继承、变体和等级，不能直接当作玩家能学的独立法术数量。

| 教学地点 | 包内法术 ID | 适合的任务 | 需要验证 |
|---|---|---|---|
| 码头医馆 | `heal`、`cure` | 照顾船员、帮助队友 | 指定目标能否受益、满血是否误判、队友权限 |
| 七家夜饭 | `music` | 为晚饭挑一首曲子 | 音乐与 SVC 的对话音量、同时播放人数、拒绝资源包后表现 |
| 航图室 | `map` | 认路、找归航线 | 地图权限、跨世界、未探索区域是否泄露 |
| 旧灯塔 | `torch` | 修复临时照明 | 默认涉及方块与撤销。只在可复原的教学区试，主城先用粒子和文字标记 |
| 云梯试炼 | `glide` | 从观景台滑翔回港 | 区域边界、坠落、断线重登、是否跳过剧情 |
| 远期选修 | `familiar`、`bubble`、`recall` | 召唤、环境互动、归程 | 召唤物上限、区块卸载、方块保护和传送限制 |

**已经能复用的接口。** BetonQuest 3.3 的 [Magic 物品](https://betonquest.org/3.3/Documentation/Reference/Integrations-List/Items/Magic/)和 [Magic 法杖条件](https://betonquest.org/3.3/Documentation/Reference/Integrations-List/MMO/Magic/)最低要求 Magic 10.2。能定义 Magic 物品、查找丢失的法杖、检查手持或背包中的法杖及所学法术。给导师做“先展示学会的治疗术，再去码头实习”可以直接用条件。

**还要自己写的部分。** 持有法术并不能证明施救成功。11.3 内含 `PreCastEvent`、`StartCastEvent`、`CastEvent`。桥接插件先核验玩家、任务阶段、目标和场景，再对照实际治疗结果。需实测事件次序、延迟生效和取消路径。同一名水手被两人治疗时不能凭时间相近给两人都记功。拿不到可靠归属时，首版改成向导师展示法杖，不把施救事件设成必过关卡。

### 2. 装备先看成品多少，再看创作空间

| 项目和版本 | 已有内容 | 云城取舍 |
|---|---|---|
| [ExecutableItems 7.26.12.8](https://modrinth.com/plugin/executableitems/version/ckmYYIBv) + [SCore 5.26.12.8](https://modrinth.com/plugin/score/version/ufYgQ07o) | [作者列出](https://modrinth.com/plugin/executableitems) 200 多件示例物品、70 款 3D 武器模型。只有 10 款自带能力，包内也分成 10 个已配置和 60 个未配置示例 | 主城自制装备首选。免费版上限 500 个物品、每件 1 个激活器、可用 40/96 种触发器。先做单一效果，复杂组合先估算成本 |
| [Extra Weapons 2.0](https://modrinth.com/plugin/extra_weapons/version/bKZf9HXc) | [作者列出](https://modrinth.com/plugin/extra_weapons) 35 种以上奇幻装备、护甲和物品，包内有配方表 | 测现成装备的最快路线。检查可否绕开导师、图纸、采集和锻造门槛 |
| [Orbit Items 0.2.3](https://modrinth.com/plugin/orbit-items/version/4atKiTjU) | 配置名称、说明、属性、音效和粒子 | 只做定制道具时可替代 EI。先测物品重命名、堆叠与重启识别 |
| [CraftEngine 26.11](https://modrinth.com/plugin/craftengine/version/dyqwKICH) | 自定义物品、模型、装饰和方块，发布渠道为 Beta | 有统一美术包后再看。模型表现依赖对应资源，先留原版材质退路 |
| [MythicMobs 5.14.0](https://modrinth.com/plugin/mythicmobs/version/ionz4v5c) | 自制首领、怪物技能、掉落和演出 | 给云城剧情怪及机关用，玩家职业另定。发布页为正式版，包内写 `5.14.0-SNAPSHOT-local`，按哈希复测 |

规划中的重剑、长枪、星光法杖、连发手弩保留为四个**游戏装备类别**。第一轮只做每类一件样品，检查名称、原版图标、归属、伙伴展示和卸下后属性恢复。星光法杖若由 Magic 管技能，EI 不再给同一件物品挂第二个施法入口。没有证据表明现成模型与这四类的手感、动画和伙伴接口能一一匹配。

**中文配置的付费备选 · [CloudItems 云物品](https://cloud.plugins.wiki/docs/items/)**。官网标价 38R，[更新记录](https://cloud.plugins.wiki/docs/items/changelog)列出 26.3 支持，12 月 6 日记录为 2.4.2。适合打算自己写大量中文图纸、品质、宝石孔、随机词缀、强化和[套装](https://cloud.plugins.wiki/docs/items/system/sets)的服主。其[技能配置](https://cloud.plugins.wiki/docs/items/config/skills)负责绑定触发，具体技能由 MythicLib 或 MythicMobs 等提供。可把它与 EI 做同一件装备的对照，二选一。

[安装与授权](https://cloud.plugins.wiki/docs/items/install)列出原版客户端可进入，服务端需 MythicLib 1.7 或雨之属性。首次授权绑定机器，随后每 6 小时联网复核。正式采用前评估外联、离线时限和迁机。只查了文档，未购买、未授权、未上传本地文件，也未计入 23 个样本。

### 3. 附魔、宝石与饰品

| 选择 | 玩家能得到什么 | 决策 |
|---|---|---|
| [SuperEnchants 5.0.1](https://modrinth.com/plugin/superenchants/version/NXlbPNrj) | 130 个自定义附魔，包内有 130 份附魔定义。走原版附魔、铁砧和交易等渠道 | 适合野外生存。先确认能否限制图书管理员交易和战利品来源，避免压低铭文店价值。网页编辑器不接入本地数据 |
| [CrazyEnchantments 2.9.0](https://modrinth.com/plugin/crazyenchantments/version/85vV8W4U) | 80 多种自定义附魔，可围绕附魔书、商店组织玩法 | 更适合导师售书和任务奖励。与 SuperEnchants 二选一，首轮只开放小白名单 |
| [PowerGems 3.6.4.3](https://modrinth.com/plugin/powergems/version/Di5S3qjs) / [BlissGems 5.2.6](https://modrinth.com/plugin/bliss-smp-plugin/version/ELpkereU) | 前者主打初入服的宝石能力，后者提供 8 种宝石与两档成长 | 更适合短季活动。首登发放会影响新手任务，副手会与伙伴菜单冲突，两者分开试 |
| [ValhallaMMO 1.10.5](https://modrinth.com/plugin/valhallammo/version/ZIyh3jza) + [ValhallaTrinkets 2.9.1](https://modrinth.com/plugin/valhallatrinkets/version/K4xjEqh4) | [饰品说明](https://modrinth.com/plugin/valhallatrinkets)列出 18 类饰品及 36 份可导入配方。属性收益依赖 ValhallaMMO | 想做深度锻造和首饰套组时整套评估。36 份配方需要导入。采用这条线前先决定谁负责全部成长和配方 |
| [PaperArtifacts 2.0](https://modrinth.com/plugin/paperartifacts/version/d64KFD3P) + [CuriosPaper 3.0](https://modrinth.com/plugin/curiospaper/version/HxQy0XYD) | 45 种以上探险饰品和宝箱怪，最接近模组式饰品体验 | 暂缓。Artifacts 的 `plugin.yml` 硬依赖 `[CuriosPaper, Synthetix]`，CuriosPaper 自己只软依赖 Synthetix。[作者说明](https://modrinth.com/plugin/curiospaper)列出另行获取渠道，尚未核实 Synthetix 对应发布包和 26.3 兼容性 |

### 4. 职业和技能最多选一套主体系

| 体系 | 现成玩法 | 适合放在哪里 |
|---|---|---|
| [AuraSkills 2.4.1](https://modrinth.com/plugin/auraskills/version/hALUURBn) | 11 项技能，含 `zh-CN` 文本。可选采矿、采伐、耕作、钓鱼、炼金 | 主城生活熟练度候选。关掉重复的战斗加成、法力技能和界面后，再核对升级奖励 |
| [EliteMobs 10.9.25](https://modrinth.com/plugin/elitemobs/version/Jy7HjPkn) | 冒险者入门，圣骑士、狂战士、游侠、牧师、施法者五系，含转职试炼、三个主动技能、被动与职业资源 | [免费十章](https://nightbreak.io/content/story-mode-dungeons/)独立冒险服优先。可先沿用[基础装备熟练度](https://wiki.nightbreak.io/EliteMobs/skill_system/)，再测[职业树](https://wiki.nightbreak.io/EliteMobs/advanced_combat_classes/) |
| [Classes and Magie 1.12.0](https://modrinth.com/plugin/classes-and-magie/version/dUQHeLnK) | [5 职业、10 子职业、36 技能](https://modrinth.com/plugin/classes-and-magie)，配法力、工作、锻造和宝石。包内有施法、转职、职业升级事件 | 想用一套插件做完整转职可试。法英文本需汉化，F 切技能栏会占副手交换，1–8 和原快捷栏共用 |
| [RPGskills 1.0.24](https://modrinth.com/plugin/rpgskills/version/Aa9CE7sd) | [8 个原型 × 4 个定位，共 32 职业](https://chw3021.github.io/rpgskills-site/classes/)，另有团队挑战和物品体系 | 独立职业体验服候选。选 26.3 对应文件，英语、韩语和 Beta 资源包需验。职业多也会增加汉化、平衡和 Agent 适配量 |
| [ValhallaRaces 2.3](https://modrinth.com/plugin/valhallaraces/version/ZUHF9eDT) | 依赖 ValhallaMMO，默认 9 个职业，战斗、专业、采集各选一项 | 只在确定采用 ValhallaMMO 时加。新手进入就选种族，需与云城入住流程协调 |

**EliteMobs 的范围要显式检查。** [官方文档](https://wiki.nightbreak.io/EliteMobs/advanced_combat/)仍将进阶职业标为 Beta。`enableInAllWorlds` 默认关闭，但 `allowClassAbilitiesOutsideEliteMobsWorlds` 默认开启。即便只开放官方地图，也应核验公会、出生点和副本外能否用职业能力。施法者还依赖兼容的 FreeMinecraftModels 及其注册物品。内容预设、资源包和副本依赖见[剧情专题](quests.md)。

## 二、其他有价值的方向

- **自组合魔法。** [SpellCrafter 0.3.0](https://modrinth.com/datapack/spellcrafter/version/MRAkl6qO) 是 26.3 Alpha 数据包，能把法术收集、交易和组合变成探索玩法。适合在可丢弃的世界副本里体验，先观察对存档、计分板和性能的影响。
- **轻量魔杖。** [EmpireWand 1.1](https://modrinth.com/plugin/empirewand/version/3z5yxo3n) 发布页与包内名 `Wands 3.0` 不一致，先等作者确认版本映射。另一个常见项目 [MagicSpells 4.0-Beta-19](https://github.com/TheComputerGeek2/MagicSpells/releases/tag/4.0-Beta-19) 写明测试到 26.1.2 和 26.2，和本次选的 Magic 是两个项目。
- **传统 MMO 套件。** [MMOItems 与 MMOCore](https://docs.phoenixdevt.fr/mmocore/compatibility/mmoitems.html)适合装备品质、职业和技能树联动。[MythicLib](https://www.spigotmc.org/resources/mmolib-mythiclib.90306/) 的版本信息不足以推断三件能在 Paper 26.3 上整套通过，暂不要求购买。
- **美术与资源包。** [Oraxen 官方说明](https://github.com/oraxen/oraxen/blob/master/README.md)列出 26.3 支持，[Nexo 更新记录](https://nexomc.com/changelog)有 26.3 适配。与 CraftEngine 先选一个做资源管理，再谈高质量 3D 装备、图标、家具和招牌。这里只核对官方声明。
- **旧项目复用。** [仓内的 VortexRPG 接入说明](../../integrations/vortex-rpg/README.md)和[技能设计](../../docs/CHARACTER_SKILLS_DESIGN.md)可复用职业创意、伙伴动作和展示约定。旧桥接针对 1.21.1 / Youer 和特定文件补丁。[公开 1.2.10-alpha](https://modrinth.com/plugin/vortexrpg/version/IyV5SktI) 没列 26.3。保留原工程，待有对应构建再单独评估。

## 三、云城自己维护什么

### 让故事决定外观和关系，让服务器确认效果

[《第七盏灯不亮》现有剧情](../examples/quest/QuestPackages/qidenglamp/lamp.yml)已经记下三种个人结局。下面是**新增设计**，原剧情包、标签和存档都未更改。三件奖励同价值，后续允许通过回访解锁其他外观，不让玩家为了数值被迫选某个结局。

| 结局与已有标签 | 建议奖励 | 居民或伙伴如何回应 |
|---|---|---|
| 人人识路 · `end_posted` | 燕尾航图，提示已经造访过的渡口 | 孩子认出自己画的燕子，伙伴可提议带路 |
| 一人一灯 · `end_steward` | 守夜灯，显示今日轮值和下一次交班 | 灯塔守夜人记住玩家替过班，夜间还会给他留一份面包 |
| 七家夜饭 · `end_together` | 七家铃，向同意接收邀请的队友发出聚餐提示 | 七户人家轮流当东道主，伙伴可询问要不要带一道菜 |

奖励键用 `赛季 + 玩家 UUID + 章节`，同一章保存所选分支和奖励实例号。先登记待领取，再投递到个人收件箱。满背包、断线或重试时按实例号核对，已有实物不重复发放。角色记忆只写入已确认的经历，Qwen4 可以解释纪念品、推荐搭配和发起邀约，不持有控制台发物品权限，也不能凭对话改掉结局。

### 能复用的触发条件与事件

下面是按 [BetonQuest 3.3 法杖条件](https://betonquest.org/3.3/Documentation/Reference/Integrations-List/MMO/Magic/)与 [AuraSkills 集成](https://betonquest.org/3.3/Documentation/Reference/Integrations-List/MMO/AuraSkills/)写的独立片段。只在对应插件已加载的测试包加入该段，未安装 AuraSkills 时只保留 `conditions` 下的 `shows_healing_wand`。`auraskillsxp` 这里表示给 5 点经验。奖励动作必须由单次完成条件保护。片段仅做设计说明，尚未加载到服内。

```yaml
conditions:
  shows_healing_wand: "wand hand spells:heal:1"
  knows_the_river: "auraskillslevel fishing 3"
actions:
  reward_fishing_xp: "auraskillsxp fishing 5"
```

通过 `javap` 读取上述发布包的公共方法，下面三个钩子可用来写桥接原型。它们属于不同插件，监听器应按插件是否存在分别注册。

| 来源 | 读取什么 | 用途与边界 |
|---|---|---|
| `com.elmakers.mine.bukkit.api.event.CastEvent` | `getMage()`、`getSpell()`、`getContext()`、`getSpellResult()` | 取得施法者、法术和结果，和目标的实际状态变化核对。起手事件只用于演出 |
| `com.ssomar.score.api.executableitems.events.ExecutableItemActivateEvent` | `getPlayer()`、`getExecutableItemId()`、`getActivatorId()`、`getSourceEvent()`、`isCancelled()` | 事件类在 SCore 包中。按稳定 ID 识别道具，忽略取消事件，再核验世界、归属与冷却 |
| `dev.aurelium.auraskills.api.event.skill.SkillLevelUpEvent` | `getPlayer()`、`getSkill()`、`getLevel()` | 第一次达到阈值时通知导师。重登时再查等级兜底，避免漏掉对话 |

### 六项属性和五门专业

[云城设计](architecture.md)保留生命、攻击、法术强度、护甲、移速、暴击率。每个场景明确谁计算最终结果。主城物品有稳定模板 ID、实例 ID、版本、词缀、绑定者和来源，名字与说明只作展示。野外效果由选定的插件执行一次，伙伴擂台只读取开赛时允许的属性快照与策略，停掉外部被动、套装触发和临时增益。首期擂台用统一属性验证策略，之后再评估装备影响。

| 云城专业 | 现成可用 | 云城仍要写 |
|---|---|---|
| 采矿 | AuraSkills `mining` | 晶矿谷矿脉来源、防重复计件 |
| 草木采集 | `foraging`、`farming`、`fishing` 选用 | 哪些作物和鱼计入专业，三项经验怎样折算，禁止重复记账 |
| 锻造与炼金 | `alchemy` 覆盖炼金的一部分 | 锻造图纸、工坊权限、材料扣除与装备生成 |
| 星光附魔铭文 | `enchanting` 或独立附魔插件 | 伙伴符文槽、铭文来源、擂台白名单 |
| 茶饮与烘焙 | 物品引擎提供成品和外观 | 茶谱、限时效果、伙伴口味、好感及送礼频率 |

### 玩家、Agent 和居民的差异

- **真人与通过 Mineflayer 登录的独立玩家**均按服务端玩家权限校验。协议桥只负责可连接的协议差异。模型包图标、虚拟菜单、技能栏和输入节奏要另外验。给 Agent 提供可读的技能 ID、合法目标与冷却查询。
- **托管假玩家**单测登录事件、背包、经验、施法者身份和登出保存。缺少真实客户端时，不依赖需要 GUI 或资源包确认的能力。不通过就只开放已验证动作。
- **Paper 生物伙伴和村民**没有普通玩家背包与职业档案。云城核心维护伙伴装备槽、角色技能清单、冷却与目标权限。优先复用能接受实体施法者的接口，逐项验证。玩家专属逻辑由专用伙伴动作实现。普通居民保留 Brain 日常，远处不运行每人一套技能循环。
- **界面和模型服务**由云城统一安排快捷栏与提示优先级。NPC 之间仍用文字，近处语音走 SVC。无需更换 Qwen4 视觉模型、262144 上下文或现有 CPU 语音链路。

## 四、隔离验证顺序

### 先关自动资源包，再试原版客户端

以下为核对发布包中默认配置后提出的**测试覆盖项**。分别合并到各自的配置中，保留其他字段。无需为试验连接现役服务器。资源包会影响模型、法术图标和字体，关闭自动下发后仍须真机看一遍。

```yaml
# Magic/config.yml
enable_resource_pack: false
```

```yaml
# ExecutableItems/config.yml
enableTexturesPack: false
texturesPackRequired: false
selfHostPack: false
downloadTexturesPackAtTheNextLoading: false
```

Magic 默认启用资源包。EI 上述四个开关在核对包里均默认为真。`texturesPackRequired` 只管是否强制，关闭它仍可能继续推送。SCore 的独立界面包也需保持关闭。后续全服最多选一个资源包分发入口，主城用原版材质、可读名称、普通文字和菜单提供退路。插件内部更新检查和其他下载另行审查，这几个开关无法保证插件完全不联网。

```yaml
# EliteMobs/AdvancedCombatSystem.yml，仅用于独立冒险服的职业试验
enabled: true
enableInAllWorlds: false
allowClassAbilitiesOutsideEliteMobsWorlds: false
```

**离线核对结果。** 文中 4 段 YAML 均能解析。Magic 的 1 项和 EI 的 4 项资源包开关已逐项对照发布文件。EliteMobs 10.9.25 的 `AdvancedCombatSystemConfig.class` 也包含上述两个范围开关。YAML 解析不检查 BetonQuest 指令语义，不能证明拒绝包后仍可游玩或跨世界限制已经生效。

### 分批通过再合并

| 顺序 | 在独立空服或可回滚副本中验证 | 通过条件 |
|---|---|---|
| 0 | 固定 Paper、JDK、发布哈希。记录仅有剧情和核心时的启动日志、MSPT、存档体积与网络请求 | 列清依赖、下载行为和资源包归属。无现役账号、存档或密钥 |
| 1 | BetonQuest + Magic，测导师识别、治疗、拒绝包、受保护区域和任务重登 | 无资源包也能识别关键道具与完成主线。施法失败、目标错误和重复对话不会错误结算 |
| 2 | 新快照单测 EI + SCore，再与第一组同服。各一件装备和一个结局纪念品 | 验左右手、潜行、切栏、NPC 对话、玩家死亡、满包、交易、丢弃、重登。一次操作只触发一套逻辑 |
| 3 | 只选部分 AuraSkills 生活技能，附魔二选一后另测 | 商铺产出、交易价格、经验、法力与 HUD 各只有一个来源。关闭技能后无遗留加成 |
| 4 | 真人、外部 Agent、托管假玩家、生物伙伴、村民逐种验，对照无技能和集中施法时的 MSPT、实体数、发包量 | 每种身体列出通过与禁用的动作。区块卸载后没有残留召唤物和计时任务，远处居民没有逐人轮询 |
| 5 | 单独进程测 EliteMobs 免费十章及 FMM。先过第一章再开进阶职业，测公会、离开副本、断线重入、奖励回收 | 职业不越界、资源包要求明确、副本装备不回流、主城玩家档案不受影响 |

**选型止损点。** 若 Magic 在无包模式无法辨认关键图标，先用原版菜单替代选课，仍不通就把魔法学院移进可选冒险场景。若 EI 免费版触发限制挡住三件纪念品，直接由核心插件按物品 ID 处理。只有决定量产词缀、套装和强化时，再评估付费装备系统。
