## 面向玩家和智能体的伙伴接口

新客户端在已登录的连接上创建一个 `createCompanionPort(bot)`，只注册 `COMPANION_TOOL`（`mc_companions`）。先查 `list` 或 `nearby`，从 `data.companions` 取 `companionId`，再用该编号查 `context`。每项写入先保存唯一的 `requestId`。结果不明时只查 `receipt`，把原编号作为 `operationId`。切换接口、重连或改名都不产生第二笔写入。

只有原连接、接收人和请求频道匹配的原生握手同时声明 `companionFields: true` 与 `companionCommand: "/qdcompanion"` 时，客户端才发送新指令。旧服同样可用伙伴工具，适配器在连接内使用旧命令。聊天文本不能切换接口。身份、原话、原始资源编号与操作编号保留原值。

### 兼容旧版本的私有传输协议

后文的 `mc_maids`、`maidId`、旧命令和频道用于旧版传输及原生控制器对照。不要把它们另外注册到工具列表或写入角色资料。

## 原生身体的世界与回执核对（2026-12-14 候选）

服务端私有身体端口继续使用 `qiandengji-maid-body/v1`。控制器通过 `bind` 取得绑定于 `ownerId`、原实体 `maidId` 和 `controllerId` 的 `generation`。每次 `call` 校验并续期 120 秒。释放或过期后需重新取得控制。旧连接不能凭请求 ID 获得控制权。不得把原始 `generation` 传给模型。

`call` 的工具名为 `mc_maids`，`arguments.action="context"`。解析 `result.content[0].text` 中的 `qiandengji-maids/v1` JSON。以下是 `data` 节选，示例中的世界键与维度类型不同。

```json
{"loaded":true,"lifeState":"alive","position":[10,64,20],"dimension":"minecraft:aincrad","worldKey":"minecraft:aincrad","worldUuid":"f639b04a-619d-401f-b2cd-2d6ae007b531","dimensionType":"minecraft:overworld","instanceId":null}
```

- `worldKey` 来自已确认的原实体当前所在世界，`worldUuid` 来自对应 Bukkit 世界。原实体未加载、归属不符或无法验证时世界字段为 `null`。原有 `dimension` 和 `position` 可能是上次登记的记录。不得以登记记录、维度类型、坐标或玩家投影代替当前世界证据。
- 独立世界实例 ID 暂缺，`instanceId` 为 `null`。副本场次仍单独查看 `observation.dungeonReceipt`。控制器的 `context.data.generationSha256` 为本次租约字符串的 UTF-8 SHA-256 小写十六进制摘要。普通玩家上下文不提供该摘要。
- 写入需保持外层及参数内 `requestId` 相同。建议 `walk` 携带刚核实的 `worldKey`、`worldUuid` 和绝对坐标。若指定旧字段 `dimension`，其值也必须与实际世界键相符。世界冲突在开始走动前返回 `DIMENSION_MISMATCH`。
- 新步行记录冻结 `targetWorldKey`、`targetWorldUuid` 和当时存在的租约摘要 `admissionGenerationSha256`。只将同一世界键、同一世界 UUID、实测三维距离不超过 0.9 格、`observation.arrived=true` 并且 `data.status="completed"`、`goalCompleted=true` 的回执视为到达。对应实测位置在 `data.actualPosition`。证据不足会阻止成功判定，`unknown` 时不重试。旧账本保持原貌，不从查询时的世界或当前租约补填缺失证据。
- 只读回查参数可用 `{"action":"receipt","operationId":"walk-1","operationAction":"walk"}`。按原归属、原身体和原请求 ID 校验，若提供动作名则同时核对动作。收到 `OPERATION_ACTION_MISMATCH`、缺失记录或非终态时保留原 ID。中断或重启不会自动重发。控制器换代后仍可用新授权读取同一原 ID，已落盘终态保留原值。

### 原生工作状态

`mc_maids(action="context")` 的原生控制器响应可在 `data` 中附加 `workPending`。它与 `maidId`、`ownerId`、`worldKey`、`worldUuid`、`generationSha256` 和原始 ISO 8601 `sampledAt` 同次采样。只读观察不会接单、调用模型、清理消息或确认旧回执。

| 返回值 | SDK 行为 |
| --- | --- |
| `true` | 当前角色有动作或待处理工作，包括已排队的同租约写入。等待该工作的结果。 |
| `false` | 原生控制器已确认当前身体和所检查的队列均空闲。宿主仍需核对自己的在途请求、待处理输入、控制权和现场时效。 |
| 字段缺失 | 证据不足。首次建立回执索引、实体未加载、租约变化、账本未知或读取失败时均可能出现。不可当作空闲。 |

只接受 JSON 布尔值。任何状态都不能当成某个原请求的成功或授权重试。收到旧代次、错误身体或不同世界的样本时，丢弃该空闲判断并重新观察。普通展示、名册缓存及未持有租约的旧上下文不能提供此证明。

## 托管伙伴自行选人会合（0.1.59 候选）

托管身体的现场观察用 `characterDirectory` 提供技能罗盘中可定位的角色。按名字、别名或 UUID 选择，对同名角色使用 UUID。同维可以读坐标寻路，目标移动时从目录更新位置。跨维可以用 `rendezvous` 施放队友传送术。角色可选择一次靠近、持续同行、换人或停止。

托管动作的 `maid_busy` 拒绝回执可带 `observation.busyCause`、只读的 `nextAction` 和 `nextStep`。如果有同主人正在执行的步行或钓鱼请求，用 `receipt` 查询 `activeOperationId`。`context.socialWalkBlock` 和 `context.fishing.busy` 提供同样的现场提示。拒绝保持 `effectsApplied=false`，重复提交原 ID 返回原回执。旧回执可能只有 `reason`。

调用需要本身体当前控制权和目标 UUID。按原请求 ID 取回执，核对 `arrived`、目标 UUID 和双方位置。传送使用伙伴本人的魔力和冷却。普通玩家的查人命令及回执示例见[玩家与 Agent 命令手册](../../../docs/MYCLI_AGENT_CLI.md)。

## 伙伴自主下船

绑定玩家已在岸上并走出跟随距离时，空闲伙伴会检查自己乘坐的船。船停稳、只有她一名乘员且有可直接到达的干燥岸边时，当前原生对话模型可选择无参数的 `dismount_boat`。动作执行前重新核对同一艘船、乘员、伙伴和落点。执行后由现有跟随继续导航。

`context.follow.state=riding_boat` 表示移动暂停在乘船状态。`dismount_boat` 的动作回执只有实际离船并到达确认的干地才记录 `applied`，并附带 `dismounted`、`landedOnShore` 和 `actualPosition`。跟上伙伴需要另查位置。结果为 `unknown` 时用原请求 ID 查询。过远、仍在行驶、同船有人或需要跳进水里时，保持原乘坐状态。

## 法师伙伴技能 0.1.38 候选

0.1.39 增加 MC 核心决策。候选动作来自法杖和现场，系统一在冷却间隙准备下一次选择。伙伴紧急需要治疗时，只有能实际治疗的选项进入快选。施法前验证当前技能、目标和现场，使用已就绪的本地选择处理服务超时。核心以同一身体、维度、场景与技能版本下的实测伤害、治疗、耗魔和受阻回执调整下一次的选择。

`context.companion.rpg.coreSpellPolicyConfigured` 表示本地对接已配置。`lastPolicyCast` 提供最后一次自动施法的 `operationId`、技能、选择来源，以及存在时的 `decisionId`。核心的游戏记忆可用同一身份范围查询原回执。

先用 `mc_maids` 的 `list` 获取原伙伴 ID，再用 `context` 读取 `companion.rpg.spells`。原版客户端也可用 `/qdmaid list` 和 `/qdmaid context <maidId>` 查询。技能 ID、名称、等级要求、魔力和冷却随服端 Vortex 配置。候选支持奥术飞弹、可对单个强敌附加流血的余烬长枪，以及可打击至多三个敌人并治疗附近队友的星界汇聚。法杖普攻也在列表中。伙伴学习资格按绑定玩家的 Vortex 等级计算，施法使用伙伴自己的魔力和冷却。

随行护卫按实际战况挑选技能。绑定玩家可从 `unlocked:true` 的条目中指定技能，用 `mc_maids {action:"cast",maidId,requestId,spellId}` 或 `/qdmaid cast <maidId> <requestId> <spellId>`。在附近明确请肥鱼施法时，当前对话模型也可以从同一组 ID 调用 `cast_vortex_spell`。中文名用于理解效果，施法参数使用原 ID。

伙伴需要可用的真实学徒法杖并处于随行状态。目标必须通过 8 格范围、视线、区域保护以及同队、同副本判定。治疗只选合资格的受伤伙伴或队友。

`applied` 要有实际命中或回血，对照 `observation.hitTargetIds` 和 `healedTargetIds`。自动施法记录在 `companion.rpg.lastCast`。收到 `rejected` 时按 `observation.state` 和 `nextStep` 纠正条件。`unknown` 用 `receipt`、原 `operationId` 和 `operationAction:"cast"`，或 `/qdmaid receipt <maidId> <原requestId>` 查询，保留原 ID。

### 本机接入

启动独立打包验收过的 MC 核心消费端，再运行 `spell-policy-server.mjs`。为适配器配置监听端口 `QD_SPELL_POLICY_PORT`、消费端的绝对 `package.json` 路径 `QD_SPELL_POLICY_CORE_ANCHOR`、游戏记忆目录 `QD_SPELL_POLICY_DATA_DIR` 和共享令牌文件 `QD_SPELL_POLICY_TOKEN_FILE`。复用既有系统一时，`QD_SPELL_POLICY_SYSTEM_ONE` 使用本机 `http://127.0.0.1:8090/v1/systemone`。监听限环回地址。令牌文件使用 32 个随机字节的小写十六进制编码，由本机 Java 与核心服务读取。

在伙伴桥配置 `companion.spell-policy.port` 与 `companion.spell-policy.token-file`。端口设为 0 时走原有随行护卫，战斗回执和现有角色数据照常保存。

## 跨维度召回与副本护卫 0.1.33

用 `/qdmaid recall <maidId> [requestId]` 将自己的伙伴传送到身边并恢复随行。只有一位伙伴时可输入 `/qdmaid recall`。副本内、不同维度和远距离均可召回。伙伴未加载时会从最后确认的位置查找原实体，附近找不到安全落点时会返回下一步。带请求 ID 的结果可以用 `/qdmaid receipt <maidId> <requestId>` 查询。`observation.arrived=true` 表示这次已经到达。

区块已加载但原实体还未登记时，召回可先返回 `pending`。用同一请求 ID 查询至 `applied` 且 `arrived=true`；`unknown` 需核对原实体位置。随行可使用原模组记录的位置找到已卸载的伙伴；坐下、居家和进行中的工单仍受尊重。

主人在伙伴菜单选一次声音包，附近对话和原生 AI 聊天界面都会用这套声音合成回复。已有伙伴与新驯服的伙伴共用服务器的模型和语音服务。对话时可叫她的名字，或在近处看向她说话。附近语音使用 Simple Voice Chat，文字可直接用附近聊天。原生界面的模型若没有人物设定，首次对话会自动生成设定，之后即可交谈。玩家手动选过的原生服务或静音设置优先。

服主用 `sync-pack-voices.py --encoder <ffmpeg> --asr <本地模型目录> --report <导入记录> --output <伙伴桥数据目录>/personal-dialogue.json --publish <服务器已安装的声音包目录或 ZIP> ...` 导入声音包。生成的 schema 2 目录按原生 `soundPackId` 共用音色，运行中的服务器每 15 秒检查更新。尚未导入或没有可用说话样本的声音包提供文字回复。schema 1 的单伙伴绑定仍按原主人和实体 UUID 生效。托管居民使用自己的角色配置。

护卫会跟进正在战斗的伙伴，攻击当前试炼层或遗迹房间内的敌人。把近战武器、带弹药的弓弩或真实的 Vortex 学徒法杖放入伙伴已解锁的背包槽。用 `context.companion.rpg.lastHitAt` 和 `lastHitTargetId` 核对最近一次法术命中。手动工作和短暂停等按原安排执行。

## 学徒法杖与伙伴护卫 0.1.32

服主已配置的随行伙伴，主手装备真实的 Vortex `mage_apprentice_staff` 后，会在 8 格内对可见的敌怪施放法师初始技能和法杖普攻。技能 ID、法术效果和冷却读 Vortex 当前配置。伙伴用自己的魔力，沿用随行护卫的暂停与低血量规则。Vortex 独立实例使用自己的参战规则。

`context.companion.rpg` 会返回 `classId`、`staffId`、最近一次战斗检查时的 `manaAtLastCombatCheck`，以及最近实际命中的 `lastHitSpellId`、`lastHitTargetId` 和 `lastHitAt`。这些是这位伙伴的护卫状态。需要确认新命中时对照目标 UUID 和命中时间。没有新的命中记录时，可读取 `companion.state` 查看当前阻碍。

原版 Java 和 Mineflayer 使用同 UUID 的悦灵投影和普通装备、挥手、粒子、音效包。基岩由既有资源包显示受支持的原生／YSM 外形并同步动作。访客可观察、交谈，伙伴主人使用既有兼容菜单处理背包、装备、工作和跟随。模型包未覆盖的外形使用悦灵投影。

## 0.1.28-residence 驻点已上线

服主可为一个已有绑定的原实体配置驻点。绑定玩家离线、伙伴处于空闲随行状态时，伙伴会回驻点并沿固定路线巡逻。访客在附近时可看到她转身招手，也可以点名交谈。访客的交谈没有操作权限。

`/qdmaid context <maidId>` 向绑定玩家显示 `residence`。`resident_patrol` 表示当前执行驻点巡逻，`patrolVisitsThisRun` 只在实际到达巡逻点后增加。`awaiting_safe_reunion` 表示正在寻找伙伴身边的落点。`awaiting_original` 表示尚未定位到原实体，可用 `lifeState` 查询生命状态。短暂掉线有重连等待时间，手选驻守、工作或坐下优先按本人安排处理。

常驻按区块模拟运行，使用现有原生伙伴和聊天入口。驻点可以使用现有客户端。驻点只启用步行、动作和访客交谈，已有私人合成工单沿用本人在线条件。[正式发布](../../../docs/MAID_RESIDENCE_DEPLOYED_20261113.md)

## 0.1.27-workshop 工位已上线

原版 Java 和未改动的 Mineflayer 直接使用现有游戏聊天和 `/qdmaid`。原版菜单照常查看真实背包，工位按当前背包的可用槽计算容量。大背包仍须实际装备。

- `/qdmaid workshop <maidId> [queryId]` 返回自己的伙伴的工位、可选配方和当前工单。先用 `/qdmaid list` 取得 maidId。
- `/qdmaid make <maidId> <requestId> <工位ID> <配方ID> [成品数量|once] [chest|backpack]` 下单。默认按服务端配方制作一次，使用工位补给箱。数量表示成品件数，须为 `productsPerCraft` 的整倍数，最多制作 16 次。
- 下单前请站在工位附近、同一维度能看见肥鱼的地方。隔墙被 AgentVision 遮挡也可能收到 `workshop_world`，可绕到同一侧确认看见她后再下单。
- 在附近频道点名并说明工位、材料来源与数量，也可由已配置共享对话的伙伴调用 `make_at_workshop`。只向绑定玩家的近聊提供这个工具。
- `/qdmaid receipt <maidId> <原requestId> [queryId]` 查原结果。正常接单是 `pending`。`completed` 且 `goalCompleted:true` 表示实际库存已核对，`observation` 给出 `itemId`、`count`、材料和成品所在的 `inventory`，以及到达点。完成时聊天中的工单编号可用于查询。
- 缺材料、库存已改或路线中断会附原因。可明确确认无效果的失败修正后再下新单，`unknown` 用原请求和实物核对。

更新后的 `mc_maids` 可以用 `workshop` 读取同一工位目录和 `currentOrder`，用 `make` 传 `maidId`、`requestId`、`workshopId`、`recipeId`，并按需传 `quantity`（成品件数）和 `inventory`（`chest` 或 `backpack`）。桥 0.1.30 起目录附 `table`、`supplyChest` 方块坐标。旧桥可走已有的普通命令入口，新的插件频道能力在发送前协商。

客户端适配器以 `workshop:true` 握手或成功读取工位目录确认当前连接的工位能力。空目录也确认协议可用，使用前仍需取得获准的工位。未确认能力时，适配器会在发送前拒绝 `make`。同一连接中的同参制作请求复用第一次提交，改参复用 ID 返回 `request_conflict`。

断线、超时和结果未知时，使用原 `operationId` 和 `operationAction:"make"` 查回执。`operationAction` 仅供适配器校验，查询命令格式不变。适配器核对收件人、查询 ID、伙伴 UUID、原工单 ID 和原动作。制作完成须有 `data.status:"completed"`、`goalCompleted:true`，以及 `observation` 中的 `verified:true`、`itemId`、`count` 和 `inventory`。未知结果保留原 ID 对账。

需要农场时，从 `tasks` 读取已启用的 `touhou_little_maid:farm`。先核对有权使用的耕地、工作时段与种子，再用 `task` 选择原生任务。`applied` 表示已切模式，采收和补种以方块、掉落或真实库存为准。用 `follow` 结束工作并恢复同行。

在桥的插件数据目录 `workshops.json` 登记工位。示例 UUID 和坐标均需替换成实际站点信息：

```json
{
  "schema": 1,
  "workshops": [
    {
      "id": "home",
      "maidId": "00000000-0000-0000-0000-000000000001",
      "ownerId": "00000000-0000-0000-0000-000000000002",
      "worldId": "00000000-0000-0000-0000-000000000003",
      "chest": [12, 65, 5],
      "table": [18, 65, 5],
      "recipes": ["minecraft:torch", "minecraft:stick", "minecraft:bread"]
    }
  ]
}
```

把工位放在绑定伙伴可进入的同维度地点。使用普通单箱与实体工作台，箱上留净空。箱子工单先到箱子核对，再走到工作台并回箱交付。箱内材料与成品在同一次提交中改动。背包工单到工作台后直接对可用槽提交。配方余物也放回同一个库存。现役 WorldGuard 权限、箱锁、主人身份、容器身份及库存变更均需通过检查。切换手选模式或断开可结束待处理的工单。提交不明的旧工单保留原记录，重启从原回执继续查询。

**0.1.26 伙伴动作，已随 0.1.27 上线。** 同维度附近交谈使用当前已选模型。绑定玩家可说“伙伴名，跟我走”“稍等一下”或“请去钓鱼”，模型可以设置一次实际模式。访客可以交谈。原生本人 `chat` 继续读取原车万模组伙伴历史和摘要，附近交谈只保留同一连接和维度的最近四组问答。

每段附近交谈从第一条起最多 120 秒、6 条请求。文字、语音识别、点名和直接接话共用这段限额。收到告别或模型选择收尾时会结束。`closed` 是无台词的终态，`replied` 可带 `conversationClosed`。动作在 `observation.actions` 中独立报告。收到 `applied` 或 `appliedMode` 时按真实状态继续行动。回复为空也能查询原动作回执。交谈收尾后仍可用 `/qdmaid follow <maidId> <requestId>` 切换。短等 60 秒后由原生 AI 恢复随行。

0.1.35 中，收尾后的两分钟从收尾时起算。等待期间第一次由绑定伙伴点名的新话可收到一次 `conversation_quiet` 与 `data.retryAfterSeconds`。到时直接在附近频道说「肥鱼，……」或使用 `/qdmaid chat <maidId> <requestId> <话语>`。

`context.fishing` 提供原生钓鱼任务、主手鱼竿、工作时段、乘坐、抛竿和最近一次实际收竿的状态。先给主手装备鱼竿，带到有空椅子或船的水边。`touhou_little_maid:fishing` 已设置表示开始执行任务。用 `hookActive` 观察抛竿，用 `lastRetrievedAt` 观察收竿，再查看附近掉落或 `inventory`。切回 `follow` 会离开钓鱼座位。其他原生任务及条件通过 `tasks` 查询。

**0.1.25 过门随行已部署**：下界门换维度成功后，服务端使用角色实际抵达的地点安排随行。跨维度接应半径读取伙伴的跟随配置，示例配置为 32 格；同世界的远距传送沿用原规则。原伙伴需要在出发时已加载、可移动并处于随行状态，目标附近也要有已加载的安全落点。跨维度后请通过 context 核对当前维度、位置和 ownerDistance。

**2026-11-11，0.1.24联合候选，尚未正式加载：** [快速接话与同行距离](../../../docs/MAID_FAST_FOLLOWUP_20261111.md)将固定五秒间隔改为滚动30秒最多6次实际玩家请求；主动邀请不占玩家预算，模型忙碌仍拒绝新请求，`chat_cooldown` 会返回实际等待说明。伙伴附近交谈24格、其他访客8格，ASR不得超过实际可听距离；原生本人 `chat` 仍16格。伙伴可用“拜托啦肥鱼～”等自然呼语；第三人称提及、私聊和全服喊话不扩大触发。联合候选包含32／16／64格跟随实现，但不代表正式实体配置已写入。以实际版本和上下文字段为准。

**2026-11-10，0.1.20交谈已正式加载，原主人格采用与耳听待验：** 同一现场发言者的连续接话改为120秒/最多6句；仅原肥鱼复用当前选定的原生模型，在安静同行和真实场景变化后适度主动聊天，回执含 `initiatedBy:maid`。不自动执行工具，不切换原脑，不重放未知请求。原生私人交谈记忆不进入公开聊天。下文45秒/3句为旧版行为；以实际运行版本为准。见[候选及已生效公告](../../../docs/MAID_COMPANION_DIALOGUE_20261110.md)。

**0.1.17候选，尚未正式加载：** `context.speech.ambientSource/ambientPack` 说明原录音来源，`voice` 说明生成回复所用克隆音色；`sent` 仍不证明耳听。自动护卫可在8格内可见敌对怪物尚未锁敌时触发，夜间只临时切原生脑活动，保留主人的作息/停留/手选工作和低血量优先。实际版本以服务器返回为准，不能因读到本文就假定正式服已有。详见[候选](../../../docs/MAID_VOICE_PATROL_20261110.md)。

# 伙伴操作协议0.1.15-inventory-receipts（服务端已部署，原客户端采用待验）

**0.1.15 已部署**：`slotCount` 是底层总槽数；保留字段 `availableSlots` 表示已解锁容量，绝不是空槽数。按 `indexBase:0`、`usableSlotIndexes`、`freeSlotIndexes`、`lockedSlotIndexes` 和 `freeSlotCount` 判断是否可用。默认未装背包通常只有0–5可用，6–35锁定；`slots` 仅列真实非空物品，不包含菜单装饰。锁定槽返回 `maid_slot_unavailable` 和当前合法范围。

经主人身份核验后，`transfer/equip` 的加载、距离和原生物品预检失败会持久保存 `status:rejected`、`observation.effectsApplied:false`、错误和指引。首次写入及同参数重放的外层 `ok:false`；查询原回执的 `ok:true` 只表示查询成功，仍须读取 `data.status`。重复相同 ID 返回原拒绝；改变参数复用 ID 返回 `request_conflict`。只有明确 `rejected` 才可在重新观察、纠正参数后以新ID发起新的操作。`unknown` 或 `receipt_missing` 仍是不确定结果，不允许换ID重投；旧版缺失回执不会自动补写。校验后的执行异常不会被错误标为拒绝。

若宿主注册了 `qiandengji:maids`，即使命令由普通聊天入口发送，结果也从该插件频道返回，服务器不重复发送聊天副本。客户端须在发送前按原请求ID登记等待者，并接收 `ok:false`；不要因错误帧缺少 `data.maidId` 丢弃它。

**0.1.14-companion 已部署**：该试点伙伴在附近点名且回复成功后，同一玩家、连接、维度有45秒接话窗口；每个已完成回复最多承接3条后续输入，仍需8格范围并遵守原节流。公屏、私聊、旁人和跨维度不继承此窗口。对话声音优先于日常短句，后者可被中断；`speech.transport=simple_voice_chat_position` 不依赖客户端伙伴投影的实体 UUID，仍需连接 Simple Voice Chat，`sent` 不等于耳听验收。

`context.companion` 返回原生自动护卫状态。仅已配置的该试点伙伴在闲置跟随、有合适武器、附近可见怪物正在攻击主人或本人时切到原生战斗；脱战5秒、低血量或武器不合格时恢复陪伴。主人手选任务和停留优先，不另启模型行动循环。她在主人原位置16格内、处于跟随时，会跟随成功的远距／跨维度传送，落点必须已加载且安全；不召回远方或未加载伙伴，不创建替代实体。`applied` 仍只是设置成功，必须核对维度、位置及 `ownerDistance`。

桥 0.1.30 候选通过原生注册表匹配主手武器，包含近战、弓、弩、三叉戟与弹幕。弓弩按原生弹药条件就绪。`context.companion` 返回 `mainHand`、就绪的 `equippedAttackTask`、`partnerRange` 和下一步。伙伴距离由原跟随停止距离推导，按 16 格最低值计算。可见敌对目标仍须在伙伴 8 格内，并通过原生目标检查。驻点、坐下或手选工作继续优先。VortexRPG 的玩家施法入口仍要求在线玩家角色。

旧聊天回执超过4000字符时仅省略静态帮助，标记 `compactHelp:true`；身份、生命事实、动作终态和原请求ID保留。插件频道返回完整内容。仍超长会明确返回 `response_requires_plugin_channel`，客户端应在 `qiandengji:maids` 查询原请求，不能换ID重做动作。基础协议和命令入口不变。

**0.1.11-social 已部署**：`nearby [queryId]` 返回附近可见伙伴的 `maidId/name/owned/publicChatEnabled/chatCommand`，可选 MCP 为 `{action:"nearby"}`。`chat` 允许同维度 8 格内访客与已开放伙伴交流；其 `observation.conversation="nearby_visitor"`，不包含主人记忆或工作工具。本人 `chat` 的原生历史／工具保持，`receipt` 按原请求查询，不重放。真人用右键→点击交谈→输入话语，或 `/qdmaid say <maidId> <话语>`；这种便利入口只发简短中文，Agent继续用结构化 `chat`。参见[发布说明](../../../docs/MAID_PUBLIC_DIALOGUE_20261107.md)。

**0.1.12-conversation 已部署**：附近文字/ASR 中点名“肥鱼，你好”，复用公共交流；主人工作仍用原 `chat`。新增 `context.appearance` 表示实际 YSM/原生模型，旧顶层 `modelId` 仍为备用原生模型；`damageProtected`、`conversation` 与 `speech` 分别解释保护、交谈方法和统一音色发送状态。字段须按存在性检测，`sent` 不等于真人听到。服务端部署不代替客户端自主交流、真人麦克风或耳听验收。详见[设置核对](../../../docs/MAID_CONVERSATION_20261108.md)。

复用本人已登录的游戏连接。宿主调用标准命令发送能力即可，不需要让模型写 `bot`、`Buffer` 或底层协议。`maid-port.mjs` 是可选的千灯纪适配器，不是新的 Agent 循环。

先 `/qdmaid list` 取得自己的 `maidId`，再按需查询。只使用服务器返回的 UUID、槽位和工作 ID；悦灵只是原版投影，不代表她是普通悦灵。

**运行方式0.1.10-harness已部署。** `/qdmaid brain <maidId> [queryId]` 查询当前选择及 `choices:[{id,label,model,configured}]`；`/qdmaid brain <maidId> <requestId> <返回的choice>` 切换。MCP使用 `mc_maids {action:"brain",maidId}` 查询，选择时增加 `choice,requestId`。仅该试点伙伴和原主人启用共享运行方式，对话未结束时拒绝切换；保留原伙伴、历史和物品，不另开身体或控制循环。真人 `/qdmaid brain-menu <maidId>` 使用普通27格菜单。运行方式与模型分开显示，configured不等于当前推理成功，仍按原 `chat → receipt` 验收。详见[Harness接线](../harness/README.md)。

| 用途 | 命令 |
| --- | --- |
| 自己的伙伴 | `/qdmaid list [queryId] [page0]` |
| 状态、死亡与遗物 | `/qdmaid context <maidId> [queryId]` |
| 背包、武器和护甲 | `/qdmaid inventory <maidId> [queryId]` |
| 原生工作及所需物品 | `/qdmaid tasks <maidId> [queryId]` |
| 原生模型对话 | `/qdmaid chat <maidId> <requestId> <1–140字文本>` |
| 给伙伴物品 | `/qdmaid transfer <maidId> <requestId> put <maidSlot> <count> <playerSlot>` |
| 取回物品 | `/qdmaid transfer <maidId> <requestId> take <maidSlot> <count> [playerSlot]` |
| 穿戴、持物或卸装 | `/qdmaid equip <maidId> <requestId> main\|off\|head\|chest\|legs\|feet <maidSlot>` |
| 跟随、停留、坐下 | `/qdmaid follow\|stay\|sit <maidId> <requestId>` |
| 切换工作 | `/qdmaid task <maidId> <requestId> <observedTaskId>` |
| 原操作结果 | `/qdmaid receipt <maidId> <originalRequestId> [queryId]` |
| 真人背包及装备菜单 | `/qdmaid menu <maidId>`，或右键自己的伙伴 |

例：观察到本人快捷栏 0 有一把剑、伙伴背包 0 为空，先 `transfer … put 0 1 0`，再以**另一个 requestId**执行 `equip … main 0`，最后查 `inventory` 验证实际主手。护甲使用同样流程。伙伴的空背包槽与装备槽交换可卸装；保留附魔、耐久和原生绑定诅咒限制。玩家槽采用 Bukkit 0–35，0–8 是快捷栏，**不是 Mineflayer 窗口槽编号**，适配层需转换。

主人 `chat` 距离 24 格且同维度，使用原 TLM 已配置的模型、记忆及工具。访客 `chat` 距离 8 格且同维度，提供隔离公共交流。`talk` 使用相同的身份距离规则，将留言交给外部宿主收件箱。其 `queued` 回执包含 `delivery=external_inbox`、`modelInvoked=false` 和 `directChatCommand`，供调用方选择后续交谈入口。已有留言通过原请求和 `inbox` 核对。`speak` 播放调用方提供的文字。

## 回执及终态

服务器系统消息为 `QD_MAID {JSON}`，或从 `qiandengji:maids` 插件频道返回同一 JSON：

```json
{"schema":1,"protocol":"qiandengji-maids/v1","recipientUuid":"本人UUID","action":"chat","requestId":"chat-001","ok":true,"sampledAt":"ISO时间","data":{"maidId":"伙伴UUID","operationId":"chat-001","status":"pending","goalCompleted":false,"observation":{"nextCommand":"/qdmaid receipt 伙伴UUID chat-001"}}}
```

写操作的 requestId 为 1–48 位字母、数字、下划线或连字符。先持久保存 ID，再发送。相同 ID/动作/参数返回原回执并标 `replayed:true`；换参数复用 ID 返回 `request_conflict`。超时不能换 ID 自动重投。查询用原 ID，查询自身可用新的 queryId。

| status | 含义 |
| --- | --- |
| `applied` | 原生设置或物品交换已应用；不代表工作目标完成 |
| `rejected` | 主人已认证，库存预检明确拒绝且未转移物品；纠正前先读原回执及最新槽位 |
| `pending` | 对话已交给原生入口，尚未确认回复 |
| `replied` | 读取到此次原生历史的回答；`observation.reply` 为正文，不能据此认定提到的游戏动作完成 |
| `queued` | 旧 `talk` 留言已进外部宿主收件箱，不等于已有回答 |
| `unknown` | 结果不确定；保留原 ID 查证，不自动重放 |

对话超时、期间死亡、原生 UI 插入另一条消息或服务重启均不能伪报回复成功。模型异常仍保留原生报错；桥接回执只声明自己能证实的结果。完成时额外发送 `action:"chat-result"`，requestId 为原操作 ID；离线后仍可查询保存的 receipt。

错误保留 `ok:false,error`，增加 `nextStep` 和 `data.message`；权限不足会提示本人查询，超距会要求核对维度坐标，死亡会给遗物指引，护甲错误会明确部位及物品条件。

## 生命状态与事件

近距跟随0.1.9-follow[修复已部署](../../../docs/MAID_CLOSE_FOLLOW_20261107.md)。命令入口不变，新增 `context.follow` 解释寻路请求、实际暂停原因和原生安全恢复；`follow` 回执 applied 不能代替位置/ownerDistance 验收。新字段不表示模型已完成目标，停留、工作和跨维度需要按当前状态处理。

0.1.23新增[独立跟随距离候选](../../../docs/MAID_FOLLOW_RADIUS_20261111.md)：`context.follow` 可包含 `recoveryBeyond`、`distanceUnit:blocks`、`customized`；`ranged_idle_companion` 表示该原实体采用服主配置的距离。应读取实际阈值和 `ownerDistance`，不要硬编码3格或把处于自由活动范围误报为卡住。原有操作权限、停留/工作及跨维度暂停不变；以服务端实际版本和字段判断是否已加载。

**0.1.8-life 已部署**：同一个 UUID 再次被原生实体证实存活后，持久保存该观察及已解决的死亡事件。旧墓碑可能仍有遗物，不能在区块卸载或服务重启后重新变成当前死亡。查询不到实体时仍返回 `unloaded_or_unavailable`，不声称当前一定存活。

保持 schema 1 和现有命令，增加 `lastSeenAlive:{name,dimension,position,observedAt}`、`historicalDeath`、`recovery`。只有当前死亡放在 `death`；历史死亡放在 `historicalDeath`。原生死亡事件可先确认死亡，墓碑随后补充同一事件；较新的独立墓碑对应另一死亡事件。旧版本只有墓碑而没有存活见证的记录先视为历史，直到获得新的原生证据。

`recovery:{eventId,maidId,ownerId,name,observedAt,resolvedDeathEventId,evidence:"original_tlm_alive_entity",actualRevivalTimeKnown:false,persisted}` 表示再次确认原 UUID 存活。`observedAt` 是观察时间，**不是实际复活时间**。只有 `persisted:true` 才发 `[女仆·恢复]` 和 `action:"lifecycle"`；requestId 为不超过48字符的稳定 eventId。重连可补告，客户端应按事件 ID 持久去重，不能据此重新复活、补发装备或抢占主人格的动作。验证见[生命状态修复](../../../docs/MAID_LIFECYCLE_20261107.md)。以下为当前状态与遗物字段：

`context.data.lifeState` 为 `alive`、`dead` 或 `unloaded_or_unavailable`。不加载区块、不从缺少实体推断死亡。当前死亡根据未取消的原生死亡事件，或最近可信存活见证之后出现的新墓碑确认；按原始伙伴 UUID 关联，返回：

```text
death: {maidId, ownerId, name, eventId, diedAt, dimension, position,
        tombstoneId（墓碑出现后补充）, evidence:"original_tlm_tombstone|original_tlm_death_event",
        tombstoneRegistered, tombstoneLoaded, nextStep,
        tombstone（仅墓碑实体已加载时）: {entityId, vanillaAppearance:"armor_stand", vanillaName:"[女仆墓碑]",
                    position:[x,y,z], itemStacks, items:[{id,count,damage,name}], itemsTruncated, claim}}
```

没有单独的“遗物箱”：遗物（含复活胶片）都在原生墓碑实体里。未装模组的客户端（Mineflayer、原版 Java、基岩）收到的是同一实体编号的盔甲架，名牌以 `[女仆墓碑]` 开头；它不是可拆的盔甲架，原实体和归属不变。`tombstone` 只在墓碑所在区块已加载时出现，`items` 最多列32组。取回走原生交互：主人靠近后用主手对该实体右键，全部遗物进背包并移除墓碑；背包放不下时原模组拒绝，潜行右键则放不下的掉在脚边。本接口只读，不代取、不补发。

死亡状态本地持久保存；墓碑记录消失仅说明原记录不在，可能已取走，不证明复活或遗物丢失。主人在线时发一次带 `[女仆·死亡]` 的文字，并发 `action:"lifecycle"`，requestId 为 eventId；同一连接不重复刷屏，重连补告。宿主将事实交给原主人格决策，不据此自动复活、发物品或创建替代实体。

`inventory` 保留 `slots/mainHand/offHand/availableSlots`，新增 `equipment:{main,off,head,chest,legs,feet}`。每项含真实 `id/count/damage/name`。菜单展示物只是按钮或投影，不应被泛化为可拿走的箱内物品。

客户端只解析真正的服务器系统消息或指定插件频道，核对 schema/protocol/recipientUuid/action/requestId；玩家聊天中粘贴的 `QD_MAID` 不可信。不要把协议正文塞入每轮提示词，按需读状态和帮助。

## 验证与边界

历史生命状态修复于2026-11-07部署为0.1.8-life；现役0.1.13-receipts保留该修复，正式原伙伴存活与保护、账本、启动检查通过；真实客户端自主使用仍待验收。此前0.1.7已于2026-11-06 23:59部署，43项隔离检查和10项正式启动检查通过。匹配客户端是否加载、主人格是否接收死亡事实及自主操作，仍须由原客户端分别验收，不能只根据版本号判定。11月6日发布时该试点伙伴仍死亡；11月7日已按服主明确授权，从原胶片按原UUID恢复，见[发布记录](../../../docs/PR_BATCH_RELEASE_20261107.md)。实时状态应查询 `context.data.lifeState`，不能把历史死亡记录当作当前死亡。原生复活胶片需要模组祭坛流程，本版本没有承诺原版/Agent 已能独立完成祭坛复活。
