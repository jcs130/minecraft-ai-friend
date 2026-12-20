# 栖灯与千灯纪共同主干验收记录

## 合并对象

本轮从千灯纪 `main@1b5247342` 和栖灯 `feat/qideng-pure-paper-26.3@c3d0cf4f3` 合并。共同祖先为 `3643ab0f8`。保留两边提交历史，初次合并树为 `6ddeb700536029319d1467f9a28a603c772c865f`。初次合并的 `paper/qideng` 与栖灯分支逐文件一致。治理修改没有覆盖千灯纪的 `paper/plugins`、女仆桥或 `packages`。

后续从 [main 的开发说明](../../../SERVER_DEVELOPMENT.md) 开始。两个过期的 qd3、qd4 发布工作流仅留在历史中。新的 [栖灯检查](../../../.github/workflows/qideng-checks.yml) 只有读权限，覆盖浮岛原型、结构资源、插件、官网和共享核心变更。

## 本地实测

| 范围 | 可复现的检查与结果 |
| --- | --- |
| 现有发布线 | 在 `paper/qideng` 运行 `python -B cloud/release/rebuild.py --cache .lab`。14 个插件与 qd30 对应 JAR 逐字节一致。重建的 `qideng-paper-26.3-qd30.zip` SHA-256 为 `4eeda3b1fc432dfc303faf12eedb53e5f1f714454d1b3862574079c902ddf905`。 |
| 开发构建 | JDK 25 和 Paper 26.3 #277，`--compile-only` 完成 14 个插件构建。衣装编解码 393 项通过。 |
| 资产和剧情 | `python -B verify.py --quest` 通过 5 个归档、21 个场景、19 个选项、8 套背包、6 条路线等检查。 |
| 控制器 | `python -B -m unittest discover -s agents/tests` 通过 63 项，含 4 个 SDK 正式与候选模式隔离用例。 |
| 官网 | 在 `portal` 执行 `npm ci --ignore-scripts --no-audit --no-fund` 与 `npm test`，通过 5 项。仅替换指向旧分支的入口，候选 `qideng-portal-26.3-main.1.zip` SHA-256 为 `ae73dbc7d954aa29f49e085f05bd6eeebddfa2c6b1a5570c99f0f1c746b4eee7`。保留 qd29 旧站发布记录和客户端文件。 |
| MC 核心 | 在 LF 工作副本的 `packages/agent-mc-world` 构建 `joint.135`，检查运行文件、公开类型与入口。autonomy、agent-autonomy-policy、autonomy-session、peer-projects、companion-presence、companion-coop-food-273、container-sight-station-social 共 67 个测试通过。未构建可选 Viewer。 |
| Cortico | 按 [SDK 联测](../CORE_PROBE.md) 用 `--probe-sdk` 运行两套 0.2.21 的类型和扩展检查。官方版本还使用隔离 Paper 和合成普通玩家验证登录前无控制、实际步行和制作、跨世界旧动作拒绝、伙伴问答、居民事件及停止下线。 |

## 发布边界

保留正式扩展 0.1.6 的 `preview.359` 依赖和摘要。本次只合入开发与验证支持，没有切换正式 SDK。伙伴玩法补丁按后续插件版本单独验收。未移动账号、世界、密钥或服务器配置，未发布网站，未重启线上实例。线上网站仍可能依赖旧分支，保留该引用直至外部链接迁移完成。
