# 青穗里居民外观

Folkways 居民的名字、原 UUID、作息、作业、背包、身份和对话沿用原生记录。安装协调版本后，Citizens 为有访客的已加载居民显示玩家外形。视线、语音和气泡能对应同一人物。外观在旁人离开后销毁，现有 Citizens NPC 保持原名册。

## 配置与换肤

- `config.yml` 默认只启用禾铃和塔洛。完整配置 `all-residents.yml` 为 12 位居民指定了不同的现有皮肤。
- `/qdresidentappearance status` 查询角色 ID、原生 UUID、当前外观 UUID 与皮肤。
- 管理员可用 `/qdresidentappearance skin <角色ID> <皮肤预设ID>`。皮肤取自 SkinsRestorer 已安装的签名预设，例如 `/qdresidentappearance skin farmer-01 afu_flower_girl`。保存成功后，下次附近有玩家时更新外观。
- 外观适配针对正式 Citizens `2.0.35-b3592`。默认隐藏原生外观时，需同时启用 QiandengVoice `0.1.23` 和配套 AgentFriend 气泡补丁。

正式服务器请使用正常维护切换配套制品。停用外观插件后，玩家重新看到原生外观。只保留现有领地和访客权限，玩家们可以照常在附近与居民交谈。

## 千灯新村向导

完整配置同时包含灯芽、书衡、星岚和米禾。适配器只接入配置中列出的 UUID，确认角色是营地范围内且居民 ID 一致的原生村民。普通玩家右键其外观时，事件仍交给原向导，所以主线、技能说明和补给菜单共用现有权限及内容。旧阿晴是独立的 FancyNpcs 入口，其菜单和外形由原配置继续提供。

启用营地外观时，配套版本为 QiandengVoice 0.1.24、qiandeng-villager-quests 0.1.6-camp 及 AgentFriend 的 Citizens 气泡补丁。营地原角色继续通过原托管协议收取对话，原事件和玩家身份作为回执依据。附近文字来自 EssentialsChat 的局部频道。喊话和跨世界输入不进入这个范围。
