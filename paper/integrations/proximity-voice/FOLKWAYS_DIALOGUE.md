# 居民统一对话

QiandengVoice 从本插件目录的 `resident-roster.json` 读取稳定的 `characterId`、原身体 UUID、驾驶方式、音色、别名及能力。保留在 `npc-voices.json` 的独立女仆和 Numen 继续沿用各自的身体语音。原生居民与固定服务点共用一种对话调度，工作与交易仍由原插件或实体执行。

同一目录的 `resident-dialogue.json` 设置一个回环模型服务。

```json
{
  "schema": 1,
  "decideEndpoint": "http://127.0.0.1:19122/v1/resident/decide",
  "decideTokenFile": "E:/isolated-lab/dialogue.key"
}
```

`nearby_voice` 准许 SVC 转录输入及对原提问者合成位置式语音。就近文字依赖已确认的 EssentialsChat `LocalChatEvent`。同一角色依次处理，角色之间最多三轮并发；超时、移动超出范围、连接变化或休息会结束原回执。字幕、气泡和语音只发给通过复核的原提问者。固定服务点匹配原身体 UUID、维度和岗位锚点；Folkways 仍由原生殖民地回读核验。

模型只返回一句回复或继续。其 `/v1/resident/outcome` 持久化末次实际交付结果。Java 异步重送的仅是同一编号的无文本终态，使用本地待发目录 `resident-dialogue-outcomes`。已确认的终态保留七天或至数量上限，重启后仍由原提问者按编号查询；未完成请求不补发。没有合格的统一配置时，居民模型对话暂不可用，现有菜单和原实体继续使用。

用现有 `build.py` 运行隔离的名册、回环 HTTP、队列、公私频道及身份边界测试。真实麦克风及听音需要装有 SVC 的客户端设备复核。