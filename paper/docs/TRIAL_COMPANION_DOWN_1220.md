# 试炼伙伴战败投影 · 290 接口增量

## 客户端约定

沿用现有两个私有状态频道和原 schema。新增可选的完整列表：

- `mcagent:state` 的 `trialRescue.downedCompanions`
- `mcviewer:state` 的 `rescue.downedCompanions`，包括其兼容别名

以下为同一战败本体在两个视角下经过生产编码器的隔离样例，使用合成标识，仅摘取新增字段。

```json
{"trialRescue":{"downedCompanions":[{"uuid":"00000000-0000-0000-0000-000000000005","projectedEntityUuid":"00000000-0000-0000-0000-000000000005","projectedEntityId":51}]}}
```

```json
{"rescue":{"downedCompanions":[{"uuid":"00000000-0000-0000-0000-000000000005","projectedEntityUuid":"00000000-0000-0000-0000-000000000006","projectedEntityId":61}]}}
```

- `uuid` 是本场遭到致命伤害的伙伴本体 UUID。可见原身的 UUID 可与本体相同。可见投影的 UUID 可不同。只用本次快照的映射，实体编号存在时须与当前实体的 UUID 同时匹配。
- 映射不确定时只给 `uuid`。此时仅匹配 UUID 完全一致的已跟踪原身，禁止把上次的投影号、昵称、附近位置或施救者当作本次绑定。
- `[]` 清除本视角当前伙伴倒地标记。字段缺失说明版本或通道未提供此信息。结束、断线、观察者解绑、切换世界或场次后也应清理旧映射。不要把 `companionDefeated`、`companionHealth` 或 `rescuerUuid` 用作某个实体的战败证明。
- 只有实际参赛者以及服务端确认绑定到参赛者的观察连接可以取得名单。投影解析使用接收连接自己的跟踪、世界和可见性。外观候选来自本体邻近 4 格的实体，必须由伙伴桥的 `qd-companion-avatar-origin` 元数据精确证明，且只能匹配一个。无位置、主人、其他队伍或控制资料。CLI 与通用 RPG 上下文保持原格式。

## 生命周期

试炼塔和采用相同伙伴救援规则的遗迹房间使用同一权威记录。只有全体参赛者均确认倒地、伙伴救援窗口仍有效且次数未耗尽时才会进入伙伴受击分支。致命命中保留伙伴实体及装备，原生生命留 1，记录本体。下一次房间处理触发整队战败撤回或存档点重试。没有额外的伙伴待救时间。

在致命命中时立即刷新订阅者的完整状态，防止下一次 5 或 20 tick 轮询前记录已清除。结束或重试后在下一 tick 按最新队伍和观察关系刷新。若网络、客户端合帧或传送先清除了该实体，可能看不到短暂动作。不得为了展示延迟结算或人为延长倒地。

## 复验与交接

- 基于 `d003a85a3`，仅修改 AgentFriend。正常编译后运行 `tests/run_cli_tests.py` 的 `DownedCompanionsTest` 和 `DownedCompanionProjectionTest`，并复验 `ViewerStatePublisherRegression` 与 `AgentStateEncodingRegression`。
- `CompanionSnapshotTest` 使用现有拍照测试的 Mockito 与 Byte Buddy 依赖，在独立 JVM 运行真实 `TrialRescueManager.state`。覆盖本人、未授权连接、合法观察者、存档点重试和退出。
- 2026-12-20 核对的 AgentFriend 生产包 SHA-256 为 `c436000719d27324c1d55d9d77a6662af4f9fc68c03983b85cd3bd872148a525`。这版的 `TrialRescueManager` 与 `CompanionTrial` 取自 `1da2f9bef`，两个状态发布类取自 `d003a85a3`。用 JDK 21 与生产包、公用编译依赖先重编这四个文件，确认全部 16 个类与基线完全一致，再套本次四个文件的差异和两个新类。隔离复验只改变 4 个已有类并新增 3 个类。生产版本已变化时务必重新核对。主干的协作结算方法签名与该生产包不同，不宜混用。
- 未部署。上线后等自然场次核对真实的 `Companion down`、身份、投影和撤回时序。玩家被伙伴救起或普通团灭不能代替伙伴战败样本。
