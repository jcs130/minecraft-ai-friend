# 栖灯云城 · 居民与伙伴的装备、学艺和自主决策

2026-12-14（北京时间）｜Paper 26.3 #277 · Java 25｜[服务器设计](../README.md) · [居民社会](architecture.md#居民日常) · [伙伴身体](architecture.md#身体与控制权) · [插件对照](items.md)

**普通村民就可以学技能、选装备、主动施法。不必把全城居民改成假玩家。** 第一轮让一名码头药师在原村庄生活，她与玩家结伴后仍用原来的身体和档案。她会为出行选衣服、向导师请教、途中主动照顾同伴。分别用 Paper 管穿戴，MythicMobs 管指定队友的技能，Magic 做自用法术与学习实验。三条路线可以独立验证。

## 1. 伙伴关系怎么改变玩法

**居民是角色，伙伴是关系，身体是此刻出现在世界里的实体。** 三者分开保存。药师能和玩家约好同行，也能因值班推迟出发，或说“我跟你去旧灯塔，日落前得回来给船队换药”。结伴、分别和再会都不会抹掉她的老师、同事、学过的技能和自己的物品。只有借用的物品按约定归还。玩家换线后，药师仍可以回到村里当班。

| 情境 | Qwen4 能自主选择 | 云城插件确认并执行 |
|---|---|---|
| 出发前 | 比较天气、目的地、个人喜好与队友分工。选防雨外套，或保留朋友送的披风 | 只提供可穿、可用且获准的物品实例。核对体型、槽位、绑定、借用期限和装备版本。价值判断可由角色做，数值由服务器算 |
| 有空进修 | 在附近导师能教的课程中选一种，约好时间。也能选择先完成手头工作 | 预留课程名额，检查前置、代价、到场、练习结果。毕业事件写入技能簿，记录导师、地点和时间。模型说“我会了”不能解锁 |
| 探索途中 | 看见队友受伤，选择现在帮助、靠近后帮助、保留法力或呼叫别人 | 慢动作允许模型临时发起。高时效动作由已选择的应对规则触发。重查同意、世界、距离、视线、目标、冷却、法力与当前工作 |
| 回城复盘 | 根据成功或失败的经历调整下次准备，邀请朋友一起上课 | 只记录确认过的效果。受助者单独记一条见闻。现场其他居民按可见性记忆，不广播私人计划 |

**一个具体现象。** 两位居民都学会了照护。药师偏稳妥，出发前选“队友生命不高于 60% 时照护”。另一位重视节省，选 40%。队友剩 54% 时，前者已经准备出手，后者继续观察。若此时对方拒绝，二人都停手。阈值是示例可选项，服主可另设。紧急时不用等模型完成新一轮推理。

## 2. 这些插件实际能复用到哪一步

以下结论依据[锁定的发布文件](releases.csv)及其中的接口和方法体。**直接**表示有面向实体的入口，仍需联机验证。**部分**表示只能拿到某个环节。**玩家**表示所核对的关键入口按玩家工作，尚未找到该版本对普通村民的等价入口。

| 组件 | 村民与普通 Mob 伙伴 | 复用边界 |
|---|---|---|
| [Paper EntityEquipment](https://jd.papermc.io/paper/26.3/org/bukkit/inventory/EntityEquipment.html) | **直接** | 读写装备槽。可监听 `EntityEquipmentChangedEvent`。存得进去、原版属性有效、客户端看得见、触发自定义效果分别验收 |
| [MythicMobs 5.14.0](https://modrinth.com/plugin/mythicmobs/version/ionz4v5c) | **直接，首选定向技能** | [BukkitAPIHelper](https://www.mythiccraft.io/javadocs/mythic/io/lumine/mythic/bukkit/BukkitAPIHelper.html) 接受实体、触发者、目标集合与位置。旧版网页用来查概念，5.14.0 实包已核对 `GenericCaster` 分支。普通村民无需注册成 Mythic 怪物。依赖专有怪物状态的技能仍要单测 |
| [Magic 11.3](https://www.curseforge.com/minecraft/bukkit-plugins/magic/files/9494188) | **直接创建施法者，成长部分复用** | `MageController.getMage(Entity)` 能给实体取得法师对象。[Mage](https://github.com/elBukkit/MagicPlugin/blob/main/MagicAPI/src/main/java/com/elmakers/mine/bukkit/api/magic/Mage.java) 有施法、属性和冷却入口。非玩家持久化、法力和可用法术要另验，首测固定对自己生效的静息术 |
| [ExecutableItems + SCore](https://github.com/ssomar1607/Gitbook/blob/main/executableitems/developer-api.md) | **部分，物品模板** | 可用 `buildItem(1, Optional.empty())` 生成没有玩家创建者的样品。依赖玩家占位符的模板另测。权限、冷却和常用激活事件接收 `Player`，穿上后不能推定右键、套装或主动效果会触发 |
| [云物品](https://cloud.plugins.wiki/docs/items/config/skills) / [SuperEnchants](https://modrinth.com/plugin/superenchants) | **部分，逐条验证** | 前者仅核对文档，可参考物品模板，未购入验证。后者能读物品附魔，`levelOf`、`cooldownRemaining` 使用玩家，事件继承 `PlayerEvent`。原版属性和插件触发分开测 |
| [AuraSkills 2.4.1](https://wiki.aurelium.dev/auraskills/api) | **玩家成长** | `getUser(UUID)` 获取技能用户。UUID 参数不能证明任意生物会自动获得档案、升级与技能执行。居民另记专业熟练度 |
| [Classes and Magie 1.12.0](https://modrinth.com/plugin/classes-and-magie/version/dUQHeLnK) / [EliteMobs 10.9.25](https://wiki.nightbreak.io/EliteMobs/advanced_combat/) | **玩家职业** | 实包分别为 `CykClassesAPI.castSkill(Player, String)` 和 `BukkitClassAbilityEngine.execute(Player, …)`。后者是内部类。EliteMobs 自己的怪物能力与玩家转职链分开看 |
| [BetonQuest 3.3](https://betonquest.org/3.3/Documentation/Reference/Integrations-List/MMO/Magic/) | **部分，剧情事件** | 人类玩家的导师对话、持杖检查和章节继续使用。NPC 的学习记录由角色服务写入，必要时触发玩家可见的剧情，避免把同队玩家的进度算到伙伴名下 |
| RPGskills、Valhalla、宝石及饰品 | **未确认普通实体接口** | 暂不接管 NPC 的成长。只有玩法确实需要玩家界面与账号时，才用一个登录 Agent 和一个 FPP 样机比较。FPP 暴露玩家对象仍须核对档案加载、权限、输入与保存 |

### 三个会直接改变设计的细节

1. **村民会清空自己的主手。** 对照 [Mojang Java 26.3 清单](https://piston-meta.mojang.com/v1/packages/a49f7d618fe9028d0a983d6dc24c8194b0e5dfb7/26.3.json)中的原版客户端，校验 SHA-1 后离线查看共享逻辑。`ShowTradesToPlayer.displayAsHeldItem` 改写主手，`stop` 调 `clearHeldItem` 写入空物品。交易时应让出显示，库存和真实实例留在角色档案。`VillagerRenderer` 有头部、职业、抱物层，未见玩家式全身护甲渲染层。不要把贵重物品唯一副本托付给主手，也不承诺穿戴后村民会像玩家那样换装。
2. **Magic 取到法术并不证明已经学过。** 实现类 `Mage.getSpell` 可按需创建并缓存实例，`Mage.hasSpell` 检查该缓存。学习镜像用 `mage.getProperties().addSpell` 和属性上的 `hasSpell`，角色技能簿为准。11.3 默认 `save_non_player_mages: false`。`Mage.isCostFree()` 在 `getPlayer() == null` 时返回真。法力成本和冷却分开处理，不能假定全部冷却也被免除。Magic 的 `base_npc` 示例会改动 AI 和目标，不直接套给保留日程的居民。
3. **MythicMobs 返回 true 也可能没有施放。** 5.14.0 的 `BukkitAPIHelper.castSkill` 完整重载会先检验 `Skill.isUsable`。不可用时跳过 `execute`，仍然走到返回真。原型把明确获准的队友同时作为第三个参数与唯一目标，模板用 [@trigger](https://wiki.mythiccraft.io/mythicmobs/Skills/Targeters/Trigger)。结合 [heal](https://wiki.mythiccraft.io/mythicmobs/skills/mechanics/heal) 事件、请求号、实际目标与生命变化判断结果。不要用追踪目标替代友方目标，也不要让角色为了施法而改变村民原版的关系与寻路。

**外形方案。** 普通居民保留职业外观。需要看见换装的人形伙伴，可单独试一具负责行走的 Mob 加 [Mannequin](https://jd.papermc.io/paper/26.3/org/bukkit/entity/Mannequin.html) 外观，核对装备可见性、动作和同步开销。Mannequin 属于 LivingEntity，不能直接当带寻路的 Mob。只有身体拥有碰撞、生命、背包和施法权，展示层不生产额外掉落。动物伙伴按物种定义可用槽，不能用统一人形护甲模板套全城。

## 3. Qwen4 如何做决定

每位角色保存一套数据，共用同一个服务端模型。旧接口的 `ownerUuid` 仅用于需要玩家授权的资源。普通居民可没有关联玩家，组队关系另表维护。关系终止后撤销借用、跟随与共享箱权限，角色自己的学习进度保留。

| 数据 | 建议最小字段 |
|---|---|
| 角色与关系 | `characterId`、同伴双方、共同任务、同意范围、开始与结束时间。角色自己的职业、偏好、承诺和社交记忆仍用居民服务 |
| 当前身体 | `bodyUuid`、`generation`、世界、控制器、有效期。换身体先收回旧代次的执行权，再恢复允许的技能镜像 |
| 装备 | 物品唯一号、模板、归属人、借用条款、当前容器与槽位、状态版本。每个实例同一时刻只能在一个地方 |
| 技能 | 角色、技能 ID、级别、导师、凭证、熟练度、法力、下次可用时刻。角色的职业与村民原版交易职业独立 |
| 动作回执 | `requestId`、参数指纹、计划版本、动作、目标、资源预留、事件、结果。用请求号防止重复投递 |

### 出发与临场分开处理

1. **收集选项。** 在主线程读取当前角色和相邻世界，先排除不可穿戴、无权借用、没法学习和不允许帮助的对象。只把可见经历与有限选项发给服务端 Qwen4。装备比较提供实际效果摘要，不靠模型从贴图或名字猜数值。
2. **模型做选择。** 例如药师选雨衣、向医馆导师预约照护课，并说明希望保存一部分法力。换装、报名、结业各有独立回执。只有学完才向模型提供照护策略。没有合适选项时允许保留现状或提出替代安排。
3. **执行策略。** 模型可以选立刻施放、约定条件触发、保留法力或停止。输入只有服务端给出的候选 ID。服务器补齐请求号、控制代次、有效期和当前版本，绝不执行自由文本、控制台指令或模型自拟的技能参数。
4. **主线程复查。** 在 `Bukkit.getScheduler().runTask` 中查当前实体和授权。进入预留状态后，调用一个对应插件。技能在多个插件出现时只选一个结算来源。预留不等于永久消耗。无响应先待核对，不换号重放。若触发原版紧急避险、正在交易或目标撤回同意，停止尚未开始的动作。
5. **确认结果。** 比对请求号、施法者、目标、效果及生命变化。有竞争来源、元数据丢失或延迟不明时，不自动记功或补发。已明确无效果才返还预留。成功后写入关系与经验。纯视觉演出失败不重复施法。

以下是模型选出的部分，三个请求发生在不同时间。具体账本、世界坐标、预算与时限由服务端掌握。

```json
[
  {"action":"equip","candidate":"raincoat_7"},
  {"action":"apply_lesson","candidate":"clinic_care_01"},
  {"action":"choose_reaction","candidate":"care_at_40","ally":"crew_02"}
]
```

**规模控制。** 初次在 12 位居民中只激活药师和一位同伴。出发、遇到新情况、可学习和回城复盘才请求模型。近处急事由服务端按已选规则处理。远处居民用排程推进生活，不为每个人建一个模型进程、常驻施法者或持续加载的区块。Qwen4 的图像和 262144 上下文能力保留，居民文字交流及近处 SVC 语音沿用现有方案。

## 4. 离线样例和验收

| 文件 | 已验证 | 尚待隔离服验证 |
|---|---|---|
| [CompanionAdapters.java](../examples/abilities/CompanionAdapters.java) | 用 ECJ 3.45.0、`-25 -proc:none -d none`、Paper API #277、Magic 11.3、MythicMobs 5.14.0、SCore 5.26.12.8 和 Paper 编译依赖做接口编译，退出码 0 | 这是适配器片段，未注册监听器、权限或持久化层。编译不代表启动和效果通过 |
| [mythic-skills.yml](../examples/abilities/mythic-skills.yml) | 单体照护配置。调用带请求号的重载，示例提供事件匹配函数 | 实测普通村民到玩家、伙伴到村民、两个角色同时施放、事件取消、目标在途中离开。确认插件保留自定义请求号，匹配不到时保持待核对 |
| [magic-spells.yml](../examples/abilities/magic-spells.yml) | 独立自用静息模板，使用发布包包含的 Heal 动作 | 验证加载、角色学习镜像、本人生命变化、冷却、重载和卸载。自带 `heal` 是分段治疗，未验证前不直接用它给指定队友记功 |
| [decision_demo.py](../examples/abilities/decision_demo.py) | 无第三方依赖的本地模拟。已通过过期、换身、未学、换衣、队友拒绝、越界、冷却、重复请求、错误目标、空回执和退款检查。初始法力 20，一次成功消耗 8，另一次确认取消后仍为 12 | 模型选择和事件均为模拟输入。真实数据需事务保存，掉服后按请求号恢复。示例中的阈值和消耗只用于演示 |

**第一轮可以只接 Paper 与 MythicMobs。** 用同一名药师先做一件原版护甲、一次正式学习和一次指定同伴照护。验证交易后背包没有丢失、重登经验仍在、拒绝帮助不消耗法力、重复事件只记功一次。第二轮加 Magic 自用术与 EI 模板，第三轮才比较人形展示、玩家型身体与高并发。伙伴 AI 可以复用同一套选择规则，不需要每换一个外形就重新学习。

以上结果只适用于离线样例。集成测试进度另见[验收清单](../ACCEPTANCE.md)。
