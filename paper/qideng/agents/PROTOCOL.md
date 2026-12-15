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
