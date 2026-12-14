# 栖灯云城 · 纯 Paper 服务器

**交接起点 · 2026-12-14**　开发分支 `feat/qideng-pure-paper-26.3`，从主仓 `3643ab0f8` 分出。新服只使用 Paper 插件和原版游戏能力。这个目录包含设计、接口示例、离线检查和中文剧情样包。正式服务器核心尚待开发。仓库其他目录仍包含旧项目，仓库根目录的启动入口不适用于这个新服。

## 服务器 Agent 从这里开始

在本分支的 `paper/qideng/` 下开发。建议先建独立 `core/` 模块，独立构建、独立数据目录。用新的测试世界和测试身份。不要复用旧服务的启动脚本、账号、配置、世界或模型凭据。无需合并其他分支，也无需给客户端安装整合包。

**第一笔功能提交做一件能验收的事。** 让一位居民从日常活动中接受邀请，走到茶摊按订单取两份面包，回到同伴身边完成交接，再回到自己的生活。断线、换身、重复请求和重启都不能复制物品。先用确定的测试意图跑通行为，随后接 Qwen4。把真实运行结果按[验收清单](ACCEPTANCE.md)交回。游戏服务与集成测试运行在服务器端，Agent 端通过 Git 复核代码、受控的测试动作和脱敏证据。

| 阶段 | 交付给验收端 | 依赖 |
|---|---|---|
| P0 可独立启动 | 可复现构建、插件描述、版本输出、开关与卸载清理 | [Paper 26.3 #277 STABLE](https://fill.papermc.io/v3/projects/paper/versions/26.3/builds/277)、Java 25 |
| P1 茶摊任务 | 身份、居民日常、伙伴关系、可取消寻路、独立包裹、交易与回执 | 公开 Paper API，独立测试数据，模型可关闭 |
| P2 自主角色 | 12 位各有档案的居民，异步计划、文字交流、权限与记忆隔离 | 先用可重放的模拟响应，再接服务端 Qwen4 |
| P3 近场语音 | 选择加入、按距离收听、打断、无语音文字回退 | Simple Voice Chat 单独适配，普通玩家仍可原版进入 |
| P4 成长与剧情 | 伙伴自主选择装备和课程、施法结果核验、两个起点三个结局 | 逐个引入 MythicMobs、Magic、BetonQuest 等可选依赖 |
| 可选的玩家型 Agent | 单独核验背包、权限、控制权交接、断线和协议兼容 | Mineflayer 或托管身体。都不阻塞 P0–P2 |

## 可复核材料

- [架构和插件边界](docs/architecture.md) · [验收步骤与回报格式](ACCEPTANCE.md)
- [居民和伙伴的自主决策](docs/companions.md) · [装备与魔法选型](docs/items.md) · [23 个文件核对表](docs/releases.csv)
- [剧情和 RPG 选型](docs/quests.md) · [《第七盏灯不亮》可编辑任务包](examples/quest/README.md)
- [独立寻路探针](examples/walk/) · [Paper、SVC 与 FPP 片段](examples/snippets/) · [伙伴技能样例](examples/abilities/)

在仓库根目录执行以下检查。第一条只用 Python 3.10+ 标准库。第二条另需 PyYAML 6，离线遍历当前剧情配置。二者不连接游戏、模型或网络。

```sh
python -B paper/qideng/verify.py
python -B paper/qideng/verify.py --quest
```

可选的最小构建使用 JDK 25 和支持该 JDK 的 Gradle，在仓库根目录执行 `gradle -p paper/qideng/examples/walk build`。首次解析依赖需要访问 Maven 仓库。本目录没有分发 Gradle、服务端或第三方 JAR。寻路探针仅供管理员在平整空旷的测试场地使用 `/qdwalk`，临时生成一头牛并请求向玩家原位置寻路，160 tick 后清理。日志的 `started=true` 不证明实际到达。此探针不计入居民任务完成度。

未经服内部署验证的候选项均保持可选。后续提交继续推到当前分支，附具体提交号、复现命令、实测结果与未通过项，保留独立验收和合并决策。
