# 千灯纪伙伴战斗旁观事件

本目录只生成 QiandengjiMaidBridge 0.1.95-trial-guard 的隔离候选，未执行部署或重启。保留现有 AgentFriend、VortexRPG、游戏核心、Viewer 和客户端配置。

## 现网与证据

- 对照现网桥接类、Vortex 与服务器实现。女仆本体的主手挥动通过 `ClientboundAnimatePacket` 发给追踪者，协议常用名为 `animation`，字段为 `entityId` 和 `animation`，主手为 0。手臂仍在挥动时不会保证每次伤害都再发一个包。Citizens 外观通过 `CompanionAvatars` 采样本体 swingTime 并调用投影的 swingMainHand，投影的网络 UUID 和 entityId 可能不同。
- `NativeMaidMagicSupport.cast` 在实测伤害或治疗之后调用 swing 和 MaidVortexSpell.play。NpcSpellAccess 的可选世界粒子与音效沿用法术定义。常规 `world_particles` 提供粒子类型、坐标、偏移、速度与数量，无施法者或目标身份。默认非强制世界粒子检查同世界和约 32 格距离。AgentFriend 的 SkillVisuals 有独立预算，运行配置 24 格且最多 12 人，不能据此认定所有伙伴法术都会播放这套特效。
- 正式服 view-distance 和 simulation-distance 均为 8 区块，entity-broadcast-range-percentage 为 100，Spigot 玩家/动物/怪物配置为 48 格。追踪还取决于实体类型、区块、投影与可见性，这不是逐连接送达证明。
- 原有 `mcagent:event` 的 `kind=skill` 私发给玩家施法者，`mcagent:mob_death` 仅结算生物死亡，带 victim、causingEntity、directEntity。旧版女仆桥没有通用旁观攻击和施法事件。2026-12-20 13:42:55、13:43:08 的试炼死亡记录和原生生物死亡日志可确认两次女仆近战击杀。未记录旁观连接的动画和粒子包，也没有由这两次击杀推断施法。

## 接收契约

客户端通过 minecraft:register 声明 `mcagent:event`。服务端发送原始 UTF-8 JSON，不加 writeUTF 长度前缀，不把数据转成公屏文字。以下为合成样例。

```json
{"schemaVersion":1,"kind":"combat","source":"companion","eventId":"00000000-0000-4000-8000-000000000001","occurredAt":1797739200000,"world":"minecraft:overworld","id":"companion_cast","title":"伙伴施法","body":"法术命中","tone":"arcane","action":"cast","effect":"hit","spellId":"starbolt","position":{"x":3,"y":65,"z":4},"actor":{"uuid":"00000000-0000-4000-8000-000000000002","entityId":21,"companionId":"00000000-0000-4000-8000-000000000004","position":{"x":1,"y":65,"z":2}},"target":{"uuid":"00000000-0000-4000-8000-000000000003","entityId":22,"position":{"x":3,"y":65,"z":4}}}
```

- 只接受 schemaVersion=1、kind=combat、source=companion。按 eventId 去重，occurredAt 为 Unix 毫秒。事件仅供展示，不结算伤害、战果或本人施法，不驱动角色操作。
- actor.uuid 与 actor.entityId 对应该观察者实际追踪的同一实体。actor.companionId 是伙伴本体 UUID。客户端按世界与双字段核对当前实体映射，重连或实体编号复用时丢弃过期关联。目标不可见时省略整个 target，position 回落到 actor.position。所有位置都是世界坐标。
- `companion_attack` 对应 melee 或 ranged，effect=hit，tone=neutral。只采集正伤害 Post 事件，直接近战和投射物按伤害来源区分。目标须为非玩家、非 NPC 的 Mob。
- `companion_cast` 对应 cast，附 spellId。法杖仅在确认生效后发一次，取首个有效目标，实际伤害为 hit/arcane，治疗为 heal/healing。同步法杖伤害不重复发近战。Vortex 居民成功施法回调只提供角色与技能，省略 effect 和 target，tone=arcane，不猜测命中或治疗。
- 同世界、已注册、已追踪、客户端可见且有视线，观察者到可见伙伴不超过 24 格。目标独立校验相同条件，观察者自己可作为治疗目标。只发配置过的伙伴，不附属主、私聊、背包、伤害数值等信息。单包上限 16 KiB，每伙伴每 20 tick 至多 24 个事件。旁观发送失败不重发、不取消原战斗。

## 构建与复核

使用 JDK 21、Python 3 和 Git。classpath 是本机生产依赖的单行路径列表，包含现役 Vortex、女仆、居民脑、Youer 和 NeoForge 依赖。参数 out 指向仓库外尚不存在的目录。

```powershell
python stage.py --bridge $verifiedBase --jdk $jdkBin --classpath $classPathFile --out $isolatedOutput
python tests/test_observer.py --jdk $jdkBin --gson $gsonJar --candidate $candidateJar
```

构建器先按既有 1215 发布清单恢复生产基线，校验整包、两份源文件及 11 份原始类文件。校验内部类字节码后保留 9 份原始内部类。最终只替换两个外层类、增加旁观类并更新版本号。新旧桥只能二选一，不得叠装。生产包发生变化时先重新核对源码，不能直接替换校验摘要。

本次两次隔离构建 SHA-256 均为 `67bbacc8f7037c7fd9ee15d96d9a44e777d7df74909f26feb793cb253e54c71c`。34 项测试运行候选包的真实编码与发送代码，采用进程内模拟实体、观察者与网络接口。预期有一条模拟连接故障告警，用于验证单个连接错误不阻断其他观察者。

上线前与服主和客户端联调方协调维护窗口，使用现行备份和发布流程。上线后需用自然战斗核对已注册旁观端的 custom_payload、animation 和 world_particles，验证隐身、隔墙、换维度和未订阅端，分别检查 Java、基岩投影、Mineflayer 和观战渲染效果。回退时按原流程恢复先前桥接包，保留最新世界与账本。