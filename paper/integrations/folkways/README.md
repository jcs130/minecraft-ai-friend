# 千灯纪 Folkways 居民名册

首批居民为四位农人、三位林地居民、两位工匠、两位搬运员和一位补给员。每位居民有自己的角色 UUID、名字、人设和音色。名册里的职业描述用于对话，现场回复使用实际观察到的工作和处境。

## 生成配置候选

先用对应世界的 Folkways 名册读回实体。原生读回包含 `world`、`colonyId` 和 `residents`。每条居民包含 `roleId`、`bodyUuid`、实际显示的 `name`。测试存档的读回用于测试配置。

```powershell
python prepare_roster.py --native-readback <原生名册读回> --voice-base <原语音配置> --harness-base <原居民Harness配置> --expected-world <确认维度> --expected-colony <确认殖民地UUID> --decide-token-file <现有本机令牌文件路径> --output <新的候选目录>
```

脚本保留原有语音和 Harness 名册，对新居民核对原生 UUID、角色 UUID、显示名及别名，再生成 `npc-voices.json`、`folkways-dialogue.json` 和 `villager-harness.json`。运行时配置使用原有认证文件路径。脚本只生成候选文件，候选目录必须是新目录。

上游居民身体仍掌管工作和作息。通过 QiandengVoice 接到附近文字及语音时，单轮模型处理使用原居民和说话者身份。角色记忆按 `characterId` 归属，身体变更需要再核准新的原生读回。清晰的名字和独立的声音便于多人在场时指定说话对象。

运行 `python -m unittest discover -s . -p test_prepare_roster.py -v` 验证绑定、继承原配置及冲突处理。
