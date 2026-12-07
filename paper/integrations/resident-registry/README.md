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

每个居民同一时间处理一轮，默认最多三位居民同时调用模型。原事件 ID 贯穿接收、推理、交付结果及按原 ID 的查询。回执保留七天；每位居民与每位玩家最多保留四轮已实际交付的简短对话。当前策略仅保存玩家实际看到的模型回复。定时过期和未投递事件没有对话正文。原历史记忆库保留在独立的受保护路径。

## 运维与验收

Windows `manage-server.ps1` 从 `private/resident-dialogue/config.json` 与 `launcher.json` 启动单个本地进程。前者指定唯一端口 19122、名册、SQLite 账本、专用认证文件和游戏已有的环回模型地址。后者指定版本锁定的运行目录和 Python。健康检查核对运行角色数及规范化名册摘要。密钥不写入名册、进程参数或回执。

发布前在隔离服核对原角色 UUID、三类驱动、白天答复、夜间休息、两个提问并行、过期退出、重启后原回执、菜单与 Citizens 右键转发。停服后在 F 盘保全代码、配置和世界。归档旧 NPCSpeak JAR、停用原双居民模型监听和女神旧 NPCSpeak 对话监听，然后启动统一服务。回退恢复旧代码和配置，保留新产生的世界、玩家进度与对话账本。
