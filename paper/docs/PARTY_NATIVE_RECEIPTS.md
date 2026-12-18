# 队伍操作的原生确认

角色主动执行的 /mycli guild party 和 /mycli social party 共用原生队伍。两次命令之间以本人读到的最新状态为准，接到邀请不会自动入队。

- 接收客户端先看 MC_RPG 的 success 和 verified。只有原生动作成功且经理记录已更新，才有 eventId、actorUuid、partyId 和 at（毫秒）。命令被受理、消息送达、本人接受和进副本是不同状态。
- 目标端 MC_PARTY_EVENT 的 party_invite 以及状态中的 pendingInvite 共享 inviteId、partyId、inviterUuid、targetUuid 和 expiresAt（毫秒）。重复邀请保持原始到期时间。客户端采用带批次号的 acceptCommand 和 declineCommand，避免旧按钮操作另一份新邀请。手动不传批次号时指向当时有效的邀请。
- 接受后只有当前成员收到 party_member_joined。拒绝后原邀请者仍在原队才收到 party_invite_declined。事件与操作者的回执按 eventId 去重。不会仅因出现一行聊天就认定入队。未确认时先只读查 /mycli social party status --json。
- 解散及超时以原生 pendingInvite 消失为准。断开连接会清除准备状态，重连后仍须查原生名册。重启游戏不会承诺保留原队。社交动态只给涉及本人的队伍记录，集结坐标仅实时发给成员。
- 旧版无返回值的原生桥每个请求最多执行一次，不能验证时不推送成功事件。新桥调用异常不转回旧桥重试。

隔离回归以同版本 Youer 和原生队伍管理器为准。覆盖未建队、无效邀请、重复、改批次、拒绝、接受、踢出、过期、解散、断开与旁观者隔离。原生边界测试见 PartyTransitionTest。
