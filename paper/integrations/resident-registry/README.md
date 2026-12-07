# 智能居民名册

`resident-roster.json` 由 `agent_mc_harness.resident_roster.ResidentRoster` 校验。以 `characterId` 归属人格、音色和记忆，以 `body.uuid`、`body.kind` 和原生目录的 `body.residentId` 验证现场实体。Citizens 的临时 UUID 由游戏投影维护。驱动从声明能力中选择操作，固定服务角色没有走路、交易或其他写身体权限。Folkways 保留原生作息、工作权及原殖民地保护。

`migrate.py` 一次性接收原 supervisor 健康快照与托管登记、原生 Folkways 名册与已有角色配置、NPCSpeak 原配置和只读实体存档证据。输入文件在本机读取，输出目录必须尚不存在。既有托管和 Folkways 角色沿用活跃 `characterId`；固定服务身份以部署的 realm 和已有 `residentId` 一次生成，继续绑定原 UUID。输出不含模型凭据、认证文件路径或控制令牌。

- `resident-roster.json` 是唯一居民声明。对话服务和游戏桥使用同一声明，拒绝重复角色、原实体或可歧义的别名。
- `npc-voices.json` 只保留不在统一名册中的语音角色。已登记的居民从名册读取音色和别名。
- `FolkwaysCitizens-config.yml` 保留显示设置，角色与旧皮肤选择已进入统一名册。
- `migration-evidence.json` 记录已核身份及旧记忆范围和活跃角色的对应关系。已有数据导入须单独按记录确认归属和去重。

在已安装 `agent-mc-harness-py[server-npc]` 的隔离环境运行 `python migrate.py --help` 查看所需证据。无需连接模型或写入游戏数据。

角色设计位于 `characters.zh-CN.json`。角色按原 `residentId` 维护岗位、年龄段、性格、表达习惯和已确认的音色。用 `apply_character_designs.py --help` 构建发布名册。脚本需要已核对的实装音色列表 `{"schema":1,"voices":[{"id":"音色ID","gender":"female"}]}`，拒绝角色遗漏、重复配置、未知音色和男女音色错配，保留原 UUID、标签、外观与岗位绑定。

## 运行

游戏服将原生现场和提问锁定到同一原实体与提问人，并在游戏主线程再次确认可见范围后交付回复。文字、SVC 识别结果、居民菜单及 `world talk` 使用同一个队列。队列记录原事件回执，重启后查询原事件，语音或对话失败不会再投递。游戏内的收件确认与最终回复分别记录。

名册放在 `plugins/QiandengVoice/resident-roster.json`。QiandengVoice 读取同目录的 `resident-dialogue.json`，包含 `schema: 1`、`decideEndpoint` 和本地专用 `decideTokenFile`。同一个名册路径用于 `agent_mc_harness.resident_dialogue --config` 的 `rosterFile`，以及托管进程配置的 `residentRosterFile`。Folkways 的耕作、仓库和作息仍由其游戏内驱动执行，Citizens 只读取原 UUID 的皮肤并投影画面。

每个居民同一时间处理一轮，默认最多三位居民同时调用模型。原事件 ID 贯穿接收、推理、交付结果及按原 ID 的查询。最近四轮实际交付的对话可进入同一对话的生成上下文，原事件的查询和内容复用窗口均为七天。

## 台词与音频复用

`resident-lines.zh-CN.json` 为现有 25 位居民提供 199 句常用台词。8 位常被问到的居民各 10 句，其余各 7 句。普通问答按关键词筛选，每轮最多送给快速模型七句，其中为符合条件的历史回答保留最多两个位置。纯问候和告别会从相应台词中轮换。没有合适的选项、概率不足 0.8 或快速服务不可用时，继续用原模型生成。要求现场数据的问题直接走原流程。快速选择和完整生成共享原轮次的时间预算。

生成模型可标记适合长期复用的短句。只有成功交付的候选会进入历史，最多保留每位居民与每位玩家的十二条。历史需要同一居民原身体、玩家、频道、问题和现场摘要才可参加选择。话库台词的音频允许共享，历史音频只服务于同一居民与原听众。每次正常发言都有新的播放回执。

媒体服务按台词、音色参考及渲染参数复用 WAV。启用后，首次生成和现有专用预热都能填充公共缓存。音色参考或渲染版本变化时使用新的音频。缓存容量和过期由媒体服务配置约束。预热入口为 `python prewarm_resident_lines.py --help`，通过内部媒体接口预先合成公开台词。

升级媒体服务和 `QiandengVoice 0.1.28` 后，在居民对话服务原有私有配置中增加以下设置。示例中的 Token Plan 地址及 `providerFile` 对应已有 NPC 快速模型配置。也支持单独的纯文本 `tokenFile`。凭据文件指向环回服务或 HTTPS 服务的已核验端点。

```json
{
  "replyLibraryFile": "E:/path/to/resident-lines.zh-CN.json",
  "selector": {
    "endpoint": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone",
    "model": "decision-model-preview",
    "providerFile": "E:/private/path/to/tokenplan.json",
    "timeoutSeconds": 1.5
  }
}
```

## 运维与验收

Windows `manage-server.ps1` 从 `private/resident-dialogue/config.json` 与 `launcher.json` 启动单个本地进程。前者指定唯一端口 19122、名册、SQLite 账本、专用认证文件和游戏已有的环回模型地址。后者指定版本锁定的运行目录和 Python。健康检查核对运行角色数及规范化名册摘要。密钥不写入名册、进程参数或回执。

发布前在隔离服核对原角色 UUID、三类驱动、白天答复、夜间休息、两个提问并行、过期退出、重启后原回执、菜单与 Citizens 右键转发。停服后在 F 盘保全代码、配置和世界。归档旧 NPCSpeak JAR、停用原双居民模型监听和女神旧 NPCSpeak 对话监听，然后启动统一服务。回退恢复旧代码和配置，保留新产生的世界、玩家进度与对话账本。
