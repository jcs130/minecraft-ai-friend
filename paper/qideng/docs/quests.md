# 栖灯云城 · 任务剧情与 RPG 插件选型

2026-12-14（北京时间）｜Paper 26.3 #277 · JDK 25｜[总设计](../README.md) · [村民社会](architecture.md#居民日常) · [Agent 与伙伴](architecture.md#身体与控制权)

**想尽快玩到完整故事，先试 EliteMobs 免费十章。想让人记住云城里的居民，主城先用 BetonQuest 3.3.0 做原创剧情。** 两套内容各有一条完整的故事，分开验证，不以购买或完成前一套为前提。先不加职业与第二套经济。

- [中文原创样包《第七盏灯不亮》](../examples/quest/) · [安装和验收说明](../examples/quest/README.md) · [可编辑剧情](../examples/quest/QuestPackages/qidenglamp/lamp.yml)
- [免费十章发布页](https://nightbreak.io/content/story-mode-dungeons/) · [公会大厅等免费内容](https://magmaguy.itch.io/em-free-content) · [当前下载目录](https://wiki.nightbreak.io/EliteMobs/dungeons/)

装备与后续成长见[装备、武器、技能与魔法插件选型](items.md)。里面给三个结局分别设计了燕尾航图、守夜灯和七家铃，也列出了已有的 BetonQuest 法杖、熟练度条件与需要另写的施救判定。当前剧情样包仍可单独使用，不含这些新增奖励。

## 一、哪些内容已经有开头和结局

三套成品都用 EliteMobs，发布页都列出 Minecraft 1.21.4 至 26.3。安装基础插件后还须单独导入地图与任务内容包。价格采用核查时的官网单买标价，购买和部署均未进行。

| 内容 | 开场、推进和收束 | 规模、花费与接入 |
| --- | --- | --- |
| [10 Story Mode Dungeons](https://magmaguy.itch.io/em-story-mode-dungeons) | 从冒险者公会接到村庄告急的消息。沿洞窟、矿道和桥梁进入失落的矮人城，在采石场恢复升降机，顺着深矿线索找到下界的虚空之钟。第十章收束事件 | **免费，10 项连续任务、10 座独立副本**。版本 25，按队伍选择的等级缩放，三档难度。适合先验证组队、断线和首尾任务 |
| [Primis Adventure](https://nightbreak.io/content/primis-adventure/) | 遭遇海难后从渔村求生，接触彼此不和的聚落，在矿区、冰村、遗迹和竞技场逐步查清阴谋。身份从外来者转为当地认可的英雄 | **30 项主线，105 项任务合计**。0–20 级，可单人，€9.99。最适合喜爱人物、城镇和长线探索的玩家 |
| [The Oasis Adventure](https://nightbreak.io/content/the-oasis-adventure/) | 接续 Primis。一次补给停靠卷入沙漠诅咒，走访聚落和港城，最终进入金字塔查清源头。另有隐藏的四段委托 | **23 项主线，75 项任务合计**。15–30 级，可单人，€9.99。[作者介绍](https://magmaguy.itch.io/elitemobs-oasis)与[任务攻略](https://wiki.nightbreak.io/EliteMobs/oasis_info/)可核对 |

**Primis → The Oasis 合计 53 项主线、180 项任务，单买合计 €19.98。** 两作的等级有重叠，适合打完前作主线后自然换区。免费十章是另一条独立故事。三套按公开目录合计 190 项任务，不能把它们宣传成同一部连续 190 章的剧情。

### 免费十章从哪儿开始

先给隔离副本服准备免费的 Adventurer’s Guild 大厅和任务入口，向 Manager Wallitz 接第一单。另导入十章包。按[官方章节表](https://magmaguy.itch.io/em-story-mode-dungeons)依次解锁，以下为中文工作名。

| 序章与阶段 | 关卡 | 应该验证的体验 |
| --- | --- | --- |
| 1–2 村庄与洞穴 | The Climb → The Cave | 公会能接、首关能交、第二关能解锁。玩家离队后仍能找到下一步 |
| 3–4 地下通路 | The Mines → The Bridge | 顺着矿区线索穿桥。验证中途死亡、队友晚到和个人进度 |
| 5–6 矮人旧城 | The City → The Palace | 连续推进城市与王宫事件。多人只给符合条件的角色记进度 |
| 7–8 深入矿井 | The Quarry → The Deep Mines | 升降机与深矿场景是模型、资源包、重连和卡点的重点 |
| 9–10 终局 | The Nether Wastes → The Nether Bell | 最终交付后确认章节完成、奖励记录、回程，以及复玩是否重复触发首通 |

### 中文文本核对

[EliteMobs 翻译说明](https://wiki.nightbreak.io/EliteMobs/faq/#how-do-i-use-the-elitemobs-translations)说明 10 系使用 CSV。[语言更新器](https://github.com/MagmaGuy/EliteMobs/blob/c851be9234c35e0024b9c89e3490a62df58d86b8/src/main/java/com/magmaguy/elitemobs/config/translations/TranslationUpdater.java#L35-L44)列出 `chineseSimplified`。本轮实际读取作者的[简体中文 CSV](https://magmaguy.com/api/elitemobs_translations/chineseSimplified.csv)，表头为 `key,en,zh_cn`。按前缀和接取对话、完成消息、任务介绍三种字段筛选，再检查简中列是否含汉字。

| 前缀 | 含接取文本的任务编号 | 含完成文本的任务编号 | 上述三类文本中含汉字的行数 |
| --- | ---: | ---: | ---: |
| `story_dungeons_quest_` | 10 | 10 | 131 / 131 |
| `primis_` | 105 | 105 | 1116 / 1116 |
| `oasis_` | 75 | 75 | 697 / 697 |

这是语言文件覆盖证据，不能证明所有场景、物品名称、占位符和客户端换行均正常。快照 SHA-256 为 `d3e4ccec3c589e331ff236edd88fb6be6f906ef8061a5dbd5a79ea5a80c32d84`。联测时先确认语言列表中有对应名称并切换到简中，逐项看首章接取、追踪、末章交付与回程。

### 为什么把 EliteMobs 放在隔离环境

- **版本。** 选 [EliteMobs 10.9.25](https://modrinth.com/plugin/elitemobs/version/Jy7HjPkn)。十章和 Primis 均列 [FreeMinecraftModels](https://wiki.nightbreak.io/FreeMinecraftModels/setup/) 为需求。Primis 另写明特定模型与飞行需要 FMM ≥ 2.12.9、EliteMobs ≥ 10.9.10。Oasis 页面列出 EliteMobs 和 LibsDisguises。以具体包清单核验，不把 FMM 或伪装插件整组记为已通过。
- **画面。** [官方安装说明](https://wiki.nightbreak.io/EliteMobs/setup/)列出模型、伪装和资源包的分工。具备模型的内容可配 [ResourcePackManager 2.4.16](https://modrinth.com/plugin/resourcepackmanager/version/t5bwFkfE)，另验 LibsDisguises 及其所需依赖。资源包和客户端模组分开看。拒绝包时必须检查关键目标能否被发现、点击、完成。若不可用，保留纯净主城，副本单独标明视觉要求。主线不能依赖自愿包。
- **全服影响。** 同一份[安装说明](https://wiki.nightbreak.io/EliteMobs/setup/)指出当前版本启动时可能把 `spigot.yml` 的 `settings.attribute.maxHealth.max` 提高到 `1.0E15`。这是属性上限。另有自然精英、装备、货币和副本世界管理。仅在同一进程多开一个世界不能隔离这些改动。先用单独测试目录和进程，试完再决定是否值得长期维护独立副本服。
- **结算。** Elite Coins 和副本装备先留在副本内，不接通灯币、星辉印或主城排位。大厅、野外、东擂台禁止被自然精英或外来属性接管。官方内容可用发布页的手动导入方式，避免一次性拉取全量内容。

## 二、插件按职责选，避免重复记进度

下表中的版本标注来自对应发布物元数据。已核对的正式版本均明确列出 26.3；候选组件仍需组合联测。

| 插件 | 能给云城增加什么 | 决策 |
| --- | --- | --- |
| [BetonQuest 3.3.0](https://modrinth.com/plugin/betonquest/version/GevYWxIb) | 多分支对白、条件、标签、日志、菜单、目标。JAR 内含简中语言文件 | **主城首选。** 使用独立原创故事。不要用 3.4 开发构建替换首轮基线 |
| [FancyNpcs 2.12.1](https://modrinth.com/plugin/fancynpcs/version/LigxTtVw) | 固定公会书记、渡口售票员等需要稳定点击目标的角色 | [BetonQuest 3.3 集成](https://betonquest.org/3.3/Documentation/Reference/Integrations-List/NPCs/FancyNpcs/)要求 ≥2.4.2 且 <3.0.0。已有具名村民时直接桥接原角色，避免两个同名 NPC |
| [Questborn 2.0.4](https://modrinth.com/plugin/questborn/version/cj8dSbpg) | 随包有 **78 个任务 YAML**，含新手链 12、建筑链 12、日常 23、周常 18、全局 8、示例 5 | 适合现成的生活委托。实查未见内置简中语言文件。先挑选并汉化，核对奖励和任务区域。不要把 78 个文件当成长篇连续剧 |
| [NotQuests 7.0.0](https://modrinth.com/plugin/notquests/version/RokayyvV) | 分支目标、阵营声望、NPC 对话、可视化界面，含简中。所选 Paper JAR 声明 API 26.3 | 倾向把任务交给策划用 GUI 维护时作为 BetonQuest 的替代候选 |
| [Quests 5.3.2](https://modrinth.com/plugin/quests.classic/version/fD1cWOQu) | PikaMug 的传统分阶段任务，含简中。适合交付、探索、跑腿 | 轻任务替代候选。与 LMBishop 的同名项目分开识别 |
| [AuraSkills 2.4.1](https://modrinth.com/plugin/auraskills/version/hALUURBn) | 采集、农业、钓鱼等技能成长与属性反馈，含简中 | **第二阶段。** 先选生活技能，关掉与竞技公平冲突的加成。区分玩家、伙伴与假玩家的经验归属 |
| [ValhallaMMO 1.10.5](https://modrinth.com/plugin/valhallammo/version/ZIyh3jza) | 更深入的角色成长、制作、队伍与难度变化 | 如果野外要转向重 RPG，再与 AuraSkills 二选一。避免同时上两套成长曲线 |
| [MythicMobs 5.14.0](https://modrinth.com/plugin/mythicmobs/version/ionz4v5c) | 原创遭遇、阶段事件与自定义生物 | 只在自编野外章节确有需求时增加。无须为了十章故事再装一套副本逻辑 |
| [BeautyQuests](https://modrinth.com/plugin/beautyquests/version/lWzTYFNY) / [Typewriter](https://modrinth.com/plugin/typewriter/versions) | 可视化任务或叙事工具 | 本轮前者 26.3 发布记录为 alpha，后者可查的 Modrinth 版本未列 26.3。暂不进入首测 |

**可落地的三组组合。** 纯剧情样机仅用 BetonQuest。主城加现有设计中的云城核心、可选 SVC、按需选择固定 NPC。独立副本另验 EliteMobs 及内容包依赖。日常委托由核心或一个选定的任务引擎负责，同一张订单没有第二个结算入口。

## 三、把任务与当地居民连起来

### 先沿用主仓有证据的设计

旧[三章说明](../../docs/RPG_STORY.md)是早期情况。主仓 `172f77bf9` 的 [rpg-story.yml](../../plugins/AgentFriend/resources/rpg-story.yml) 已是 revision 15。解析结果为 8 个 NPC、7 个章节定义和 14 个支线条目。其中 5 幕按前置关系相接，共 17 个阶段，另有 2 段独立衔接内容。支线包括工匠、探索、试炼、远征。不能把 7 个章节全部算成连续主线。

[任务规则](../../plugins/AgentFriend/src/org/afuhome/agentfriend/RpgStoryRules.java)和[剧情呈现](../../plugins/AgentFriend/src/org/afuhome/agentfriend/RpgCampaign.java)与 fork 对应文件及上述 YAML 三份哈希逐项相同。用本地 JDK 21 隔离编译纯规则与两组测试，RpgStoryRulesTest 通过 45 项，ConquestStoryRulesTest 通过 16 项。只验证进度判定，没有启动旧服或证明 AgentFriend 可在 #277 整包运行。

云城值得复用的做法有三件。给玩家显示唯一明确的下一步，浏览说明不会自动接单，支线履约和主线转折分别取证。旧地图坐标、存档、角色档案与其他世界的楼层依赖不跟着迁入。

### 原创单元剧《第七盏灯不亮》

南桥悬赏修复第七盏灯，雾里一艘迟归的船不停敲六声。玩家既可以追查茶摊多出来的那份夜宵，也可以向修灯人核对铃声。故事解决当晚的航路危机后，还要决定下一晚由谁负责。

| 章节 | 样包里实际能做的事 | 将来接入真实世界时 |
| --- | --- | --- |
| 一 · 南桥 | 读告示，选择找青禾或小乔 | 伙伴领养或首场复赛之后，自愿在桥头接取。保留五分钟首战目标 |
| 二 · 两份夜宵 / 断掉的铃 | 茶摊线查验面包，码头线查验线，得到不同口供 | 原居民有作息，玩家能预约或留条。临时缺席时有备用线索 |
| 三 · 雾中的答复 | 可以核对航图或尝试点亮第七盏灯。伙伴能提醒误判，允许纠正 | 由插件验证交互目标与个人剧情进度。保持桥灯为个人视觉表现，避免影响其他玩家 |
| 四 · 船靠岸了 | 解决当晚危机，阿澈带回一名提出关键问题的孩子 | 实际靠岸与对话送达分成两条事件，不能只凭模型一句话判定 |
| 五 · 谁来守桥 | 可以补听另一位证人，带纸提出轮值，最终决定前允许返回 | 玩家和居民逐人同意，履约后更新关系。选择个人守夜不自动给玩家建立现实时间义务 |
| 终章 | 《人人识路》、《一人一灯》、《七家夜饭》三个互斥结局，重新打开会回看本人的结局 | 后续一周在茶摊出现不同话题、值班表或署名。个人结局不直接改写全服历史 |

**样包边界。** 当前是中文菜单与对话式任务，所有角色由夜航簿呈现。物品只查验随身持有，未要求玩家交付或消耗。没有联动真实地图、AI、语音、独立伙伴实体、经济或副本。只需上述剧情引擎即可作隔离验证，未在运行中的 Paper 上验证。主城与野外主线均不依赖冻结的圣塔。

### 角色服务、任务引擎和副本谁说了算

| 数据 | 唯一负责方 | 云城的使用方法 |
| --- | --- | --- |
| 个人主线、线索、不可逆选择 | BetonQuest 主线标签，内容带版本 | 同一玩家仅有一个结局。在服务端校验个人任务状态后才显示后续对白。普通玩家和代理不获 `/bq` 管理权限 |
| 真实地点、物品、身份、订单与奖励 | 云城核心插件 | 以真实操作为依据。玩家明确授权才能委托 Agent 取货，关键选择由玩家本人确认 |
| 副本任务、难度与原生掉落 | EliteMobs | 副本服只发回经核实的完成凭据。主城只发自有的纪念内容，避免双发装备或货币 |
| 居民观点、对话和记忆 | 服务端居民服务与 Qwen4 | 只取当前人物亲历、允许公开的事实和已经解锁的线索。固定关键对白与选项都有可用文本，模型可补充语气、提示和后记 |
| 服务器公共变化 | 单独的公会项目账本 | 多名玩家完成不同结局时仍可共存。公共修桥采用累计贡献或投票，按赛季只落地一次 |

**适配时要检查的接口。** 从实际发布包确认了 BetonQuest 的 `PlayerTagAddEvent`、`PlayerTagRemoveEvent` 和 `PlayerConversationEndEvent`。对话结束有可能是中途退出，进度以对应标签读回为准。Questborn 有 `QuestCompleteEvent`，能读取玩家和任务。EliteMobs 的 `QuestObjectivesCompletedEvent`、可取消的 `QuestCompleteEvent` 与 `QuestRewardEvent` 分属不同环节，不能同时触发三次发奖。遇到选奖、取消或中途断线要回查原系统。跨服桥接待开发，不能把 Bukkit 事件直接当成另一进程已经提交的证据。

**Agent 参与规则。** 自带 Mineflayer 的独立玩家可以用自己的身份接任务。服务端假玩家先不计入全服人数、投票和首通奖励。普通伙伴、村民默认只承担授权协助与剧情角色。十章副本先验原生 Java 真人，再测组队 Agent。旧协议缺少模型或菜单映射时保留主城文字与手动途径。

## 四、联测从小到大

1. **中文样包。** 空白测试服只加 BetonQuest 3.3.0，按样包说明跑两条调查路线、三种结局、缺物品、断线和双人独立进度。样包测试不需要付费内容或额外客户端模组。
2. **第一座免费副本。** 新测试目录核对 EliteMobs 启动前后配置、自然生物、命令与经济，再导入大厅和十章包。用两个角色验证接取、进入、死亡、重连、交付、选奖和下一章解锁。分开测接受与拒绝资源包。
3. **完整通关。** 顺序完成十章，以任务 ID 记录中文覆盖、卡点、重复领取、回城和组队归属。确认不影响主城经济与擂台规则后，再考虑 Primis。若玩家喜欢人物和探索，多于频繁刷副本，就优先丰富中文主城支线。
4. **扩展。** 加一条生活路线和一项跨日委托，验证离线居民不会虚构生产、重复接单。最后再加职业、首领和多人公共项目。每次对比服务器耗时、内存、区块与语音延迟。

本轮仅检查公开资料、发布包、语言文件与仓库源码，并在工作区提供设计及中文样包。没有购买内容、绑定第三方账号、安装到服务器、导入地图、启动或连接游戏、模型及其他现役服务。
