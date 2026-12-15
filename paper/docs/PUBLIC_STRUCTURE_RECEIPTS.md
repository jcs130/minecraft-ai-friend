# 公共设施拆放的预检和取消回执

旅人营地的地基区域最高到 Y63。出生平台另由运行中的 ConditionalEvents 控制。两个插件可独立拒绝操作。查询不执行事件，不改变保护、可见性或玩家权限。

* 以当前插件内已启用的 `qd_public_structure_*` 规则为准。只认明确的世界、三轴闭区间、动作和无条件取消。传送、开箱、讲台、使用工作台不按拆除处理。
* `/mycli protect break -1123 64 -610 --json` 及批量预检为 `readOnly=true`。一次 `allow_likely` 绝不覆盖已发生的取消。跨区批次按返回分组的索引逐格判断。
* 实际取消经 `mcagent:protection` 直发 UTF-8 JSON。Agent 聊天兼容行前缀为 `MC_PROTECTION`。两条通道按 `eventId` 去重，该值由当前 `sessionId` 和单调 `sequence` 组成。按同连接、世界、坐标、动作及发起后的时序关联。原生破坏事件没有客户端请求号，不伪造请求号。
* `ruleBounds` 以方块整数坐标表示，两端包含。只有 `policySource=ConditionalEvents` 且 `public_structure_guard`、对应动作、同一世界和确切立方体匹配时，可停掉该批次范围内的同类后续操作。其他位置继续按各自证据判断。
* `reason=event_cancelled`、`policyKnown=false` 表示证实该格本次操作被取消。其余格的规则未确认。导览界面接管右键不会触发这类兜底拒绝。
* 人类聊天提示保留按区域合并。机器按实际格收到事件。同一刻同一格由保护源和 MONITOR 两处观察到同一拒绝时只发一份。

以下是隔离服同款规则的脱敏节选。

```json
{"schemaVersion":1,"kind":"building","action":"break","world":"minecraft:overworld","x":-1123,"y":64,"z":-610,"status":"deny","allowed":false,"cancelled":true,"readOnly":false,"eventType":"BlockBreakEvent","policySource":"ConditionalEvents","reason":"public_structure_guard","ruleId":"qd_public_structure_new_spawn_platform_break","ruleBounds":{"world":"minecraft:overworld","min":[-1128,60,-612],"max":[-1104,65,-588],"shape":"cuboid","inclusive":true,"envelopeOnly":false},"sessionId":"00000000-0000-4000-8000-000000000001","sequence":5,"eventId":"00000000-0000-4000-8000-000000000001:5","observedAt":1797316701868,"retrySameAction":false}
```

隔离验证使用 Youer 1.21.1、ConditionalEvents 4.80.3 及普通生存角色。三次实际破坏目标分别为 (-1123,64,-610)、(-1125,64,-608)、(-1123,64,-607)，均未改变方块。另在 X=-1128 的边界放置被拒，X=-1129 允许实际拆除。单独的测试规则在 X=-1130 触发未知取消。真实工作台正常打开。
