# 栖灯云城 · 异机验收交接

**开发机已复跑，异机待验。** 2026-12-14，功能与复验脚本提交 `dfb2e78288b1b7311489a0e31239a079143bd4df`。从 Git 干净导出 `paper/qideng`，空缓存重新下载四份已锁定的依赖。Windows 11 x64，CPython 3.12.14，Temurin 25.0.5+8，javac 25.0.5。测试使用全新超平坦世界、协议 777 合成身份、回环白名单与独立数据目录。没有连接现役游戏服、认证数据或推理服务。测试 JVM 均已退出。

## 给验收端的复现入口

在空目录单独检出，记录分支头与下列被测提交之间的差异。下列开服命令需要先同意 [Minecraft EULA](https://aka.ms/MinecraftEULA)。按[完整验收清单](../ACCEPTANCE.md)先复核 P0、P1，再复核可选模块。不要执行本仓根目录的运维脚本。请将异机的期望、实际结果和判定另作记录，保留这份开发机基线。

```sh
git clone --branch feat/qideng-pure-paper-26.3 --single-branch https://github.com/jcs130/minecraft-ai-friend.git qideng-review
cd qideng-review/paper/qideng
git rev-parse HEAD
java -version
javac -version
python --version
python -B core/it/lab.py --accept-eula
python -B core/it/reconcile.py --accept-eula
python -B city.py --accept-eula
```

## 本轮实测

| 项目 | 输入与期望 | 观察和判定 |
|---|---|---|
| 仅核心 | 0.2.0 冷启、协议登录、指令、停服，再启动一次 | 两轮通过，Done 13.948、11.238 秒，活动任务 1→0 |
| 主动撤销 | 预留后立即解除同行 | REVOKED，导航释放，CANCELLED，柜台仍有 2，好感 0 |
| 矛盾证据 | 背包写入后暂停，在已空的来源槽放入一块石头，再重启 | 连续两次同号均 RECONCILE，换新号 BUSY。玩家保留 2 份面包，柜台仍有 1 块石头，好感 0。停服后只读核实仍待人工对账，符合预期 |
| 六插件同场 | 同一玩家接单、重连，直接拿交付的带实例标识面包向剧情角色举证 | 空缓存轮 Done 16.124 秒。柜台/在途/收件 2/0/0 → 0/2/0 → 0/0/2，距离 0.85/0.55 格，来源保存 95 ms。重连后打开夜航簿、左击书、选茶摊、出示面包，解锁证词，背包原物仍为 2 |
| 居民与声音 | 另一个无 SVC 客户端的协议玩家近距离会面 | 登记 12 人，收到指定居民的文字回复。SVC UDP 仅本机，结束后端口释放 |
| 伙伴成长 | 同场运行村民与马的交易、换装、学习、换身和照护测试 | 4 次生效，2 次取消，2 次换装，2 次学习。关闭后无未决成长操作、残留测试生物或语音轮次 |

联合脚本在开发目录和空缓存导出目录各跑通一次。同步保存可能阻塞游戏主线程，试点只支持一个专用柜台。协议夹具会出现初始移动警告；未验证图形客户端和真人操作。联合测试证明同场运行及面包向剧情的传递。P1 的药师、P2 的 12 位居民、P4 成长探针仍分别绑定，尚未共享完整角色生涯。真实 Qwen4、长期记忆、真人 SVC 听感、识别和合成、第三方魔法插件、玩家型 Agent 和正式部署均未验收。

## 空缓存构建 SHA-256

| 文件 | 摘要 |
|---|---|
| Paper 26.3 #277 | `7b1ede07ecd07adea3b6fa1f6438a4e05c9ad7884306f9f91529e702be66c425` |
| Mojang 26.3 | `d052f14d7a173734fba553711e5b570162e2f2a313267ee31a21b975a679be64` |
| QidengCore 0.2.0 | `3f2eb065c061f8c17b5e3897e515df5d717fb13dcce5f5eb16b9a0f116ef7fbb` |
| QidengResidents 0.2.0 | `3b1d18727a199b61eb9487c75327d31f232f4dc768ef0b7a7ed6a8cf7eae4494` |
| QidengVoice 0.3.0 | `0741a0a655389e2ae1374a629edb89e993903e9cfd27013f916def5d17300ac5` |
| QidengGrowth 0.1.0 | `cbe7bd6a441c03d11016d0a85e741bc3b037eda0c1fa322b9bf7874b7a5840f0` |
| SVC Bukkit 2.6.25 | `f39f2e840873aa08e0ccec733fdc824ed4c3b9282e027fd6f18a79006eebad20` |
| BetonQuest 3.3.0 | `b4bd53d9c04138cd7a4b245c22b4dcccee162b52939a2cc5702563869584d508` |

[启动](P0.md) · [茶摊与中断](P1.md) · [智能居民](P2.md) · [近场语音](P3.md) · [伙伴成长](P4-growth.md) · [剧情六条路径](P4-story.md)
