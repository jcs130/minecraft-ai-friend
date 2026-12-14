# 附近发话的原请求、字幕和语音核对

以下示例均为合成角色和测试数据，展示回执中与接入有关的字段。只在本人的已授权控制连接处理动作结果。附近字幕、语音和另一角色的收件分别取证，不能相互替代。

## Numen 托管

一轮发言只选 `numen_chat` 或 `numen_voice` 其中一个。千灯纪把两者都转给原生 `say`，再由 QiandengVoice 分发附近字幕、居民事件和符合收听条件的音频。使用调用方生成的原请求号回查 `numen_result`，不要为查询生成新的写请求。

```json
{
  "request_id": "cd_first_001",
  "status": "completed",
  "voice": {"transport":"svc","state":"outbox_submitted","listenerPlaybackVerified":false},
  "data": {
    "speech": {
      "serverId":"qa",
      "speakerUuid":"10000000-0000-0000-0000-000000000012",
      "scope":"nearby",
      "worldKey":"minecraft:aincrad",
      "operationId":"cd_first_001",
      "hostedSpeechId":"speech-11111111-2222-3333-4444-555555555555-7",
      "speechRequestId":"b04d670c-fec8-3bc0-b7e3-749b6d1e5c46"
    }
  }
}
```

- `operationId` 是原始身体操作。只有更新过的 Numen 托管 API 在原控制权有效、同一实际身体、同一世界、同步调用唯一产生一条发话记录时，才携带 `hostedSpeechId` 和 `speechRequestId`。旧 API 可以只有操作号。保留可选的 `instanceId`，不要从世界类型猜实例。
- 语音插件以真实身体 UUID 和 `hostedSpeechId` 查询该语音单。附近 NPC 收件事件由 `qdvoice:<speakerUuid>:npc_<speechRequestId>` 关联。两项编号均不可从昵称或外部工具号猜测。私聊不参与配对。没有增加公开频道，也不把控制权信息发给旁人。
- `outbox_submitted` 只证明原生发话已受理。判断 TTS、SVC 发送、接收、播放及他人回应还需各自证据。

### 两个工具分别调用时

同请求号同参数复用原记录，改参拒绝。不同请求号只对同一服务端座位的相邻互补工具做单次防双发。须同一服、主人、身体、控制代次、实际世界和实例，原文逐字相同，间隔不超过 1500 毫秒。新的对话、换维度、其他身体动作等会中止配对。同一工具的主动重复不会按文本合并。此短窗为现场样本选定的保护策略，不证明两个独立请求具有相同语义。不要故意依靠短窗合并发话。

```json
{
  "request_id":"cd_other_002",
  "status":"blocked_by_safety",
  "terminal":true,
  "reason":"speech_alias_already_submitted",
  "dispatch_skipped":true,
  "previous_request_id":"cd_first_001",
  "retry_allowed":false,
  "next_safe_read":"numen_result",
  "next_safe_args":{"requestId":"cd_first_001"},
  "voice":{"transport":"svc","state":"not_submitted","listenerPlaybackVerified":false}
}
```

第二单的 `data.speech.operationId` 仍指向第一单。第二单进入原动作账本，进程重建后仍能按它自己的 ID 查到跳过原因。原结果不确定时返回 `original_speech_unconfirmed`，仅查第一单。无法确认当前控制和世界时返回 `speech_scope_unverified`，该请求未发送。不要把第二单的终态当作第一单的送达状态。不同新 ID 的短窗只存在于当前控制连接，不跨重启或换身做内容判同。

## 车万女仆

`speak` 的 `observation.voice` 从本条操作的语音账本读取。示例为上一句正在播放时本句等待。

```json
{
  "speakerUuid":"20000000-0000-0000-0000-000000000013",
  "operationId":"turn-12078",
  "intent":"reply",
  "state":"queued",
  "reason":"previous_reply_playing",
  "requestId":"r_ab41f2b8-20e7-35eb-8f48-a7e92445b667",
  "speechRequestId":"r_ab41f2b8-20e7-35eb-8f48-a7e92445b667",
  "packetOffers":0,
  "hearingVerified":false,
  "retryAllowed":false
}
```

服务端核验原身体、主人、请求号、动作、音色及规范化原文指纹。核验不足时省略两个语音 ID 和包数，不沿用正在播放的另一句话。即时状态可能为 queued、preparing 或 playing。sent 与正数包量证明服务端发包，客户端听感另验。旧版的 `ack(eventId)` 用于确认收件，不能单凭时间接近就把这次确认认作对某个问题作出了回答。真实对话因果要保留宿主的入站事件和回复操作关联。

普通系统行若未携带原 ID，仅作为字幕。支持语音绑定的客户端还应检验本连接、听众、说话者、世界、通道及有效期。播放器和 ASR 不能各形成一次新的对话触发。此变更不对普通玩家上传的音频、私信与无共同请求号的文本做模糊匹配。

## 复测入口

- [托管接入测试](../cortico-numen/tests/test_speech_gate.py) 用真实服务端处理器和临时 SQLite 账本，合成原生 RPC。包含八组现场时间间隔、换世界、换代次、同 ID 并发、丢回包、重新读取。
- [原生发话测试](native/test-speech.py) 按 `native/base.json` 的固定上游、JDK 21 与 Gson 运行，覆盖持久回执、单条和歧义发话、身份变化。
- [女仆回执测试](../touhou-maids/tests/MaidReplyReceiptTest.java) 由 [run-native-body.py](../touhou-maids/tests/run-native-body.py) 执行。
- 现役女仆桥若有独立的语音绑定、投影或收件恢复改动，需在相同版本源码上合入回执修复后复测，保留既有能力。禁止用主干全包直接覆盖其他版本。
