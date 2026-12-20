# AgentVision 协议回归

只使用独立的本机回环测试服。脚本会创建测试实体、移动测试玩家并修改测试场地，禁止指向正式服。

## 0.1.6 的两种策略

在独立测试服的插件配置中设置 `native-living-tracking`，每种策略分别正常启动并停止。已有配置缺少该键时，默认采用 `true`。用 `agentvision status` 检查 `enabled`、`nativeLivingTracking` 和 `platform`。配置随插件启动读取。

| 配置 | 运行前设置环境变量 | 预期 |
| --- | --- | --- |
| 缺省或 `true` | `VISION_EXPECT=native` | 同世界且在追踪范围内的普通玩家和 Mob 在整墙后可首次生成、持续更新。遮挡期间不产生移除或重新生成包。 |
| `false` | `VISION_EXPECT=legacy` | 恢复旧遮挡规则。整墙后不发送初次生成和后续状态，透明或部分遮挡后恢复。 |

两轮分别执行 `run-packets.py --stage <测试服目录> --evidence <新目录> --java <java> --node <node> --runtime-package <已安装客户端依赖的 package.json>`。查看每轮的 `result.json` 和 `client.json`。前者记录进程结果，后者记录实际断言和数据包统计。设定预期模式可避免误把旧服当成新模式验收。

- 新模式用真实协议客户端检查玩家、僵尸、骷髅、末影人和狼。狼覆盖 Mob 分支。伙伴投影和跨插件隐藏仍需在目标环境单独核实。
- 掉落物继续受视线限制。单独的移除包不携带位置或装备，单列统计。已有玩家或 Mob 的异常移除仍计作失败。
- 真隐身、旁观者、原有范围限制和越界后重新进入分别检查。插件不扩大 Paper 的原生追踪范围，也不改变其他插件的隐藏或技能判定。
- `platform.mjs`、`protocol.mjs` 是旧遮挡策略的专项场景，包含隔墙消失和技能结束后再次隐藏的断言。运行它们时使用 `false` 和对应的专用测试服。两种策略的共同入口是 `raw-packets.mjs`。
