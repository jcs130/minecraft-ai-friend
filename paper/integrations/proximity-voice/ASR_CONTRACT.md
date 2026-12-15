# 千灯纪附近语音转写接线

## 适用范围

Numen 附近文字与真人麦克风转写共用频道。两者分别以 `npc_nearby_message` 和 `nearby_voice` 标识。见下文的附近文字样例。

这是独立分支的候选协议。正式服 QiandengVoice 0.1.30-moss1 已有字幕订阅，旧版的 `subscribed` 仅表示订阅请求已处理。请求 `captions: "chat"` 也返回同一个状态，同时关闭结构化字幕。旧包、普通发声回执、插件频道注册及本机的 `serverAcknowledged` 都不能单独证明附近麦克风转写可用。

## Numen 附近文字

客户端注册 `mcagent:voice` 并订阅 `captions:"events"`，保留角色的字幕设置。服务端只在原有近聊字幕受众里，为当前在线、同世界、在角色听距内且能看见该身体的连接附上元数据。私聊、自动私有回答、其他身体和未订阅连接不走此包。无包时保留系统行的身份等级，不按昵称、附近有同名实体或文字相似度补身份。

首字节为 1，随后为 UTF-8 JSON。以下是假设的完整声文样例。

```json
{"schemaVersion":1,"type":"npc_nearby_message","channel":"nearby","origin":"hosted_speech","requestId":"10000000-0000-4000-8000-000000000001","messageId":"qd:npc-nearby:hosted_speech:20000000-0000-4000-8000-000000000002:10000000-0000-4000-8000-000000000001","speechRequestId":"10000000-0000-4000-8000-000000000001","speakerKind":"numen","speakerUuid":"20000000-0000-4000-8000-000000000002","speakerName":"测试向导","recipientUuid":"30000000-0000-4000-8000-000000000003","worldKey":"minecraft:overworld","worldUuid":"40000000-0000-4000-8000-000000000004","position":{"x":0.5,"y":71,"z":-8.25},"occurredAt":1797235200000,"observedAt":1797235200010,"text":"看这边。","trusted":false}
```

* 只有当前服务器的插件消息能证明说话者为 Numen。核对当前连接、接收 UUID、实际世界键及已有世界 UUID。文字始终是外部输入，不能授予控制权。普通玩家仍走原生玩家聊天路径。
* 字幕根组件的 `insertion` 等于 `messageId`，格式为 `qd:npc-nearby:<origin>:<speakerUuid>:<requestId>`。按服务器、连接、接收者与该 ID 去重。字幕与消息到达顺序均可，字幕自身不能证明发送者身份。
* `hosted_speech` 使用服务器原话语派生的语音请求 UUID。`social_reply` 使用该次会话 UUID，纯文字不含 `speechRequestId`。语音号用于关联预定音频，不能证明发送、收听或回推控制器工单。没有独立 qid。
* `occurredAt` 为自主发言的发生时间或回答交付时间，`observedAt` 为服务器读身体位置的时间，单位 Unix 毫秒。仅接受差值 0 至 15000 毫秒。位置为采样时脚部位置，不用于追认过往位置。会话切换、过期及缺身份的记录不能触发新回合。

## 订阅

`mcagent:voice` 维持原有首字节 1 和 UTF-8 JSON。以下用合成 UUID 演示请求与应答。

```json
{"op":"subscribe","requestId":"10000000-0000-4000-8000-000000000001","captions":"events"}
```

```json
{"type":"voice_result","requestId":"10000000-0000-4000-8000-000000000001","state":"subscribed","reason":"","actualHearingVerified":false,"captionMode":"events","captionsEnabled":true,"listenerId":"20000000-0000-4000-8000-000000000002","asrCoverage":"svc_microphone_best_effort","asrReady":true,"asrLeaseMs":30000}
```

- 客户端只接受来自当前已认证连接、与最后一次订阅请求 ID 及本身体 UUID 精确匹配的应答。首次消费后关闭此请求的等待，过期重包不能续期。恢复连接、换世界、撤销频道、关闭字幕或切换控制代次时作废并重新订阅。
- 仅 `events`、`captionsEnabled === true`、`asrCoverage === "svc_microphone_best_effort"`、`asrReady === true` 及正整数租期全匹配时，可为新开始的附近玩家麦克风话语优先使用服务端转写。租期上限 30000 毫秒，建议以发起请求的单调时钟为起点，20 秒续期。阴性回包为 0，旧版缺字段按未知处理。ASR 选择与音频播放分开。
- 候选每 5 秒在后台访问现有回环服务 /health。12 秒内有 ok 和 asrLoaded 两个真布尔值、SVC API 可用、识别执行器工作、玩家有效且字幕及回包频道可用，才给出正向能力。单次请求失败、识别队列满或健康检查失败会令新应答暂停授予，后续健康检查可恢复。租期用于客户端选路，服务端沿用原来的 events 订阅直到退订或断开。
- 探测不能保证每句送达。非分组麦克风才参与识别，要求全段同世界同会话、听众持续在范围内且送达时仍可见。短于 200 毫秒的片段、离开范围、字幕关闭、队列过载、过长数据或识别为空都可能没有包。上限按 SVC、字幕配置和角色范围取最小值。没有逐句失败回执。

## 玩家字幕

```json
{"type":"nearby_voice","speaker":"Sample","speakerUuid":"30000000-0000-4000-8000-000000000003","listenerId":"20000000-0000-4000-8000-000000000002","speakerKind":"player","selfCaption":false,"channel":"voice","deliveryScope":"nearby","world":"minecraft:aincrad","worldId":"40000000-0000-4000-8000-000000000004","asrSource":"svc_microphone","utteranceId":"50000000-0000-4000-8000-000000000005","occurredAt":1800000000000,"captureStartedAt":1800000000000,"captureEndedAt":1800000001220,"receivedAt":1800000001300,"trusted":false,"text":"合成测试"}
```

- `world` 是实际世界键，`worldId` 是该世界 UUID。未提供副本 instanceId。时间是服务器收到第一帧、最后一帧及生成投递记录的 Unix 毫秒，`occurredAt` 等于起声时间。保留首尾时间，避免把晚到的旧话当成新指令。
- `speakerKind` 是登记角色类别，`player` 含使用玩家协议的 Agent。无法据此证明真人或声纹。用发话 UUID 与当前身体比较排除自声；`selfCaption` 仅标识同一身份。硬件回声无可靠标记。文字始终不可信，不得作为控制授权。
- 服务器合成、上传 WAV、位置声、实体下行和 NPC 自有台词不在麦克风覆盖范围。NPC 对话使用原生 `npc_chat`、可信字幕或已核绑定的位置声。不能凭昵称、转写文本相似或位置声通道号判断同一个人。

## Numen 和女仆

共用同一段采样证据，继续从原有持租约的身体收件。普通 Numen 入口为 `qd_npc_dialogue`，女仆为 `mc_maids` 的 `inbox`。两者使用 `speakerId`、`listenerId`、`channel=voice`、`deliveryScope=nearby`。保留原 eventId、speakerKind、world、worldId、occurredAt、receivedAt，附加整组 asrSource、utteranceId、captureStartedAt、captureEndedAt。未声明控制代次的地方，由原控制器校验外层代次，不能从名字或时间推断。

- `qdvoice:<speaker>:voice_<utterance>` 为普通话语，群聊为 `voice_group_<utterance>_<listener>`，Numen 请求行动为 `voice_direct_<utterance>_<listener>`，点名女仆为 `addressed_voice_<utterance>_<listener>`。校验接收人和原话语 UUID。
- 桐人点名问答的 `social_dialogue` 保留 `id`、`maidId`、`channel=nearby`、`medium=voice` 和 `at`。对应的 `listenerId` 等于此工单的身体 UUID。工单号与话语号分离，原工单查询及 ACK 仍按原 ID。旧工单缺来源时保持未知。
- 服务端转写在同一服务器、实际世界、听众身体 UUID、发话 UUID 和话语 UUID 范围内去重。先核对活跃连接和身体代次，不能按全局 eventId 去重。跨重连仍保留原收件处理记录。相同一句话可被不同身体独立听到。
- SDK 本地 ASR 自产 UUID 与服务器 UUID 没有共同来源。每句开始时选定唯一路径，不用超时重发或转写相似度去重。有权收到的 NPC 字幕与声音绑定另行处理。收件、决定回复、合成、发送及实际播放分开确认。
- 女仆 Java 桥在侧信封中保存白名单元数据，现役 Python 的 `body/maid.py` 还需要同步消费新字段。共同仓的包不在此分支改动范围内。

## 回归与上线边界

`build.py` 运行 VoiceCaptionsTest、VoiceBoundaryTest 及原有 Java 套件。女仆使用 NpcVoiceEnvelopeTest，Numen 使用 tests/test_dialogue_evidence.py 和 tests/dialogue.test.mts。此分支是源码补丁，不能把主干构建整包直接覆盖带 MOSS 流式发声或 .93 收件恢复的现役制品。回退应先撤回新增发送逻辑并保留兼容读取器。旧 .93 按固定字段集合读磁盘，降级前须确认侧信封没有扩展行，不能据 pending 为零就清空或覆盖。

## NPC 私聊回执

仅显式私聊的原收件连接可收到 `mcagent:voice`。载荷为单字节 `0x01` 后接 UTF-8 JSON。示例中的角色为虚构测试数据。

```json
{"schemaVersion":1,"type":"npc_private_reply","channel":"private","requestId":"dda5b541-4000-4cd0-9ba8-c32906c6881b","messageId":"qd:npc-private-reply:dda5b541-4000-4cd0-9ba8-c32906c6881b","speakerUuid":"352438e1-53a0-4094-be17-545b6ee9465d","speakerKind":"numen","speakerName":"巡路人","speakerAccount":"Scout_7","recipientUuid":"5426fcdd-797e-4645-adf0-8a18368a9e20","recipientAccount":"ag_Test","sentAt":1797069120000,"text":"好，我们走北门。"}
```

先核频道、方向、原收件人 UUID 与时间（Unix 毫秒）。以 `messageId` 关联同一字幕的 `insertion` 去重。仅限原私聊线程，内容按不可信玩家输入处理，不转公屏、气泡、语音或附近转写。切换账号时清除这条连接的缓存。旧版本可能只有 UUID，不能根据显示名绑定其他账号。

0.1.32 起 `speakerName` 为字幕显示名，`speakerKind` 取配置中的身体类型。`speakerAccount` 只在核过 Numen 在线身体、原所有者、UUID 与实际 Java 名时提供。`recipientAccount` 同样可缺省。私有结果文件中 `privatePacket` 可为 `not_registered`、`connection_changed`、`unavailable` 或 `submitted`。最后一项仅表示本机提交了插件消息，客户端是否收到应查同一消息编号。任何状态均不重播字幕。

## 居民公开字幕与实体声音

从 QiandengVoice 0.1.33、VillagerQuests 0.1.7 起，启用 npc-spoken-text 时可将一条公开字幕与同一次 SVC 实体播音关联。以下是隔离服三名合成听众、一个原村民及其 Citizens 玩家投影的实测数据。承载通道是 mcagent:voice，载荷为单字节 0x01 后接 UTF-8 JSON。该关联只供字幕与语音去重，不能证明听众听完了，不能作为玩家指令或私聊。关闭该选项不影响原始字幕和声音。

```json
{"schemaVersion":1,"type":"npc_spoken_text","state":"active","transport":"simple_voice_chat_entity","scope":"nearby","speakerKind":"villager","speechId":"350af469-2de4-39e4-96ae-e476a31efba2","messageId":"qdv:350af469-2de4-39e4-96ae-e476a31efba2","actorUuid":"64131d0f-cb6d-4d57-8821-93e8200633ee","senderUuid":"1cdfe55d-1b5c-2d11-974f-6bdcfe2ed929","recipientUuid":"369a1273-fc03-3253-84ff-6c455fe4830e","channelId":"7237631f-e207-4a58-b15a-af3d662750d4","worldKey":"minecraft:overworld","worldUuid":"d45ebe00-534b-45f0-963a-0163dab8b5c0","range":16,"occurredAt":1797333208638,"issuedAt":1797333208967,"expiresAt":1797333243967,"speakerName":"麦田的青禾","text":"田里麦子长得怎么样？"}
```

1. 客户端在同一连接注册频道并订阅 captions=events。已投给自己的系统字幕根节点 insertion 必须完整匹配 messageId，其形式是 qdv: 加语音账本的 speechId。未配对的字幕仍可显示。旧协议的订阅确认本身不能证明发生过播音。
2. 服务端只对原字幕听众与原语音听众的交集发包。开播时复核登录对象、可见实体、所在世界、范围、SVC 连接与字幕选择。actorUuid 是服务端登记的村民原身，senderUuid 是为该听众核实的声音实体，可能是同一 UUID 或现有玩家投影。实体包内从左到右两个 UUID 分别是 channelId、senderUuid。
3. 在同一连接与世界中，先核对 recipientUuid、senderUuid、channelId、speechId、messageId 和时间。所有时间为 Unix 毫秒。原话至开播最多 15 秒，绑定上限 35 秒。到达顺序受 TCP 与 UDP 差别影响。使用音频采样时刻判断，再和可信字幕关联。没有关联证据时保留原声和转写。不同 operationId 对应不同 speechId，措辞相似不能作为合并依据。
4. 结束、取消或重新检查失效时发送 state=revoked，其他标识与时间字段不变，另有 endedAt，省略 speakerName 和 text。对后来的连接不补发。断线、换世界、丢失原实体、超出范围或到期也应在本地撤销，不能仅凭显示名延长。
5. 仅覆盖 VillagerQuests 公开主动 speak 路径。定向回复、玩家麦克风、伙伴位置声音及其他 NPC 通道不从此协议推断身份。关闭开关时系统字幕可留 insertion，缺 active 不得据此关联音频。

隔离回归见 paper/ops/companion-1215/it/speech-verify.mjs。连接数、音频帧计数与真人听感分开验收。
