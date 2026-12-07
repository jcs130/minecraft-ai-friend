# Folkways 居民附近对话

Folkways 保持居民的工作、休息、移动和原生实体身份。QiandengVoice 只在玩家附近点名或面对居民提问时，将一次已确认输入交给已有居民 Harness。候选每 12 秒最多发起一个模型请求，同时只处理一轮。居民的日程、工作和离线推进不调用模型。

`npc-voices.json` 使用现有 schema 1。Folkways 角色填写 `id`（原生实体 UUID）、`kind: "folkways"`、`residentId`、`name`、`voice`、`aliases` 和 `spokenAliases`。范围最多 8 格。该类型与插件原版村民、女仆和 Numen 分开验证，不接受主人字段和柜台登记。

同插件目录的 `folkways-dialogue.json` 使用以下结构。配置文件缺失时不会接入模型。

```json
{
  "schema": 1,
  "decideEndpoint": "http://127.0.0.1:19122/v1/villager/decide",
  "decideTokenFile": "E:/isolated-lab/dialogue.key",
  "residents": [
    {
      "bodyUuid": "2728e064-3b52-46b0-9119-8ea51cb4ba78",
      "residentId": "folkways-qa-gile",
      "colonyUuid": "cc4d80cc-d184-4f80-b92b-ff8be2fdbaef",
      "persona": "吉尔是村里一位见人会打招呼的居民。"
    }
  ]
}
```

同一个 `residentId`、`bodyUuid` 在现有 Harness 中注册，`characterId` 使用稳定的角色 UUID。可选的人设与现场工作一起送入模型，模型只返回一句回复或本轮不说话。若 Harness 单独给角色配置了人设，那个字段优先，仍需带入只按已验证事实回答的约束。回复没有调用游戏命令或改动玩家物品的权限。

已有 SVC 听众快照、CPU ASR、语音请求账本和位置式声音播放负责交付。玩家附近麦克风或文字输入按原事件查询。文字仅接受 EssentialsChat 的 LocalChatEvent，公屏、喊话及无法确认频道的输入不触发 Folkways。回复前复核原玩家连接、原实体、世界、视线和距离。文字系统消息和气泡送给原提问者，安装并启用 SVC 的接收端再收到原居民 UUID 发出的定向位置语音。原版玩家可看到文字；未启用 SVC 时文字不会被阻挡。聊天权限、合法目标、禁用收听及过期门槛沿用现有语音链路。气泡需要配套的 AgentFriend 接口。聊天字幕与位置语音各有独立回执。收到问题后，原连接会得到正文或带同一编号的失败提示。玩家离开附近时只发私有提示；超时后丢弃晚到的回复。对话服务无正文时，居民可用当时确实看见的农田或炉火状态回答明确的现场问题。 [EssentialsChat 2.22.0 频道事件](https://github.com/EssentialsX/Essentials/blob/2.22.0/EssentialsChat/src/main/java/com/earth2me/essentials/chat/processing/AbstractChatHandler.java#L211-L234)

测试只在独立 Youer 1.21.1 试验服运行。现有 Java 回归和 Folkways 边界测试由本目录 `build.py` 执行。实际 NeoForge/SVC 客户端做过文字提问及一段人工生成、经真实 UDP 输入的测试音节；双方随后从原居民 UUID 收到非静音 PCM 回复帧。HTTP 阶段配合确定性夹具，另需正式模型和设备听音长测。不得将 QA 插件、固定音频、配置或假服务带入正式服。
