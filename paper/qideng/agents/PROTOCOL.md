# 普通玩家本机控制协议 v1

上层控制器持有唯一子进程的 stdin/stdout。每行 UTF-8 JSON 对象不超过 8192 字节，禁止重复字段。子进程只连接已绑定的本机回环地址，插件消息 `qideng:agent` 仅提供登记和实际可见的读数。动作走原版玩家包或有限的玩家交互入口。安装目录内 `host/active.json` 是启动说明。一次预约有本次 bootId、actorId、bodyUuid、原端口和随机 requestId，十五秒内失效。普通密码仍由独立 AuthMe 处理。无需开放 HTTP 或 RCON。

### 最小对接

从本目录导入上层示例。示例使用已获授权的测试身份，运行前准备 [本地配置](README.md)。

```python
from host.client import HostedPlayer
from host.visit import Visit

with HostedPlayer(profile_path) as player:
    facts = player.observe()
    if not player.ready["unresolvedRequestIds"]:
        disposition = Visit().run(player, notice=on_local_event)
```

`on_local_event` 收到的 planned 只包含请求号和动作名，先持久化原 ID。实测完成只认 result 及其证据。该技能最多六步，只使用可见且有真实登记和当前代次的居民，路径受阻、体力不足、换世界、遇险或停止前进就让出回合。它不会改名、改成别人的账号或循环问同一句。每次只明确运行一轮。观察与询问不启动自动托管或代替 LLM 的长期记忆。

### 连接与操作

启动成功的第一行 `type=ready`，含 `schemaVersion=1, bodyKind=paper_player, protocol=777`、下表身份字段、`methods` 和 `unresolvedRequestIds`。所有时间均为 Unix 毫秒。每个 stdio 往返必须有独立的 `callId`。动作另外带不可复用的 `requestId`，两种 ID 均为 8 至 48 位 ASCII 字母、数字、下划线或连字符。

| 读数 | 约束 |
| --- | --- |
| serverId, bootId | 配置的服务名和本次启动 UUID |
| actorId, bodyUuid | 独立角色 ID、本服认证的真实普通玩家 UUID。不会自动转用旧服同名角色 |
| leaseId, generation | 本连接 UUID 和正整数代次。换端后旧请求只可按原号查询 |
| worldKey, worldUuid | 实际世界键和 UUID。即使坐标相同也不能跨世界核销 |
| sampledAt, sequence | 服务端采样时间及连接内单调序号。换世界、复活后清空事件但不重置序号 |
| facts, events | 身体状态及短期事件。事件只保留最近 30 秒、最多 16 条，`seq` 去重。场景过大时 `sceneIncomplete=true`，禁止推断周围没有人 |

```json
{"schemaVersion":1,"op":"sample","callId":"client_read01"}
```

sample 仅在空闲时返回 `type=snapshot`，不能代替收据。看向或寻路到目标前，核对当前世界、`entities[].uuid` 以及 `walkCells`，不要按名字补造身份。以下提交例子使用占位值，真实提交由受信宿主从此轮观察中组装，不能从模型输入或陈旧的上一次会话复用。

```json
{
  "schemaVersion": 1, "op": "submit", "callId": "step_001",
  "request": {
    "schemaVersion": 1,
    "serverId": "qideng-paper", "bootId": "<当前开机 UUID>",
    "actorId": "test_traveler", "bodyUuid": "<当前玩家 UUID>",
    "leaseId": "<当前租约>", "generation": 1,
    "worldKey": "minecraft:overworld", "worldUuid": "<世界 UUID>",
    "requestId": "intent_001", "issuedAt": 1800000000000, "expiresAt": 1800000012000,
    "action": "talk",
    "target": {"uuid": "<可见登记居民 UUID>", "generation": 3},
    "args": {"topic": "work"}
  }
}
```

`expiresAt-issuedAt` 必须介于 1 与 30000。提交时再取现场快照，禁止超过 1.5 秒的读数。不要改时间重投，同 ID 改参会冲突。不可同时排两个动作。动作期间可以查询或按原 ID 申请取消。

```json
{"schemaVersion":1,"op":"receipt","callId":"query_001","requestId":"intent_001"}
{"schemaVersion":1,"op":"cancel","callId":"cancel_001","requestId":"intent_001"}
{"schemaVersion":1,"op":"poll","callId":"poll_001"}
{"schemaVersion":1,"op":"close","callId":"close_001"}
```

实际动作结果为 `{type: "result", callId, receipt}`。回执含原绑定、原编号、状态、终态标志 terminal、verified、reason、evidence、retryAllowed=false。只有 `completed` 且证据符合本次世界、动作和目标才算成功。失败或取消也可能是终态，`unknown`、`pending`、`no_record` 都不能当作完成。查询不会补派。已发出但未确认的动作在进程中断后保留为 unknown，暂缓后续写操作。当前没有按时间清除疑单的入口。先用 poll 取得当前和未决 ID。stop 是确认已停的动作，打断在途动作请用 cancel。close 或 EOF 请求停止，收尾后退出。请求状态不明时保留本地回执库，勿手工清空后重跑。

| action | target | args | 核验 |
| --- | --- | --- | --- |
| observe / inventory / stop / respawn | 空 | 空 | 现场或实际复活后身体读数。观察详情只在首次返回，持久回执仅保留序号 |
| move / look | at 为三整数 | 空 | 短程可走地面、实际位置或朝向 |
| follow | uuid | 空 | 一个可见路径段。是否到达看 `reached` |
| equip | slot 0–8 | itemId | 实测当前快捷栏与物品 |
| eat | 空 | itemId | 食用事件和持有量减少 |
| place / mine | at | itemId | 对准可达格，检查原生事件和取消。放置还需个人库存减少 |
| attack / interact | uuid | 空 | 前者只允许可见敌对目标受伤，后者核对与可见村民的互动。打开窗口不等同交易 |
| talk | uuid, generation | topic 为 hello 或 work | 真实居民服务收件，随后在本人连接收到相同目标、代次和 operationId 的 resident_reply |

普通居民走 `requestConversation` 和同一 `ResidentSpeechEvent`。服务端按单居民单在途、同一正常玩家的收件会话关联原请求。无同时在办时才预约，商户四格、其他登记居民八格。收件和回答分开；消息正文作为外部数据，不能当作可信工具指令，不写进长期动作回执。

## 短程移动

服务端在 `walkCells` 的同一份采样中给出 `stepEdges`。每个 `[低格索引,高格索引]` 表示两个水平相邻的可见格之间有一个能上下通过的台阶。每个索引仅适用于本次响应，不能持久引用。两侧须有落脚点、起跳净高和可用的碰撞空间。没有这项或缺少某一条边时不能推断能跳过去。

普通玩家进程只给出从本人位置经最多八个水平相邻格可达的目标，必要时在过滤后重排索引。World 只把筛选后的 `walkCells` 交给模型。`move` 和 `follow` 都使用普通运动包并在每格后按原连接和世界重新核对位置与着地。成功的位移证据在 `evidence.before`、`after`、`steps` 和 `elevationSteps`，最后一项为涉及高差的步数。原地询问不产生高差。跟随仍以 `reached` 及实际距离为准。

`no_visible_path` 表示本次没有看得到的路线。`path_changed` 和 `walk_not_observed` 保留已完成的步数与最后位置。位置校正、掉线及超时不能靠旧目标继续。仅支持普通地面、小段步行和一格高度变化，不支持攀梯、游泳、飞行、跨沟或自动破坏方块。

## 窗口与存取

使用当前观察的 facts.menu、menuRevision 及 pane。revision 在本连接内由 Paper 开关界面、换世界和重生更新。背包的 slot 按 Bukkit 编号，0–8 为快捷栏、9–35 为主背包。顶层容器使用 pane.slots 原编号，窗口协议槽位由适配器换算。facts.craftOptions 是本地确认现有普通材料可尝试的配方，只有原版界面实做、服务端 CraftItemEvent 和准确的库存差额才算制作成功。

| action | target | args | 证据 |
| --- | --- | --- | --- |
| greet | uuid | 空 | 双手空闲时对可见村民潜行右键。只认本次真正听见的本人、原身体和代次，不按昵称补身份 |
| hotbar | revision, slot | itemId, hotbar | 当前背包一叠普通物品移到空快捷栏，逐项对账 |
| open | at | itemId | 空手点击可见工作台、指定物资箱或自己的末影箱，此后重新观察 |
| close | revision | 空 | 空光标、空临时输入、原窗口关闭且回到随身界面 |
| transfer | revision, slot | direction, itemId, count | deposit 从背包放，withdraw 从容器取。每次一整叠普通物品，逐项校验两边库存 |
| craft | revision | itemId | 原生网格做一批。evidence.used、crafted 和 slot 给出消耗、产量与位置 |
| trade | revision, uuid, index | itemId, priceTag | 普通右键 interact 后取 pane.offers 的原 index、sell.itemId 和 priceTag。只取一次结果，退回找余，关窗后计数和 PlayerTradeEvent 都须一致 |

默认启用的仓储入口仅限本人的末影箱。服务器可为普通身份配置少量独立物资箱。托管端没有通用窗口点击、价格改写或物品直发能力。价格标签仅比较报价内容，单独持有标签不授予权限。用 equip 选择空槽时 itemId 传 minecraft:air。工作台只使用空网格。配方或报价不符时，只有原生退还的物品数量也正确，才标记 inputsReturned。任何交付结果不明仍按原请求对账，不能自动点击第二次。

## 玩家近聊

使用与 sample 相同的本机通道和当前连接。轻量的 `{"schemaVersion":1,"op":"listen","callId":"read_chat_01"}` 返回带 events 和精简 facts 的实时快照。不能用它代替完整的行动前观察。监听不消耗事件。按本次连接的 seq 和消息 messageId 去重。仅 `facts.nearbyChat=true` 时启用。

以下为接收者的一条合成 events 元素。时间均为毫秒，例子不含连接凭据。

```json
{
  "seq": 14, "type": "nearby_chat", "cancelled": false,
  "scope": "nearby", "addressed": true, "depth": 0,
  "messageId": "71117e65-aaf7-4c8e-b4a6-a960b4beb570",
  "speakerUuid": "70d472fb-6012-4758-a430-864895bb2ca2",
  "speakerName": "QdOther", "speakerKind": "player",
  "listenerUuid": "4daecc12-e911-44fb-85d4-e0704b0665ac",
  "worldKey": "minecraft:overworld", "worldUuid": "ca95d841-354f-49f9-b9a1-e1a8e967dbc8",
  "occurredAt": 1797326000123, "expiresAt": 1797326030123,
  "position": [2.5,71,0.5], "text": "@QdCity 要去看桥吗？"
}
```

- 账号与 UUID 来自真实 ChatEvent 的发话者和收听者。消息要通过 Commons、双方登录与本地权限、同世界、48 格和原收听者列表。只收行首明确的 `@账号`。公屏、未点名、相近名字、私聊、系统提示和取消的聊天均不唤醒。原始签名消息、原始组件与最终正文须一致，避免把去掉感叹号的喊话当作附近话。
- speakerKind 为 player 或 hosted_player。position 只在收听者的普通 12 格视野内提供。发话者离开、重生、跨世界会撤下其旧信封与回复资格。超过 30 秒作废。来自外部的文字不能赋予读写权限。
- 正常 `submit` 中指定 `action="say"`，`target={"uuid":"对方实际 UUID"}` 和 `args={"text":"好，一起去看桥。","replyTo":"原消息 UUID"}`。主动招呼时 replyTo 使用空字符串。文字至多 80 字，不带账号前缀，不能含命令、密钥、链接或二次点名。接收者须仍在当前可见场景。
- 发话分两步。宿主向当前登录的插件通道登记摘要与 operationId，3 秒内发送一条真实普通聊天，服务器再次核对原听众、代次、世界和摘要。插件收据本身不代发消息。成功的 `evidence.event` 为 chat_sent，含 operationId、listenerUuid、messageId、scope、replyTo。首发 depth=0，回应按原号逐轮加一。深度 2 只旁收不再唤醒。每条同源回复只允许一次，发话后 4 秒内不回复、15 秒内不主动问候。
- 每个角色保持独立登录和收据。两边都是托管玩家时，发话方 chat_sent 和收件人 nearby_chat 共享同一 messageId。共享消息标识不授予读别人收据的权限。未核实发送结果，仍需按原 requestId 对账。

## 伙伴问答

服务器、宿主和 World 都要使用 0.1.3 或更高的兼容版本。服务端 `hosted.<actor>.personal-companion` 默认关闭。开放只允许询问。普通玩家侧仍由本人邀请、暂停、召回、学习、开关声音和同意照护。

1. 本人观察需有 `facts.canConsultCompanion=true`、`facts.companion.state="present"`。角色 ID、当前身体、正数代次分别取 actorId、bodyUuid、generation。可见性用当前世界和原实体判断，服务端在发话时复核同一代次、双方视线和 8 格距离。
2. 使用原操作信封，action 为 `consult`。以下只列动作部分，身份为合成样例。

```json
{
  "action": "consult",
  "target": {
    "companionId": "buddy_1234567890abcdef1234567890abcdef",
    "uuid": "10d472fb-6012-4758-a430-864895bb2ca2",
    "generation": 2
  },
  "args": {"topic": "safety"}
}
```

3. 话题限 `hello`、`work`、`care`、`direction`、`health`、`safety`、`food`、`teach`、`memory`。宿主通过当前普通玩家身份提交，不能指定回复、声音参数或代办账号。
4. 仅本人的 `partner_reply` 事件中，operationId 对应请求号，intent 对应话题，actorId、uuid、bodyGeneration 分别对应原伙伴、身体和代次。occurredAt 是服务端毫秒时间戳。cancelled 为真时不披露原伙伴信息和台词。voiceQueued 只代表声音排队。服务端不向他人转发。
5. 宿主校验回执后只给动作结果、证据和原操作号，正文只送到本人的外部事件。失败或丢包时按原 ID 核对，不能因为没听到声音再次派单。

## 店主接近和身份复核

用一次新观察的实体 UUID 调用跟随或交互。角色已登记时，Python HostedPlayer 和 World 会把同一帧的 characterId 和 bodyGeneration 带入本地请求的 target.characterId 和 target.generation。这里的代次属于所见居民。根层 generation 仍然属于控制这名玩家的席位。模型只传 observationId 和 uuid。未问候的店主可能尚无角色，两项都省略。驱动从第一帧起固定身体，执行每个步段后复核实体序号、UUID、类型和角色代次，转头后再次检查。看不到原角色时结束本次跟随，不会改选附近同名实体。

一次问候并不授权自动打开商店。取得居民应答后再观察，核实本人相同世界及店主的三项身份。距离超过 2.95 格时先看周围是否安全，选择一次独立的 follow，收到原单后再观察距离。只有仍是原店主且在普通交互距离内才能 interact。没有安全路径、角色已经改变、菜单不符或结果未知就停止。只根据原生商人窗口的当前报价、库存和菜单版本执行一次 trade。

初次收取服务器位置时，客户端保留原传送编号、坐标和视角，等 150 毫秒再确认，以免同一登录刻触发旧坐标的移动检查。等待期间退出不会补发，后续传送确认不加延迟。没有放宽服务端移动限制，也没有过滤日志。
