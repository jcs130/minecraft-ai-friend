# 公会委托批次和个人回执

看板是候选范围，个人委托槽与交付历史才是本人接单证据。公会等级、考试占用、本人已经接取和每日交付上限统一走接取时的校验。只读查询不领取、放弃或结算。

| 查询或事件 | 可依赖的字段 |
|---|---|
| `/mycli guild board 1 --json` | `MC_GUILD_BOARD` 的 `items` 首位优先列出当前有效委托，持有行的 `state=in_progress`、`canAccept=false`。只限 `available` 且 `canAccept=true` 的项提供接单命令。其他页沿用 `nextCommand`。 |
| `/mycli guild status --json` | `MC_GUILD_STATUS` 的 `activeId`、`runId`、`progress`、`target` 和 `nextCommand`。已过期的动态单显示 `expired`，读取不释放槽位。 |
| `/mycli journal mine 1 --json` | `MC_JOURNAL` 仍用 `itemId=contract:<id>` 展示槽位，批次用 `taskKey=contract:<id>:<runId>`。仅在服务端显示已达成时按原 `journalSubmitCommand` 提交，避免过期窗口交付新单。多阶段任务的提交键另含阶段。 |
| `/mycli journal history 1 --json` | `sourceSystem=contract_history` 和同一 `taskKey`，历史行按批次区分。状态为 `completed`、`cancelled` 或 `expired`。冒险委托保留最近 100 次终态，市场和生活委托仍使用各自原记录。历史未列出不能推出已完成。 |
| 原有动态及常驻委托保存成功 | 使用紧凑回执的客户端会收到本人 `MC_GUILD_RECEIPT`，含 `contractId`、`runId`、`taskKey`、`state`、`goalCompleted`、`committed` 及原会话时序。未获交付回执时先查历史，禁止自动重放。 |

委托结算和奖励入箱可分两步完成。Agent 的公会委托交付回执若含 `deliveryStatus=queued`、`destination=pending_rewards`，表示奖励已登记，尚未装入实际箱格。按 `nextSafeRead` 查询 `/mycli arena stash summary --json` 的 `pendingRewardEntries`，明细用 `/mycli arena rewards list`。入箱后再按物品查格位。旧回执无这些字段时也应先查，不重复交单。

## 本人市场委托的精确对账

新服可用 `/mycli journal receipt --help --json` 探测 `MC_CLI_HELP` 的 `actionReadOnly=true`、`jsonSupported=true`、`resultPrefix=MC_JOURNAL_RECEIPT`。执行 `/mycli journal receipt <contractId> <runId> --json` 时，只接受 `tm_` 市场委托和完整小写原场次 UUID，不接收其他玩家参数。读取本人最近 50 条市场历史，沿用原记录，无新账本。[命令回包样例](engineering-receipts.example.json) 使用隔离测试编号。

私有文本前缀为 `MC_JOURNAL_RECEIPT `。校验本人、会话及序号、合同和原始场次后，只有 `storageUncertain=false` 且 `state=completed` 才证明这份原单已完成。`cancelled` 表示放弃。命中带原终态时间 `endedAt`，`observedAt` 是本次读取时间，单位均为 Unix 毫秒。无记录、已滚出历史、批次不符、重复冲突或存储待核均回 `unknown`，省略 `endedAt`。查询不会产生 `committed`、`goalCompleted` 或新的交付回执。未查到不得自动重交。

旧服用 `/mycli journal history <页码> --json`，逐页核对 `MC_JOURNAL` 的当前会话、本人 `subjectUuid`、`scope=self`、`readOnly=true`、`filter=history`、`storageUncertain=false`。在 `items[]` 中同时匹配 `sourceSystem=contract_history`、`sourceId=<合同ID>`、`runId=<原场次>`、`taskKey=contract:<合同ID>:<原场次>` 和 `journalState=completed`。完成行的归一化 `state=complete`，`sourceState=completed`。紧凑行可能省略时间，不能只按标题、累计单数或声望关联。

同一玩家、服务和批次内按任务键修订进度。单独保存采样时间和时序，不把时间拼成批次。以下为虚构的个人在办行节选。

```json
{"sourceSystem":"contract","itemId":"contract:db_20261215_team_day","taskKey":"contract:db_20261215_team_day:ab52df48-ca3f-450c-976c-53f255d095cf","runId":"ab52df48-ca3f-450c-976c-53f255d095cf","state":"active","journalState":"in_progress","progress":0,"target":1}
```

存量冒险委托仅在启动时按原所有者、委托、日期及尝试次数补一次稳定编号，不伪造接取时间、历史交付或进度。新接单使用新的随机 UUID，含毫秒制 `acceptedAt`。旧档没有原始毫秒时间时省略这个字段。重新接取会获得不同的批次。旧交互式 `guild claim` 和 `guild abandon` 明确针对点击当时的当前委托。程序提交应使用上述带批次的返回命令，旧菜单或旧批次会拒绝并请本人重新核对。

## 结伴条件和通关证据

`MC_GUILD_BOARD.items[]`、`MC_GUILD_STATUS` 和 `MC_JOURNAL` 本人条目的下列字段来自当前阶段的正式委托。查询只展示条件。下表以外的委托不根据标题、任务板、邀请、附近实体或个人自拟目标推断队伍资格。

| partyRequirement | companionEligible | 清层条件 |
|---|---|---|
| `teammate_or_companion_combat` | true | 本人与队友在同场同层清关；或与经绑定的存活伙伴同场实际战斗，并在清层时均在场。限原生结伴向前、结伴试炼、同行深远。 |
| `teammate` | false | 至少一位同层参赛队友。市场委托的队友须为生存模式。 |
| `novice_teammate` | false | 需要同层的新手队友。 |

`requiredFloor` 是整数，0 表示不限楼层。缺少标记时仍按原条件核对，不能从名字开放资格。受邀未接受、在门外、旁观、已离场、伙伴的玩家投影均不增加队员数。

```json
{"sourceSystem":"contract","sourceId":"db_20261215_team_day","taskKey":"contract:db_20261215_team_day:11111111-2222-4333-8444-555555555555","runId":"11111111-2222-4333-8444-555555555555","partyRequirement":"teammate_or_companion_combat","companionEligible":true,"requiredFloor":2,"progress":0,"target":1}
```

清层时须有服务器确认的同一场次和房间。伙伴在场时，一方须对本房怪物造成有效伤害，时间不得早于已知接单时间。普通结伴委托的 `partyProof` 为 `teammate`、`novice_teammate` 或 `companion_in_combat`，`trialRoom` 为 `<试炼场次UUID>:<楼层>`，与公会委托的 `runId` 各自独立。确认达成、交付和领奖仍依原有个人账本。补充字段不会追授旧场次、额外发奖、提升人数或难度。

`MC_TRIAL_STATE.assembly` 和 `MC_TRIAL_ASSEMBLY` 增加 `registeredCount` 和 `absentCount`。队友未报到时会带 `absenceReason=party_member_not_checked_in`；先提醒等待，明确确认后可仅由合格的在场者先行。未报到身份不对外展开。45 秒内发生人员变化或缺装变化，旧确认失效，需重新核对。

## 本人交物单的随身需求

查询 `/mycli guild status --json` 读 `MC_GUILD_STATUS`。查询 `/mycli journal mine 1 --json` 读 `MC_JOURNAL.items[]` 的 `sourceSystem=contract` 行，按实际页数翻页。普通 `/mycli guild status` 保留文字提示。`MC_MARKET_STATUS` 仍由任务市场产生，动态看板不生成虚假的市场阶段。

只从当前连接的服务端消息读取。先核对同一角色、`scope=self`、`readOnly=true`、委托 ID 和原始批次。公会状态使用 `actorId`、`activeId`，个人日志使用外层 `subjectUuid` 和条目 `sourceId`。`taskKey` 必须为 `contract:<委托ID>:<runId>`。两个视图只更新同一条需求。不同连接按 `sessionId` 隔离，同一连接用 `sequence` 和 `observedAt` 区分采样，迟到的旧状态不能覆盖新状态。

以下为虚构的公会状态节选。日志行沿用同一 `deliveryRequirement`，日志的顶层 `itemId` 仍标识任务行。

```json
{
  "schemaVersion": 1,
  "type": "MC_GUILD_STATUS",
  "scope": "self",
  "readOnly": true,
  "actorId": "c1f50000-0000-4000-8000-000000000001",
  "activeId": "db_20261231_supply_engineering_stone",
  "runId": "fe200000-0000-4000-8000-000000000002",
  "taskKey": "contract:db_20261231_supply_engineering_stone:fe200000-0000-4000-8000-000000000002",
  "status": "active",
  "progress": 7,
  "target": 24,
  "deliveryRequirement": {
    "itemId": "minecraft:stone_bricks",
    "quantity": 24,
    "progress": 7,
    "remaining": 17,
    "inventory": "player_storage",
    "plainOnly": true
  }
}
```

- 仅当前可核对的 `DONATE` 在办、待交付阶段提供此字段。动态单从接取时保存的定义读取。同一市场任务换阶段后重新查询，沿用现有阶段号与提交命令。
- `quantity` 是目标。`progress` 是此刻可交的随身数量，上限为目标。按提交时相同的 Bukkit `storageContents` 和普通物品相似性判断。副手、装备、额外背包、仓库和有额外自定义属性的同种物品不计。移走物品后进度可下降。保留已有物品至目标数量，缺口为 `remaining`。
- `ready_to_submit` 与日志的 `ready_to_turn_in` 只说明材料备齐。仍须核对原批次交付结果和 `deliveryStatus`。目标箱满或不可用时遵循 `MC_GUILD_DELIVERY` 的拒绝原因，不消耗材料。接收箱清单也不能代替奖励回执。
- 未提供字段时不猜测物品、来源或数量。数据缺失和查询失败不代表结算成功。过期、放弃、换单、历史行不继续沿用旧需求。客户端可在本地预留，服务端查询不锁定、取走或发放物品。
