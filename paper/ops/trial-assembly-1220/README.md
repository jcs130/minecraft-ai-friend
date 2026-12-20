# 试炼集结与低血量语音

这批改动仅供隔离验证。没有加入正式维护计划。服务端需要分别核对 AgentFriend、原生伙伴桥及托管角色的读取适配。禁止将公开主干整包直接覆盖有额外功能的现役插件。

## 集结

- `MC_TRIAL_ASSEMBLY` 与 `MC_TRIAL_STATE.assembly` 保留原有 `members`。它只表示签到名单，进入人数看 `enteredCount`。新增 `absentMembers`、`wouldEnterAlone`、`soloWarning` 与 `companionRule`。缺席且双方可见的队友显示姓名，离线、被隐藏或状态不可核实的成员仅给出不可用提示。缺席项没有远端位置。
- `members[].companion` 是出发时登记主伙伴的条件快照。`phase=departure_check`，`reason=eligible_to_follow` 仅代表符合随行条件。未签到、绑定不符、本体不可用、控制权、任务与距离各有独立原因。桥缺失返回 `unverified` 且无布尔断言。主人未入场时不枚举其伙伴。实际参战、救援、奖励仍由原有服务端回执证明。
- 初次发起存在缺席的有效确认请求时，向仍在同队、在线且可见的缺席队友发一次 `MC_PARTY_EVENT`，事件名为 `trial_assembly`。同一接收者按 45 秒确认窗口去重，预览不发送。本人可查询 `/mycli arena status --json` 的 `MC_TRIAL_STATE.assemblyReminder`，服务端重验同队、签到和确认窗口。托管端只从本人新鲜查询生成固定提示，不执行传送、开场或确认。
- 现有二次确认仍由发起者决定。缺席者到台后重新核对签到名单，已开场时走原有合法补位。平台外观实体、共享管理员和跟随其他队员均不产生代理权限。

## 语音

原生伙伴桥以操作类型识别低血量提醒。预警在登记、出队、等待发声、开播和播放时复查原主人、当前战斗场次与房间、存活、范围及血量。血量高于 35%、清层、暂停、换层、主人变化会作废。超过 4 秒仍未开始的预警丢弃。其他语音保留原队列规则。老版 AgentFriend 无法提供战斗场次时低血量语音停发，原有即时文字仍在。

回执保留取消原因，另记 `ageMs`、音频已就绪时的 `audioReadyAfterMs` 和进入播放时的 `playbackAfterMs`。这些时长从登记开始计算。发包仍不表示对方听见。

## 隔离复验

1. 用 JDK 21 构建 AgentFriend，运行其 `tests/run_cli_tests.py` 中的试炼测试。另运行伙伴桥的 `TrialWarningTest`、`MaidCombatSpeechFixture`、`MaidReplyReceiptTest`。最后一项使用独立的临时目录。托管端运行 `test_npc_adventure.py`、`test_public_outing.py`、`test_selective_reward_loadout.py`。
2. 现役版本包含额外的语音绑定与试炼随行逻辑。用 `python check_bridge.py --bridge <0.1.96-per-body-guard.jar> --classpath <编译依赖路径列表文件> --jdk <JDK的bin目录> --out <新的隔离目录>` 核验。依赖与观察事件版本相同，另含语音聊天 API。使用包含基线提交历史的仓库，在仓库外输出。
3. `restore.diff` 还原该版本原有的 7 个类，逐字节比对后才用 `compat.diff` 在同一版本编译本次改动。保留该版本的 64 格受限随行分支和外观语音绑定。该版本没有主干新增的 `trialPartner` 方法，按原有登记、主人、控制器、召回及随行检查作出发预判。不会放宽实际随行或救援判定。
4. 工具只输出候选类和摘要，不发布。正式验收仍需一次双方同意的真实集结与一次真实低血量恢复，分别核对缺席提醒、个人查询、到场结果、音频取消原因和终端播放。不得以测试身份替玩家发言或启动付费挑战。
